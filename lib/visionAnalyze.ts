/**
 * 以图搜诗 / 以图赋诗共用的识图层：GLM-4V 严格 JSON 输出的提示词与解析。
 * 纯函数，不依赖网络与数据库，便于单测；两条链路（查库、创作）使用同一套识图口径，
 * 避免「搜诗认出的意象」与「赋诗认出的意象」出现两套标准。
 */
export interface VisionAnalysis {
  imagery: string[];
  mood: string;
  scene: string;
  keywords: string[];
}

export const VISION_SYSTEM_PROMPT = `你是古典诗词意象识别助手。只依据画面中真实可见的内容作答，严禁编造诗篇、诗句或作者。
只输出一个严格 JSON 对象，不要输出 Markdown 代码块、解释或任何多余文字：
{"imagery":["月","舟"],"mood":"清冷孤寂","scene":"月下一叶孤舟漂于江面","keywords":["夜江","孤舟","月色"]}
字段要求：
- imagery：画面中可见的古典诗词常见意象，每项 1-2 个汉字，最多 6 个，按显著程度排序；画面中确实没有时给空数组。
- mood：整体情绪氛围，不超过 8 个汉字。
- scene：一句话描述画面内容，不超过 30 个汉字。
- keywords：辅助检索关键词，最多 4 个，每个不超过 6 个汉字。`;

function textOf(v: unknown, max: number): string {
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
}

/** 剥离 ```json 代码围栏并宽松定位首个 JSON 对象，解析失败返回 null */
export function parseVisionAnalysis(raw: string): VisionAnalysis | null {
  let s = (raw || '').trim();
  s = s.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start < 0 || end <= start) return null;

  let obj: unknown;
  try {
    obj = JSON.parse(s.slice(start, end + 1));
  } catch {
    return null;
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  const o = obj as Record<string, unknown>;

  const imagery = Array.isArray(o.imagery)
    ? [
        ...new Set(
          o.imagery
            .filter((x): x is string => typeof x === 'string')
            .map((x) => x.replace(/[《》〈〉「」『』，。、；：！？\s]/g, ''))
            .filter((x) => /^[\u4e00-\u9fa5]{1,2}$/.test(x)),
        ),
      ].slice(0, 6)
    : [];
  const keywords = Array.isArray(o.keywords)
    ? [
        ...new Set(
          o.keywords
            .filter((x): x is string => typeof x === 'string')
            .map((x) => x.replace(/[《》〈〉「」『』，。、；：！？\s]/g, ''))
            .filter((x) => x.length > 0),
        ),
      ]
        .slice(0, 4)
        .map((x) => x.slice(0, 6))
    : [];

  const analysis: VisionAnalysis = {
    imagery,
    mood: textOf(o.mood, 12),
    scene: textOf(o.scene, 40),
    keywords,
  };
  // 模型未按约定字段作答（如返回说明性文字）视为解析失败；
  // 字段齐全但内容为空（画面中确无意象）则保留为空结果，由前端明确提示。
  if (!['imagery', 'mood', 'scene', 'keywords'].some((k) => k in o)) return null;
  return analysis;
}

/**
 * 把识图结果压成一段「现代文画面描述」，作为以图赋诗的创作依据。
 * 只使用画面中真实存在的场景与意象，不加入模型推测的专名或故事。
 */
export function visionSceneText(a: VisionAnalysis): string {
  const parts: string[] = [];
  if (a.scene) parts.push(`画面：${a.scene}`);
  if (a.imagery.length) parts.push(`可见意象：${a.imagery.join('、')}`);
  if (a.mood) parts.push(`情绪氛围：${a.mood}`);
  if (a.keywords.length) parts.push(`相关风物：${a.keywords.join('、')}`);
  const text = parts.join('；');
  // 兜底：识图字段全空时给一句可创作的最小场景，避免空串直接进模型臆造
  return text.length >= 6 ? text : '一幅安静的中国山水画面，远山含雾，近处无人。';
}
