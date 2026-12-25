import { auth } from '@/auth';
import { prisma } from '@/lib/prisma';
import { checkAiRateLimit } from '@/lib/rateLimit';
import { screenInput } from '@/lib/content-filter';
import { createGlmChat } from '@/lib/aiFallback';
import { getVideoStyle, VIDEO_STYLES, type VideoStyleKey } from '@/lib/poemVideo';
import {
  resolveVideoEndpoint,
  videoHeaders,
  videoSubmitUrl,
  videoResultUrl,
  parseVideoResult,
  type VideoEndpoint,
} from '@/lib/videoProvider';
import { createHash } from 'crypto';
import { access, mkdir, writeFile } from 'fs/promises';
import path from 'path';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 240;

/** 竖屏 9:16（1080×1920），与前端 720×1280 画布同比例，等比缩小无裁切、细节更清晰 */
const VIDEO_SIZE = '1080x1920';
/** 分镜提示词版本：文案/约束有实质调整时递增，让旧缓存画面失效，避免新脚本配旧镜头 */
const CLIP_PROMPT_VERSION = 'v4';
const POLL_INTERVAL_MS = 4000;
const POLL_MAX = 150;

/** 把一句诗改写成「可拍的镜头描述」：只写画面与镜头运动，避免模型在画面里加字 */
async function shotPrompt(line: string, title: string, author: string): Promise<string> {
  const fallback = `${line.replace(/[，。！？；、]/g, '')}，环境细节持续运动，镜头缓慢推近，无文字无印章`;
  try {
    const resp: any = await createGlmChat(
      {
        messages: [
          {
            role: 'system',
            content:
              '你是国风短片分镜师。把一句古诗词或古文改写成一句可直接拍摄的镜头描述，只写：景别、主体、动作、环境动态、光线、镜头运动（推近/横移/上升）。构图简洁、主体突出、背景留白。中文不超过 70 字；不要解释、不要引号、不要出现“诗句”“分镜”等词；画面中不得出现任何文字、印章、字幕。',
          },
          { role: 'user', content: `篇名：${title}；作者：${author}；本句：${line}` },
        ],
        temperature: 0.6,
        max_tokens: 1000,
      },
      undefined,
      { timeout: 25_000, maxRetries: 0 },
    );
    const raw = (resp.choices?.[0]?.message?.content || '').replace(/[「」『』《》"]/g, '').replace(/\s+/g, ' ').trim();
    return raw ? raw.slice(0, 120) : fallback;
  } catch (e: any) {
    console.error('shotPrompt error', e?.message || e);
    return fallback;
  }
}

/** 提交视频生成任务，返回任务 id（云端与本地同构契约） */
async function createTask(ep: VideoEndpoint, prompt: string, styleKey: VideoStyleKey, imageUrl: string): Promise<string> {
  const style = VIDEO_STYLES[styleKey];
  const r = await fetch(videoSubmitUrl(ep), {
    method: 'POST',
    headers: videoHeaders(ep),
    body: JSON.stringify({
      model: ep.model,
      // 免费档对长提示的末尾不敏感：把「拍什么」放最前，风格与约束后置，
      // 避免出现「风格对了但内容跑了」的水墨空镜
      prompt: `${prompt}。画面风格：${style.prompt}；全片保持同一视觉风格，延续镜头不换昼夜、不换场景与人物服饰；画面内不要出现任何文字、印章、字幕。`,
      // 图生视频参数：后续镜头以首镜首帧锁定人物与场景
      image_url: imageUrl || undefined,
      size: VIDEO_SIZE,
      fps: 30,
      with_audio: false,
      // 默认 speed 模式平衡生成速度与画质（quality 模式生成更慢，仅按需开启）
    }),
  });
  if (!r.ok) {
    const detail = await r.text().catch(() => '');
    throw new Error(`视频服务异常 HTTP ${r.status}${detail ? `：${detail.slice(0, 120)}` : ''}`);
  }
  const d = await r.json().catch(() => ({}));
  if (!d?.id) throw new Error('视频服务未返回任务 id');
  return String(d.id);
}

/** 轮询异步任务直到出片（云端约 40–70 秒；本地 8GB 显存 CPU offload 更慢，超时更长） */
async function waitTask(ep: VideoEndpoint, id: string): Promise<{ url: string; cover: string }> {
  const maxPoll = ep.kind === 'local' ? POLL_MAX * 3 : POLL_MAX;
  for (let i = 0; i < maxPoll; i++) {
    await new Promise((res) => setTimeout(res, POLL_INTERVAL_MS));
    const r = await fetch(videoResultUrl(ep, id), { headers: videoHeaders(ep) });
    if (!r.ok) continue;
    const d = await r.json().catch(() => ({}));
    const parsed = parseVideoResult(d);
    if (parsed.status === 'SUCCESS') return { url: parsed.url!, cover: parsed.cover || '' };
    if (parsed.status === 'FAIL') throw new Error(`视频生成失败：${parsed.error || '请稍后重试'}`);
  }
  throw new Error('视频生成超时，请稍后重试');
}

/** 分镜片段按「诗句 + 诗题 + 作者」指纹缓存：同一句诗再次生成直接复用，不重复计费与等待 */
function clipKeyOf(seed: string): string {
  return createHash('sha1').update(`${VIDEO_SIZE}|${seed}`).digest('hex').slice(0, 24);
}

async function findCachedClip(key: string): Promise<string | null> {
  try {
    await access(path.join(process.cwd(), 'public', 'creations', 'clips', `${key}.mp4`));
    return `/api/media/creations/clips/${key}.mp4`;
  } catch {
    return null;
  }
}

/**
 * 落盘：智谱返回的是带签名的临时地址，直接给前端会因跨域污染 Canvas 导致录屏失败，
 * 所以下载到 public/creations 由本站同源提供。失败时退回远程地址（前端会再尝试跨域加载）。
 */
async function persistVideo(remote: string, key: string): Promise<string | null> {
  const dir = path.join(process.cwd(), 'public', 'creations', 'clips');
  const name = `${key}.mp4`;
  // 智谱返回的是临时签名地址，网络抖动时易中断：最多重试两次再判定失败
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const r = await fetch(remote, { signal: AbortSignal.timeout(90_000) });
      if (!r.ok) continue;
      const buf = Buffer.from(await r.arrayBuffer());
      if (!buf.byteLength || buf.byteLength > 40 * 1024 * 1024) continue;
      await mkdir(dir, { recursive: true });
      await writeFile(path.join(dir, name), buf);
      // 走同源媒体接口：public 在 next start 下只认构建期文件，运行后新写入的直链会 404
      return `/api/media/creations/clips/${name}`;
    } catch (e: any) {
      console.error(`persist video error (attempt ${attempt})`, e?.message || e);
    }
  }
  return null;
}

/**
 * 单句诗 → AI 分镜短视频（CogVideoX-3）。
 * 前端按句逐一调用，拿到片段后再用 Canvas 合成字幕与配音；
 * 这样单次请求只等一个任务，避免一条路由里串行等 4 个任务超时。
 */
export async function POST(req: Request) {
  const session = await auth();
  if (!session?.user?.id) return Response.json({ error: '未登录' }, { status: 401 });
  // 单句约 1 分钟，限 8 次/10 分钟（足够生成两首 4 句短片）
  const limited = await checkAiRateLimit(session.user.id, 'poem-video', 8, 10 * 60_000);
  if (limited) return limited;

  const body = (await req.json().catch(() => ({}))) as {
    line?: string;
    title?: string;
    author?: string;
    /** 分镜脚本里的镜头描述：传入则跳过二次改写，保证同一人物与环境 */
    shot?: string;
    /** 全片统一锚点：固定人物 + 地点 + 天气 + 色调 */
    anchor?: string;
    style?: string;
    /** 首镜首帧：JPEG/PNG Data URL 或公网 HTTPS 图片 */
    imageUrl?: string;
  };
  const line = typeof body.line === 'string' ? body.line.trim().slice(0, 60) : '';
  if (!line) return Response.json({ error: '缺少诗句' }, { status: 400 });

  const screen = screenInput(line);
  if (!screen.ok) return Response.json({ error: screen.reason }, { status: 400 });

  const title = typeof body.title === 'string' ? body.title.trim().slice(0, 30) : '古诗';
  const author = typeof body.author === 'string' ? body.author.trim().slice(0, 20) : '佚名';
  const shotInput = typeof body.shot === 'string' ? body.shot.trim().slice(0, 200) : '';
  const anchor = typeof body.anchor === 'string' ? body.anchor.trim().slice(0, 180) : '';
  const styleKey = getVideoStyle(body.style);
  const imageUrl = typeof body.imageUrl === 'string' ? body.imageUrl.trim() : '';
  if (imageUrl.length > 7 * 1024 * 1024) {
    return Response.json({ error: '参考图不能超过 5MB' }, { status: 400 });
  }
  const isDataImage = /^data:image\/(?:png|jpeg|jpg);base64,[a-zA-Z0-9+/=]+$/.test(imageUrl);
  const isRemoteImage = /^https:\/\//i.test(imageUrl) && imageUrl.length <= 4000;
  if (imageUrl && !isDataImage && !isRemoteImage) {
    return Response.json({ error: '参考图仅支持 JPEG/PNG Data URL 或公网 HTTPS 图片' }, { status: 400 });
  }

  const t0 = Date.now();
  const ep = resolveVideoEndpoint();
  try {
    const shot = shotInput || (await shotPrompt(line, title, author));
    // 把原句与镜头描述放在提示词最前面：免费档对靠后的内容遵循度明显更差，
    // 统一设定（anchor）作为补充条件后置，保证画面主体先对上文字
    const fullPrompt = [shot, line && `本句诗句：${line}`, anchor && `统一设定：${anchor}`]
      .filter(Boolean)
      .join('；');
    // 模型、风格、后端与是否使用参考帧都参与缓存，避免切换模型后复用旧产物；
    // PROMPT_VERSION 在提示词结构有实质调整时递增，主动淘汰旧画面，防止新脚本配旧镜头
    const key = clipKeyOf(
      `${CLIP_PROMPT_VERSION}|${ep.kind}|${ep.model}|${styleKey}|${line}|${title}|${author}${imageUrl ? '|ref' : ''}`,
    );

    const cachedUrl = await findCachedClip(key);
    if (cachedUrl) {
      return Response.json({
        url: cachedUrl,
        cover: '',
        shot,
        style: styleKey,
        referenceUsed: Boolean(imageUrl),
        persisted: true,
        cached: true,
        latencyMs: Date.now() - t0,
        model: ep.model,
      });
    }

    const taskId = await createTask(ep, fullPrompt, styleKey, imageUrl);
    const { url, cover } = await waitTask(ep, taskId);
    const local = await persistVideo(url, key);
    // 片段必须落到本地同源目录：跨域临时地址既会污染 Canvas 导致录屏失败，
    // 也会因 CDN 限速/鉴权过期让前端一直等到加载超时，所以这里直接报错让用户重试
    if (!local) {
      return Response.json({ error: '分镜片段下载失败，请重试' }, { status: 502 });
    }
    const finalUrl = local;

    try {
      await prisma.aiCreation.create({
        data: {
          userId: session.user.id,
          kind: 'poem-video',
          prompt: `${line}｜${shot}`.slice(0, 400),
          imageUrl: cover ? cover.slice(0, 4000) : null,
          result: { model: ep.model, provider: ep.kind, style: styleKey, referenceUsed: Boolean(imageUrl), line, shot, clip: finalUrl, persisted: Boolean(local) },
        },
      });
    } catch (e: any) {
      console.error('save poem-video creation error', e?.message || e);
    }

    return Response.json({
      url: finalUrl,
      cover,
      shot,
      style: styleKey,
      referenceUsed: Boolean(imageUrl),
      persisted: Boolean(local),
      latencyMs: Date.now() - t0,
      model: ep.model,
      provider: ep.kind,
    });
  } catch (e: any) {
    console.error('poem-video error', e?.message || e);
    return Response.json({ error: e?.message || '视频生成失败，请稍后重试' }, { status: 502 });
  }
}
