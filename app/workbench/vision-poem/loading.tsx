import { Skeleton } from '@/components/skeleton';

/** 以图赋诗骨架：上传区 + 成稿区 */
export default function VisionPoemLoading() {
  return (
    <div className="space-y-6" role="status" aria-busy="true">
      <Skeleton className="h-8 w-36" />
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="paper-card space-y-3 p-6">
          <Skeleton className="h-48 w-full" />
          <Skeleton className="h-9 w-full" />
        </div>
        <div className="paper-card space-y-3 p-6">
          <Skeleton className="h-6 w-24" />
          <Skeleton className="h-56 w-full" />
        </div>
      </div>
      <p className="font-ui text-sm text-ink-soft">正在铺纸研墨…</p>
    </div>
  );
}
