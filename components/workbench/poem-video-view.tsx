'use client';

import { useEffect, useRef, useState } from 'react';
import { AlertCircle, Clapperboard, Download, Film, Image as ImageIcon, Loader2, RotateCcw } from 'lucide-react';
import { useToast, Toast } from '@/components/toast';
import fixWebmDuration from 'fix-webm-duration';
import { PoemPicker, type PoemItem } from './poem-picker';
import {
  buildTimeline,
  getVideoStyle,
  lineOpacity,
  splitPoemLines,
  TAOHUAYUAN_JOURNEY,
  VIDEO_STYLES,
  type VideoStyleKey,
  type VideoTimeline,
} from '@/lib/poemVideo';
import { VOICE_PRESETS } from '@/lib/voice-presets';

/** 竖屏 9:16，适配手机端直接分享 */
const W = 720;
const H = 1280;
const FONT_BRUSH = '"Ma Shan Zheng", "KaiTi", "STKaiti", serif';
const FONT_UI = 'system-ui, "Microsoft YaHei", "PingFang SC", sans-serif';
/** 画面最多容纳 8 列诗句，超出部分提示用户换短篇 */
const MAX_LINES = 8;
/** 每个镜头最短停留（秒）：五言句念完只要 1.2 秒，不补静音的话镜头会一闪而过 */
const MIN_SHOT_S = 2.6;

interface Meta {
  title: string;
  author: string;
}

/** 一条 AI 分镜片段：video 元素只用于逐帧画进 Canvas，不直接展示 */
interface Clip {
  el: HTMLVideoElement;
  dur: number;
}

/**
 * 把 AI 片段画进画布：先裁掉模型右下角水印，再用富余像素做推近/平移运镜。
 * 裁切从左上原点取 92%，宽高同比例缩减，9:16 不变，只是把角标移出画面。
 */
function drawClipFrame(ctx: CanvasRenderingContext2D, clip: Clip, idx: number, p: number, alpha: number) {
  const rawW = clip.el.videoWidth || 960;
  const rawH = clip.el.videoHeight || 1280;
  const crop = 0.92;
  const vw = rawW * crop;
  const vh = rawH * crop;
  const coverScale = Math.max(W / vw, H / vh);
  const headroom = Math.max(1, 1 / coverScale); // 富余倍率（1080→720 约 1.5 倍）
  const maxZoom = headroom > 1.06 ? Math.min(headroom * 0.8, 1.08) : 1.02;
  // 相邻片段交替推近/拉远，避免切换瞬间缩放从最大值跳回最小值
  const forward = idx % 2 === 0;
  const zoom = forward ? 1.0 + (maxZoom - 1.0) * p : maxZoom - (maxZoom - 1.0) * p;
  const scale = coverScale * zoom;
  const dw = vw * scale;
  const dh = vh * scale;
  const panSign = forward ? 0.5 : -0.5;
  const panX = (dw - W) * (p - 0.5) * panSign;
  const panY = (dh - H) * (p - 0.5) * panSign;
  const dx = (W - dw) / 2 - panX;
  const dy = (H - dh) / 2 - panY;
  ctx.globalAlpha = alpha;
  ctx.drawImage(clip.el, 0, 0, vw, vh, dx, dy, dw, dh);
  ctx.globalAlpha = 1;
}

/**
 * 用逐句配音的真实区间重排时间轴：第 i 句字幕的起止 = 第 i 句人声的起止，
 * 这样无论每句念多长时间，字幕都跟着人声走，不会出现「话已念完字还在停」。
 */
function syncTimeline(tl: VideoTimeline, spans: { start: number; end: number }[]): VideoTimeline {
  if (!spans.length || spans.length !== tl.lines.length) return tl;
  const lines = tl.lines.map((l, i) => ({
    text: l.text,
    start: Math.round(tl.introMs + spans[i].start * 1000),
    end: Math.round(tl.introMs + spans[i].end * 1000),
  }));
  return { ...tl, lines, totalMs: lines[lines.length - 1].end + tl.tailMs };
}

/** 全诗理解 + 分镜脚本：所有镜头共用同一人物与环境，避免逐句各拍各的 */
interface Storyboard {
  theme: string;
  setting: string;
  time: string;
  season: string;
  weather: string;
  characters: string;
  palette: string;
  shots: { line: string; shot: string }[];
}

const VOICE_KEYS = Object.keys(VOICE_PRESETS) as (keyof typeof VOICE_PRESETS)[];
const STYLE_KEYS = Object.keys(VIDEO_STYLES) as VideoStyleKey[];

export function PoemVideoView() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const bgRef = useRef<HTMLImageElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const previewRef = useRef<() => void>(() => {});
  const videoUrlRef = useRef('');
  /** 录制期间禁止预览重绘，避免中途换诗把画面画花 */
  const busyRef = useRef(false);
  /** AI 分镜片段与已生成片段对应的诗句指纹，避免重复花钱重生成 */
  const clipsRef = useRef<Clip[]>([]);
  const clipsKeyRef = useRef('');
  const activeClipRef = useRef(-1);
  /** 实际录制出的容器格式：优先 MP4（浏览器支持时），否则 WebM */
  const exportExtRef = useRef<'webm' | 'mp4'>('webm');

  const [mode, setMode] = useState<'poem' | 'journey' | 'custom'>('poem');
  const [source, setSource] = useState<'ai' | 'canvas'>('ai');
  const [selected, setSelected] = useState<PoemItem | null>(null);
  const [custom, setCustom] = useState('');
  const [styleKey, setStyleKey] = useState<VideoStyleKey>('ink');
  const [sceneIndex, setSceneIndex] = useState(0);
  const [journeyShotLimit, setJourneyShotLimit] = useState<2 | 4>(2);
  const [readyScenes, setReadyScenes] = useState<Record<string, number>>({});
  const [voiceKey, setVoiceKey] = useState<keyof typeof VOICE_PRESETS>('narrator');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [aiStage, setAiStage] = useState('');
  const [error, setError] = useState('');
  const [videoUrl, setVideoUrl] = useState('');
  const [durationMs, setDurationMs] = useState(0);
  const [notice, setNotice] = useState('');
  const [hasClips, setHasClips] = useState(false);
  const [storyboard, setStoryboard] = useState<Storyboard | null>(null);
  const [showSubtitle, setShowSubtitle] = useState(true);
  const [useReference, setUseReference] = useState(false);
  const { msg, show } = useToast();

  const currentScene = TAOHUAYUAN_JOURNEY.scenes[sceneIndex] || TAOHUAYUAN_JOURNEY.scenes[0];
  const rawText = mode === 'poem' ? (selected?.lines || []).join('\n') : mode === 'journey' ? currentScene.lines.join('\n') : custom;
  // 长卷已按镜头人工分段，不再按逗号切碎；普通诗词仍自动拆句
  const lines = mode === 'journey' ? currentScene.lines : splitPoemLines(rawText, MAX_LINES);
  /** 长卷默认只试看前 2 镜，主动切换后才生成整段 4 镜 */
  const aiLines = lines.slice(0, mode === 'journey' ? journeyShotLimit : 4);
  const meta: Meta = {
    title:
      mode === 'poem'
        ? selected?.title || '诗词动画'
        : mode === 'journey'
          ? `${TAOHUAYUAN_JOURNEY.title}·${currentScene.title}`
          : '诗词动画',
    author:
      mode === 'poem' && selected
        ? `${selected.dynasty} · ${selected.author}`
        : mode === 'journey'
          ? `${TAOHUAYUAN_JOURNEY.dynasty} · ${TAOHUAYUAN_JOURNEY.author}`
          : '墨韵诗心 · 自选题句',
  };

  /* ---- 画面绘制：给定时刻 t，按时间轴画出背景、题名与逐字落墨的诗句 ---- */
  function paintFrame(t: number, tl: VideoTimeline, m: Meta) {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;

    ctx.globalAlpha = 1;
    ctx.fillStyle = '#F3EFE6';
    ctx.fillRect(0, 0, W, H);

    const ratio = tl.totalMs > 0 ? Math.min(1, t / tl.totalMs) : 0;
    const bg = bgRef.current;
    if (bg) {
      // 缓慢推近：让静态水墨底图有轻微呼吸感
      const scale = Math.max(W / bg.width, H / bg.height) * (1.1 - 0.1 * ratio);
      const dw = bg.width * scale;
      const dh = bg.height * scale;
      ctx.drawImage(bg, (W - dw) / 2, (H - dh) / 2 + ratio * 24, dw, dh);
    }

    // 宣纸蒙层：保证文字对比度，同时保留底下山水
    const g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, 'rgba(246,242,233,0.74)');
    g.addColorStop(0.45, 'rgba(246,242,233,0.56)');
    g.addColorStop(1, 'rgba(240,235,224,0.8)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);

    ctx.strokeStyle = 'rgba(120,108,90,0.26)';
    ctx.lineWidth = 2;
    ctx.strokeRect(26, 26, W - 52, H - 52);

    // 题名与作者：片头淡入
    ctx.textAlign = 'center';
    ctx.globalAlpha = Math.min(1, t / 700);
    ctx.fillStyle = '#26241F';
    ctx.font = `600 46px ${FONT_BRUSH}`;
    ctx.fillText(metaText(m.title), W / 2, 132);
    if (m.author) {
      ctx.font = `24px ${FONT_UI}`;
      ctx.fillStyle = 'rgba(94,86,73,0.88)';
      ctx.fillText(m.author, W / 2, 180);
    }
    ctx.globalAlpha = 1;
    ctx.strokeStyle = 'rgba(120,108,90,0.22)';
    ctx.beginPath();
    ctx.moveTo(W / 2 - 60, 204);
    ctx.lineTo(W / 2 + 60, 204);
    ctx.stroke();

    // 竖排诗句：从右往左逐列，逐字淡入
    const n = Math.max(1, tl.lines.length);
    const colGap = Math.min(84, (W - 190) / n);
    const startX = W - 70 - colGap / 2;
    const topY = 272;
    const baseStep = 56;
    const bottom = H - 170;
    ctx.font = `40px ${FONT_BRUSH}`;
    tl.lines.forEach((seg, i) => {
      const alpha = lineOpacity(seg, t);
      if (alpha <= 0.01) return;
      const x = startX - i * colGap;
      const chars = [...seg.text];
      const step = chars.length > 7 ? Math.max(30, (bottom - topY) / chars.length) : baseStep;
      chars.forEach((ch, j) => {
        const perChar = Math.min(1, Math.max(0, (t - seg.start - j * 18) / 380));
        if (perChar <= 0) return;
        ctx.globalAlpha = alpha * perChar;
        ctx.fillStyle = alpha >= 1 ? '#24221D' : 'rgba(58,54,46,0.94)';
        ctx.fillText(ch, x, topY + j * step);
      });
    });
    ctx.globalAlpha = 1;

    // 片尾落款：印章淡入
    const sealStart = tl.totalMs - 800;
    if (t >= sealStart) {
      const a = Math.min(1, (t - sealStart) / 500);
      ctx.globalAlpha = a;
      ctx.fillStyle = '#9E4B3F';
      const sx = W - 132;
      const sy = H - 190;
      ctx.fillRect(sx, sy, 64, 64);
      ctx.fillStyle = '#F6F2E9';
      ctx.font = `22px ${FONT_BRUSH}`;
      ctx.fillText('墨', sx + 32, sy + 28);
      ctx.fillText('韵', sx + 32, sy + 54);
      ctx.globalAlpha = 1;
    }

    ctx.globalAlpha = 0.55;
    ctx.fillStyle = '#5E5649';
    ctx.font = `18px ${FONT_UI}`;
    ctx.fillText('墨韵诗心 · AI 诗词动画', W / 2, H - 64);
    ctx.globalAlpha = 1;
  }

  /** AI 分镜时间轴：每句一段，片段不足 5 秒时按 5 秒铺满，保证镜头不闪 */
  function aiTimeline(texts: string[], clips: Clip[]): VideoTimeline {
    const introMs = 2600;
    const tailMs = 1400;
    let t = introMs;
    const segs = texts.map((text, i) => {
      const dur = Math.max(5000, Math.round((clips[i]?.dur || 5) * 1000));
      const seg = { text, start: t, end: t + dur };
      t += dur;
      return seg;
    });
    return { introMs, tailMs, lines: segs, totalMs: t + tailMs };
  }

  function clearClips() {
    clipsRef.current.forEach((c) => {
      c.el.pause();
      c.el.removeAttribute('src');
      c.el.load();
    });
    clipsRef.current = [];
    clipsKeyRef.current = '';
    activeClipRef.current = -1;
    setHasClips(false);
  }

  function resetOutput() {
    if (videoUrlRef.current) URL.revokeObjectURL(videoUrlRef.current);
    videoUrlRef.current = '';
    setVideoUrl('');
    setDurationMs(0);
  }

  /** 内容或风格变化后，旧片段不能继续冒充新场景的预览 */
  function resetForContent() {
    clearClips();
    setStoryboard(null);
    resetOutput();
    setError('');
    setNotice('');
  }

  function selectScene(index: number) {
    if (busy || index === sceneIndex) return;
    resetForContent();
    setSceneIndex(index);
  }

  function changeStyle(next: VideoStyleKey) {
    if (next === styleKey) return;
    resetForContent();
    setStyleKey(next);
  }

  function changeShotLimit(next: 2 | 4) {
    if (next === journeyShotLimit) return;
    resetForContent();
    setJourneyShotLimit(next);
  }

  /** 把片段换成可绘制元素：必须同源（服务端已落盘），跨域会污染 Canvas 导致录屏失败 */
  function loadClipOnce(url: string): Promise<Clip> {
    return new Promise((resolve, reject) => {
      const el = document.createElement('video');
      el.muted = true;
      el.loop = true;
      el.playsInline = true;
      el.preload = 'auto';
      if (/^https?:/i.test(url)) el.crossOrigin = 'anonymous';
      const timer = setTimeout(() => reject(new Error('分镜片段加载超时，请重试')), 60_000);
      el.onloadeddata = () => {
        clearTimeout(timer);
        resolve({ el, dur: el.duration || 5 });
      };
      el.onerror = () => {
        clearTimeout(timer);
        reject(new Error('分镜片段加载失败，请重试'));
      };
      el.src = url;
      el.load();
    });
  }

  /**
   * 片段加载带一次重试：网络抖动、或浏览器缓存了一条被中断的分片响应时，
   * 换一个带时间戳的地址重新拉取即可恢复，避免整段动画因单句失败而中断。
   */
  async function loadClip(url: string): Promise<Clip> {
    const bust = (u: string) => (u.includes('?') ? `${u}&v=${Date.now()}` : `${u}?v=${Date.now()}`);
    try {
      return await loadClipOnce(bust(url));
    } catch {
      return await loadClipOnce(bust(url));
    }
  }

  /** 首镜首帧作为后续镜头的图生视频参考；限制到 960px，兼顾清晰度与 5MB 接口限制 */
  function captureReference(clip: Clip): string {
    try {
      const vw = clip.el.videoWidth || 960;
      const vh = clip.el.videoHeight || 1280;
      const scale = Math.min(1, 960 / Math.max(vw, vh));
      const out = document.createElement('canvas');
      out.width = Math.max(1, Math.round(vw * scale));
      out.height = Math.max(1, Math.round(vh * scale));
      const ctx = out.getContext('2d');
      if (!ctx) return '';
      ctx.drawImage(clip.el, 0, 0, out.width, out.height);
      return out.toDataURL('image/jpeg', 0.85);
    } catch {
      // 远程视频未允许 CORS 时无法抽帧，后续镜头回退为纯文本分镜
      return '';
    }
  }

  /** AI 画面合成：视频铺满画布（缓慢推近）+ 镜头间纸色叠化 + 题名 + 可选字幕 */
  function paintAiFrame(t: number, tl: VideoTimeline, clips: Clip[], m: Meta, play = true, showSub = true) {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;

    ctx.globalAlpha = 1;
    ctx.fillStyle = '#14120F';
    ctx.fillRect(0, 0, W, H);

    // 当前句对应的镜头；片头归第一镜，片尾定格最后一镜
    const n = tl.lines.length;
    let idx = -1;
    for (let i = 0; i < n; i++) {
      if (t >= tl.lines[i].start && t <= tl.lines[i].end) {
        idx = i;
        break;
      }
    }
    if (idx < 0) idx = t < tl.introMs ? 0 : n - 1;
    const seg = tl.lines[Math.max(0, idx)];
    const p = seg ? Math.min(1, Math.max(0, (t - seg.start) / Math.max(1, seg.end - seg.start))) : 1;
    const clip = clips[idx];

    // 镜头切换：只让当前片段播放，其余暂停
    if (idx !== activeClipRef.current) {
      clips.forEach((c, i) => {
        if (i !== idx) c.el.pause();
      });
      if (clip) {
        try {
          clip.el.currentTime = 0;
        } catch {
          /* 元数据未就绪时忽略 */
        }
        if (play) void clip.el.play().catch(() => {});
        else clip.el.pause();
        activeClipRef.current = idx;
      }
    }

    // 把片段播放速率对齐到本句时长：AI 片段固定约 5 秒，而朗读句长在 4~9 秒之间波动。
    // 若不调速，片段播完会从头循环（loop），在句中途出现「画面突然跳回第一帧」的断裂感。
    if (clip && seg) {
      const segMs = Math.max(1, seg.end - seg.start);
      const clipMs = Math.max(1, clip.dur * 1000);
      // 片段时长与镜头时长对齐，但不要把画面加速到失真：上限收到 1.25 倍，
      // 镜头比片段长时宁可只播前一段，也不让画面像快进
      const rate = Math.min(1.25, Math.max(0.6, clipMs / segMs));
      if (Math.abs(clip.el.playbackRate - rate) > 0.02) {
        try {
          clip.el.playbackRate = rate;
        } catch {
          /* 部分浏览器在未 load 完成时拒绝设置，忽略即可 */
        }
      }
    }

    // 画面绘制：句与句之间做真正的交叉叠化（上一镜定格帧 → 当前镜），
    // 不再用整屏纸色闪烁，既连贯又不会出现「白屏一闪」。
    // 转场时长跟着镜头长度走：逐句配音后单镜可能只有 1 秒多，固定 520ms 会吃掉三分之一画面
    const fadeMs = Math.min(520, Math.max(200, (seg ? seg.end - seg.start : 0) * 0.25));
    const rawFade = seg && t > tl.introMs ? (t - seg.start) / fadeMs : 1;
    const k = Math.min(1, Math.max(0, rawFade));
    const eased = k * k * (3 - 2 * k); // smoothstep，避免线性叠化的顿挫感

    if (clip && clip.el.readyState >= 2) {
      const prev = idx > 0 ? clips[idx - 1] : null;
      if (k < 1 && prev && prev.el.readyState >= 2) {
        // 上一镜已暂停在末帧，先整幅画出，再把当前镜按缓动透明度叠上去
        drawClipFrame(ctx, prev, idx - 1, 1, 1);
        drawClipFrame(ctx, clip, idx, p, eased);
      } else {
        drawClipFrame(ctx, clip, idx, p, 1);
      }
    } else {
      const g0 = ctx.createLinearGradient(0, 0, 0, H);
      g0.addColorStop(0, '#3A3833');
      g0.addColorStop(1, '#171512');
      ctx.fillStyle = g0;
      ctx.fillRect(0, 0, W, H);
    }

    // 顶部题名区轻渐变：只保证题名/作者可读，尽量少遮画面
    const top = ctx.createLinearGradient(0, 0, 0, 200);
    top.addColorStop(0, 'rgba(246,242,233,0.78)');
    top.addColorStop(1, 'rgba(246,242,233,0)');
    ctx.fillStyle = top;
    ctx.fillRect(0, 0, W, 200);

    // 底部轻渐变：远短于旧版，留出水印与字幕的可读衬底
    const bottom = ctx.createLinearGradient(0, H - 170, 0, H);
    bottom.addColorStop(0, 'rgba(246,242,233,0)');
    bottom.addColorStop(0.5, 'rgba(246,242,233,0.55)');
    bottom.addColorStop(1, 'rgba(246,242,233,0.82)');
    ctx.fillStyle = bottom;
    ctx.fillRect(0, H - 170, W, 170);

    // 题名
    ctx.textAlign = 'center';
    ctx.globalAlpha = Math.min(1, t / 600);
    ctx.fillStyle = '#26241F';
    ctx.font = `600 44px ${FONT_BRUSH}`;
    ctx.fillText(metaText(m.title), W / 2, 118);
    if (m.author) {
      ctx.font = `22px ${FONT_UI}`;
      ctx.fillStyle = 'rgba(74,66,55,0.9)';
      ctx.fillText(m.author, W / 2, 162);
    }
    ctx.globalAlpha = 1;

    // AI 标识：如实告知观众画面由模型生成
    ctx.font = `16px ${FONT_UI}`;
    ctx.fillStyle = 'rgba(74,66,55,0.55)';
    ctx.textAlign = 'right';
    ctx.fillText('AI 分镜 · CogVideoX', W - 40, 196);
    ctx.textAlign = 'center';

    // 当前句字幕：短诗单行，古文长句自动折行；均按原时间轴逐字淡入
    // 片头还没有朗读时不画底条，否则会留下一条没有文字的空白宣纸
    if (showSub && seg && t >= seg.start) {
      const chars = [...seg.text];
      const rowSize = chars.length > 12 ? 12 : chars.length;
      const rows: string[][] = [];
      for (let i = 0; i < chars.length; i += rowSize) rows.push(chars.slice(i, i + rowSize));
      const fs = rows.length > 1 ? 34 : 44;
      const lineH = fs + 16;
      const padY = 16;
      const maxLen = Math.max(...rows.map((r) => r.length));
      const barW = Math.min(W - 80, maxLen * fs + 72);
      const barH = rows.length * lineH + padY * 2;
      const barX = (W - barW) / 2;
      const barY = H - 120 - barH;
      // 半透明宣纸底条：只罩住字幕区域，替代大面积渐变蒙层，让 AI 画面更多露出
      ctx.globalAlpha = 0.66;
      ctx.fillStyle = '#F3EEE3';
      const rad = 18;
      ctx.beginPath();
      ctx.moveTo(barX + rad, barY);
      ctx.arcTo(barX + barW, barY, barX + barW, barY + barH, rad);
      ctx.arcTo(barX + barW, barY + barH, barX, barY + barH, rad);
      ctx.arcTo(barX, barY + barH, barX, barY, rad);
      ctx.arcTo(barX, barY, barX + barW, barY, rad);
      ctx.closePath();
      ctx.fill();
      ctx.globalAlpha = 1;

      ctx.font = `500 ${fs}px ${FONT_BRUSH}`;
      rows.forEach((row, rowIndex) => {
        const step = Math.min(fs + 10, (barW - 56) / Math.max(1, row.length));
        const startX = W / 2 - ((row.length - 1) * step) / 2;
        const y = barY + padY + fs - 4 + rowIndex * lineH;
        row.forEach((ch, j) => {
          const charIndex = rowIndex * rowSize + j;
          const a = Math.min(1, Math.max(0, (t - seg.start - charIndex * 40) / 360));
          if (a <= 0) return;
          ctx.globalAlpha = a;
          ctx.fillStyle = '#24221D';
          ctx.fillText(ch, startX + j * step, y);
        });
      });
      ctx.globalAlpha = 1;
    }

    ctx.fillStyle = 'rgba(74,66,55,0.55)';
    ctx.font = `18px ${FONT_UI}`;
    ctx.fillText('墨韵诗心 · AI 诗词短片', W / 2, H - 84);
  }

  /** 标题过长时截断，避免压出画面 */
  function metaText(t: string) {
    return [...(t || '诗词动画')].slice(0, 10).join('');
  }

  function paintPreview() {
    if (busyRef.current) return;
    // 已有 AI 分镜时，预览直接画第一镜的首帧
    if (source === 'ai' && clipsRef.current.length) {
      const clips = clipsRef.current;
      const tl = aiTimeline(lines.slice(0, clips.length), clips);
      paintAiFrame(tl.introMs + 260, tl, clips, meta, false, showSubtitle);
      return;
    }
    const tl = buildTimeline(lines);
    if (!tl.lines.length) {
      const canvas = canvasRef.current;
      const ctx = canvas?.getContext('2d');
      if (canvas && ctx) {
        ctx.fillStyle = '#F3EFE6';
        ctx.fillRect(0, 0, W, H);
        ctx.fillStyle = 'rgba(94,86,73,0.6)';
        ctx.font = `28px ${FONT_UI}`;
        ctx.textAlign = 'center';
        ctx.fillText(source === 'ai' ? 'AI 分镜生成后会在这里合成' : '选择诗篇后，这里会显示动画画面', W / 2, H / 2);
      }
      return;
    }
    paintFrame(tl.totalMs, tl, meta);
  }

  // 底图与字体都就绪后再重绘一次，避免首帧用过回退字体
  useEffect(() => {
    const img = new Image();
    img.onload = () => {
      bgRef.current = img;
      previewRef.current();
    };
    img.src = '/ink-mountain.jpg';
    void document.fonts?.ready.then(() => previewRef.current());
  }, []);

  // 以图赋诗 / 亲子启蒙可携带成稿跳转到这里，自动进入自定义诗句并预选童趣风格与温和音色
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const text = params.get('text')?.trim();
    if (!text) return;
    setMode('custom');
    setCustom(text.slice(0, 200));
    const style = getVideoStyle(params.get('style'));
    setStyleKey(style);
    const voice = params.get('voice');
    if (voice && voice in VOICE_PRESETS) {
      setVoiceKey(voice as keyof typeof VOICE_PRESETS);
    } else if (style === 'kids') {
      setVoiceKey('gentle');
    }
  }, []);

  useEffect(() => {
    previewRef.current = paintPreview;
  });

  useEffect(() => {
    paintPreview();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, custom, mode, source, hasClips, showSubtitle, sceneIndex, styleKey, journeyShotLimit]);

  // 卸载时清理动画帧、媒体轨道与音频上下文
  useEffect(
    () => () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      streamRef.current?.getTracks().forEach((t) => t.stop());
      void audioCtxRef.current?.close().catch(() => {});
      if (videoUrlRef.current) URL.revokeObjectURL(videoUrlRef.current);
    },
    [],
  );

  async function ensureFont() {
    try {
      await document.fonts.load(`40px "Ma Shan Zheng"`, '诗词墨韵');
      await document.fonts.ready;
    } catch {
      /* 字体接口不可用时回退楷体，不阻断录制 */
    }
  }

  /** 只把底图加载完成作为录制前置条件；失败则用纯色背景继续 */
  function waitBackground(): Promise<void> {
    if (bgRef.current) return Promise.resolve();
    return new Promise((resolve) => {
      const img = new Image();
      const done = () => resolve();
      img.onload = () => {
        bgRef.current = img;
        done();
      };
      img.onerror = done;
      img.src = '/ink-mountain.jpg';
      setTimeout(done, 3000);
    });
  }

  function runAnimation(tl: VideoTimeline, draw: (t: number) => void): Promise<void> {
    return new Promise((resolve) => {
      const t0 = performance.now();
      let last = 0;
      const step = () => {
        const t = Math.min(performance.now() - t0, tl.totalMs);
        draw(t);
        const p = tl.totalMs ? t / tl.totalMs : 1;
        // 进度条每 2% 更新一次即可，避免 30fps 触发整页重渲染
        if (p - last >= 0.02 || p >= 1) {
          last = p;
          setProgress(p);
        }
        if (t >= tl.totalMs) {
          resolve();
          return;
        }
        rafRef.current = requestAnimationFrame(step);
      };
      rafRef.current = requestAnimationFrame(step);
    });
  }

  /** 单句配音：edge-tts 偶发网络失败，重试一次再判定该句不可用 */
  async function ttsLine(
    text: string,
    ctx: AudioContext,
    preset: (typeof VOICE_PRESETS)[keyof typeof VOICE_PRESETS],
  ): Promise<AudioBuffer> {
    let lastErr: unknown = new Error('tts unavailable');
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const r = await fetch('/api/tts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text, voice: preset.voice, rate: preset.rate, pitch: preset.pitch, volume: preset.volume }),
        });
        if (!r.ok) throw new Error(`tts ${r.status}`);
        return await ctx.decodeAudioData((await r.arrayBuffer()).slice(0));
      } catch (e) {
        lastErr = e;
        await new Promise((res) => setTimeout(res, 500));
      }
    }
    throw lastErr;
  }

  async function generate() {
    if (busy || !lines.length) return;
    busyRef.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    setProgress(0);
    resetOutput();

    try {
      if (typeof MediaRecorder === 'undefined') {
        throw new Error('当前浏览器不支持视频录制，请使用 Chrome 或 Edge 打开本页');
      }
      await ensureFont();
      await waitBackground();

      const canvas = canvasRef.current;
      if (!canvas) throw new Error('画布初始化失败，请刷新页面重试');

      // 0) AI 分镜：逐句生成短视频片段；同一首诗已生成过则直接复用，避免重复计费
      const useLines = source === 'ai' ? aiLines : lines;
      let clips: Clip[] = [];
      let tl: VideoTimeline;
      if (source === 'ai') {
        // 先由全诗生成一份分镜脚本：统一人物、地点、天气与色调，再逐句拍
        const sbResp = await fetch('/api/poem-video/storyboard', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: meta.title,
            author: mode === 'poem' && selected ? selected.author : mode === 'journey' ? TAOHUAYUAN_JOURNEY.author : '',
            dynasty: mode === 'poem' && selected ? selected.dynasty : mode === 'journey' ? TAOHUAYUAN_JOURNEY.dynasty : '',
            lines: useLines,
            style: styleKey,
            sceneTitle: mode === 'journey' ? currentScene.title : '',
            ambience: mode === 'journey' ? currentScene.ambience : '',
            anchor: mode === 'journey' ? TAOHUAYUAN_JOURNEY.anchor : '',
          }),
        });
        const sb = await sbResp.json().catch(() => ({}));
        if (!sbResp.ok || !Array.isArray(sb.shots)) throw new Error(sb.error || '分镜生成失败，请重试');
        setStoryboard(sb as Storyboard);
        const anchor = [
          mode === 'journey' && TAOHUAYUAN_JOURNEY.anchor,
          sb.setting,
          mode === 'journey' && `本幕：${currentScene.title}；环境动态：${currentScene.ambience}`,
          sb.time && `时辰：${sb.time}`,
          sb.season && `季节：${sb.season}`,
          sb.weather && `天气：${sb.weather}`,
          sb.characters && `固定人物：${sb.characters}`,
          sb.palette && `色调：${sb.palette}`,
        ]
          .filter(Boolean)
          .join('；');

        const key = `${styleKey}|${useReference ? 'ref' : 'text'}|${meta.title}|${meta.author}|${useLines.join('|')}|${sb.shots.map((s: any) => s.shot).join('|')}`;
        if (clipsKeyRef.current !== key || !clipsRef.current.length) {
          clearClips();
          let referenceImage = '';
          let referenceUsed = 0;
          for (let i = 0; i < useLines.length; i++) {
            setAiStage(`第 ${i + 1}/${useLines.length} 句 · AI 正在拍摄分镜（约 1–2 分钟）`);
            setProgress((i / useLines.length) * 50);
            const imageUrl = useReference && i > 0 && referenceImage ? referenceImage : '';
            const r = await fetch('/api/poem-video', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                line: useLines[i],
                shot: sb.shots[i]?.shot || '',
                anchor,
                title: meta.title,
                author: meta.author,
                style: styleKey,
                imageUrl: imageUrl || undefined,
              }),
            });
            const d = await r.json().catch(() => ({}));
            if (!r.ok) throw new Error(d.error || 'AI 画面生成失败，请稍后重试');
            if (d.cached) setNotice('已复用该句此前生成的分镜画面，本次未重复生成');
            if (d.referenceUsed) referenceUsed += 1;

            setAiStage(`第 ${i + 1}/${useLines.length} 句 · 正在加载分镜画面…`);
            const clip = await loadClip(d.url);
            clipsRef.current.push(clip);
            if (i === 0 && useReference && useLines.length > 1) {
              referenceImage = captureReference(clip);
              if (!referenceImage) {
                setNotice((prev) => [prev, '首镜首帧提取失败，后续镜头将按文本分镜继续生成'].filter(Boolean).join('；'));
              }
            }
            setProgress(((i + 1) / useLines.length) * 50);
          }
          clipsKeyRef.current = key;
          setHasClips(true);
          if (referenceUsed > 0) {
            setNotice((prev) => [prev, `首镜定妆完成：后续 ${referenceUsed} 个镜头已用其首帧进行图生视频`].filter(Boolean).join('；'));
          }
        }
        clips = clipsRef.current;
        tl = aiTimeline(useLines, clips);
        if (mode === 'journey') {
          const readyKey = `${styleKey}:${currentScene.id}`;
          setReadyScenes((prev) => ({ ...prev, [readyKey]: useLines.length }));
        }
        setAiStage('正在合成字幕与配音…');
      } else {
        tl = buildTimeline(lines);
      }

      // 1) 先配音：逐句朗读并量出真实时长，再按这份时长排字幕
      // 之前整首一次合成，四句在 7 秒内念完，而字幕每镜占 5 秒，必然越走越偏
      const preset = VOICE_PRESETS[voiceKey] || VOICE_PRESETS.narrator;
      let audio: AudioBuffer | null = null;
      let audioCtx: AudioContext | null = null;
      try {
        const Ctor = window.AudioContext || (window as any).webkitAudioContext;
        audioCtx = new Ctor();
        // 浏览器可能把自动播放策略下的上下文置为 suspended，录进去会没声音
        if (audioCtx.state === 'suspended') await audioCtx.resume();
        const ctx = audioCtx;
        const sr = ctx.sampleRate;
        // 句间留 240ms 换气，避免四句连读成一串
        const gap = 0.24;
        let parts: AudioBuffer[] = [];
        try {
          for (const text of useLines) parts.push(await ttsLine(text, ctx, preset));
        } catch {
          // 某句重试后仍失败：退回整首一次合成，按字数比例切分，宁可略粗也不能整片无声
          parts = [];
        }

        let spans: { start: number; end: number }[] = [];
        if (parts.length === useLines.length) {
          // 每镜至少停留 MIN_SHOT_S：人声仍落在该段开头，后面的空白用静音补齐，
          // 既保证字幕与朗读严格对齐，又不会让镜头一闪而过
          const segDur = parts.map((p) => Math.max(p.duration, MIN_SHOT_S));
          const total = segDur.reduce((a, d) => a + d + gap, 0) - gap;
          const whole = ctx.createBuffer(1, Math.max(1, Math.ceil(total * sr)), sr);
          const dst = whole.getChannelData(0);
          let at = 0;
          parts.forEach((p, i) => {
            dst.set(p.getChannelData(0), Math.round(at * sr));
            spans.push({ start: at, end: at + segDur[i] });
            at += segDur[i] + gap;
          });
          audio = whole;
        } else {
          const wholeBuf = await ttsLine(useLines.join('，'), ctx, preset);
          const counts = useLines.map((t) => Math.max(1, [...t].length));
          const sum = counts.reduce((a, n) => a + n, 0);
          let at = 0;
          spans = counts.map((n) => {
            const d = (wholeBuf.duration * n) / sum;
            const seg = { start: at, end: at + d };
            at += d;
            return seg;
          });
          audio = wholeBuf;
        }
        // 时间轴直接采用每句的真实朗读区间，字幕切换点与人声起点严格重合
        tl = syncTimeline(tl, spans);
      } catch {
        setNotice((prev) => prev || '本地配音服务未启动，本次生成无声动画（不影响画面与下载）');
      }
      audioCtxRef.current = audioCtx;

      // 2) 画面流 + 音轨合成
      const stream = canvas.captureStream(30);
      streamRef.current = stream;
      let audioSource: AudioBufferSourceNode | null = null;
      if (audio && audioCtx) {
        const dest = audioCtx.createMediaStreamDestination();
        audioSource = audioCtx.createBufferSource();
        audioSource.buffer = audio;
        audioSource.connect(dest);
        audioSource.connect(audioCtx.destination);
        dest.stream.getAudioTracks().forEach((track) => stream.addTrack(track));
      }

      // MP4 兼容性最好，浏览器支持时优先录制 MP4；不支持则退回 WebM
      const mime = [
        'video/mp4;codecs=avc1.42E01E',
        'video/mp4',
        'video/webm;codecs=vp9,opus',
        'video/webm;codecs=vp8,opus',
        'video/webm',
      ].find((m) => MediaRecorder.isTypeSupported(m));
      if (!mime) throw new Error('当前浏览器不支持视频录制，请更换 Chrome / Edge');
      exportExtRef.current = mime.startsWith('video/mp4') ? 'mp4' : 'webm';

      const chunks: Blob[] = [];
      const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 8_000_000 });
      const stopped = new Promise<Blob>((resolve) => {
        rec.onstop = () => resolve(new Blob(chunks, { type: mime }));
      });
      rec.ondataavailable = (e) => {
        if (e.data.size) chunks.push(e.data);
      };

      // 3) 开录：先画一帧再开录制，避免首帧黑屏
      activeClipRef.current = -1;
      const draw =
        source === 'ai'
          ? (t: number) => paintAiFrame(t, tl, clips, meta, true, showSubtitle)
          : (t: number) => paintFrame(t, tl, meta);
      draw(0);
      rec.start(200);
      if (audioSource && audioCtx) {
        // 人声起点与第一句字幕完全对齐（只提前 150ms，避免咬字被片头盖住）
        const delay = Math.max(0, (tl.introMs - 150) / 1000);
        audioSource.start(audioCtx.currentTime + delay);
      }
      await runAnimation(tl, draw);
      await new Promise((r) => setTimeout(r, 260));
      rec.stop();
      const raw = await stopped;
      // MediaRecorder 产出的 WebM 不带时长元数据，播放器会显示 0:00 且无法拖动；
      // 这里按实际时间轴补写 duration，导出文件在剪辑软件/播放器里可直接定位（MP4 自带时长，无需处理）
      const blob =
        exportExtRef.current === 'webm'
          ? await fixWebmDuration(raw, tl.totalMs, { logger: false }).catch(() => raw)
          : raw;
      const url = URL.createObjectURL(blob);
      videoUrlRef.current = url;
      setVideoUrl(url);
      setDurationMs(tl.totalMs);
      show('动画已生成');
    } catch (e: any) {
      setError(e?.message || '生成失败，请稍后重试');
    } finally {
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
      clipsRef.current.forEach((c) => c.el.pause());
      activeClipRef.current = -1;
      const ctx = audioCtxRef.current;
      audioCtxRef.current = null;
      if (ctx) setTimeout(() => void ctx.close().catch(() => {}), 800);
      busyRef.current = false;
      setBusy(false);
      setProgress(0);
      setAiStage('');
    }
  }

  function download() {
    if (!videoUrl) return;
    const a = document.createElement('a');
    a.href = videoUrl;
    a.download = `诗词动画-${meta.title}.${exportExtRef.current}`;
    a.click();
  }

  function saveDataUrl(url: string, name: string) {
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
  }

  /** 把 AI 分镜逐句抽帧拼成一张图，满足「由诗词生成图片」的使用场景 */
  async function exportStoryboardImage() {
    const clips = clipsRef.current;
    if (source === 'ai' && clips.length) {
      const cols = Math.min(2, clips.length);
      const rows = Math.ceil(clips.length / cols);
      const cw = 600;
      const ch = 800;
      const out = document.createElement('canvas');
      out.width = cw * cols;
      out.height = ch * rows;
      const ctx = out.getContext('2d');
      if (!ctx) return;
      ctx.fillStyle = '#F3EFE6';
      ctx.fillRect(0, 0, out.width, out.height);
      for (let i = 0; i < clips.length; i++) {
        const el = clips[i].el;
        const t = Math.min(1, (clips[i].dur || 3) / 3);
        await new Promise<void>((resolve) => {
          const done = () => {
            el.removeEventListener('seeked', done);
            resolve();
          };
          el.addEventListener('seeked', done);
          setTimeout(done, 1500);
          try {
            el.currentTime = t;
          } catch {
            done();
          }
        });
        try {
          ctx.drawImage(el, (i % cols) * cw, Math.floor(i / cols) * ch, cw, ch);
        } catch {
          /* 单帧绘制失败不影响其他分镜 */
        }
      }
      saveDataUrl(out.toDataURL('image/png'), `分镜画面-${meta.title}.png`);
      show('分镜图已保存');
      return;
    }
    const canvas = canvasRef.current;
    if (!canvas) return;
    saveDataUrl(canvas.toDataURL('image/png'), `诗词画面-${meta.title}.png`);
    show('画面已保存');
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-brush text-3xl text-ink-black">诗词动画</h1>
        <p className="mt-1.5 font-ui text-sm text-ink-soft">
          选一首诗或进入《桃花源记》沉浸长卷，按场景生成 AI 分镜，配上同步字幕与诵读，录成可分享的竖屏短片
        </p>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* 输入区 */}
        <div className="paper-card p-5 md:p-6">
          <div className="mb-4 flex flex-wrap items-center gap-2">
            {(['poem', 'journey', 'custom'] as const).map((m) => (
              <button
                key={m}
                onClick={() => {
                  if (m !== mode) {
                    resetForContent();
                    setMode(m);
                  }
                  setError('');
                }}
                aria-pressed={mode === m}
                disabled={busy}
                className="rounded-full border px-3.5 py-1.5 font-ui text-xs transition-ink disabled:opacity-60"
                style={
                  mode === m
                    ? { borderColor: 'var(--sage)', background: 'color-mix(in srgb, var(--sage) 14%, transparent)', color: 'color-mix(in srgb, var(--sage) 70%, var(--ink-deep))' }
                    : { borderColor: 'var(--border-c)', color: 'var(--ink-mid)' }
                }
              >
                {m === 'poem' ? '从诗库选一首' : m === 'journey' ? '沉浸长卷' : '自定义诗句'}
              </button>
            ))}
          </div>

          {mode === 'poem' ? (
            <>
              <PoemPicker
                selectedId={selected?.id}
                onSelect={(p) => {
                  setSelected(p);
                  setError('');
                }}
              />
              {selected && (
                <div className="mt-3 rounded-lg border border-light p-3" style={{ background: 'var(--inset)' }}>
                  <div className="font-ui text-[11px] text-ink-soft">已选</div>
                  <p className="mt-1 font-serif text-sm text-ink-deep">
                    《{selected.title}》{selected.dynasty} · {selected.author}
                  </p>
                  <p className="mt-1 line-clamp-2 font-ui text-[11px] leading-relaxed text-ink-soft">{selected.first}</p>
                </div>
              )}
            </>
          ) : mode === 'journey' ? (
            <div className="rounded-lg border border-light p-4" style={{ background: 'var(--inset)' }}>
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <p className="font-serif text-base text-ink-deep">《{TAOHUAYUAN_JOURNEY.title}》· {currentScene.title}</p>
                <span className="font-ui text-[11px] text-ink-soft">原文精选 · 第 {sceneIndex + 1}/{TAOHUAYUAN_JOURNEY.scenes.length} 幕</span>
              </div>
              <p className="mt-1 font-ui text-xs text-ink-soft">{currentScene.subtitle}</p>
              <ol className="mt-3 space-y-2">
                {currentScene.lines.map((line, i) => (
                  <li key={line} className="flex gap-2 font-serif text-sm leading-relaxed text-ink-deep">
                    <span className="shrink-0 font-ui text-[11px] leading-6 text-ink-soft">{String(i + 1).padStart(2, '0')}</span>
                    <span>{line}</span>
                  </li>
                ))}
              </ol>
              <p className="mt-3 border-t border-light pt-3 font-ui text-[11px] leading-relaxed text-ink-mid">
                本幕动态：{currentScene.ambience}
              </p>
              <p className="mt-1 font-ui text-[11px] text-ink-soft">点击右侧场景轴跳幕；每次只生成当前幕，其余节点不会自动扣用额度。</p>
            </div>
          ) : (
            <>
              <textarea
                value={custom}
                onChange={(e) => setCustom(e.target.value)}
                rows={6}
                maxLength={200}
                placeholder={'一行一句，如：\n床前明月光，\n疑是地上霜。'}
                className="w-full resize-none rounded-lg border border-c px-3 py-2.5 font-ui text-sm leading-relaxed text-ink-deep outline-none transition-ink focus:border-ink-mid"
                style={{ background: 'var(--paper-light)' }}
              />
              <p className="mt-1 text-right font-ui text-[11px] text-ink-soft">{custom.length}/200 · 最多取 8 句</p>
            </>
          )}

          <div className="mt-4">
            <div className="mb-2 font-ui text-[11px] tracking-wide text-ink-soft">画面来源</div>
            <div className="flex flex-wrap gap-2">
              {(
                [
                  { key: 'ai', label: 'AI 分镜视频' },
                  { key: 'canvas', label: '水墨动画' },
                ] as const
              ).map((s) => (
                <button
                  key={s.key}
                  onClick={() => setSource(s.key)}
                  disabled={busy}
                  aria-pressed={source === s.key}
                  className="rounded-full border px-3.5 py-1.5 font-ui text-xs transition-ink disabled:opacity-60"
                  style={
                    source === s.key
                      ? { borderColor: 'var(--sage)', background: 'color-mix(in srgb, var(--sage) 14%, transparent)', color: 'color-mix(in srgb, var(--sage) 70%, var(--ink-deep))' }
                      : { borderColor: 'var(--border-c)', color: 'var(--ink-mid)' }
                  }
                >
                  {s.label}
                </button>
              ))}
              {source === 'ai' && hasClips && (
                <button
                  onClick={() => {
                    clearClips();
                    setVideoUrl('');
                    setError('');
                  }}
                  disabled={busy}
                  className="ml-auto font-ui text-[11px] text-ink-soft transition-ink hover:text-ink-deep disabled:opacity-50"
                >
                  换一批画面
                </button>
              )}
            </div>
            <p className="mt-2 font-ui text-[11px] leading-relaxed text-ink-soft">
              {source === 'ai'
                ? mode === 'journey'
                  ? `当前为「${VIDEO_STYLES[styleKey].label}」：先理解本幕，再统一人物、环境与镜头运动；默认只拍前 2 镜，每镜约 1–2 分钟。`
                  : 'CogVideoX 先读懂全诗，再按「同一人物 + 同一环境」逐句拍分镜，每句约 40–70 秒，最多取 4 句。'
                : '本地 Canvas 逐字落墨，不调用视频模型，几秒即可出片。'}
            </p>
            {source === 'ai' && (
              <>
                <label className="mt-2 flex cursor-pointer items-center gap-2 font-ui text-[11px] text-ink-mid">
                  <input
                    type="checkbox"
                    checked={showSubtitle}
                    onChange={(e) => setShowSubtitle(e.target.checked)}
                    disabled={busy}
                    className="h-3.5 w-3.5 accent-[var(--sage)]"
                  />
                  叠加诗句字幕（关掉后画面更完整）
                </label>
                <label className="mt-2 flex cursor-pointer items-center gap-2 font-ui text-[11px] text-ink-mid">
                  <input
                    type="checkbox"
                    checked={useReference}
                    onChange={(e) => {
                      resetForContent();
                      setUseReference(e.target.checked);
                    }}
                    disabled={busy}
                    className="h-3.5 w-3.5 accent-[var(--sage)]"
                  />
                  首镜定妆：后续镜头参考其首帧，提高人物与场景一致性
                </label>
              </>
            )}
          </div>

          {source === 'ai' && (
            <div className="mt-4">
              <div className="mb-2 font-ui text-[11px] tracking-wide text-ink-soft">视觉风格</div>
              <div className="grid grid-cols-2 gap-2">
                {STYLE_KEYS.map((key) => {
                  const style = VIDEO_STYLES[key];
                  const active = styleKey === key;
                  return (
                    <button
                      key={key}
                      onClick={() => changeStyle(key)}
                      disabled={busy}
                      aria-pressed={active}
                      className="rounded-lg border px-3 py-2 text-left transition-ink disabled:opacity-60"
                      style={
                        active
                          ? { borderColor: 'var(--sage)', background: 'color-mix(in srgb, var(--sage) 10%, transparent)' }
                          : { borderColor: 'var(--border-c)', background: 'var(--inset)' }
                      }
                    >
                      <span className="block font-ui text-xs text-ink-deep">{style.label}</span>
                      <span className="mt-0.5 block font-ui text-[10px] text-ink-soft">{style.description}</span>
                    </button>
                  );
                })}
              </div>
              <p className="mt-2 font-ui text-[11px] text-ink-soft">每种风格独立生成分镜并分别缓存，切换后不会复用其他风格的旧片。</p>
            </div>
          )}

          {source === 'ai' && mode === 'journey' && (
            <div className="mt-4">
              <div className="mb-2 font-ui text-[11px] tracking-wide text-ink-soft">本幕生成范围</div>
              <div className="flex gap-2">
                {([2, 4] as const).map((count) => (
                  <button
                    key={count}
                    onClick={() => changeShotLimit(count)}
                    disabled={busy}
                    aria-pressed={journeyShotLimit === count}
                    className="flex-1 rounded-full border px-3 py-1.5 font-ui text-xs transition-ink disabled:opacity-60"
                    style={
                      journeyShotLimit === count
                        ? { borderColor: 'var(--sage)', background: 'color-mix(in srgb, var(--sage) 12%, transparent)', color: 'var(--ink-deep)' }
                        : { borderColor: 'var(--border-c)', color: 'var(--ink-mid)' }
                    }
                  >
                    {count === 2 ? '前 2 镜试看（省额度）' : '整段 4 镜'}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="mt-4">
            <div className="mb-2 font-ui text-[11px] tracking-wide text-ink-soft">诵读音色</div>
            <select
              value={voiceKey}
              onChange={(e) => setVoiceKey(e.target.value as keyof typeof VOICE_PRESETS)}
              disabled={busy}
              className="h-10 w-full rounded-lg border border-c px-3 font-ui text-sm text-ink-deep outline-none transition-ink focus:border-ink-mid disabled:opacity-60"
              style={{ background: 'var(--paper-light)' }}
            >
              {VOICE_KEYS.map((k) => (
                <option key={k} value={k}>
                  {VOICE_PRESETS[k].label} · {VOICE_PRESETS[k].desc}
                </option>
              ))}
            </select>
          </div>

          <button
            onClick={generate}
            disabled={busy || !lines.length}
            className="mt-4 inline-flex h-10 w-full items-center justify-center gap-2 rounded-lg font-ui text-sm font-medium transition-ink hover:-translate-y-0.5 hover:shadow-ink-hover disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:translate-y-0 disabled:hover:shadow-none"
            style={{ background: 'var(--btn-bg)', color: 'var(--btn-text)' }}
          >
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Clapperboard className="h-4 w-4" />}
            {busy
              ? aiStage || `正在录制 ${Math.round(progress * 100)}%`
              : source === 'ai'
                ? mode === 'journey'
                  ? `生成本幕 AI 短片（${Math.min(journeyShotLimit, lines.length)} 镜）`
                  : '生成 AI 诗词短片'
                : '生成诗词动画'}
          </button>

          {busy && (
            <div className="mt-3 h-1.5 overflow-hidden rounded-full" style={{ background: 'var(--inset)' }}>
              <div className="h-full transition-[width] duration-200" style={{ width: `${Math.max(4, progress * 100)}%`, background: 'var(--sage)' }} />
            </div>
          )}

          <ul className="mt-3 space-y-1 font-ui text-[11px] leading-relaxed text-ink-soft">
            <li>· 竖屏 720×1280，浏览器支持时导出 MP4，否则导出 WebM，均可在 Chrome / Edge 播放与转发</li>
            <li>· 「保存分镜图」把逐句 AI 画面拼成一张图，可直接用于课件或配图</li>
            <li>· 配音走本地 edge-tts；服务未启动时自动降级为无声动画</li>
            <li>· AI 分镜按句生成（普通诗词最多 4 句）；同篇同风格再次合成会复用服务端缓存</li>
            {mode === 'journey' && <li>· 长卷按幕生成，默认前 2 镜；跳到其他幕不会自动生成或录制</li>}
          </ul>
          {notice && <p className="mt-2 font-ui text-[11px] text-ink-mid">{notice}</p>}
        </div>

        {/* 预览与导出 */}
        <div className="paper-card p-5 md:p-6">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="flex items-center gap-2 font-ui text-[15px] font-medium text-ink-deep">
              <Film className="h-4 w-4 text-sepia" /> 画面预览
            </h2>
            <span className="font-ui text-[11px] text-ink-soft">9:16 竖屏</span>
          </div>

          <div className="mx-auto w-full max-w-[320px]">
            <canvas
              ref={canvasRef}
              width={W}
              height={H}
              className="w-full rounded-xl border border-light"
              style={{ aspectRatio: '9 / 16', background: '#F3EFE6' }}
            />
          </div>

          {mode === 'journey' && (
            <div className="mt-4 rounded-lg border border-light p-3" style={{ background: 'var(--inset)' }}>
              <div className="flex items-center justify-between gap-2">
                <div className="font-ui text-xs text-ink-deep">《桃花源记》场景时间轴</div>
                <span className="font-ui text-[10px] text-ink-soft">点击节点跳幕</span>
              </div>
              <div className="mt-3 overflow-x-auto pb-1">
                <div className="relative min-w-[440px]">
                  <div className="absolute left-[10%] right-[10%] top-[15px] h-px" style={{ background: 'var(--border-c)' }} />
                  <ol className="relative grid grid-cols-5 gap-1">
                    {TAOHUAYUAN_JOURNEY.scenes.map((scene, i) => {
                      const active = i === sceneIndex;
                      const readyCount = readyScenes[`${styleKey}:${scene.id}`];
                      return (
                        <li key={scene.id}>
                          <button
                            onClick={() => selectScene(i)}
                            disabled={busy}
                            aria-current={active ? 'step' : undefined}
                            aria-label={`跳转到第 ${i + 1} 幕：${scene.title}`}
                            className="flex w-full flex-col items-center rounded-lg px-1 py-1.5 transition-ink disabled:opacity-60"
                            style={active ? { background: 'color-mix(in srgb, var(--sage) 9%, transparent)' } : undefined}
                          >
                            <span
                              className="z-10 flex h-7 w-7 items-center justify-center rounded-full border font-ui text-[11px]"
                              style={{
                                borderColor: active ? 'var(--sage)' : 'var(--border-c)',
                                background: active ? 'var(--sage)' : 'var(--paper-light)',
                                color: active ? 'var(--paper-light)' : 'var(--ink-mid)',
                              }}
                            >
                              {i + 1}
                            </span>
                            <span className="mt-1.5 font-serif text-xs text-ink-deep">{scene.title}</span>
                            <span className="mt-0.5 font-ui text-[9px] text-ink-soft">
                              {readyCount ? `已生成 ${readyCount} 镜` : active ? '当前幕' : '待生成'}
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ol>
                </div>
              </div>
              <p className="mt-2 font-ui text-[11px] leading-relaxed text-ink-soft">
                第 {sceneIndex + 1} 幕 · {currentScene.subtitle}；字幕与朗读按本幕时间轴同步合成。
              </p>
            </div>
          )}

          {source === 'ai' && storyboard && (
            <div className="mt-4 rounded-lg border border-light p-3" style={{ background: 'var(--inset)' }}>
              <div className="font-ui text-[11px] text-ink-soft">AI 对{mode === 'journey' ? '本幕' : '全诗'}的理解</div>
              <p className="mt-1 font-ui text-xs leading-relaxed text-ink-deep">
                {storyboard.theme || '—'}
                {storyboard.setting ? ` · ${storyboard.setting}` : ''}
              </p>
              <p className="mt-1 font-ui text-[11px] leading-relaxed text-ink-soft">
                {[storyboard.time, storyboard.season, storyboard.weather].filter(Boolean).join(' · ')}
                {storyboard.characters ? ` ｜ 人物：${storyboard.characters}` : ''}
              </p>
              <ol className="mt-2 space-y-1">
                {storyboard.shots.slice(0, 4).map((s, i) => (
                  <li key={i} className="font-ui text-[11px] leading-relaxed text-ink-mid">
                    <span className="text-ink-soft">{i + 1}.</span> {s.line}
                    <span className="text-ink-soft"> → {s.shot}</span>
                  </li>
                ))}
              </ol>
            </div>
          )}

          {error && (
            <div className="mt-4 flex items-start gap-2 rounded-lg px-3 py-2.5" style={{ background: 'color-mix(in srgb, var(--rose) 10%, transparent)' }}>
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" style={{ color: 'var(--rose)' }} />
              <p className="font-ui text-xs leading-relaxed text-ink-mid">{error}</p>
            </div>
          )}

          {videoUrl && (
            <div className="anim-fade-up mt-4">
              {/* #t=0.05 让播放器直接定位到首个真实画面帧，避免打开时先黑一下 */}
              <video src={`${videoUrl}#t=0.05`} controls preload="auto" className="mx-auto w-full max-w-[320px] rounded-xl border border-light" />
              <div className="mt-3 flex flex-wrap justify-center gap-2">
                <button
                  onClick={download}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-c px-3.5 py-2 font-ui text-xs text-ink-deep transition-ink hover:border-ink-mid hover:bg-paper-dark"
                >
                  <Download className="h-3.5 w-3.5" /> 下载动画
                </button>
                <button
                  onClick={exportStoryboardImage}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-c px-3.5 py-2 font-ui text-xs text-ink-deep transition-ink hover:border-ink-mid hover:bg-paper-dark"
                >
                  <ImageIcon className="h-3.5 w-3.5" /> 保存分镜图
                </button>
                <button
                  onClick={generate}
                  disabled={busy}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-c px-3.5 py-2 font-ui text-xs text-ink-deep transition-ink hover:border-ink-mid hover:bg-paper-dark disabled:opacity-60"
                >
                  <RotateCcw className="h-3.5 w-3.5" /> 重新录制
                </button>
              </div>
              <p className="mt-2 text-center font-ui text-[11px] text-ink-soft">
                约 {(durationMs / 1000).toFixed(1)} 秒 · 已包含片头与片尾留白
              </p>
            </div>
          )}
        </div>
      </div>

      <Toast msg={msg} />
    </div>
  );
}
