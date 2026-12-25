'use client';

import { useEffect, useRef, useState } from 'react';
import { Copy, MessagesSquare, Search, RefreshCcw, Send, Sparkles, Square } from 'lucide-react';
import { useToast, Toast } from '@/components/toast';
import { sseEvents } from '@/lib/sse';

interface PoetItem { name: string; dynasty: string; intro: string; degree?: number }
interface Msg { role: 'user' | 'assistant'; content: string; latencyMs?: number; sourceCount?: number }

const QUICK_QS = [
  { title: '谈一部代表作', desc: '听听诗人如何讲述自己的作品与心境', prompt: '你生平最得意的是哪部作品？' },
  { title: '求一句学诗建议', desc: '从读书、观察与炼字谈创作方法', prompt: '给后学一点学诗的建议吧' },
  { title: '聊聊诗中意象', desc: '从诗人自己的视角理解常见景物', prompt: '你的诗里最常出现什么意象？' },
];

export function PoetChatView() {
  const [poets, setPoets] = useState<PoetItem[]>([]);
  const [q, setQ] = useState('');
  const [poet, setPoet] = useState<PoetItem | null>(null);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [input, setInput] = useState('');
  const [thinking, setThinking] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const { msg, show } = useToast();

  useEffect(() => {
    fetch('/api/poets/list')
      .then((r) => r.json())
      .then(setPoets)
      .catch(() => show('诗人列表加载失败'));
    return () => abortRef.current?.abort();
  }, [show]);

  async function search() {
    try {
      const r = await fetch(`/api/poets/list?q=${encodeURIComponent(q.trim())}`);
      const list: PoetItem[] = await r.json();
      setPoets(list);
      if (!list.length) show(`未找到名为「${q.trim()}」的诗人`);
    } catch {
      show('搜索失败，请重试');
    }
  }

  function pick(p: PoetItem) {
    abortRef.current?.abort();
    setPoet(p);
    setMsgs([]);
    setInput('');
  }

  const scrollDown = () => setTimeout(() => listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: 'smooth' }), 60);

  async function send(text?: string) {
    const content = (text ?? input).trim();
    if (!poet || !content || thinking) return;
    setInput('');
    const next: Msg[] = [...msgs, { role: 'user', content }, { role: 'assistant', content: '' }];
    setMsgs(next);
    setThinking(true);
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    let acc = '';
    const updateLast = (patch: Partial<Msg>) =>
      setMsgs((prev) => prev.map((m, i) => (i === prev.length - 1 ? { ...m, ...patch } : m)));
    try {
      const r = await fetch('/api/poet-chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ poet: poet.name, message: content, history: msgs }),
        signal: ctrl.signal,
      });
      if (!r.ok || !r.body) {
        const d = await r.json().catch(() => ({}));
        throw new Error(d.error || '对话失败');
      }
      for await (const { event, data } of sseEvents(r)) {
        if (event === 'delta') {
          acc += data.text || '';
          updateLast({ content: acc });
          scrollDown();
        } else if (event === 'done') {
          updateLast({ latencyMs: data.latencyMs, sourceCount: data.sourceCount });
        } else if (event === 'error') {
          throw new Error(data.error || '对话失败');
        }
      }
    } catch (e: any) {
      if (e?.name === 'AbortError') { updateLast({ content: acc || '（已停止）' }); show('已停止对话'); return; }
      updateLast({ content: acc || `（${e?.message || '生成失败，请重试'}）` });
    } finally {
      setThinking(false);
      scrollDown();
    }
  }

  /* ---- 诗人选择 ---- */
  if (!poet) {
    return (
      <div className="space-y-6">
        <div>
          <h1 className="flex items-center gap-2 font-brush text-3xl text-ink-black">
            <MessagesSquare className="h-7 w-7 text-muted-blue" /> 诗人对话
          </h1>
          <p className="mt-1.5 font-ui text-sm text-ink-soft">
            基于诗人小传与库内作品构建人设（Persona RAG），与李白、苏轼们隔空对谈——所谈作品全部来自诗库，杜绝杜撰
          </p>
        </div>

        <div className="flex gap-2">
          <div className="relative min-w-0 flex-1">
            <span className="absolute left-4 top-1/2 -translate-y-1/2 text-ink-soft"><Search className="h-4 w-4" /></span>
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && !(e.nativeEvent as KeyboardEvent).isComposing) search(); }}
              placeholder="搜索诗人姓名，如：王维、李清照…"
              className="h-11 w-full rounded-lg border-[1.5px] border-c bg-white/70 pl-10 pr-3 font-ui text-sm outline-none transition-ink focus:border-ink-deep"
            />
          </div>
          <button onClick={search} className="h-11 shrink-0 rounded-lg px-5 font-ui text-sm font-medium transition-ink hover:-translate-y-0.5" style={{ background: 'var(--btn-grad)', color: '#fff' }}>
            搜索
          </button>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {poets.map((p) => (
            <button key={p.name} onClick={() => pick(p)} className="paper-card paper-card-hover group p-5 text-left">
              <div className="flex items-center gap-3">
                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl font-brush text-xl text-white shadow-sm" style={{ background: 'var(--brand-grad)' }}>{p.name[0]}</span>
                <span className="min-w-0 flex-1">
                  <span className="block font-brush text-2xl text-ink-deep transition-ink group-hover:text-sage">{p.name}</span>
                  <span className="mt-0.5 block font-ui text-[11px] text-ink-soft">{p.dynasty} · 点击进入对话</span>
                </span>
              </div>
              <p className="mt-3 line-clamp-3 font-ui text-[13px] leading-6 text-ink-soft">{p.intro || '暂无小传，仍可从诗库作品开始认识这位诗人。'}</p>
            </button>
          ))}
          {poets.length === 0 && (
            <p className="col-span-full py-10 text-center font-ui text-sm text-ink-soft">没有匹配的诗人，换个名字试试</p>
          )}
        </div>
        <Toast msg={msg} />
      </div>
    );
  }

  /* ---- 对话中 ---- */
  return (
    <div className="flex h-[calc(100dvh-10rem)] min-h-[560px] flex-col gap-4">
      {/* 诗人名片 */}
      <div className="paper-card flex shrink-0 flex-wrap items-center gap-4 p-4 sm:px-5">
        <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl font-brush text-2xl text-white shadow-ink" style={{ background: 'var(--brand-grad)' }}>{poet.name[0]}</span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-brush text-2xl text-ink-deep">{poet.name}</span>
            <span className="dynasty-tag dynasty-tang">{poet.dynasty}</span>
            <span className="rounded-full bg-[var(--inset)] px-2 py-0.5 font-ui text-[10px] text-ink-soft">DeepSeek · Persona RAG</span>
          </div>
          <p className="mt-1 line-clamp-2 max-w-3xl font-ui text-xs leading-5 text-ink-soft">{poet.intro || '与你对谈'}</p>
        </div>
        <button onClick={() => { abortRef.current?.abort(); setPoet(null); }} className="inline-flex items-center gap-1.5 rounded-xl border-[1.5px] border-c px-3.5 py-2 font-ui text-xs text-ink-mid transition-ink hover:bg-paper-dark">
          <RefreshCcw className="h-3.5 w-3.5" /> 切换诗人
        </button>
      </div>

      {/* 对话区 */}
      <div className="paper-card flex min-h-0 flex-1 flex-col overflow-hidden">
        <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto px-4 py-5 sm:px-6">
          <div className={`mx-auto w-full max-w-3xl ${msgs.length === 0 ? 'h-full' : 'space-y-5'}`}>
            {msgs.length === 0 && (
              <div className="flex h-full flex-col items-center justify-center py-6 text-center">
                <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--inset)] text-sage"><Sparkles className="h-5 w-5" /></span>
                <p className="mt-4 font-brush text-2xl text-ink-deep">与{poet.name}对坐一谈</p>
                <p className="mt-2 max-w-md font-ui text-sm leading-6 text-ink-soft">以诗人小传和库内作品为依据，用第一人称谈谈生平、诗作与创作心得。</p>
                <div className="mt-6 grid w-full grid-cols-1 gap-3 text-left md:grid-cols-3">
                  {QUICK_QS.map((c) => (
                    <button key={c.title} onClick={() => send(c.prompt)} className="group rounded-2xl border border-c bg-white/60 px-4 py-4 transition-ink hover:-translate-y-0.5 hover:border-sage hover:shadow-ink">
                      <span className="block font-ui text-sm font-medium text-ink-deep group-hover:text-sage">{c.title}</span>
                      <span className="mt-1.5 block font-ui text-xs leading-5 text-ink-soft">{c.desc}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
            {msgs.map((m, i) => (
              <div key={i} className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                {m.role === 'assistant' && (
                  <span className="mr-2.5 mt-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl font-brush text-sm text-white" style={{ background: 'var(--brand-grad)' }}>{poet.name[0]}</span>
                )}
                <div className={`max-w-[88%] sm:max-w-[80%] ${m.role === 'user' ? '' : 'min-w-0'}`}>
                  <div
                    className={`whitespace-pre-wrap break-words rounded-2xl px-4 py-3 font-ui ${m.role === 'user' ? 'rounded-br-md text-sm leading-6' : 'rounded-bl-md text-[15px] leading-7'}`}
                    style={m.role === 'user'
                      ? { background: 'var(--btn-bg)', color: 'var(--btn-text)' }
                      : { background: 'var(--paper-light)', border: '1px solid var(--border-light)', color: 'var(--ink-deep)' }}
                  >
                    {m.content || (thinking && i === msgs.length - 1 ? <span className="inline-block spinner spinner-ink" style={{ width: 14, height: 14 }} /> : '')}
                  </div>
                  {m.role === 'assistant' && m.content && (!thinking || i !== msgs.length - 1) && (
                    <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 px-1">
                      <span className="font-ui text-[10px] text-ink-soft">
                        {m.sourceCount !== undefined ? `小传 + ${m.sourceCount} 篇库内作品` : '诗人角色回答'}
                        {m.latencyMs !== undefined ? ` · ${(m.latencyMs / 1000).toFixed(1)}s` : ''}
                      </span>
                      <button
                        onClick={() => void navigator.clipboard.writeText(m.content).then(() => show('回答已复制')).catch(() => show('复制失败，请手动选择文字'))}
                        className="flex items-center gap-1 rounded-lg px-2 py-1 font-ui text-[11px] text-ink-soft transition-ink hover:bg-paper-dark hover:text-ink-deep"
                      >
                        <Copy className="h-3.5 w-3.5" /> 复制
                      </button>
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="shrink-0 border-t border-light p-3 sm:p-4">
          <div className="mx-auto w-full max-w-3xl">
            <div className="flex items-center gap-2 rounded-2xl border border-c bg-[var(--inset)] p-2 transition-ink focus-within:border-sage focus-within:ring-2 focus-within:ring-[rgba(107,142,123,0.1)]">
              <input
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !(e.nativeEvent as KeyboardEvent).isComposing) send();
                  if (e.key === 'Escape' && thinking) abortRef.current?.abort();
                }}
                maxLength={300}
                aria-label={`向${poet.name}提问`}
                placeholder={`向${poet.name}提问，例如：你写景物时最看重什么？`}
                className="h-11 min-w-0 flex-1 bg-transparent px-3 font-ui text-sm text-ink-deep outline-none placeholder:text-ink-soft"
              />
              <button
                onClick={() => (thinking ? abortRef.current?.abort() : send())}
                disabled={!thinking && !input.trim()}
                className="flex h-11 shrink-0 items-center gap-1.5 rounded-xl px-5 font-ui text-sm font-medium transition-ink hover:-translate-y-0.5 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:translate-y-0"
                style={thinking ? { background: 'var(--rose)', color: '#fff' } : { background: 'var(--btn-grad)', color: '#fff' }}
              >
                {thinking ? <Square className="h-3.5 w-3.5" /> : <Send className="h-4 w-4" />}
                {thinking ? '停止' : '发送'}
              </button>
            </div>
            <div className="mt-2 flex flex-wrap justify-between gap-1 px-1 font-ui text-[10px] text-ink-soft">
              <span>角色回答仅供学习体验，作品范围受诗库约束</span>
              <span>{input.length > 260 ? `${input.length} / 300 · ` : ''}Enter 发送 · Esc 停止</span>
            </div>
          </div>
        </div>
      </div>
      <Toast msg={msg} />
    </div>
  );
}
