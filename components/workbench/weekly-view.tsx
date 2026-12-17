'use client';

import { useEffect, useRef, useState } from 'react';
import type { MeterReport } from '@/lib/meter';
import { STYLES } from '@/lib/transferStyles';
import { sseEvents } from '@/lib/sse';

export interface WeeklyData {
  weekStart: string;
  weekEnd: string;
  studyPoems: number;
  annotatedPoems: number;
  annotationComplete: number;
  reciteCorrect: number;
  reciteTotal: number;
  creations: number;
  favorites: number;
  imagery: { char: string; count: number }[];
  recent: { title: string; action: string; at: string }[];
}

const ACTION_LABEL: Record<string, string> = {
  annotate: '注解',
  recite: '背诵',
  transfer: '创作',
  favorite: '收藏',
  assistant: '问答',
  feihua: '飞花令',
};

function guessStyle(chars: string[]): string {
  const joined = chars.join('');
  if (/[山水林泉云竹]/.test(joined)) return 'wangwei';
  if (/[愁泪梦影恨]/.test(joined)) return 'wanyue';
  if (/[月酒风江]/.test(joined)) return 'libai';
  if (/[国城战客]/.test(joined)) return 'dufu';
  return 'sushi';
}

function pct(n: number, d: number): string {
  return d > 0 ? `${Math.round((n / d) * 100)}%` : '—';
}

export function WeeklyView({ data }: { data: WeeklyData }) {
  const [style, setStyle] = useState(() => guessStyle(data.imagery.map((i) => i.char)));
  const [prompt, setPrompt] = useState('');
  const [poem, setPoem] = useState('');
  const [meter, setMeter] = useState<MeterReport | null>(null);
  const [meterSummary, setMeterSummary] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => () => abortRef.current?.abort(), []);

  const completion = pct(data.annotationComplete, data.annotatedPoems);
  const accuracy = pct(data.reciteCorrect, data.reciteTotal);
  const imageryMax = Math.max(...data.imagery.map((i) => i.count), 1);
  const selected = STYLES[style] ?? STYLES.wangwei;

  function buildPrompt(): string {
    const chars = data.imagery.slice(0, 3).map((i) => `「${i.char}」`).join('、') || '山水与月';
    return [
      `本周我研读了 ${data.studyPoems} 首古诗词，完成 ${data.annotatedPoems} 首四维注解，`,
      `背诵答对 ${data.reciteCorrect}/${data.reciteTotal} 句，写了 ${data.creations} 首习作。`,
      `这些诗里最常出现的意象是 ${chars}。`,
      `请把这段真实的本周学习经历写成一首${selected.form}，要有具体画面，不要解释。`,
    ].join('');
  }

  async function runMeter(text: string) {
    const lines = text
      .split('\n')
      .map((line) => line.replace(/[，。！？、；：「」『』《》\s]/g, ''))
      .filter(Boolean);
    if (lines.length === 0) return;
    // 格律字典约 138 KB，仅生成后才需要，不进首屏包
    const { checkMeter, meterFormFor, summarizeMeter } = await import('@/lib/meter');
    const report = checkMeter(lines, meterFormFor(lines.map((l) => l.length), selected.genre), selected.cipai);
    setMeter(report);
    setMeterSummary(summarizeMeter(report));
  }

  async function generate() {
    setLoading(true);
    setError('');
    setPoem('');
    setMeter(null);
    setMeterSummary('');
    const text = buildPrompt();
    setPrompt(text);
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const res = await fetch('/api/transfer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, style }),
        signal: controller.signal,
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || `生成失败（${res.status}）`);
      }
      let full = '';
      for await (const msg of sseEvents(res)) {
        if (msg.event === 'delta') {
          full += String(msg.data?.text || '');
          setPoem(full);
        } else if (msg.event === 'error') {
          throw new Error(String(msg.data?.error || msg.data?.message || '生成失败'));
        }
      }
      if (!full.trim()) throw new Error('模型未返回内容，请重试');
      await runMeter(full);
    } catch (e) {
      if ((e as Error).name !== 'AbortError') setError((e as Error).message || '生成失败，请重试');
    } finally {
      setLoading(false);
      abortRef.current = null;
    }
  }

  return (
    <div className="space-y-6">
      <section
        className="relative overflow-hidden rounded-2xl px-7 py-8 text-[#F2EDE3] sm:px-9"
        style={{ background: 'linear-gradient(135deg,#34302A 0%,#1E1C19 58%,#2A2722 100%)' }}
      >
        <div className="relative flex flex-wrap items-end justify-between gap-x-8 gap-y-6">
          <div className="min-w-0">
            <div className="font-ui text-[11px] tracking-[0.22em] text-[#C4A965]">WEEKLY REVIEW · 本周画像</div>
            <div className="mt-2 flex items-baseline gap-2">
              <span className="font-brush text-[52px] leading-none tabular-nums sm:text-[64px]">{data.studyPoems}</span>
              <span className="font-ui text-sm text-[#B7AE9E]">首研习诗词</span>
            </div>
            <p className="mt-3 max-w-lg font-ui text-[13px] leading-6 text-[#D8D0C2]">
              读完、注解、背诵与创作都落在同一套学习记录里；下面是这一周真实留下的痕迹
            </p>
          </div>
          <div className="grid grid-cols-2 gap-x-8 gap-y-5 sm:grid-cols-3">
            {[
              { v: completion, l: '四维注解完成率' },
              { v: accuracy, l: '背诵正确率' },
              { v: String(data.creations), l: '本周创作' },
              { v: String(data.favorites), l: '本周收藏' },
              { v: `${data.annotatedPoems}`, l: '注解诗篇' },
              { v: `${data.reciteCorrect}/${data.reciteTotal}`, l: '背诵答对' },
            ].map((m) => (
              <div key={m.l}>
                <div className="font-brush text-2xl leading-none tabular-nums">{m.v}</div>
                <div className="mt-1 font-ui text-[11px] text-[#B7AE9E]">{m.l}</div>
              </div>
            ))}
          </div>
        </div>
        <p className="relative mt-6 font-ui text-[11px] text-[#9D9487]">
          注解完成率只统计当前账号本周产生的注解日志；背诵、创作、收藏均按本人记录精确聚合。旧库首次访问会自动补列并保守回填历史记录。
        </p>
      </section>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <section className="paper-card p-6">
          <h2 className="font-ui text-[15px] font-medium text-ink-deep">意象偏好 · 最常遇见</h2>
          <p className="mb-5 mt-1 font-ui text-[11px] text-ink-soft">
            优先取诗篇意象标注，覆盖不足时回退到本周诗篇正文逐字统计
          </p>
          {data.imagery.length === 0 ? (
            <p className="py-8 text-center font-ui text-sm text-ink-soft">
              {data.studyPoems > 0 ? '本周研习的诗篇暂无意象标注，先去意象图谱页补充或等待数据更新' : '本周还没有研习记录，先去探索或注解一首诗吧'}
            </p>
          ) : (
            <div className="space-y-3">
              {data.imagery.map((im) => (
                <div key={im.char} className="flex items-center gap-3">
                  <span className="w-7 shrink-0 font-brush text-xl leading-none text-[#8B6F3E]">{im.char}</span>
                  <div className="h-2 min-w-0 flex-1 overflow-hidden rounded-full" style={{ background: 'var(--inset)' }}>
                    <div
                      className="h-full rounded-full"
                      style={{ width: `${(im.count / imageryMax) * 100}%`, background: '#7B8EA1' }}
                    />
                  </div>
                  <span className="w-14 shrink-0 text-right font-ui text-xs tabular-nums text-ink-mid">{im.count} 次</span>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="paper-card p-6">
          <h2 className="font-ui text-[15px] font-medium text-ink-deep">最近足迹</h2>
          <p className="mb-5 mt-1 font-ui text-[11px] text-ink-soft">按时间倒序，只展示本周的 6 条学习记录</p>
          {data.recent.length === 0 ? (
            <p className="py-8 text-center font-ui text-sm text-ink-soft">本周暂无学习记录</p>
          ) : (
            <div className="space-y-3">
              {data.recent.map((item, i) => (
                <div key={`${item.title}-${i}`} className="flex items-start gap-3">
                  <span className="mt-0.5 shrink-0 rounded-full px-2 py-0.5 font-ui text-[10px]" style={{ background: 'var(--inset)', color: 'var(--ink-soft)' }}>
                    {ACTION_LABEL[item.action] || item.action}
                  </span>
                  <span className="min-w-0 flex-1 truncate font-ui text-[13px] text-ink-deep" title={item.title}>{item.title}</span>
                  <span className="shrink-0 font-ui text-[11px] tabular-nums text-ink-soft">
                    {new Date(item.at).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' })}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      <section className="paper-card p-6">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="font-ui text-[15px] font-medium text-ink-deep">本周诗笺</h2>
            <p className="mt-1 font-ui text-[11px] text-ink-soft">
              把上面的真实数据交给模型写成诗词，生成后在浏览器本地跑格律后校验
            </p>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {Object.entries(STYLES).map(([key, def]) => (
              <button
                key={key}
                type="button"
                aria-label={`选择${def.name}`}
                onClick={() => setStyle(key)}
                className="rounded-full border-[1.5px] px-3 py-1 font-ui text-[11px] transition-ink"
                style={style === key
                  ? { borderColor: 'var(--btn-bg)', background: 'var(--btn-bg)', color: 'var(--btn-text)' }
                  : { borderColor: 'var(--border-c)', color: 'var(--ink-mid)' }}
              >
                {def.name}
              </button>
            ))}
          </div>
        </div>

        <div className="mt-5 flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={generate}
            disabled={loading}
            className="rounded-full px-5 py-2 font-ui text-[13px] transition-ink disabled:opacity-60"
            style={{ background: 'var(--btn-bg)', color: 'var(--btn-text)' }}
          >
            {loading ? '正在书写…' : poem ? '重新生成' : '生成我的本周诗笺'}
          </button>
          {loading && (
            <button type="button" onClick={() => abortRef.current?.abort()} className="font-ui text-xs text-ink-mid underline underline-offset-4">
              停止
            </button>
          )}
          <span className="font-ui text-[11px] text-ink-soft">体裁：{selected.form}</span>
        </div>

        {prompt && (
          <details className="mt-4 font-ui text-[11px] text-ink-soft">
            <summary className="cursor-pointer">查看本次生成所用的真实数据摘要</summary>
            <p className="mt-2 rounded-lg p-3 leading-6" style={{ background: 'var(--inset)' }}>{prompt}</p>
          </details>
        )}

        {error && <p className="mt-4 font-ui text-[13px] text-[#A67C7C]">{error}</p>}

        {poem && (
          <div className="mt-5 rounded-xl border p-5" style={{ borderColor: 'var(--border-c)' }}>
            <div className="mb-3 flex flex-wrap items-center gap-3">
              <span className="font-ui text-[11px] tracking-wider text-ink-soft">格律后校验</span>
              {meter && (
                <>
                  <span
                    className="rounded-full px-2.5 py-0.5 font-ui text-[11px]"
                    style={{ background: meter.pass ? '#6B8E7B' : '#A67C7C', color: '#F7F4ED' }}
                  >
                    {meter.pass ? '通过' : '格律有出入'}
                  </span>
                  <span className="font-ui text-[11px] text-ink-soft">
                    押韵 {meter.rhymeOk ? '✓' : '×'} · 平仄 {meter.pingzeOk ? '✓' : '×'} · {meterSummary}
                  </span>
                </>
              )}
            </div>
            <pre className="whitespace-pre-wrap font-brush text-lg leading-9 text-ink-black">{poem}</pre>
            <p className="mt-4 font-ui text-[11px] text-ink-soft">
              生成调用云端模型，格律结论由浏览器本地算法给出；未通过时如实标注，不伪装成合格作品。
            </p>
          </div>
        )}
      </section>
    </div>
  );
}
