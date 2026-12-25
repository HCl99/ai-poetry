/**
 * 浏览器端图片预处理（以图赋诗 / 视频赋诗 / 亲子启蒙共用）：
 * 上传前把最大边压到 1600px、输出 JPEG(0.85)，既降低上传体积也缩短识图耗时。
 * 仅在客户端调用，不进入服务端 bundle。
 */
export const IMAGE_ACCEPT = ['image/png', 'image/jpeg', 'image/webp'];
export const IMAGE_MAX_BYTES = 4 * 1024 * 1024;
export const IMAGE_MAX_EDGE = 1600;

export function compressImage(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => {
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, IMAGE_MAX_EDGE / Math.max(img.width, img.height));
        const w = Math.round(img.width * scale);
        const h = Math.round(img.height * scale);
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('canvas 不可用'));
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL('image/jpeg', 0.85));
      };
      img.onerror = () => reject(new Error('图片解码失败'));
      img.src = String(fr.result);
    };
    fr.onerror = () => reject(new Error('读取失败'));
    fr.readAsDataURL(file);
  });
}
