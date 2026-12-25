import { auth } from '@/auth';
import { prisma } from '@/lib/prisma';
import { getAiClient, getTextAiClient, TEXT_MODEL } from '@/lib/aiClient';
import { checkAiRateLimit } from '@/lib/rateLimit';
import { screenInput, screenOutput } from '@/lib/content-filter';
import { retrieveStyleExemplars } from '@/lib/styleExemplars';
import { VISION_SYSTEM_PROMPT, parseVisionAnalysis, visionSceneText, type VisionAnalysis } from '@/lib/visionAnalyze';
import {
  KIDS_ANGLES,
  KIDS_STYLE,
  KIDS_SYS,
  buildKidsPrompt,
  clampKidsCount,
  evaluateKidsDraft,
  kidsRewriteSuffix,
  pickKidsVariants,
  type VariantDraft,
} from '@/lib/kidsPoem';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 90;

const MODEL_VISION = 'glm-4v-flash';
const MODEL_WRITE = TEXT_MODEL;
const IMAGE_PREFIX = /^data:image\/(png|jpeg|webp);base64,/;
const MAX_BASE64_CHARS = 5_600_000;
const MAX_TOTAL_BASE64_CHARS = 9_600_000;

type Step = { label: string; detail: string };

/**
 * 亲子启蒙 · 多版童趣诗：
 * GLM-4V 识图一次 → 按三个童趣角度分别写五言绝句 → 体裁 / 内容 / 格律校验与去重
 * → 返回多版供家长挑出「效果最好的一版」再录成动画。
 * 与「以图赋诗」共用识图与校验口径，但固定童趣风格且一次出多版。
 */
export async function POST(req: Request) {
  const session = await auth();
  if (!session?.user?.id) return Response.json({ error: '未登录' }, { status: 401 });
  const limited = await checkAiRateLimit(session.user.id, 'kids-poem', 3);
  if (limited) return limited;

  let body: { image?: string; images?: string[]; mediaKind?: string; note?: string; count?: number };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return Response.json({ error: '请求格式有误，请重新上传图片' }, { status: 400 });
  }

  const mediaKind = body.mediaKind === 'video' ? 'video' : 'image';
  const rawList = Array.isArray(body.images)
    ? body.images
    : typeof body.image === 'string'
      ? [body.image]
      : [];
  const images = rawList.filter((x): x is string => typeof x === 'string' && x.length > 0).slice(0, 3);
  if (!images.length) return Response.json({ error: '请先上传一张图片或孩子画作' }, { status: 400 });
  if (images.some((im) => !IMAGE_PREFIX.test(im))) {
    return Response.json({ error: '仅支持 PNG / JPEG / WebP 格式的图片' }, { status: 400 });
  }
  const totalBase64 = images.reduce((n, im) => n + (im.length - im.indexOf(',') - 1), 0);
  if (images.some((im) => im.length - im.indexOf(',') - 1 > MAX_BASE64_CHARS) || totalBase64 > MAX_TOTAL_BASE64_CHARS) {
    return Response.json({ error: '图片过大，请选择小于 4MB 的图片' }, { status: 400 });
  }

  const note = typeof body.note === 'string' ? body.note.trim().slice(0, 80) : '';
  const screen = screenInput(note);
  if (!screen.ok) return Response.json({ error: screen.reason }, { status: 400 });
  const count = clampKidsCount(body.count);

  const t0 = Date.now();
  const steps: Step[] = [];
  const client = getAiClient();
  const textClient = getTextAiClient();

  /* ---- 阶段 1：识图一次，所有版本共用同一份画面描述 ---- */
  const preface =
    mediaKind === 'video'
      ? `这是同一段视频按时间顺序抽取的 ${images.length} 帧画面。请综合这些帧识别画面内容；scene 用一句话写清画面以及正在发生的变化。`
      : '请识别这张图片中的景物与内容，如果画里有小朋友或小动物也请描述。';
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
    }, { timeout: 30_000, maxRetries: 0 });
    const raw = (resp.choices?.[0]?.message?.content || '').slice(0, 2000);
    analysis = parseVisionAnalysis(raw);
    if (!analysis) {
      console.error('kids-poem parse failed', raw.slice(0, 200));
      return Response.json({ error: '未能识别画面内容，请换一张更清晰的图片重试' }, { status: 502 });
    }
  } catch (e: any) {
    console.error('kids-poem vision error', e?.message || e);
    return Response.json({ error: '识图服务暂时不可用，请稍后重试' }, { status: 502 });
  }
  steps.push({
    label: '识图 · GLM-4V',
    detail: `场景：${analysis.scene || '—'}${analysis.imagery.length ? `；意象：${analysis.imagery.join('、')}` : ''}`,
  });

  /* ---- 阶段 2：检索童趣风格范例（向量服务不可用时退回模型内知识） ---- */
  const sceneText = visionSceneText(analysis);
  let exemplars: { title: string; sents: string[]; score: number }[] = [];
  let rerankApplied = false;
  try {
    const rag = await retrieveStyleExemplars(sceneText, KIDS_STYLE);
    exemplars = rag.exemplars;
    rerankApplied = rag.rerankApplied;
  } catch (e: any) {
    console.error('kids-poem rag error', e?.message || e);
  }
  steps.push({
    label: rerankApplied ? 'RAG · 童趣范例检索' : 'RAG · 范例检索',
    detail: exemplars.length ? `参考《${exemplars.map((e) => e.title).join('》《')}》` : '未命中范例，使用模型内知识',
  });

  /* ---- 阶段 3：按不同童趣角度各写一版，各最多 2 轮（不合格带原因重写一次） ---- */
  const exemplarSents = exemplars.flatMap((e) => e.sents);
  const drafts: VariantDraft[] = [];
  const angles = KIDS_ANGLES.slice(0, count);
  for (const angle of angles) {
    const prompt = buildKidsPrompt(sceneText, angle, KIDS_STYLE, exemplars);
    let best: VariantDraft | null = null;
    for (let attempt = 1; attempt <= 2; attempt++) {
      let user = prompt;
      if (attempt === 2 && best) {
        const suffix = kidsRewriteSuffix(best);
        if (!suffix) break;
        user = `${prompt}\n\n${suffix}`;
      }
      let raw = '';
      try {
        const resp = await textClient.chat.completions.create(
          {
            model: MODEL_WRITE,
            messages: [
              { role: 'system', content: KIDS_SYS },
              { role: 'user', content: user },
            ],
            temperature: angle.temperature,
            max_tokens: 160,
          },
          { timeout: 25_000, maxRetries: 0 },
        );
        raw = resp.choices?.[0]?.message?.content || '';
      } catch (e: any) {
        const msg = String(e?.message || e);
        console.error('kids-poem generate error', msg);
        if (!best && (msg.includes('429') || msg.includes('访问量过大'))) {
          await new Promise((r) => setTimeout(r, 1500));
          continue;
        }
        if (!best) break;
      }
      const d = evaluateKidsDraft(raw, angle, exemplarSents);
      if (!best || d.rank < best.rank) best = d;
      if (d.rank <= 1) break;
    }
    if (best?.poem) drafts.push(best);
  }

  const variants = pickKidsVariants(drafts, count);
  if (!variants.length) {
    return Response.json({ error: 'AI 暂时没能写出童趣诗，请稍后点「再出一批」重试' }, { status: 502 });
  }
  steps.push({
    label: `童趣成稿 · ${variants.length} 版`,
    detail: variants.map((v) => v.angle.label).join(' / '),
  });

  const payload = variants.map((v, i) => ({
    id: i + 1,
    key: v.angle.key,
    label: v.angle.label,
    poem: v.poem,
    lines: v.lines,
    meter: v.meter
      ? { pass: v.meter.pass, rhymeOk: v.meter.rhymeOk, pingzeOk: v.meter.pingzeOk }
      : null,
  }));

  // 落库一次，保留识图结果与全部候选，便于回溯；失败不影响本次返回
  let saved = false;
  try {
    await prisma.aiCreation.create({
      data: {
        userId: session.user.id,
        kind: 'kids-poem',
        prompt: `${mediaKind === 'video' ? '[视频] ' : ''}${sceneText.slice(0, 180)}`,
        result: {
          analysis: { ...analysis },
          mediaKind,
          count,
          variants: payload,
        },
      },
    });
    saved = true;
  } catch (e: any) {
    console.error('save kids-poem creation error', e?.message || e);
  }

  return Response.json({
    analysis,
    mediaKind,
    scene: sceneText,
    style: { key: 'kids', name: KIDS_STYLE.name, form: KIDS_STYLE.form, genre: KIDS_STYLE.genre },
    variants: payload,
    steps,
    latencyMs: Date.now() - t0,
    saved,
  });
}
