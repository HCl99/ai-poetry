import { redirect } from 'next/navigation';

/** 原首页地址不再展示门户内容，直接进入功能工作台 */
export default function HomeRedirect() {
  redirect('/workbench');
}
