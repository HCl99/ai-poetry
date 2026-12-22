'use client';

import { useRef, useState } from 'react';
import Link from 'next/link';
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  Copy,
  Download,
  Film,
  ImagePlus,
  PenLine,
  RotateCcw,
  Sparkles,
  UploadCloud,
} from 'lucide-react';
import { useToast, Toast } from '@/components/toast';
import { AiBadge } from '@/components/ai-badge';
import { compressImage, IMAGE_ACCEPT, IMAGE_MAX_BYTES } from '@/lib/browserImage';
import { extractVideoFrames, VIDEO_ACCEPT, VIDEO_MAX_BYTES } from '@/lib/browserVideo';
import { STYLES } from '@/lib/transferStyles';

interface Analysis {
  imagery: string[];
  mood: string;
  scene: string;
  keywords: string[];
}

interface Metric {
  pass: boolean;
  rhymeOk: boolean;
  pingzeOk: boolean;
  lines: string[];
}

interface Step {
  label: string;
  detail: string;
}

interface Result {
  analysis: Analysis;
  mediaKind?: 'image' | 'video';
  scene: string;
  style: { key: string; name: string; form: string; genre: '诗' | '词'; desc: string };
  poem: string;
  lines: string[];
  meter: Metric | null;
  steps: Step[];
  latencyMs: number;
  saved: boolean;
}

const STYLE_KEYS = Object.keys(STYLES);
const EXAMPLES = ['雨后青山云雾缭绕', '月下一叶孤舟', '雪中寒梅数枝', '春日柳岸飞燕'];

/** 校验徽章：仅用语义色，不引入新色板 */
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

export function VisionPoemView() {
  const inputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const [image, setImage] = useState('');
  const [frames, setFrames] = useState<string[]>([]);
  const [mediaKind, setMediaKind] = useState<'image' | 'video'>('image');
  const [fileName, setFileName] = useState('');
  const [note, setNote] = useState('');
  const [styleKey, setStyleKey] = useState('wangwei');
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<Result | null>(null);
  const { msg, show } = useToast();

  async function readFile(file: File) {
    const isVideo = VIDEO_ACCEPT.includes(file.type);
    if (!isVideo && !IMAGE_ACCEPT.includes(file.type)) {
      setError('仅支持 PNG / JPEG / WebP 图片，或 MP4 / WebM / MOV 视频');
      show('文件格式不支持');
      return;
    }
    if (isVideo && file.size > VIDEO_MAX_BYTES) {
      setError('视频超过 30MB，请选择更短的片段');
      show('视频过大');
      return;
    }
    if (!isVideo && file.size > IMAGE_MAX_BYTES) {
      setError('图片超过 4MB，请压缩后再上传');
      show('图片过大');
      return;
    }
    try {
      if (isVideo) {
        const picked = await extractVideoFrames(file, 3);
        setFrames(picked);
        setImage(picked[0] || '');
        setMediaKind('video');
      } else {
        const dataUrl = await compressImage(file);
        setFrames([]);
        setImage(dataUrl);
        setMediaKind('image');
      }
      setFileName(file.name);
      setError('');
      setResult(null);
    } catch (e: any) {
      setError(e?.message || '文件读取失败，请换一个文件重试');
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

  async function create() {
    if (busy || !image) return;
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setBusy(true);
    setError('');
    setResult(null);
    try {
      const r = await fetch('/api/vision-poem', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          mediaKind === 'video'
            ? { images: frames, mediaKind: 'video', style: styleKey, note: note.trim() || undefined }
            : { image, mediaKind: 'image', style: styleKey, note: note.trim() || undefined },
        ),
        signal: ctrl.signal,
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || '创作失败，请稍后重试');
      setResult(d as Result);
    } catch (e: any) {
      if (e?.name === 'AbortError') return;
      setError(e?.message || '创作失败，请稍后重试');
    } finally {
      setBusy(false);
    }
  }

  function reset() {
    abortRef.current?.abort();
    setImage('');
    setFrames([]);
    setMediaKind('image');
    setFileName('');
    setNote('');
    setError('');
    setResult(null);
    setBusy(false);
  }

  async function copyPoem() {
    if (!result) return;
    try {
      await navigator.clipboard.writeText(`${result.poem}\n\n——${result.style.name}风格 · AI 生成`);
      show('诗稿已复制');
    } catch {
      show('复制失败，请手动选择文本');
    }
  }

  function downloadPoem() {
    if (!result) return;
    const body = `${result.poem}\n\n风格：${result.style.name}（${result.style.form}）\n生成：墨韵诗心 · 以图赋诗\n`;
    const url = URL.createObjectURL(new Blob([body], { type: 'text/plain;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `以图赋诗-${result.style.form}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  }

  const style = STYLES[styleKey];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-brush text-3xl text-ink-black">以图赋诗</h1>
          <p className="mt-1.5 font-ui text-sm text-ink-soft">
            上传一张照片或一段短视频，AI 先读懂画面，再按你选的诗人风格与固定体裁现场作一首新诗
          </p>
        </div>
        <Link
          href="/workbench/vision"
          className="inline-flex items-center gap-1.5 rounded-lg border border-c px-3 py-2 font-ui text-xs text-ink-mid transition-ink hover:border-ink-mid hover:text-ink-deep"
        >
          想找库内相似诗篇？去「以图搜诗」<ArrowRight className="h-3.5 w-3.5" />
        </Link>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* 上传与风格 */}
        <div className="paper-card p-5 md:p-6">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="flex items-center gap-2 font-ui text-[15px] font-medium text-ink-deep">
              <ImagePlus className="h-4 w-4 text-sage" /> 上传画面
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
            accept="image/png,image/jpeg,image/webp,video/mp4,video/webm,video/quicktime"
            className="hidden"
            onChange={onSelect}
          />
          <div
            role="button"
            tabIndex={0}
            aria-label="点击或拖拽上传图片或视频"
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
                {mediaKind === 'video' ? (
                  <>
                    <div className="grid w-full grid-cols-3 gap-2">
                      {frames.map((f, i) => (
                        <div
                          key={i}
                          role="img"
                          aria-label={`视频关键帧 ${i + 1}`}
                          className="aspect-[3/4] w-full rounded-md border border-light bg-cover bg-center"
                          style={{ backgroundImage: `url(${f})` }}
                        />
                      ))}
                    </div>
                    <span className="font-ui text-[11px] text-ink-soft">已按时间顺序抽取 {frames.length} 帧供识图</span>
                  </>
                ) : (
                  <>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={image} alt="待创作图片预览" className="max-h-[300px] w-full rounded-lg object-contain" />
                  </>
                )}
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
                  <p className="font-ui text-sm text-ink-deep">点击选择，或将图片 / 视频拖拽到此处</p>
                  <p className="mt-1 font-ui text-xs text-ink-soft">图片 PNG / JPEG / WebP ≤ 4MB；视频 MP4 / WebM / MOV ≤ 30MB</p>
                </div>
                <div className="flex flex-wrap justify-center gap-1.5">
                  {EXAMPLES.map((ex) => (
                    <span key={ex} className="rounded-full px-2.5 py-1 font-ui text-[11px] text-ink-soft" style={{ background: 'var(--paper-dark)' }}>
                      {ex}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>

          <div className="mt-4">
            <div className="mb-2 font-ui text-[11px] tracking-wide text-ink-soft">选择风格与体裁</div>
            <div className="flex flex-wrap gap-2">
              {STYLE_KEYS.map((k) => {
                const st = STYLES[k];
                const active = k === styleKey;
                return (
                  <button
                    key={k}
                    onClick={() => setStyleKey(k)}
                    disabled={busy}
                    aria-pressed={active}
                    className="rounded-full border px-3 py-1.5 font-ui text-xs transition-ink disabled:opacity-60"
                    style={
                      active
                        ? { borderColor: 'var(--sage)', background: 'color-mix(in srgb, var(--sage) 14%, transparent)', color: 'color-mix(in srgb, var(--sage) 70%, var(--ink-deep))' }
                        : { borderColor: 'var(--border-c)', color: 'var(--ink-mid)' }
                    }
                  >
                    {st.name} · {st.form}
                  </button>
                );
              })}
            </div>
            {style && <p className="mt-2 font-ui text-[11px] leading-relaxed text-ink-soft">{style.desc}</p>}
          </div>

          <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-center">
            <input
              value={note}
              onChange={(e) => setNote(e.target.value)}
              maxLength={80}
              disabled={busy}
              placeholder="补充说明（可选），如拍摄地点、想写的情绪…"
              className="h-10 w-full rounded-lg border border-c px-3 font-ui text-sm text-ink-deep outline-none transition-ink focus:border-ink-mid disabled:opacity-60"
              style={{ background: 'var(--paper-light)' }}
            />
            <button
              onClick={create}
              disabled={!image || busy}
              className="inline-flex h-10 shrink-0 items-center justify-center gap-2 rounded-lg px-5 font-ui text-sm font-medium transition-ink hover:-translate-y-0.5 hover:shadow-ink-hover disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:translate-y-0 disabled:hover:shadow-none"
              style={{ background: 'var(--btn-bg)', color: 'var(--btn-text)' }}
            >
              {busy ? <span className="spinner" style={{ width: 14, height: 14 }} /> : <Sparkles className="h-4 w-4" />}
              {busy ? 'AI 正在构思…' : '开始赋诗'}
            </button>
          </div>
          <p className="mt-2 font-ui text-[11px] leading-relaxed text-ink-soft">
            每次生成约需 10–30 秒（识图 + 检索范例 + 创作 + 格律校验）；每 4 次/分钟。
          </p>
        </div>

        {/* 结果 */}
        <div className="paper-card flex flex-col p-5 md:p-6">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 font-ui text-[15px] font-medium text-ink-deep">
              <PenLine className="h-4 w-4 text-sepia" /> 成稿
            </h2>
            <div className="flex items-center gap-1.5">
              <AiBadge label="GLM-4V" />
              <AiBadge label="格律校验" />
            </div>
          </div>

          {busy && (
            <div className="flex min-h-[300px] flex-1 flex-col items-center justify-center gap-3 text-center">
              <span className="spinner spinner-ink" style={{ width: 24, height: 24 }} />
              <p className="font-ui text-sm text-ink-deep">AI 正在观画、定体、炼字…</p>
              <p className="font-ui text-xs text-ink-soft">先识图，再按「{style?.form}」逐句核对字数与韵脚</p>
            </div>
          )}

          {!busy && error && (
            <div className="flex min-h-[300px] flex-1 flex-col items-center justify-center gap-3 text-center">
              <AlertCircle className="h-7 w-7" style={{ color: 'var(--rose)' }} />
              <p className="max-w-xs font-ui text-sm leading-relaxed text-ink-mid">{error}</p>
              <button
                onClick={() => (image ? void create() : inputRef.current?.click())}
                className="inline-flex items-center gap-1.5 rounded-lg border border-c px-4 py-2 font-ui text-xs text-ink-deep transition-ink hover:border-ink-mid hover:bg-paper-dark"
              >
                <RotateCcw className="h-3.5 w-3.5" /> {image ? '重试' : '重新选择文件'}
              </button>
            </div>
          )}

          {!busy && !error && result && (
            <div className="anim-fade-up flex flex-1 flex-col">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-full px-3 py-1 font-ui text-xs" style={{ background: 'var(--inset)', color: 'var(--ink-mid)' }}>
                  {result.style.name} · {result.style.form}
                </span>
                {result.mediaKind === 'video' && (
                  <span className="inline-flex items-center gap-1 rounded-full px-3 py-1 font-ui text-xs" style={{ background: 'var(--inset)', color: 'var(--ink-mid)' }}>
                    <Film className="h-3 w-3" /> 视频识图
                  </span>
                )}
                {result.meter && (
                  <>
                    <Badge ok={result.meter.rhymeOk} label={result.meter.rhymeOk ? '押韵合规' : '押韵有出入'} />
                    <Badge ok={result.meter.pingzeOk} label={result.meter.pingzeOk ? '平仄合规' : '平仄有出入'} />
                  </>
                )}
              </div>

              <div
                className="mt-4 flex-1 rounded-xl px-4 py-6 text-center"
                style={{ background: 'var(--inset)', border: '1px solid var(--border-c)' }}
              >
                <div className="space-y-2 font-serif text-[19px] leading-loose text-ink-black">
                  {result.lines.map((l, i) => (
                    <p key={`${i}-${l}`} className={l.replace(/[，。！？；、]/g, '').length <= 2 ? 'text-[15px] text-ink-mid' : ''}>
                      {l}
                    </p>
                  ))}
                </div>
                <p className="mt-5 font-ui text-[11px] text-ink-soft">
                  —— AI 依{mediaKind === 'video' ? '视频画面' : '画面'}新作 · 非库内原诗
                </p>
              </div>

              {result.meter && result.meter.lines.some((x) => x) && (
                <div className="mt-3 space-y-1">
                  <div className="font-ui text-[11px] text-ink-soft">格律明细（中华新韵）</div>
                  {result.meter.lines.map((x, i) =>
                    x ? (
                      <p key={i} className="font-ui text-[11px] leading-relaxed text-ink-mid">
                        第 {i + 1} 句：{x}
                      </p>
                    ) : null,
                  )}
                </div>
              )}

              <div className="mt-4 flex flex-wrap gap-2">
                <Link
                  href={`/workbench/poem-video?text=${encodeURIComponent(result.poem)}&style=kids`}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-c px-3.5 py-2 font-ui text-xs text-ink-deep transition-ink hover:border-ink-mid hover:bg-paper-dark"
                >
                  <Film className="h-3.5 w-3.5" /> 生成童趣动画
                </Link>
                <button
                  onClick={copyPoem}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-c px-3.5 py-2 font-ui text-xs text-ink-deep transition-ink hover:border-ink-mid hover:bg-paper-dark"
                >
                  <Copy className="h-3.5 w-3.5" /> 复制诗稿
                </button>
                <button
                  onClick={downloadPoem}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-c px-3.5 py-2 font-ui text-xs text-ink-deep transition-ink hover:border-ink-mid hover:bg-paper-dark"
                >
                  <Download className="h-3.5 w-3.5" /> 下载 txt
                </button>
                <button
                  onClick={() => void create()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-c px-3.5 py-2 font-ui text-xs text-ink-deep transition-ink hover:border-ink-mid hover:bg-paper-dark"
                >
                  <RotateCcw className="h-3.5 w-3.5" /> 再作一首
                </button>
              </div>
            </div>
          )}

          {!busy && !error && !result && (
            <div className="flex min-h-[300px] flex-1 flex-col items-center justify-center gap-3 text-center">
              <span
                className="flex h-12 w-12 items-center justify-center rounded-full"
                style={{ background: 'color-mix(in srgb, var(--sepia) 12%, transparent)', color: 'var(--sepia)' }}
              >
                <PenLine className="h-5 w-5" />
              </span>
              <p className="font-ui text-sm text-ink-deep">成稿会出现在这里</p>
              <p className="max-w-xs font-ui text-xs leading-relaxed text-ink-soft">
                选好画面与风格后点击「以图赋诗」，AI 会先列出识图结果，再逐句校验字数、押韵与平仄。
              </p>
            </div>
          )}
        </div>
      </div>

      {/* 创作链路 */}
      {result && (
        <section className="paper-card anim-fade-up p-5 md:p-6">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-brush text-2xl text-ink-black">创作链路</h2>
            <span className="font-ui text-[11px] text-ink-soft">
              总耗时 {(result.latencyMs / 1000).toFixed(1)}s{result.saved ? ' · 已存档' : ''}
            </span>
          </div>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <div className="rounded-lg p-3" style={{ background: 'var(--inset)' }}>
              <div className="font-ui text-[11px] text-ink-soft">画面场景</div>
              <p className="mt-1 font-ui text-sm leading-relaxed text-ink-deep">{result.analysis.scene || '—'}</p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {result.analysis.imagery.map((im) => (
                  <span key={im} className="rounded-full px-2 py-0.5 font-brush text-base leading-tight" style={{ background: 'color-mix(in srgb, var(--sage) 14%, transparent)', color: 'color-mix(in srgb, var(--sage) 70%, var(--ink-deep))' }}>
                    {im}
                  </span>
                ))}
              </div>
            </div>
            <div className="rounded-lg p-3 md:col-span-2" style={{ background: 'var(--inset)' }}>
              <div className="font-ui text-[11px] text-ink-soft">执行步骤</div>
              <ol className="mt-1.5 space-y-1.5">
                {result.steps.map((st, i) => (
                  <li key={i} className="flex gap-2 font-ui text-xs leading-relaxed text-ink-mid">
                    <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full font-ui text-[10px]" style={{ background: 'var(--paper-dark)', color: 'var(--ink-mid)' }}>
                      {i + 1}
                    </span>
                    <span>
                      <span className="text-ink-deep">{st.label}</span>
                      {st.detail ? `：${st.detail}` : ''}
                    </span>
                  </li>
                ))}
              </ol>
            </div>
          </div>
          <p className="mt-3 border-t border-light pt-3 font-ui text-[11px] leading-relaxed text-ink-soft">
            识图与创作均由 AI 完成，格律结论来自本地确定性校验（中华新韵），不是模型自评。AI 诗作仅供欣赏，引用请以经典原作为准。
          </p>
        </section>
      )}

      <Toast msg={msg} />
    </div>
  );
}
