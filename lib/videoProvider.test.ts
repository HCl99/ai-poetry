import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  resolveVideoEndpoint,
  videoHeaders,
  videoSubmitUrl,
  videoResultUrl,
  parseVideoResult,
} from './videoProvider';

const KEYS = ['VIDEO_PROVIDER', 'LOCAL_VIDEO_URL', 'LOCAL_VIDEO_MODEL', 'ZHIPUAI_BASE_URL', 'ZHIPUAI_API_KEY', 'ZHIPUAI_VIDEO_MODEL'];
const SAVED: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const k of KEYS) {
    SAVED[k] = process.env[k];
    delete process.env[k];
  }
});

afterEach(() => {
  for (const k of KEYS) {
    if (SAVED[k] === undefined) delete process.env[k];
    else process.env[k] = SAVED[k];
  }
});

describe('视频后端 provider 解析', () => {
  it('默认走云端智谱，带 Bearer 鉴权', () => {
    process.env.ZHIPUAI_API_KEY = 'k-test';
    const ep = resolveVideoEndpoint();
    expect(ep.kind).toBe('cloud');
    expect(ep.model).toBe('cogvideox-flash');
    expect(videoSubmitUrl(ep)).toBe('https://open.bigmodel.cn/api/paas/v4/videos/generations');
    expect(videoHeaders(ep).Authorization).toBe('Bearer k-test');
  });

  it('VIDEO_PROVIDER=local 时切到本地服务且不带云鉴权头', () => {
    process.env.VIDEO_PROVIDER = 'local';
    process.env.LOCAL_VIDEO_URL = 'http://127.0.0.1:8103/';
    const ep = resolveVideoEndpoint();
    expect(ep.kind).toBe('local');
    expect(ep.baseUrl).toBe('http://127.0.0.1:8103');
    expect(ep.model).toBe('cogvideox-2b-i2v');
    expect(videoResultUrl(ep, 'abc 1')).toBe('http://127.0.0.1:8103/async-result/abc%201');
    expect(videoHeaders(ep).Authorization).toBeUndefined();
  });

  it('允许自定义本地模型与地址', () => {
    process.env.VIDEO_PROVIDER = 'LOCAL';
    process.env.LOCAL_VIDEO_URL = 'http://gpu-box:8103';
    process.env.LOCAL_VIDEO_MODEL = 'wan2.1-1.3b';
    const ep = resolveVideoEndpoint();
    expect(ep.kind).toBe('local');
    expect(ep.model).toBe('wan2.1-1.3b');
    expect(videoSubmitUrl(ep)).toBe('http://gpu-box:8103/videos/generations');
  });
});

describe('视频任务结果归一化', () => {
  it('成功时提取 url 与封面', () => {
    const r = parseVideoResult({
      task_status: 'SUCCESS',
      video_result: [{ url: 'http://127.0.0.1:8103/files/a.mp4', cover_image_url: 'http://c.jpg' }],
    });
    expect(r.status).toBe('SUCCESS');
    expect(r.url).toBe('http://127.0.0.1:8103/files/a.mp4');
    expect(r.cover).toBe('http://c.jpg');
  });

  it('成功但无地址为失败', () => {
    expect(parseVideoResult({ task_status: 'SUCCESS', video_result: [] }).status).toBe('FAIL');
  });

  it('失败时透出错误信息', () => {
    const r = parseVideoResult({ status: 'FAIL', error: { message: 'CUDA OOM' } });
    expect(r.status).toBe('FAIL');
    expect(r.error).toBe('CUDA OOM');
  });

  it('处理中保持 PROCESSING', () => {
    expect(parseVideoResult({ task_status: 'PROCESSING' }).status).toBe('PROCESSING');
    expect(parseVideoResult({}).status).toBe('PROCESSING');
  });
});
