/**
 * 视频生成后端抽象：云端智谱 CogVideoX-Flash（默认）与本地开源 CogVideoX-2B-I2V（可选）。
 *
 * 本地服务 scripts/local_video_server.py 刻意实现与智谱同构的
 * POST /videos/generations + GET /async-result/{id} 契约，因此上层路由只换 baseUrl 与鉴权头，
 * 提交、轮询、缓存、落盘、前端合成全部复用，不产生第二套流程。
 */
export type VideoProviderKind = 'cloud' | 'local';

export interface VideoEndpoint {
  kind: VideoProviderKind;
  /** 不含末尾斜杠 */
  baseUrl: string;
  apiKey?: string;
  model: string;
}

export function resolveVideoEndpoint(): VideoEndpoint {
  const provider = (process.env.VIDEO_PROVIDER || 'cloud').toLowerCase().trim();
  if (provider === 'local') {
    const baseUrl = (process.env.LOCAL_VIDEO_URL || 'http://127.0.0.1:8103').replace(/\/+$/, '');
    return {
      kind: 'local',
      baseUrl,
      model: process.env.LOCAL_VIDEO_MODEL || 'cogvideox-2b-i2v',
    };
  }
  return {
    kind: 'cloud',
    baseUrl: (process.env.ZHIPUAI_BASE_URL || 'https://open.bigmodel.cn/api/paas/v4').replace(/\/+$/, ''),
    apiKey: process.env.ZHIPUAI_API_KEY,
    model: process.env.ZHIPUAI_VIDEO_MODEL || 'cogvideox-flash',
  };
}

export function videoHeaders(ep: VideoEndpoint): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (ep.apiKey) headers.Authorization = `Bearer ${ep.apiKey}`;
  return headers;
}

export function videoSubmitUrl(ep: VideoEndpoint): string {
  return `${ep.baseUrl}/videos/generations`;
}

export function videoResultUrl(ep: VideoEndpoint, id: string): string {
  return `${ep.baseUrl}/async-result/${encodeURIComponent(id)}`;
}

export interface VideoTaskResult {
  status: 'SUCCESS' | 'FAIL' | 'PROCESSING';
  url?: string;
  cover?: string;
  error?: string;
}

/** 云端与本地返回结构归一化，纯函数便于单测 */
export function parseVideoResult(d: any): VideoTaskResult {
  const status = String(d?.task_status || d?.status || '').toUpperCase();
  if (status === 'SUCCESS') {
    const first = Array.isArray(d?.video_result) ? d.video_result[0] : d?.video_result;
    const url = first?.url ? String(first.url) : undefined;
    if (!url) return { status: 'FAIL', error: '视频任务成功但未返回地址' };
    return { status: 'SUCCESS', url, cover: first?.cover_image_url ? String(first.cover_image_url) : '' };
  }
  if (status === 'FAIL') {
    return { status: 'FAIL', error: String(d?.error?.message || d?.error || '视频生成失败') };
  }
  return { status: 'PROCESSING' };
}
