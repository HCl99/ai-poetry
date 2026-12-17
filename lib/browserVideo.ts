/**
 * 浏览器端视频抽帧：上传短视频后抽取若干关键帧，交给识图模型描述画面。
 * 纯前端实现，不上传原视频，降低带宽与等待时间。
 */
export const VIDEO_ACCEPT = ['video/mp4', 'video/webm', 'video/quicktime'];
export const VIDEO_MAX_BYTES = 30 * 1024 * 1024;

function seek(video: HTMLVideoElement, t: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('视频跳帧超时')), 10000);
    video.onseeked = () => {
      clearTimeout(timer);
      resolve();
    };
    video.currentTime = t;
  });
}

export async function extractVideoFrames(file: File, count = 3, maxEdge = 1280): Promise<string[]> {
  const url = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.src = url;
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';

  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('视频读取超时')), 20000);
      video.onloadeddata = () => {
        clearTimeout(timer);
        resolve();
      };
      video.onerror = () => {
        clearTimeout(timer);
        reject(new Error('视频读取失败'));
      };
    });

    const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 1;
    const ratios = [0.15, 0.5, 0.85].slice(0, count);
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('当前浏览器不支持视频抽帧');

    const frames: string[] = [];
    for (const p of ratios) {
      const t = Math.min(Math.max(0.05, dur * p), Math.max(0.05, dur - 0.05));
      await seek(video, t);
      const vw = video.videoWidth || 1280;
      const vh = video.videoHeight || 720;
      const scale = Math.min(1, maxEdge / Math.max(vw, vh));
      canvas.width = Math.max(1, Math.round(vw * scale));
      canvas.height = Math.max(1, Math.round(vh * scale));
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      frames.push(canvas.toDataURL('image/jpeg', 0.85));
    }
    return frames;
  } finally {
    video.removeAttribute('src');
    URL.revokeObjectURL(url);
  }
}
