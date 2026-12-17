/**
 * 诗词动画的时间轴计算（纯函数，便于单测）。
 * 前端 Canvas 只负责按时间绘制：给定 t（毫秒）就能算出每句该不该出现、以什么透明度出现。
 */
export interface VideoLine {
  text: string;
  /** 该句开始淡入的时间（毫秒） */
  start: number;
  /** 该句完全落定的时间（毫秒） */
  end: number;
}

export interface VideoTimeline {
  /** 片头（题名 + 作者）停留时长 */
  introMs: number;
  /** 片尾留白 */
  tailMs: number;
  lines: VideoLine[];
  totalMs: number;
}

export interface TimelineOptions {
  introMs?: number;
  tailMs?: number;
  /** 每句最短停留（毫秒），避免二字句一闪而过 */
  minLineMs?: number;
  /** 每个汉字增加的停留（毫秒） */
  msPerChar?: number;
}

const SENTENCE_RE = /[^，。！？；、]*[，。！？；、]|[^，。！？；、]+$/g;
const HAN_RE = /[\u4e00-\u9fff]/g;

/** 把诗词原文拆成逐句（保留句末标点），空行与纯标点行丢弃 */
export function splitPoemLines(raw: string, max = 8): string[] {
  const out: string[] = [];
  for (const line of (raw || '').split(/\n+/)) {
    const t = line.trim();
    if (!t) continue;
    const parts = t.match(SENTENCE_RE) || [t];
    for (const p of parts) {
      const q = p.trim();
      if (!q) continue;
      if (!(q.match(HAN_RE) || []).length) continue;
      out.push(q);
      if (out.length >= max) return out;
    }
  }
  return out;
}

/** 估算每句停留：汉字越多停留越久，但有下限，保证短句也看得清 */
export function lineDuration(text: string, minLineMs = 1000, msPerChar = 130): number {
  const han = (text.match(HAN_RE) || []).length;
  return Math.max(minLineMs, Math.round(han * msPerChar));
}

export function buildTimeline(lines: string[], opts: TimelineOptions = {}): VideoTimeline {
  const introMs = opts.introMs ?? 2600;
  const tailMs = opts.tailMs ?? 1400;
  const minLineMs = opts.minLineMs ?? 1000;
  const msPerChar = opts.msPerChar ?? 130;
  let t = introMs;
  const segs: VideoLine[] = lines
    .filter((l) => l.trim())
    .map((text) => {
      const dur = lineDuration(text, minLineMs, msPerChar);
      const seg = { text, start: t, end: t + dur };
      t += dur;
      return seg;
    });
  return { introMs, tailMs, lines: segs, totalMs: t + tailMs };
}

/**
 * 让时间轴与配音对齐：配音比画面长时，按比例拉长每句停留，
 * 避免「诗念完了画面还在原地」或「画面结束了声音还在响」。
 * 配音更短则保持原时间轴（画面略慢于声音可接受，反之会显得仓促）。
 */
export function fitTimelineToAudio(tl: VideoTimeline, audioMs: number): VideoTimeline {
  const need = (audioMs || 0) + 800;
  if (!tl.lines.length || need <= tl.totalMs) return tl;
  const speechTotal = tl.lines.reduce((a, l) => a + (l.end - l.start), 0);
  if (speechTotal <= 0) return tl;
  const scale = (need - tl.introMs - tl.tailMs) / speechTotal;
  let t = tl.introMs;
  const lines = tl.lines.map((l) => {
    const dur = Math.round((l.end - l.start) * scale);
    const seg = { text: l.text, start: t, end: t + dur };
    t += dur;
    return seg;
  });
  return { ...tl, lines, totalMs: t + tl.tailMs };
}

/** 某一句在时刻 t 的透明度：淡入 420ms，未到 0，当前句 1，已过句 0.55 */
export function lineOpacity(seg: VideoLine, t: number): number {
  if (t < seg.start) return 0;
  const fade = 420;
  if (t < seg.start + fade) return (t - seg.start) / fade;
  return t <= seg.end ? 1 : 0.55;
}
