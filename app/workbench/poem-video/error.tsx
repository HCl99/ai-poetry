'use client';

import { RouteError } from '@/components/route-error';

export default function PoemVideoError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return <RouteError error={error} reset={reset} title="诗词动画页加载失败" />;
}
