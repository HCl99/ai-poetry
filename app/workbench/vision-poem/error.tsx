'use client';

import { RouteError } from '@/components/route-error';

export default function VisionPoemError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return <RouteError error={error} reset={reset} title="以图赋诗页加载失败" />;
}
