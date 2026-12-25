import { getAiClient, getTextAiClient, TEXT_MODEL } from './aiClient';

export const WRITE_MODEL = TEXT_MODEL;
/** 智谱旗舰文本模型：分镜脚本等对视觉理解要求高的任务 */
export const GLM_TEXT_MODEL = process.env.ZHIPUAI_TEXT_MODEL || 'glm-5.4';

/** 统一文本生成：DeepSeek 不支持智谱专用 thinking 参数，调用前剔除 */
export async function createChat(params: Record<string, any>, model = WRITE_MODEL): Promise<any> {
  const { thinking: _thinking, ...compatible } = params;
  return await getTextAiClient().chat.completions.create({ ...compatible, model } as any);
}

/** 智谱 GLM-5.4 文本生成：支持 thinking 参数，用于分镜脚本等视觉理解任务 */
export async function createGlmChat(
  params: Record<string, any>,
  model = GLM_TEXT_MODEL,
  options: { timeout?: number; maxRetries?: number } = {},
): Promise<any> {
  const client = getAiClient();
  const request = { ...params, model } as any;
  // 超时/重试属于请求级选项，必须作为第二个参数传入，混进 body 会被服务端拒绝
  return await client.chat.completions.create(request, options);
}
