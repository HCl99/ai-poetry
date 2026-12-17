import { auth } from '@/auth';
import { prisma } from '@/lib/prisma';
import { getAiClient } from '@/lib/aiClient';
import { createChat } from '@/lib/aiFallback';
import { checkAiRateLimit } from '@/lib/rateLimit';
import { screenInput, screenOutput } from '@/lib/content-filter';
import { STYLES } from '@/lib/transferStyles';
import { normalizePoem, shapeOf } from '@/lib/poemShape';
import { retrieveStyleExemplars } from '@/lib/styleExemplars';
import { checkPoemContent, rewriteReason } from '@/lib/transferCheck';
import {
  buildTransferPrompt,
  buildRewriteSuffix,
  poemBodySentences,
  stripCodeFence,
  type Exemplar,
} from '@/lib/transferPrompt';
import { checkMeter, meterFormFor, summarizeMeter, type MeterReport } from '@/lib/meter';
import { VISION_SYSTEM_PROMPT, parseVisionAnalysis, visionSceneText, type VisionAnalysis } from '@/lib/visionAnalyze';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const MODEL_VISION = 'glm-4v-flash';
/** 创作模型与风格迁移保持一致：4.5-flash 中文创作质量更稳，且同属免费档 */
const MODEL_WRITE = 'glm-4.5-flash';
const IMAGE_PREFIX = /^data:image\/(png|jpeg|webp);base64,/;
/** data URL 中 base64 部分上限：单帧约 4MB 原始图片 */
const MAX_BASE64_CHARS = 5_600_000;
/** 视频抽帧后多帧合计上限 */
const MAX_TOTAL_BASE64_CHARS = 9_600_000;

type Step = { label: string; detail: string };

/**
 * 以图赋诗：GLM-4V 识图 → 提炼实景描述 → 按选定诗人风格与固定体裁创作
 * → 体裁/内容/格律三重校验，不过则带原因重写（最多 3 轮）。
 * 与「以图搜诗」的区别：这里真的生成新诗，而不是反查库内诗篇。
 */
export async function POST(req: Request) {
  const session = await auth();
  if (!session?.user?.id) return Response.json({ error: '未登录' }, { status: 401 });
  const limited = await checkAiRateLimit(session.user.id, 'vision-poem', 4);
  if (limited) return limited;

  let body: { image?: string; images?: string[]; mediaKind?: string; style?: string; note?: string };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return Response.json({ error: '请求格式有误，请重新上传图片或视频' }, { status: 400 });
  }

  /** 视频走多帧：前端抽取 3 帧按时间顺序传入，识图模型综合描述画面变化 */
  const mediaKind = body.mediaKind === 'video' ? 'video' : 'image';
  const rawList = Array.isArray(body.images)
    ? body.images
    : typeof body.image === 'string'
      ? [body.image]
      : [];
  const images = rawList.filter((x): x is string => typeof x === 'string' && x.length > 0).slice(0, 3);
  if (!images.length) return Response.json({ error: mediaKind === 'video' ? '请先选择一段视频' : '请先选择一张图片' }, { status: 400 });
  if (images.some((im) => !IMAGE_PREFIX.test(im))) {
    return Response.json({ error: '仅支持 PNG / JPEG / WebP 格式的画面' }, { status: 400 });
  }
  const totalBase64 = images.reduce((n, im) => n + (im.length - im.indexOf(',') - 1), 0);
  if (images.some((im) => im.length - im.indexOf(',') - 1 > MAX_BASE64_CHARS) || totalBase64 > MAX_TOTAL_BASE64_CHARS) {
    return Response.json({ error: mediaKind === 'video' ? '视频画面过大，请选择更短或分辨率更低的视频' : '图片过大，请选择小于 4MB 的图片' }, { status: 400 });
  }

  const styleKey = typeof body.style === 'string' ? body.style : '';
  const s = STYLES[styleKey];
  if (!s) return Response.json({ error: '请选择一种诗人风格' }, { status: 400 });

  const note = typeof body.note === 'string' ? body.note.trim().slice(0, 80) : '';
  const screen = screenInput(note);
  if (!screen.ok) return Response.json({ error: screen.reason }, { status: 400 });

  const t0 = Date.now();
  const steps: Step[] = [];
  const client = getAiClient();

  /* ---- 阶段 1：GLM-4V 识图（视频则综合多帧），严格 JSON（与以图搜诗同一套口径） ---- */
  const preface =
    mediaKind === 'video'
      ? `这是同一段视频按时间顺序抽取的 ${images.length} 帧画面。请综合这些帧识别其中的诗词意象；scene 用一句话写清画面内容以及正在发生的变化或动作。`
      : '请识别这张图片中的诗词意象。';
  const visionPrompt = note ? `${preface}用户补充说明（仅作参考，以画面实际内容为准）：${note}` : preface;
  let analysis: VisionAnalysis | null = null;
  try {
    const resp = await client.chat.completions.create({
      model: MODEL_VISION,
      messages: [
        { role: 'system', content: VISION_SYSTEM_PROMPT },
        {
          role: 'user',
          content: [
            { type: 'text', text: visionPrompt },
            ...images.map((im) => ({ type: 'image_url' as const, image_url: { url: im } })),
          ],
        },
      ],
      temperature: 0.3,
      max_tokens: 500,
    });
    const raw = (resp.choices?.[0]?.message?.content || '').slice(0, 2000);
    const parsed = parseVisionAnalysis(raw);
    if (!parsed) {
      console.error('vision-poem parse failed', raw.slice(0, 200));
      return Response.json({ error: '未能识别画面内容，请换一段更清晰的画面重试' }, { status: 502 });
    }
    analysis = parsed;
  } catch (e: any) {
    console.error('vision-poem vision error', e?.message || e);
    return Response.json({ error: '识图服务暂时不可用，请稍后重试' }, { status: 502 });
  }

  if (!analysis) {
    return Response.json({ error: '未能识别画面内容，请换一段更清晰的画面重试' }, { status: 502 });
  }

  steps.push({
    label: mediaKind === 'video' ? `识图 · GLM-4V（${images.length} 帧）` : '识图 · GLM-4V',
    detail: `场景：${analysis.scene || '—'}${analysis.imagery.length ? `；意象：${analysis.imagery.join('、')}` : ''}`,
  });

  /* ---- 阶段 2：RAG 检索该风格的句式范例（向量服务不可用时自动退回模型内知识） ---- */
  const sceneText = visionSceneText(analysis);
  let exemplars: Exemplar[] = [];
  let rerankApplied = false;
  try {
    const rag = await retrieveStyleExemplars(sceneText, s);
    exemplars = rag.exemplars;
    rerankApplied = rag.rerankApplied;
  } catch (e: any) {
    console.error('vision-poem rag error', e?.message || e);
  }
  steps.push({
    label: rerankApplied ? 'RAG · 风格范例检索（向量+精排）' : 'RAG · 风格范例检索',
    detail: exemplars.length
      ? exemplars.map((e) => `《${e.title}》`).join('；')
      : '未命中范例，使用模型内知识',
  });

  /* ---- 阶段 3：创作 + 三重校验（体裁 → 内容 → 格律），不过则带原因重写 ---- */
  const prompt = buildTransferPrompt(sceneText, s, exemplars);
  const SYS =
    '你是精通古典诗词格律的AI诗人。必须严格按指定体裁的句数、每句字数与押韵规则创作，只输出诗词正文，不输出任何解释。' +
    '用词须为古典语汇：禁止「禅意」「意境」「氛围」「情绪」「心灵」「治愈」等现代词；禁止跨句重复同一景物字（如「径」「影」「隐」），每句都要引入新的景物与动作。';
  const targetShape = s.shape.join(',');
  const meterForm = meterFormFor(s.shape, s.genre);

  let best: { rank: number; poem: string; report: MeterReport | null } = { rank: 9, poem: '', report: null };
  let retryReason = '';

  try {
    for (let attempt = 1; attempt <= 3; attempt++) {
      const user = attempt === 1 ? prompt : `${prompt}\n\n【重写要求】${buildRewriteSuffix(s, retryReason)}`;
      let resp: any;
      try {
        resp = await createChat({
          messages: [
            { role: 'system', content: SYS },
            { role: 'user', content: user },
          ],
          temperature: (s.genre === '词' ? [0.5, 0.7, 0.4] : [0.75, 0.6, 0.9])[attempt - 1] ?? 0.7,
          max_tokens: 300,
          thinking: { type: 'disabled' },
        }, MODEL_WRITE);
      } catch (e: any) {
        const msg = String(e?.message || e);
        console.error('vision-poem generate attempt error', msg);
        // 供应商偶发限流（429）：短暂等待后重试同一轮，避免整条链路直接失败
        if ((msg.includes('429') || msg.includes('访问量过大')) && attempt < 3) {
          await new Promise((r) => setTimeout(r, 1600));
          continue;
        }
        if (!best.poem) throw e;
        break;
      }
      const raw = resp.choices?.[0]?.message?.content || '';
      const poem = normalizePoem(stripCodeFence(raw), s);
      const cur = poemBodySentences(poem, s.cipai);
      if (!cur.length) {
        retryReason = '上一版没有输出任何诗句。';
        continue;
      }
      const shapeOk = cur.length === s.shape.length && shapeOf(cur) === targetShape;
      const issues = checkPoemContent(cur, exemplars.flatMap((e) => e.sents));
      if (issues.fillerLine || issues.modernWord || issues.copiedLine || issues.dupLine || issues.dupGram) {
        const badRank = shapeOk ? 2 : 3;
        if (badRank < best.rank) best = { rank: badRank, poem, report: null };
        retryReason = rewriteReason(issues);
        continue;
      }
      if (!shapeOk) {
        if (3 < best.rank) best = { rank: 3, poem, report: null };
        retryReason = `上一版写成 ${cur.length} 句（逐句字数 ${shapeOf(cur) || '—'}），不符合「${s.form} 应为 ${s.shape.length} 句、逐句字数依次 ${targetShape}」。`;
        continue;
      }
      const report = checkMeter(cur, meterForm, s.cipai);
      // 重复用字不直接判失败（避免无限重写），但排在无重复的成稿之后，并触发带原因重写
      const repeatPenalty = issues.repeatedChar ? 1 : 0;
      const rank = (report.pass ? 0 : 1) + repeatPenalty;
      if (rank < best.rank) best = { rank, poem, report };
      if (report.pass && !repeatPenalty) break;
      retryReason = repeatPenalty
        ? `上一版「${issues.repeatedChar}」在两句中重复用字，须换用不同景物字，同时保持句数与格律合规。`
        : `上一版句数与字数已合规，但格律校验未通过（中华新韵）：${summarizeMeter(report)}。`;
    }
  } catch (e: any) {
    console.error('vision-poem generate error', e?.message || e);
    if (!best.poem) return Response.json({ error: 'AI创作失败，请稍后重试' }, { status: 502 });
  }

  if (!best.poem) return Response.json({ error: 'AI创作失败，请稍后重试' }, { status: 502 });

  const poem = best.poem;
  let meterReport = best.report;
  if (!meterReport) {
    const cur = poemBodySentences(poem, s.cipai);
    if (cur.length) meterReport = checkMeter(cur, meterForm, s.cipai);
  }

  const outScreen = screenOutput(poem);
  if (!outScreen.ok) {
    return Response.json({ error: '生成结果未通过内容校验，请换一段画面重试' }, { status: 502 });
  }

  steps.push({
    label: meterReport?.pass ? `格律校验 · ${s.form} 通过` : `格律校验 · ${s.form} 有出入`,
    detail: meterReport ? summarizeMeter(meterReport, 120) : '未生成可校验的诗句',
  });

  const lines = poemBodySentences(poem, s.cipai);

  // 落库：保留识图结果、风格与成稿，便于回溯；失败不影响本次返回
  let saved = false;
  try {
    await prisma.aiCreation.create({
      data: {
        userId: session.user.id,
        kind: 'vision-poem',
        prompt: `${mediaKind === 'video' ? '[视频] ' : ''}${sceneText.slice(0, 180)}`,
        result: {
          analysis: { ...analysis },
          mediaKind,
          frames: images.length,
          style: styleKey,
          styleName: s.name,
          form: s.form,
          poem,
          meter: meterReport
            ? { pass: meterReport.pass, rhymeOk: meterReport.rhymeOk, pingzeOk: meterReport.pingzeOk }
            : null,
        },
      },
    });
    saved = true;
  } catch (e: any) {
    console.error('save vision-poem creation error', e?.message || e);
  }

  return Response.json({
    analysis,
    mediaKind,
    scene: sceneText,
    style: { key: styleKey, name: s.name, form: s.form, genre: s.genre, desc: s.desc },
    poem,
    lines,
    meter: meterReport
      ? {
          pass: meterReport.pass,
          rhymeOk: meterReport.rhymeOk,
          pingzeOk: meterReport.pingzeOk,
          lines: meterReport.lines.map((l) => l.issues),
        }
      : null,
    steps,
    latencyMs: Date.now() - t0,
    saved,
  });
}
