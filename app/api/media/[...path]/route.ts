import { readFile } from 'fs/promises';
import path from 'path';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const TYPES: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
};

/**
 * 运行时生成的媒体（AI 配图、AI 分镜片段）走这里读取：
 * next start 的 public 目录以构建期清单为准，运行后新落盘的文件直接按 /creations/xx 访问会 404，
 * 而 Canvas 录屏又要求同源才能避免跨域污染，所以统一由本路由流式返回。
 */
export async function GET(req: Request, ctx: { params: { path?: string[] } }) {
  const segs = ctx.params?.path || [];
  if (!segs.length) return new Response('Not found', { status: 404 });

  const root = path.join(process.cwd(), 'public');
  const target = path.join(root, ...segs);
  const rel = path.relative(root, target);
  // 防目录穿越：只允许 public 下的文件
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    return new Response('Not found', { status: 404 });
  }

  try {
    const buf = await readFile(target);
    const ext = path.extname(target).toLowerCase();
    const type = TYPES[ext] || 'application/octet-stream';

    // 支持 HTTP Range：CogVideoX 生成的 mp4 其 moov 在文件末尾，
    // 浏览器 video 元素需要 range 请求快速 seek 元数据，否则会等待完整下载或超时
    const range = req.headers.get('range');
    if (range) {
      const m = /bytes=(\d*)-(\d*)/.exec(range);
      if (m) {
        const start = m[1] ? parseInt(m[1], 10) : 0;
        const end = m[2] ? Math.min(parseInt(m[2], 10), buf.byteLength - 1) : buf.byteLength - 1;
        if (start <= end && start < buf.byteLength) {
          const chunk = buf.subarray(start, end + 1);
          return new Response(new Uint8Array(chunk), {
            status: 206,
            headers: {
              'Content-Type': type,
              'Content-Range': `bytes ${start}-${end}/${buf.byteLength}`,
              'Content-Length': String(chunk.byteLength),
              'Accept-Ranges': 'bytes',
              'Cache-Control': 'public, max-age=86400',
            },
          });
        }
      }
    }

    return new Response(new Uint8Array(buf), {
      headers: {
        'Content-Type': type,
        'Content-Length': String(buf.byteLength),
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'public, max-age=86400',
      },
    });
  } catch {
    return new Response('Not found', { status: 404 });
  }
}
