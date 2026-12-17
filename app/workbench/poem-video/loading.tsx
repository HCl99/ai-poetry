import { Skeleton } from '@/components/skeleton';

/** 诗词动画骨架：设置区 + 竖屏预览区 */
export default function PoemVideoLoading() {
  return (
    <div className="space-y-6" role="status" aria-busy="true">
      <Skeleton className="h-8 w-32" />
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="paper-card space-y-3 p-6">
          <Skeleton className="h-10 w-48" />
          <Skeleton className="h-40 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
        <div className="paper-card space-y-3 p-6">
          <Skeleton className="mx-auto h-[420px] w-[240px]" />
        </div>
      </div>
      <p className="font-ui text-sm text-ink-soft">正在准备画布…</p>
    </div>
  );
}
