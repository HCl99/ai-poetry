'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import {
  AlertCircle,
  CheckCircle2,
  Copy,
  Download,
  Film,
  Heart,
  ImagePlus,
  RotateCcw,
  Sparkles,
  Star,
  Trash2,
  UploadCloud,
} from 'lucide-react';
import { useToast, Toast } from '@/components/toast';
import { AiBadge } from '@/components/ai-badge';
import { compressImage, IMAGE_ACCEPT, IMAGE_MAX_BYTES } from '@/lib/browserImage';

interface Variant {
  id: number;
  key: string;
  label: string;
  poem: string;
  lines: string[];
  meter: { pass: boolean; rhymeOk: boolean; pingzeOk: boolean } | null;
}

interface Result {
  analysis: { imagery: string[]; mood: string; scene: string; keywords: string[] };
  scene: string;
  style: { key: string; name: string; form: string };
  variants: Variant[];
  steps: { label: string; detail: string }[];
  latencyMs: number;
  saved: boolean;
}

/** 家长挑中的「最佳作品」，存在本地浏览器，方便攒下多幅效果最好的再逐一录动画 */
interface Picked {
  id: string;
  poem: string;
  label: string;
  time: string;
}

const PICKS_KEY = 'kids-best-picks-v1';
const SAMPLES = [
  { src: '/ink-mountain.jpg', label: '远山云雾' },
  { src: '/ink-rain.jpg', label: '江南烟雨' },
  { src: '/ink-desert.jpg', label: '大漠落日' },
  { src: '/kids-jiangnan.png', label: '童趣水乡' },
  { src: '/kids-shanhe.png', label: '童趣山水' },
];

function Badge({ ok, label }: { ok: boolean; label: string }) {
  return (
    <span
      className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 font-ui text-[11px]"
      style={
        ok
          ? { background: 'color-mix(in srgb, var(--sage) 14%, transparent)', color: 'color-mix(in srgb, var(--sage) 72%, var(--ink-deep))' }
          : { background: 'color-mix(in srgb, var(--rose) 12%, transparent)', color: 'color-mix(in srgb, var(--rose) 76%, var(--ink-deep))' }
      }
    >
      {ok ? <CheckCircle2 className="h-3 w-3" /> : <AlertCircle className="h-3 w-3" />}
      {label}
    </span>
  );
}

export function KidsView() {
  const inputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const [image, setImage] = useState('');
  const [fileName, setFileName] = useState('');
  const [note, setNote] = useState('');
  const [count, setCount] = useState(3);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<Result | null>(null);
  const [pickedId, setPickedId] = useState<number | null>(null);
  const [picks, setPicks] = useState<Picked[]>([]);
  const { msg, show } = useToast();

  useEffect(() => {
    try {
      const raw = localStorage.getItem(PICKS_KEY);
      if (raw) {
        const arr = JSON.parse(raw);
        if (Array.isArray(arr)) setPicks(arr.slice(0, 20));
      }
    } catch {
      /* 本地存储不可用不影响主流程 */
    }
  }, []);

  function persistPicks(next: Picked[]) {
    setPicks(next);
    try {
      localStorage.setItem(PICKS_KEY, JSON.stringify(next));
    } catch {
      /* 忽略配额错误 */
    }
  }

  function savePick(v: Variant) {
    if (picks.some((p) => p.poem === v.poem)) {
      show('这一版已经在「最佳作品」里了');
      return;
    }
    const item: Picked = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      poem: v.poem,
      label: v.label,
      time: new Date().toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }),
    };
    persistPicks([item, ...picks].slice(0, 20));
    show('已收进「最佳作品」，可随时录成动画');
  }

  function removePick(id: string) {
    persistPicks(picks.filter((p) => p.id !== id));
  }

  async function readFile(file: File) {
    if (!IMAGE_ACCEPT.includes(file.type)) {
      setError('仅支持 PNG / JPEG / WebP 图片，可以是孩子的涂鸦或生活照片');
      show('文件格式不支持');
      return;
    }
    if (file.size > IMAGE_MAX_BYTES) {
      setError('图片超过 4MB，请压缩后再上传');
      show('图片过大');
      return;
    }
    try {
      const dataUrl = await compressImage(file);
      setImage(dataUrl);
      setFileName(file.name);
      setError('');
      setResult(null);
      setPickedId(null);
    } catch (e: any) {
      setError(e?.message || '图片读取失败，请换一张重试');
    }
  }

  function onSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) void readFile(file);
  }

  function onDrop(e: React.DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setDragging(false);
    if (busy) return;
    const file = e.dataTransfer.files?.[0];
    if (file) void readFile(file);
  }

  async function loadSample(src: string, label: string) {
    if (busy) return;
    try {
      const r = await fetch(src);
      if (!r.ok) throw new Error('示例加载失败');
      const blob = await r.blob();
      await readFile(new File([blob], `${label}.jpg`, { type: 'image/jpeg' }));
    } catch {
      show('示例画面暂时不可用，请上传自己的图片');
    }
  }

  function reset() {
    abortRef.current?.abort();
    setImage('');
    setFileName('');
    setNote('');
    setError('');
    setResult(null);
    setPickedId(null);
    setBusy(false);
  }

  async function create() {
    if (busy || !image) return;
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    let timedOut = false;
    const timeout = window.setTimeout(() => {
      timedOut = true;
      ctrl.abort();
    }, 90_000);
    setBusy(true);
    setError('');
    setResult(null);
    setPickedId(null);
    try {
      const r = await fetch('/api/kids-poem', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ image, mediaKind: 'image', note: note.trim() || undefined, count }),
        signal: ctrl.signal,
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || '创作失败，请稍后重试');
      setResult(d as Result);
    } catch (e: any) {
      if (e?.name === 'AbortError') {
        if (timedOut) setError('本次生成超过 90 秒，已停止等待。请重新生成，或减少一次生成的版本数');
        return;
      }
      setError(e?.message || '创作失败，请稍后重试');
    } finally {
      window.clearTimeout(timeout);
      setBusy(false);
    }
  }

  async function copyPoem(text: string) {
    try {
      await navigator.clipboard.writeText(`${text}\n\n——墨韵诗心 · 亲子启蒙`);
      show('诗稿已复制');
    } catch {
      show('复制失败，请手动选择文本');
    }
  }

  function downloadPoem(text: string) {
    const body = `${text}\n\n风格：童趣启蒙（五言绝句）\n生成：墨韵诗心 · 亲子启蒙\n`;
    const url = URL.createObjectURL(new Blob([body], { type: 'text/plain;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = '亲子启蒙-童趣诗.txt';
    a.click();
    URL.revokeObjectURL(url);
  }

  const picked = result?.variants.find((v) => v.id === pickedId) || null;
  const videoHref = picked
    ? `/workbench/poem-video?text=${encodeURIComponent(picked.poem)}&style=kids&voice=gentle`
    : '';

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 font-brush text-3xl text-ink-black">
            <Heart className="h-6 w-6 text-rose-c" /> 亲子启蒙
          </h1>
          <p className="mt-1.5 font-ui text-sm text-ink-soft">
            上传孩子的画作或生活照片，AI 一次写出多版浅白好记的童趣诗；挑出效果最好的一版，再录成会朗读的童趣动画
          </p>
        </div>
        <Link
          href="/workbench/poem-video"
          className="inline-flex items-center gap-1.5 rounded-lg border border-c px-3 py-2 font-ui text-xs text-ink-mid transition-ink hover:border-ink-mid hover:text-ink-deep"
        >
          直接做诗词动画 <Film className="h-3.5 w-3.5" />
        </Link>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* 上传画面 */}
        <div className="paper-card p-5 md:p-6">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="flex items-center gap-2 font-ui text-[15px] font-medium text-ink-deep">
              <ImagePlus className="h-4 w-4 text-sage" /> 第一步 · 上传画面
            </h2>
            {image && (
              <button
                onClick={reset}
                disabled={busy}
                className="font-ui text-xs text-ink-soft transition-ink hover:text-ink-deep disabled:opacity-50"
              >
                清空
              </button>
            )}
          </div>

          <input
            ref={inputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            className="hidden"
            onChange={onSelect}
          />
          <div
            role="button"
            tabIndex={0}
            aria-label="点击或拖拽上传图片"
            onClick={() => !busy && inputRef.current?.click()}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                inputRef.current?.click();
              }
            }}
            onDragOver={(e) => {
              e.preventDefault();
              if (!busy) setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={onDrop}
            className="relative flex min-h-[220px] cursor-pointer items-center justify-center overflow-hidden rounded-xl border border-dashed p-3 transition-ink"
            style={{
              borderColor: dragging ? 'var(--sage)' : 'var(--border-c)',
              background: dragging ? 'color-mix(in srgb, var(--sage) 10%, var(--inset))' : 'var(--inset)',
            }}
          >
            {image ? (
              <div className="flex w-full flex-col items-center gap-3">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={image} alt="待创作画面预览" className="max-h-[300px] w-full rounded-lg object-contain" />
                <span className="max-w-full truncate font-ui text-xs text-ink-soft">{fileName}</span>
              </div>
            ) : (
              <div className="flex flex-col items-center gap-3 py-10 text-center">
                <span
                  className="flex h-14 w-14 items-center justify-center rounded-full"
                  style={{ background: 'color-mix(in srgb, var(--muted-blue) 14%, transparent)', color: 'var(--muted-blue)' }}
                >
                  <UploadCloud className="h-6 w-6" />
                </span>
                <div>
                  <p className="font-ui text-sm text-ink-deep">点击选择，或把孩子的画拖拽到这里</p>
                  <p className="mt-1 font-ui text-xs text-ink-soft">PNG / JPEG / WebP ≤ 4MB</p>
                </div>
                <div className="flex flex-wrap justify-center gap-1.5">
                  {SAMPLES.map((s) => (
                    <button
                      key={s.src}
                      onClick={(e) => {
                        e.stopPropagation();
                        void loadSample(s.src, s.label);
                      }}
                      className="rounded-full px-2.5 py-1 font-ui text-[11px] text-ink-mid transition-ink hover:bg-paper-dark"
                      style={{ background: 'var(--paper-dark)' }}
                    >
                      试试示例：{s.label}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-3">
            <span className="font-ui text-[11px] text-ink-soft">一次出几版</span>
            {[2, 3, 4].map((n) => (
              <button
                key={n}
                onClick={() => setCount(n)}
                disabled={busy}
                aria-pressed={count === n}
                className="rounded-full border px-3 py-1 font-ui text-xs transition-ink disabled:opacity-60"
                style={
                  count === n
                    ? { borderColor: 'var(--sage)', background: 'color-mix(in srgb, var(--sage) 14%, transparent)', color: 'color-mix(in srgb, var(--sage) 70%, var(--ink-deep))' }
                    : { borderColor: 'var(--border-c)', color: 'var(--ink-mid)' }
                }
              >
                {n} 版
              </button>
            ))}
          </div>

          <input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={80}
            disabled={busy}
            placeholder="想对孩子说的话 / 画面补充（可选），如「小雨后的小花园」"
            className="mt-3 h-10 w-full rounded-lg border border-c px-3 font-ui text-sm text-ink-deep outline-none transition-ink focus:border-ink-mid disabled:opacity-60"
            style={{ background: 'var(--paper-light)' }}
          />

          {error && (
            <p className="mt-3 flex items-start gap-1.5 font-ui text-xs" style={{ color: 'var(--rose)' }}>
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {error}
            </p>
          )}

          <button
            onClick={() => void create()}
            disabled={busy || !image}
            className="mt-4 inline-flex w-full items-center justify-center gap-2 rounded-lg px-4 py-2.5 font-ui text-sm transition-ink disabled:cursor-not-allowed disabled:opacity-50"
            style={{ background: 'var(--btn-bg)', color: 'var(--btn-text)' }}
          >
            {busy ? <Sparkles className="h-4 w-4 animate-pulse" /> : <Sparkles className="h-4 w-4" />}
            {busy ? 'AI 正在读画、写童趣诗…' : result ? '再出一批童趣诗' : `生成 ${count} 版童趣诗`}
          </button>
          {busy && (
            <p className="mt-2 text-center font-ui text-[11px] text-ink-soft">
              识图一次，再从景物、动作、心情三个角度分别写，约 15–30 秒
            </p>
          )}
        </div>

        {/* 多版对比与挑选 */}
        <div className="paper-card p-5 md:p-6">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="flex items-center gap-2 font-ui text-[15px] font-medium text-ink-deep">
              <Star className="h-4 w-4 text-sage" /> 第二步 · 挑出最好的一版
            </h2>
            {result && <AiBadge />}
          </div>

          {!busy && !result && (
            <div className="flex min-h-[300px] flex-col items-center justify-center gap-3 text-center">
              <span
                className="flex h-12 w-12 items-center justify-center rounded-full"
                style={{ background: 'color-mix(in srgb, var(--sepia) 12%, transparent)', color: 'var(--sepia)' }}
              >
                <Star className="h-5 w-5" />
              </span>
              <p className="font-ui text-sm text-ink-deep">多版童趣诗会出现在这里</p>
              <p className="max-w-[260px] font-ui text-xs leading-relaxed text-ink-soft">
                同一张画写出不同味道，点「选这版」就能接着录成会朗读的动画
              </p>
            </div>
          )}

          {busy && (
            <div className="flex min-h-[300px] flex-col items-center justify-center gap-3 text-center">
              <Sparkles className="h-7 w-7 animate-pulse text-sage" />
              <p className="font-ui text-sm text-ink-deep">正在为小朋友写诗…</p>
              <p className="font-ui text-xs text-ink-soft">先读懂画面，再逐个角度推敲字数与押韵</p>
            </div>
          )}

          {!busy && result && (
            <div className="anim-fade-up space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-full px-3 py-1 font-ui text-xs" style={{ background: 'var(--inset)', color: 'var(--ink-mid)' }}>
                  {result.style.name} · {result.style.form}
                </span>
                <span className="font-ui text-[11px] text-ink-soft">{result.scene}</span>
              </div>

              <div className="grid grid-cols-1 gap-3">
                {result.variants.map((v) => {
                  const active = v.id === pickedId;
                  return (
                    <div
                      key={v.id}
                      className="rounded-xl p-4 transition-ink"
                      style={{
                        background: active ? 'color-mix(in srgb, var(--sage) 10%, var(--inset))' : 'var(--inset)',
                        border: active ? '1px solid var(--sage)' : '1px solid var(--border-c)',
                      }}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="rounded-full px-2.5 py-0.5 font-ui text-[11px]" style={{ background: 'var(--paper-dark)', color: 'var(--ink-mid)' }}>
                            {v.label}
                          </span>
                          {v.meter && <Badge ok={v.meter.rhymeOk} label={v.meter.rhymeOk ? '押韵合规' : '押韵有出入'} />}
                          {active && (
                            <span className="inline-flex items-center gap-1 font-ui text-[11px]" style={{ color: 'var(--sage)' }}>
                              <CheckCircle2 className="h-3.5 w-3.5" /> 已选为最佳
                            </span>
                          )}
                        </div>
                        <button
                          onClick={() => {
                            setPickedId(active ? null : v.id);
                            if (!active) savePick(v);
                          }}
                          className="inline-flex items-center gap-1 rounded-lg border px-3 py-1.5 font-ui text-xs transition-ink"
                          style={
                            active
                              ? { borderColor: 'var(--sage)', background: 'color-mix(in srgb, var(--sage) 16%, transparent)', color: 'var(--sage)' }
                              : { borderColor: 'var(--border-c)', color: 'var(--ink-deep)' }
                          }
                        >
                          <Star className={`h-3.5 w-3.5 ${active ? 'fill-current' : ''}`} />
                          {active ? '已选中' : '选这版'}
                        </button>
                      </div>

                      <div className="mt-3 space-y-1 text-center font-serif text-[18px] leading-loose text-ink-black">
                        {v.lines.map((l, i) => (
                          <p key={`${i}-${l}`}>{l}</p>
                        ))}
                      </div>

                      <div className="mt-3 flex flex-wrap justify-end gap-3">
                        <button onClick={() => void copyPoem(v.poem)} className="inline-flex items-center gap-1 font-ui text-[11px] text-ink-soft transition-ink hover:text-ink-deep">
                          <Copy className="h-3 w-3" /> 复制
                        </button>
                        <button onClick={() => downloadPoem(v.poem)} className="inline-flex items-center gap-1 font-ui text-[11px] text-ink-soft transition-ink hover:text-ink-deep">
                          <Download className="h-3 w-3" /> 下载 txt
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>

              {picked && (
                <div className="anim-fade-up rounded-xl p-4" style={{ background: 'color-mix(in srgb, var(--sage) 12%, var(--inset))', border: '1px solid var(--sage)' }}>
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <p className="font-ui text-sm font-medium text-ink-deep">已挑中「{picked.label}」，录成童趣动画吧</p>
                      <p className="mt-0.5 font-ui text-[11px] text-ink-soft">将自动带上这首诗、童趣画风与温和童声，点「生成动画」即可录制下载</p>
                    </div>
                    <Link
                      href={videoHref}
                      className="inline-flex items-center gap-1.5 rounded-lg px-4 py-2 font-ui text-xs transition-ink"
                      style={{ background: 'var(--btn-bg)', color: 'var(--btn-text)' }}
                    >
                      <Film className="h-3.5 w-3.5" /> 录成童趣动画
                    </Link>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* 已挑中的最佳作品 */}
      <div className="paper-card p-5 md:p-6">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="flex items-center gap-2 font-ui text-[15px] font-medium text-ink-deep">
            <Heart className="h-4 w-4 text-rose-c" /> 最佳作品 · 待录制
          </h2>
          <span className="font-ui text-[11px] text-ink-soft">保存于本机浏览器 · {picks.length} 首</span>
        </div>
        {picks.length === 0 ? (
          <p className="font-ui text-xs text-ink-soft">点选上方任意一版「选这版」，就会收进这里，攒够喜欢的几首再逐一录成动画。</p>
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {picks.map((p) => (
              <div key={p.id} className="rounded-xl p-3.5" style={{ background: 'var(--inset)', border: '1px solid var(--border-c)' }}>
                <div className="flex items-center justify-between gap-2">
                  <span className="rounded-full px-2 py-0.5 font-ui text-[10px]" style={{ background: 'var(--paper-dark)', color: 'var(--ink-mid)' }}>
                    {p.label} · {p.time}
                  </span>
                  <button onClick={() => removePick(p.id)} aria-label="移除" className="text-ink-soft transition-ink hover:text-rose-c">
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
                <p className="mt-2 whitespace-pre-line text-center font-serif text-[15px] leading-relaxed text-ink-black">{p.poem}</p>
                <div className="mt-3 flex flex-wrap justify-center gap-2">
                  <Link
                    href={`/workbench/poem-video?text=${encodeURIComponent(p.poem)}&style=kids&voice=gentle`}
                    className="inline-flex items-center gap-1 rounded-lg border border-c px-3 py-1.5 font-ui text-[11px] text-ink-deep transition-ink hover:border-ink-mid hover:bg-paper-dark"
                  >
                    <Film className="h-3 w-3" /> 录成动画
                  </Link>
                  <button
                    onClick={() => void copyPoem(p.poem)}
                    className="inline-flex items-center gap-1 rounded-lg border border-c px-3 py-1.5 font-ui text-[11px] text-ink-deep transition-ink hover:border-ink-mid hover:bg-paper-dark"
                  >
                    <Copy className="h-3 w-3" /> 复制
                  </button>
                  <button
                    onClick={() => downloadPoem(p.poem)}
                    className="inline-flex items-center gap-1 rounded-lg border border-c px-3 py-1.5 font-ui text-[11px] text-ink-deep transition-ink hover:border-ink-mid hover:bg-paper-dark"
                  >
                    <Download className="h-3 w-3" /> 下载
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
        {picks.length > 0 && (
          <p className="mt-3 flex items-center gap-1 font-ui text-[11px] text-ink-soft">
            <RotateCcw className="h-3 w-3" /> 换一批新画再挑，效果最好的会一直留在这里
          </p>
        )}
      </div>

      <Toast msg={msg} />
    </div>
  );
}
