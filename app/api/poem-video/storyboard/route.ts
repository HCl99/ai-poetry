import { auth } from '@/auth';
import { createChat } from '@/lib/aiFallback';
import { checkAiRateLimit } from '@/lib/rateLimit';
import { screenInput } from '@/lib/content-filter';
import { getVideoStyle, VIDEO_STYLES } from '@/lib/poemVideo';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export interface StoryboardShot {
  line: string;
  shot: string;
}

export interface Storyboard {
  theme: string;
  setting: string;
  time: string;
  season: string;
  weather: string;
  characters: string;
  palette: string;
  shots: StoryboardShot[];
}

const SYSTEM = `你是古装国风短片导演。先读懂整首诗词或古文的大意、时代与所处环境，再把每一句拍成一个有动作、有环境变化的镜头。
只输出一个严格 JSON 对象，不要 Markdown、不要解释：
{"theme":"全篇主旨，12字内","setting":"时代·地点·场景，如 唐·秋夜·江边客船","characters":"固定人物：身份、年龄、发型、服饰颜色，30字内；若文中无人则写“无人物，仅景物”","time":"时辰","season":"季节","weather":"天气","palette":"色调，如 冷灰月色","shots":[{"line":"原句","shot":"镜头描述"}]}
镜头要求：
- shots 数量必须与输入句子数量一致，顺序一一对应；
- 每个 shot 60 字内，写清：人物动作 + 环境动态（风、雨、云、水波、烛火、落叶、飞鸟等持续运动）+ 镜头运动（推近/横移/上升/环绕）；
- 每个镜头都要体现同一人物与环境，保证前后连贯，不允许换人、换季节、换地点；
- 遵循用户指定的视觉风格与当前幕的环境动态，不要把长文拆成互相无关的配图；
- 画面中不得出现文字、印章、字幕；禁止现代物品。`;

function pickStr(v: unknown, max: number): string {
  return typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '';
}

function parse(raw: string): Storyboard | null {
  let s = (raw || '').trim();
  s = s.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  let obj: any;
  try {
    obj = JSON.parse(s.slice(a, b + 1));
  } catch {
    return null;
  }
  if (!obj || typeof obj !== 'object' || !Array.isArray(obj.shots)) return null;
  const shots: StoryboardShot[] = obj.shots
    .filter((x: any) => x && typeof x === 'object')
    .map((x: any) => ({ line: pickStr(x.line, 60), shot: pickStr(x.shot, 160) }))
    .filter((x: StoryboardShot) => x.shot)
    .slice(0, 6);
  if (!shots.length) return null;
  return {
    theme: pickStr(obj.theme, 30),
    setting: pickStr(obj.setting, 40),
    time: pickStr(obj.time, 12),
    season: pickStr(obj.season, 10),
    weather: pickStr(obj.weather, 16),
    characters: pickStr(obj.characters, 40),
    palette: pickStr(obj.palette, 20),
    shots,
  };
}

/**
 * 全诗理解 → 分镜脚本（一次调用，保证所有镜头同一人物、同一环境）。
 * 前端先拿脚本，再逐句合成视频，避免每句各自臆造布景导致画面跳戏。
 */
export async function POST(req: Request) {
  const session = await auth();
  if (!session?.user?.id) return Response.json({ error: '未登录' }, { status: 401 });
  const limited = await checkAiRateLimit(session.user.id, 'storyboard', 10);
  if (limited) return limited;

  const body = (await req.json().catch(() => ({}))) as {
    title?: string;
    author?: string;
    dynasty?: string;
    lines?: string[];
    style?: string;
    sceneTitle?: string;
    ambience?: string;
    anchor?: string;
  };
  const lines = Array.isArray(body.lines)
    ? body.lines.filter((l): l is string => typeof l === 'string').map((l) => l.trim()).filter(Boolean).slice(0, 4)
    : [];
  if (!lines.length) return Response.json({ error: '缺少诗句' }, { status: 400 });

  const title = pickStr(body.title, 30) || '古诗';
  const author = pickStr(body.author, 20) || '佚名';
  const dynasty = pickStr(body.dynasty, 10);
  const sceneTitle = pickStr(body.sceneTitle, 30);
  const ambience = pickStr(body.ambience, 100);
  const fixedAnchor = pickStr(body.anchor, 120);
  const styleKey = getVideoStyle(body.style);
  const style = VIDEO_STYLES[styleKey];

  const screen = screenInput([lines.join(''), sceneTitle, ambience, fixedAnchor].filter(Boolean).join(''));
  if (!screen.ok) return Response.json({ error: screen.reason }, { status: 400 });

  const context = [
    `视觉风格：${style.label}。${style.prompt}`,
    fixedAnchor && `全片固定设定：${fixedAnchor}`,
    sceneTitle && `当前幕：${sceneTitle}`,
    ambience && `本幕必须可见的环境动态：${ambience}`,
  ]
    .filter(Boolean)
    .join('\n');

  try {
    const resp: any = await createChat({
      messages: [
        { role: 'system', content: SYSTEM },
        {
          role: 'user',
          content: `${context}\n篇名：${title}\n作者：${dynasty ? `${dynasty}·` : ''}${author}\n句子（按顺序）：\n${lines.map((l, i) => `${i + 1}. ${l}`).join('\n')}`,
        },
      ],
      temperature: 0.7,
      max_tokens: 700,
      thinking: { type: 'disabled' },
    });
    const sb = parse(resp.choices?.[0]?.message?.content || '');
    if (!sb) return Response.json({ error: '分镜解析失败，请重试' }, { status: 502 });

    // 模型偶尔少写/多写镜头：按输入句子回填对齐，缺的用原文与本幕动态兜底
    const shots = lines.map((line, i) => ({
      line,
      shot: sb.shots[i]?.shot || `${line.replace(/[，。！？；、]/g, '')}，${ambience || '环境细节持续运动'}，镜头缓慢推近`,
    }));
    return Response.json({ ...sb, shots, style: styleKey, sceneTitle });
  } catch (e: any) {
    console.error('storyboard error', e?.message || e);
    return Response.json({ error: '分镜生成失败，请稍后重试' }, { status: 502 });
  }
}
