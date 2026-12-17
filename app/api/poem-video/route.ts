import { auth } from '@/auth';
import { prisma } from '@/lib/prisma';
import { checkAiRateLimit } from '@/lib/rateLimit';
import { screenInput } from '@/lib/content-filter';
import { createChat } from '@/lib/aiFallback';
import { createHash } from 'crypto';
import { access, mkdir, writeFile } from 'fs/promises';
import path from 'path';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 240;

const VIDEO_MODEL = 'cogvideox-flash';
/** 竖屏 3:4（960×1280），与前端 720×1280 画布cover裁切后仍保留主体 */
const VIDEO_SIZE = '960x1280';
const POLL_INTERVAL_MS = 4000;
const POLL_MAX = 55;

function apiBase(): string {
  return (process.env.ZHIPUAI_BASE_URL || 'https://open.bigmodel.cn/api/paas/v4').replace(/\/$/, '');
}

/** 把一句诗改写成「可拍的镜头描述」：只写画面与镜头运动，避免模型在画面里加字 */
async function shotPrompt(line: string, title: string, author: string): Promise<string> {
  const fallback = `中国传统水墨动画，${line.replace(/[，。！？；、]/g, '')}，镜头缓慢推近，画面简洁留白，无文字无印章`;
  try {
    const resp: any = await createChat({
      messages: [
        {
          role: 'system',
          content:
            '你是国风短片分镜师。把一句古诗改写成一句可拍的镜头描述，只写：主体、动作、环境、光线、镜头运动（推近/横移/上升）。中文不超过 70 字；不要解释、不要引号、不要出现“诗句”“分镜”等词；画面中不得出现任何文字、印章、字幕。',
        },
        { role: 'user', content: `诗题：${title}；作者：${author}；本句：${line}` },
      ],
      temperature: 0.6,
      max_tokens: 160,
      thinking: { type: 'disabled' },
    });
    const raw = (resp.choices?.[0]?.message?.content || '').replace(/[「」『』《》"]/g, '').replace(/\s+/g, ' ').trim();
    return raw ? raw.slice(0, 120) : fallback;
  } catch (e: any) {
    console.error('shotPrompt error', e?.message || e);
    return fallback;
  }
}

/** 提交视频生成任务，返回任务 id */
async function createTask(prompt: string): Promise<string> {
  const r = await fetch(`${apiBase()}/videos/generations`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${process.env.ZHIPUAI_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: VIDEO_MODEL,
      // 统一水墨国风，避免每句风格跳变
      prompt: `中国传统水墨动画风格，宣纸质感，淡墨渲染，大面积留白，画面中不要出现任何文字、印章、字幕。画面内容：${prompt}`,
      size: VIDEO_SIZE,
      fps: 30,
      with_audio: false,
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

/** 轮询异步任务直到出片（约 40–70 秒） */
async function waitTask(id: string): Promise<{ url: string; cover: string }> {
  for (let i = 0; i < POLL_MAX; i++) {
    await new Promise((res) => setTimeout(res, POLL_INTERVAL_MS));
    const r = await fetch(`${apiBase()}/async-result/${id}`, {
      headers: { Authorization: `Bearer ${process.env.ZHIPUAI_API_KEY}` },
    });
    if (!r.ok) continue;
    const d = await r.json().catch(() => ({}));
    const status = d?.task_status || d?.status;
    if (status === 'SUCCESS') {
      const first = Array.isArray(d.video_result) ? d.video_result[0] : null;
      if (!first?.url) throw new Error('视频任务成功但未返回地址');
      return { url: String(first.url), cover: String(first.cover_image_url || '') };
    }
    if (status === 'FAIL') throw new Error(`视频生成失败：${d?.error?.message || '请稍后重试'}`);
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
  try {
    const r = await fetch(remote, { signal: AbortSignal.timeout(60_000) });
    if (!r.ok) return null;
    const buf = Buffer.from(await r.arrayBuffer());
    if (!buf.byteLength || buf.byteLength > 40 * 1024 * 1024) return null;
    const dir = path.join(process.cwd(), 'public', 'creations', 'clips');
    await mkdir(dir, { recursive: true });
    const name = `${key}.mp4`;
    await writeFile(path.join(dir, name), buf);
    // 走同源媒体接口：public 在 next start 下只认构建期文件，运行后新写入的直链会 404
    return `/api/media/creations/clips/${name}`;
  } catch (e: any) {
    console.error('persist video error', e?.message || e);
    return null;
  }
}

/**
 * 单句诗 → AI 分镜短视频（CogVideoX-Flash）。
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
  };
  const line = typeof body.line === 'string' ? body.line.trim().slice(0, 60) : '';
  if (!line) return Response.json({ error: '缺少诗句' }, { status: 400 });

  const screen = screenInput(line);
  if (!screen.ok) return Response.json({ error: screen.reason }, { status: 400 });

  const title = typeof body.title === 'string' ? body.title.trim().slice(0, 30) : '古诗';
  const author = typeof body.author === 'string' ? body.author.trim().slice(0, 20) : '佚名';
  const shotInput = typeof body.shot === 'string' ? body.shot.trim().slice(0, 200) : '';
  const anchor = typeof body.anchor === 'string' ? body.anchor.trim().slice(0, 120) : '';

  const t0 = Date.now();
  try {
    const shot = shotInput || (await shotPrompt(line, title, author));
    const fullPrompt = anchor ? `${anchor}。${shot}` : shot;
    const key = clipKeyOf(`${line}|${title}|${author}`);

    const cachedUrl = await findCachedClip(key);
    if (cachedUrl) {
      return Response.json({
        url: cachedUrl,
        cover: '',
        shot,
        persisted: true,
        cached: true,
        latencyMs: Date.now() - t0,
        model: VIDEO_MODEL,
      });
    }

    const taskId = await createTask(fullPrompt);
    const { url, cover } = await waitTask(taskId);
    const local = await persistVideo(url, key);
    const finalUrl = local || url;

    try {
      await prisma.aiCreation.create({
        data: {
          userId: session.user.id,
          kind: 'poem-video',
          prompt: `${line}｜${shot}`.slice(0, 400),
          imageUrl: cover ? cover.slice(0, 4000) : null,
          result: { model: VIDEO_MODEL, line, shot, clip: finalUrl, persisted: Boolean(local) },
        },
      });
    } catch (e: any) {
      console.error('save poem-video creation error', e?.message || e);
    }

    return Response.json({
      url: finalUrl,
      cover,
      shot,
      persisted: Boolean(local),
      latencyMs: Date.now() - t0,
      model: VIDEO_MODEL,
    });
  } catch (e: any) {
    console.error('poem-video error', e?.message || e);
    return Response.json({ error: e?.message || '视频生成失败，请稍后重试' }, { status: 502 });
  }
}
