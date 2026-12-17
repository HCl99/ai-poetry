import { redirect } from 'next/navigation';
import { auth } from '@/auth';
import { prisma } from '@/lib/prisma';
import { ensureAnnotationUserIdColumn } from '@/lib/annotationLog';
import { WeeklyView } from '@/components/workbench/weekly-view';

export const dynamic = 'force-dynamic';

function jsonText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(jsonText).join('');
  if (value && typeof value === 'object') return Object.values(value).map(jsonText).join('');
  return '';
}

function sectionComplete(answer: string | null): boolean {
  if (!answer) return false;
  try {
    const sections = JSON.parse(answer) as Record<string, unknown>;
    return ['zici', 'diangu', 'qinggan', 'geli'].every(
      (key) => typeof sections[key] === 'string' && (sections[key] as string).trim().length > 0,
    );
  } catch {
    return false;
  }
}

export default async function WeeklyPage() {
  const session = await auth();
  if (!session?.user?.id) redirect('/login');
  const uid = session.user.id;
  await ensureAnnotationUserIdColumn();

  // 自然周：周一 00:00 起，排除下周边界，避免跨周重复计数
  const now = new Date();
  const mondayOffset = (now.getDay() + 6) % 7;
  const weekStart = new Date(now.getFullYear(), now.getMonth(), now.getDate() - mondayOffset);
  const weekEnd = new Date(weekStart);
  weekEnd.setDate(weekEnd.getDate() + 7);
  const weekFilter = { gte: weekStart, lt: weekEnd } as const;

  const [histories, creationCount, favoriteCount] = await Promise.all([
    prisma.history.findMany({
      where: { userId: uid, createdAt: weekFilter },
      orderBy: { createdAt: 'desc' },
    }),
    prisma.creation.count({ where: { userId: uid, createdAt: weekFilter } }),
    prisma.favorite.count({ where: { userId: uid, createdAt: weekFilter } }),
  ]);

  const studyIds = Array.from(
    new Set(histories.map((h) => h.targetId).filter((id): id is string => Boolean(id))),
  );
  const annotatedIds = Array.from(
    new Set(
      histories
        .filter((h) => h.actionType === 'annotate' && h.targetId)
        .map((h) => h.targetId as string),
    ),
  );

  // 严格个人口径：只取当前用户自己产生的注解日志。
  // 旧库首次访问时由 ensureAnnotationUserIdColumn() 补列并按历史记录保守回填。
  const logs = annotatedIds.length
    ? await prisma.annotationLog.findMany({
        where: { userId: uid, poemId: { in: annotatedIds }, createdAt: weekFilter },
        select: { poemId: true, answer: true },
      })
    : [];
  const completeByPoem = new Map<string, boolean>();
  for (const log of logs) {
    if (!log.poemId) continue;
    completeByPoem.set(log.poemId, (completeByPoem.get(log.poemId) || false) || sectionComplete(log.answer));
  }
  const annotationComplete = annotatedIds.filter((id) => completeByPoem.get(id)).length;

  // 背诵正确率：从真实闯关记录的 detail「答对 x/y 句」聚合
  let reciteCorrect = 0;
  let reciteTotal = 0;
  for (const h of histories) {
    if (h.actionType !== 'recite' || !h.detail) continue;
    const m = h.detail.match(/答对\s*(\d+)\s*\/\s*(\d+)/);
    if (!m) continue;
    reciteTotal += Number(m[2]);
    reciteCorrect += Math.min(Number(m[1]), Number(m[2]));
  }

  // 意象偏好：优先用 poem_imagery 标注；覆盖不足时回退到本周诗篇正文逐字统计
  let imageryCounts: { char: string; count: number }[] = [];
  if (studyIds.length) {
    const tagged = await prisma.poemImagery.findMany({
      where: { poemId: { in: studyIds } },
      select: { imageryChar: true },
    });
    const counter = new Map<string, number>();
    for (const row of tagged) {
      const c = row.imageryChar.trim();
      if (c) counter.set(c, (counter.get(c) || 0) + 1);
    }
    imageryCounts = Array.from(counter, ([char, count]) => ({ char, count }));

    if (imageryCounts.length === 0) {
      const [poems, imagery] = await Promise.all([
        prisma.poem.findMany({
          where: { id: { in: studyIds } },
          select: { paragraphsSimp: true, paragraphs: true },
        }),
        prisma.imagery.findMany({ orderBy: { count: 'desc' }, take: 60, select: { char: true } }),
      ]);
      const text = poems.map((p) => jsonText(p.paragraphsSimp) || jsonText(p.paragraphs)).join('\n');
      for (const { char } of imagery) {
        const n = text.split(char).length - 1;
        if (n > 0) imageryCounts.push({ char, count: n });
      }
    }
  }
  imageryCounts.sort((a, b) => b.count - a.count);

  const data = {
    weekStart: `${weekStart.getMonth() + 1}月${weekStart.getDate()}日`,
    weekEnd: `${weekEnd.getMonth() + 1}月${weekEnd.getDate()}日`,
    studyPoems: studyIds.length,
    annotatedPoems: annotatedIds.length,
    annotationComplete,
    reciteCorrect,
    reciteTotal,
    creations: creationCount,
    favorites: favoriteCount,
    imagery: imageryCounts.slice(0, 8),
    recent: histories.slice(0, 6).map((h) => ({
      title: h.title || '学习记录',
      action: h.actionType,
      at: h.createdAt.toISOString(),
    })),
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-brush text-3xl text-ink-black">研习周报</h1>
        <p className="mt-1.5 font-ui text-sm text-ink-soft">
          {data.weekStart} — {data.weekEnd} · 所有指标由本周真实学习记录现场聚合，不使用演示假数据
        </p>
      </div>
      <WeeklyView data={data} />
    </div>
  );
}
