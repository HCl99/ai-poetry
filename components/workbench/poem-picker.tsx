'use client';

import { useEffect, useState } from 'react';
import { Loader2, Search } from 'lucide-react';

export interface PoemItem {
  id: string;
  title: string;
  author: string;
  dynasty: string;
  first: string;
  lines: string[];
}

/**
 * 诗库选择器（诗词动画等页面共用）：
 * 默认取有标签的经典篇目，支持按诗题或诗人搜索，点击即选中。
 */
export function PoemPicker({
  onSelect,
  selectedId,
}: {
  onSelect: (p: PoemItem) => void;
  selectedId?: string;
}) {
  const [q, setQ] = useState('');
  const [poems, setPoems] = useState<PoemItem[]>([]);
  const [searching, setSearching] = useState(false);

  useEffect(() => {
    void search('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function search(keyword: string) {
    setSearching(true);
    try {
      const r = await fetch(`/api/poems/list?limit=8${keyword ? `&q=${encodeURIComponent(keyword)}` : ''}`);
      const d = await r.json().catch(() => []);
      setPoems(Array.isArray(d) ? d : []);
    } catch {
      setPoems([]);
    } finally {
      setSearching(false);
    }
  }

  function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    void search(q.trim());
  }

  return (
    <div>
      <form onSubmit={onSubmit} className="flex gap-2">
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="搜诗题或诗人，如「静夜思」「王维」"
          className="h-10 w-full rounded-lg border border-c px-3 font-ui text-sm text-ink-deep outline-none transition-ink focus:border-ink-mid"
          style={{ background: 'var(--paper-light)' }}
        />
        <button
          type="submit"
          disabled={searching}
          className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-lg border border-c px-3.5 font-ui text-xs text-ink-deep transition-ink hover:border-ink-mid hover:bg-paper-dark disabled:opacity-60"
        >
          {searching ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />}
          搜索
        </button>
      </form>

      <div className="mt-3 max-h-[260px] space-y-2 overflow-y-auto pr-1">
        {poems.map((p) => {
          const active = selectedId === p.id;
          return (
            <button
              key={p.id}
              onClick={() => onSelect(p)}
              className="w-full rounded-lg border px-3 py-2.5 text-left transition-ink"
              style={
                active
                  ? { borderColor: 'var(--sage)', background: 'color-mix(in srgb, var(--sage) 9%, transparent)' }
                  : { borderColor: 'var(--border-c)', background: 'var(--inset)' }
              }
            >
              <div className="flex items-baseline justify-between gap-2">
                <span className="truncate font-serif text-sm text-ink-deep">《{p.title}》</span>
                <span className="shrink-0 font-ui text-[11px] text-ink-soft">
                  {p.dynasty} · {p.author}
                </span>
              </div>
              <p className="mt-1 line-clamp-1 font-ui text-[11px] text-ink-soft">{p.first}</p>
            </button>
          );
        })}
        {!poems.length && !searching && (
          <p className="rounded-lg px-3 py-6 text-center font-ui text-xs text-ink-soft" style={{ background: 'var(--inset)' }}>
            没有找到匹配的诗篇，换个关键词试试
          </p>
        )}
      </div>
    </div>
  );
}
