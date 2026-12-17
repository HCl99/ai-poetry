import { getAiClient } from './aiClient';

export const WRITE_MODEL = 'glm-4.5-flash';
/** 主力模型限流时的同厂兜底：glm-4-flash 免费且更稳，质量略降但不至于整条链路失败 */
const FALLBACK_MODEL = 'glm-4-flash';

export function isOverloaded(e: any): boolean {
  const msg = String(e?.message || e);
  return msg.includes('429') || msg.includes('1305') || msg.includes('访问量过大');
}

/** 主力模型被限流后，2 分钟内直接走兜底，避免每次请求都先吃一次 429 延迟 */
let primaryBlockedUntil = 0;

/**
 * 统一创作调用：优先 glm-4.5-flash，遇到供应商限流（429 / code 1305）自动降级重试一次。
 */
export async function createChat(params: Record<string, any>, model = WRITE_MODEL): Promise<any> {
  if (model === WRITE_MODEL && Date.now() < primaryBlockedUntil) {
    return await getAiClient().chat.completions.create({ ...params, model: FALLBACK_MODEL } as any);
  }
  try {
    const resp = await getAiClient().chat.completions.create({ ...params, model } as any);
    if (model === WRITE_MODEL) primaryBlockedUntil = 0;
    return resp;
  } catch (e) {
    if (!isOverloaded(e)) throw e;
    if (model === WRITE_MODEL) primaryBlockedUntil = Date.now() + 120_000;
    console.warn(`[ai] ${model} 限流，降级到 ${FALLBACK_MODEL}`);
    return await getAiClient().chat.completions.create({ ...params, model: FALLBACK_MODEL } as any);
  }
}
