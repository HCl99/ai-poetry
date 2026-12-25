'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Bot, Check, ChevronDown, Copy, Loader2, Menu, MessageCircle, Plus, Send, Sparkles, Square, Trash2, X } from 'lucide-react';
import { useToast, Toast } from '@/components/toast';
import { VoiceInputButton } from '@/components/voice-input-button';
import { sseEvents } from '@/lib/sse';

interface Related { id: string; title: string; author: string; dynasty: string; score: number | null }
interface Step { label: string; detail: string; phase?: string }
interface ChatMsg {
  role: 'user' | 'assistant';
  content: string;
  steps?: Step[];
  related?: Related[];
  citations?: string[];
  invalidCitations?: string[];
  latencyMs?: number;
  error?: string;
  stopped?: boolean;
}
interface Conversation { id: string; title: string; createdAt: string; messages: ChatMsg[] }

const STORE_KEY = 'assistant-conversations';

const QUICK_ASKS = [
  { title: '读懂《静夜思》', desc: '从明月与故乡，逐句读懂诗中情感', prompt: '李白的《静夜思》表达了怎样的情感？' },
  { title: '聊聊“明月”', desc: '看看明月意象在唐诗中的经典用法', prompt: '“明月”意象在唐诗中有哪些经典用法？' },
  { title: '写一首春日七绝', desc: '给一个主题，得到一首可修改的诗稿', prompt: '帮我写一首描写春天的七言绝句' },
  { title: '品味一个“绿”字', desc: '读懂“春风又绿江南岸”的炼字之妙', prompt: '“春风又绿江南岸”的“绿”字好在哪里？' },
  { title: '中秋主题选诗', desc: '按节日与心情，找到适合此刻的诗篇', prompt: '推荐几首适合中秋读的古诗' },
  { title: '比较苏轼与柳永', desc: '从题材、语言和气质理解两种词风', prompt: '为什么苏东坡的词风格与柳永不同？' },
];

/** Agent 工作流的四个阶段（与服务端 SSE step 事件一一对应） */
const AGENT_PHASES = [
  { key: 'understand', short: '理解', label: '理解问题' },
  { key: 'retrieve', short: '检索', label: '检索诗词知识库' },
  { key: 'rerank', short: '精排', label: 'CrossEncoder 精排' },
  { key: 'generate', short: '生成', label: '组织回答' },
];

function loadConversations(): Conversation[] {
  try {
    return JSON.parse(localStorage.getItem(STORE_KEY) || '[]');
  } catch {
    return [];
  }
}

function saveConversations(list: Conversation[]) {
  try {
    // 只保留每个会话最近 40 条消息，避免长会话把 localStorage（约 5MB）写满后静默丢失
    const slim = list.slice(0, 20).map((c) => ({ ...c, messages: c.messages.slice(-40) }));
    localStorage.setItem(STORE_KEY, JSON.stringify(slim));
  } catch (e) {
    console.warn('[assistant] 历史保存失败（可能已超出本地存储配额）', e);
  }
}

export function AssistantView() {
  const [convs, setConvs] = useState<Conversation[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMsg[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [stepsOpen, setStepsOpen] = useState<Record<number, boolean>>({});
  const [drawerOpen, setDrawerOpen] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const { msg, show } = useToast();

  useEffect(() => {
    // 仅加载会话列表到侧边栏，不自动选中任何历史会话——
    // 每次进入 AI 助手默认是「新对话」状态（欢迎页 + 快捷提问），
    // 历史会话收在左侧边栏，用户主动点击才展开
    const list = loadConversations();
    setConvs(list);
  }, []);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: busy ? 'auto' : 'smooth' });
  }, [messages, busy]);

  function persist(next: ChatMsg[], id?: string, title?: string) {
    const cid = id || activeId;
    if (!cid) return;
    setConvs((list) => {
      const idx = list.findIndex((c) => c.id === cid);
      if (idx === -1) return list;
      const copy = [...list];
      copy[idx] = { ...copy[idx], messages: next };
      saveConversations(copy);
      return copy;
    });
  }

  function newChat() {
    if (busy) return;
    setActiveId(null);
    setMessages([]);
    setStepsOpen({});
    setDrawerOpen(false);
  }

  function openConv(c: Conversation) {
    if (busy) return;
    setActiveId(c.id);
    setMessages(c.messages);
    setStepsOpen({});
    setDrawerOpen(false);
  }

  function removeConv(e: React.MouseEvent, id: string) {
    e.stopPropagation();
    const next = convs.filter((c) => c.id !== id);
    setConvs(next);
    saveConversations(next);
    if (activeId === id) newChat();
  }

  async function send(text?: string) {
    const q = (text ?? input).trim();
    if (!q || busy) return;
    setInput('');

    // 新会话：先落库
    let cid = activeId;
    let base = messages;
    if (!cid) {
      cid = `${Date.now()}`;
      const conv: Conversation = { id: cid, title: q.slice(0, 24), createdAt: new Date().toISOString(), messages: [] };
      const next = [conv, ...convs];
      setConvs(next);
      saveConversations(next);
      setActiveId(cid);
      base = [];
    }

    const history = base.filter((m) => !m.error).map((m) => ({ role: m.role, content: m.content }));
    const userMsg: ChatMsg = { role: 'user', content: q };
    const aMsg: ChatMsg = { role: 'assistant', content: '', steps: [] };
    let current: ChatMsg[] = [...base, userMsg, aMsg];
    setMessages(current);
    setBusy(true);

    const ctrl = new AbortController();
    abortRef.current = ctrl;
    try {
      const r = await fetch('/api/assistant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: q, history }),
        signal: ctrl.signal,
      });
      if (!r.ok || !r.body) {
        const d = await r.json().catch(() => ({}));
        throw new Error(d.error || '请求失败');
      }
      for await (const { event, data } of sseEvents(r)) {
        const idx = current.length - 1;
        const a = { ...current[idx] };
        if (event === 'step') a.steps = [...(a.steps || []), data];
        else if (event === 'delta') a.content += data.text || '';
        else if (event === 'meta') a.related = data.related;
        else if (event === 'done') {
          a.citations = data.citations;
          a.invalidCitations = data.invalidCitations;
          a.latencyMs = data.latencyMs;
        } else if (event === 'error') a.error = data.error || '生成失败';
        current = [...current.slice(0, idx), a];
        setMessages(current);
      }
    } catch (e: any) {
      const idx = current.length - 1;
      if (e?.name !== 'AbortError') {
        show(e?.message || '网络异常，请重试');
        current = [...current.slice(0, idx), { ...current[idx], error: e?.message || '生成失败' }];
      } else {
        // 用户主动停止：保留已生成的部分，并明确标注，避免看起来像回答被截断
        current = [...current.slice(0, idx), { ...current[idx], stopped: true }];
      }
      setMessages(current);
    } finally {
      setBusy(false);
      abortRef.current = null;
      persist(current, cid!);
    }
  }

  const active = convs.find((c) => c.id === activeId);

  return (
    <div className="relative flex h-[calc(100vh-9.5rem)] gap-5">
      {/* 移动端遮罩 */}
      {drawerOpen && (
        <button
          className="absolute inset-0 z-20 bg-black/25 md:hidden"
          onClick={() => setDrawerOpen(false)}
          aria-label="关闭会话历史"
        />
      )}
      {/* 会话历史：md 以下改为抽屉，移动端也能新建/切换会话 */}
      <aside
        className={`${drawerOpen ? 'flex' : 'hidden'} absolute inset-y-0 left-0 z-30 w-64 flex-col rounded-xl p-3 md:static md:z-auto md:flex md:w-60 md:rounded-none md:p-0`}
        style={{ background: 'var(--paper)' }}
      >
        <div className="mb-2 flex items-center justify-between md:hidden">
          <span className="font-ui text-xs text-ink-soft">会话历史</span>
          <button onClick={() => setDrawerOpen(false)} aria-label="关闭">
            <X className="h-4 w-4" />
          </button>
        </div>
        <button
          onClick={newChat}
          disabled={busy}
          className="mb-3 flex items-center justify-center gap-2 rounded-xl py-2.5 font-ui text-sm font-medium text-white transition-ink hover:-translate-y-0.5 disabled:opacity-50"
          style={{ background: 'var(--btn-grad)' }}
        >
          <Plus className="h-4 w-4" /> 新对话
        </button>
        <div className="paper-card flex min-h-0 flex-1 flex-col p-2.5">
          <div className="mb-2 flex items-center justify-between px-1.5 py-1">
            <span className="font-ui text-xs font-medium text-ink-deep">对话记录</span>
            <span className="rounded-full bg-[var(--inset)] px-2 py-0.5 font-ui text-[10px] text-ink-soft">{convs.length} / 20</span>
          </div>
          <div className="min-h-0 flex-1 space-y-1 overflow-y-auto">
            {convs.length === 0 ? (
              <div className="flex h-full min-h-32 flex-col items-center justify-center px-4 text-center">
                <MessageCircle className="mb-2 h-6 w-6 text-ink-soft opacity-60" />
                <p className="font-ui text-xs text-ink-soft">还没有对话</p>
                <p className="mt-1 font-ui text-[10px] leading-relaxed text-ink-soft">从一个推荐问题开始吧</p>
              </div>
            ) : (
              convs.map((c) => (
                <div
                  key={c.id}
                  className="group flex items-center rounded-xl transition-ink hover:bg-[rgba(107,142,123,0.08)]"
                  style={activeId === c.id ? { background: 'rgba(107,142,123,0.14)' } : undefined}
                >
                  <button onClick={() => openConv(c)} className="min-w-0 flex-1 rounded-xl px-3 py-3 text-left">
                    <span className="block truncate font-ui text-[13px] font-medium text-ink-deep">{c.title}</span>
                    <span className="mt-1 block font-ui text-[10px] text-ink-soft">
                      {new Date(c.createdAt).toLocaleDateString()} · {c.messages.filter((m) => m.role === 'user').length} 次提问
                    </span>
                  </button>
                  <button
                    onClick={(e) => removeConv(e, c.id)}
                    className="mr-2 rounded-lg p-1.5 text-ink-soft opacity-0 transition-ink hover:bg-[rgba(166,124,124,0.1)] hover:text-[#A67C7C] focus:opacity-100 group-hover:opacity-100"
                    aria-label={`删除会话：${c.title}`}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))
            )}
          </div>
          <p className="px-1.5 pb-1 pt-3 text-center font-ui text-[10px] text-ink-soft">会话保存在本机浏览器</p>
        </div>
      </aside>

      {/* 对话主区 */}
      <section className="paper-card flex min-w-0 flex-1 flex-col">
        <header className="flex items-center gap-2.5 border-b border-light px-5 py-3.5">
          <span className="flex h-9 w-9 items-center justify-center rounded-full text-white" style={{ background: 'var(--brand-grad)' }}>
            <Bot className="h-5 w-5" />
          </span>
          <div>
            <h1 className="font-ui text-base font-semibold leading-tight text-ink-deep">AI 助手</h1>
            <p className="mt-0.5 font-ui text-xs leading-tight text-ink-soft">诗词解答 · 创作灵感 · 自由交流</p>
          </div>
          <div className="ml-3 hidden items-center gap-1.5 rounded-full border border-light bg-[var(--inset)] px-2.5 py-1 font-ui text-[10px] text-ink-mid lg:flex">
            <span className="h-1.5 w-1.5 rounded-full bg-sage" /> DeepSeek · 知识库增强
          </div>
          <div className="ml-auto flex items-center gap-2">
            {active && <span className="hidden truncate font-ui text-xs text-ink-soft sm:block">{active.title}</span>}
            <button
              onClick={() => setDrawerOpen(true)}
              className="rounded-lg border border-c p-1.5 text-ink-soft transition-ink hover:text-ink-deep md:hidden"
              aria-label="打开会话历史"
            >
              <Menu className="h-4 w-4" />
            </button>
            <button
              onClick={newChat}
              disabled={busy}
              className="rounded-lg border border-c p-1.5 text-ink-soft transition-ink hover:text-ink-deep disabled:opacity-40 md:hidden"
              aria-label="新对话"
            >
              <Plus className="h-4 w-4" />
            </button>
          </div>
        </header>

        <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto px-4 py-5 sm:px-6">
          <div className={`mx-auto w-full max-w-4xl ${messages.length === 0 ? 'h-full' : 'space-y-5'}`}>
          {messages.length === 0 ? (
            <div className="flex h-full w-full flex-col items-center justify-center py-6 text-center sm:py-10">
              <span className="flex h-14 w-14 items-center justify-center rounded-2xl text-white shadow-ink" style={{ background: 'var(--brand-grad)' }}>
                <Sparkles className="h-6 w-6" />
              </span>
              <p className="mt-4 font-ui text-[11px] font-medium tracking-[0.18em] text-sage">DEEPSEEK · 诗词知识库增强</p>
              <h2 className="mt-2 font-brush text-3xl text-ink-deep">今天，想聊哪一首诗？</h2>
              <p className="mt-2 max-w-lg font-ui text-sm leading-6 text-ink-soft">可以逐句赏析、查找意象、比较诗人，也可以从一个场景开始创作。</p>
              <div className="mt-7 grid w-full max-w-2xl grid-cols-1 gap-3 text-left sm:grid-cols-2">
                {QUICK_ASKS.map((q) => (
                  <button
                    key={q.title}
                    onClick={() => send(q.prompt)}
                    className="group rounded-2xl border border-c bg-[var(--paper)] px-4 py-4 transition-ink hover:-translate-y-0.5 hover:border-sage hover:shadow-ink"
                  >
                    <span className="block font-ui text-sm font-medium text-ink-deep transition-ink group-hover:text-sage">{q.title}</span>
                    <span className="mt-1.5 block font-ui text-xs leading-5 text-ink-soft">{q.desc}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            messages.map((m, i) =>
              m.role === 'user' ? (
                <div key={i} className="flex justify-end">
                  <div className="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl rounded-br-md px-4 py-3 font-ui text-sm leading-6 text-white shadow-sm sm:max-w-[75%]" style={{ background: 'var(--btn-bg)' }}>
                    {m.content}
                  </div>
                </div>
              ) : (
                <div key={i} className="flex items-start gap-2.5">
                  <span className="mt-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--inset)] text-sage">
                    <Bot className="h-4 w-4" />
                  </span>
                  <div className="min-w-0 max-w-[92%] flex-1 space-y-2.5">
                        {/* 工作流阶段由服务端下发的 phase 字段驱动（不再匹配中文文案） */}
                        {(m.steps?.length || (busy && i === messages.length - 1)) && (() => {
                          const streaming = busy && i === messages.length - 1;
                          const phases = new Set((m.steps || []).map((s) => s.phase).filter(Boolean) as string[]);
                          const skippedRerank = phases.has('retrieved') && !phases.has('rerank');
                          const done = [
                            phases.has('understand'),
                            phases.has('retrieve'),
                            skippedRerank || phases.has('rerank'),
                            phases.has('generate') || (!streaming && !!m.content),
                          ];
                          const activeIdx = done.findIndex((d) => !d);
                          const lastStep = m.steps?.[m.steps.length - 1];
                          return (
                        <div className="rounded-xl border border-light p-2.5" style={{ background: 'var(--inset)' }}>
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-ui text-[10px] tracking-widest text-ink-soft">AGENT 工作流</span>
                            <button
                              onClick={() => setStepsOpen((s) => ({ ...s, [i]: !s[i] }))}
                              className="flex items-center gap-1 font-ui text-[10px] text-ink-soft transition-ink hover:text-ink-mid"
                              aria-expanded={!!stepsOpen[i]}
                            >
                              调用轨迹
                              <ChevronDown className={`h-3 w-3 transition-transform ${stepsOpen[i] ? 'rotate-180' : ''}`} />
                            </button>
                          </div>

                          <div className="mt-2 flex items-start">
                            {AGENT_PHASES.map((p, j) => {
                              // 精排阶段仅在真正走了 CrossEncoder 时才算完成，向量服务降级时标记为跳过
                              const skipped = j === 2 && skippedRerank;
                              const state: 'done' | 'active' | 'idle' | 'skip' = skipped
                                ? 'skip'
                                : done[j]
                                  ? 'done'
                                  : j === activeIdx && streaming
                                    ? 'active'
                                    : 'idle';
                              return (
                                <div key={p.key} className="flex min-w-0 flex-1 flex-col items-center gap-1">
                                  <span
                                    className="flex h-5 w-5 items-center justify-center rounded-full font-ui text-[10px] leading-none"
                                    title={skipped ? `${p.label} · 本次未启用（关键词降级）` : p.label}
                                    style={{
                                      background: state === 'done' ? 'rgba(107,142,123,0.16)' : state === 'active' ? 'var(--btn-bg)' : 'transparent',
                                      color: state === 'done' ? '#4E6E5D' : state === 'active' ? '#FFFFFF' : 'var(--ink-soft)',
                                      border: state === 'idle' ? '1px dashed var(--border-c)' : '1px solid transparent',
                                      opacity: state === 'skip' ? 0.45 : 1,
                                    }}
                                  >
                                    {state === 'done' ? <Check className="h-3 w-3" /> : state === 'active' ? <Loader2 className="h-3 w-3 animate-spin" /> : state === 'skip' ? '–' : j + 1}
                                  </span>
                                  <span className="truncate font-ui text-[10px] text-ink-soft">{p.short}</span>
                                </div>
                              );
                            })}
                          </div>

                          {lastStep && (
                            <p className="mt-2 truncate font-ui text-[10px] text-ink-soft">
                              {streaming ? '正在：' : '末步：'}{lastStep.label}{lastStep.detail ? ` · ${lastStep.detail}` : ''}
                            </p>
                          )}

                          {stepsOpen[i] && m.steps && (
                            <div className="mt-2 space-y-1 border-t border-light pt-2">
                              {m.steps.map((s, j) => (
                                <div key={j} className="flex gap-1.5 font-ui text-[10px] leading-relaxed text-ink-soft">
                                  <span className="shrink-0 font-mono opacity-60">{String(j + 1).padStart(2, '0')}</span>
                                  <span className="min-w-0 break-words">
                                    {s.label}{s.detail ? ` · ${s.detail}` : ''}
                                  </span>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    })()}
                    {/* 回答正文 */}
                    {m.content && (
                      <div className="rounded-2xl rounded-bl-md border border-light px-4 py-3.5" style={{ background: 'var(--inset)' }}>
                        <div className="whitespace-pre-wrap break-words font-ui text-[15px] leading-7 text-ink-deep">{m.content}</div>
                        {(!busy || i !== messages.length - 1) && (
                          <div className="mt-2 flex justify-end border-t border-light pt-2">
                            <button
                              onClick={() => void navigator.clipboard.writeText(m.content).then(() => show('回答已复制')).catch(() => show('复制失败，请手动选择文字'))}
                              className="flex items-center gap-1 rounded-lg px-2 py-1 font-ui text-[11px] text-ink-soft transition-ink hover:bg-paper-dark hover:text-ink-deep"
                            >
                              <Copy className="h-3.5 w-3.5" /> 复制回答
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                    {m.error && (
                      <div className="flex items-center gap-3 rounded-xl px-4 py-2.5 font-ui text-xs" style={{ background: 'rgba(166,124,124,0.1)', color: '#A67C7C' }}>
                        <span className="min-w-0 flex-1">{m.error}</span>
                        {(() => {
                          const prev = messages.slice(0, i).reverse().find((x) => x.role === 'user');
                          return prev ? (
                            <button
                              onClick={() => {
                                setInput(prev.content);
                                setMessages((list) => list.filter((_, k) => k !== i));
                              }}
                              className="shrink-0 rounded-full px-2.5 py-0.5 font-ui text-[10px] transition-ink"
                              style={{ border: '1px solid #A67C7C' }}
                            >
                              重试
                            </button>
                          ) : null;
                        })()}
                      </div>
                    )}
                    {m.stopped && (
                      <p className="font-ui text-[10px] text-ink-soft">已停止生成</p>
                    )}
                    {/* RAG 引用溯源 */}
                    {m.related && m.related.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-ui text-[10px] text-ink-soft">RAG 来源：</span>
                        {m.related.slice(0, 5).map((r) => (
                          <Link
                            key={r.id}
                            href={`/workbench/explore?q=${encodeURIComponent(r.title)}`}
                            title={`检索自知识库：〔${r.dynasty}〕${r.author}`}
                            className="rounded-full px-2 py-0.5 font-ui text-[10px] transition-ink hover:underline hover:underline-offset-2"
                            style={{ background: 'rgba(107,142,123,0.12)', color: '#6B8E7B' }}
                          >
                            《{r.title}》
                          </Link>
                        ))}
                      </div>
                    )}
                    {m.citations && (
                      <p className="font-ui text-[10px] text-ink-soft">
                        知识库引用 {m.citations.length} 处 · {((m.latencyMs || 0) / 1000).toFixed(1)}s
                        {m.invalidCitations && m.invalidCitations.length > 0 && (
                          <span> · 通用知识补充：{m.invalidCitations.join('、')}</span>
                        )}
                      </p>
                    )}
                  </div>
                </div>
              ),
            )
          )}
          </div>
        </div>

        {/* 输入区 */}
        <div className="border-t border-light bg-[var(--paper)] p-3 sm:p-4">
          <div className="mx-auto w-full max-w-4xl">
            <div className="flex items-end gap-2 rounded-2xl border border-c bg-[var(--inset)] p-2 transition-ink focus-within:border-sage focus-within:ring-2 focus-within:ring-[rgba(107,142,123,0.1)]">
              <VoiceInputButton
                onText={(t) => setInput((prev) => (prev ? `${prev}${t}` : t))}
                onError={show}
              />
              <textarea
                className="max-h-32 min-h-[44px] flex-1 resize-none bg-transparent px-2 py-2.5 font-ui text-sm leading-6 text-ink-deep outline-none placeholder:text-ink-soft"
                placeholder="输入问题，例如：帮我读懂《山居秋暝》…"
                aria-label="输入你的问题"
                rows={1}
                maxLength={2000}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    send();
                  }
                }}
              />
              {busy ? (
                <button onClick={() => abortRef.current?.abort()} className="flex h-[44px] items-center gap-1.5 rounded-xl px-4 font-ui text-sm font-medium text-white transition-ink" style={{ background: '#A67C7C' }}>
                  <Square className="h-3.5 w-3.5" /> 停止
                </button>
              ) : (
                <button
                  onClick={() => send()}
                  disabled={!input.trim()}
                  className="flex h-[44px] items-center gap-1.5 rounded-xl px-4 font-ui text-sm font-medium text-white transition-ink hover:-translate-y-0.5 disabled:cursor-not-allowed disabled:opacity-40"
                  style={{ background: 'var(--btn-grad)' }}
                >
                  <Send className="h-4 w-4" /> 发送
                </button>
              )}
            </div>
            <div className="mt-2 flex flex-wrap items-center justify-between gap-1 px-1 font-ui text-[10px] text-ink-soft">
              <span>诗词问题会自动检索知识库 · AI 回答仅供学习参考</span>
              <span className={input.length > 1800 ? 'text-[#A67C7C]' : ''}>{input.length > 1800 ? `${input.length} / 2000 · ` : ''}Enter 发送，Shift + Enter 换行</span>
            </div>
          </div>
        </div>
      </section>
      <Toast msg={msg} />
    </div>
  );
}
