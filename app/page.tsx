import { auth } from '@/auth';
import { redirect } from 'next/navigation';

export const dynamic = 'force-dynamic';

/** 根入口：未登录先鉴权，已登录直接进入功能工作台 */
export default async function HomePage() {
  const session = await auth();
  if (session?.user) redirect('/workbench');
  redirect('/login');
}
