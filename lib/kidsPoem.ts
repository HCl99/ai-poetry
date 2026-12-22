/**
 * 亲子启蒙 · 多版童趣诗：一次识图生成多版五言绝句，供家长挑出最好的一版再录动画。
 * 纯函数与常量集中在这里，便于单测；识图 / 创作 / 落库由 /api/kids-poem 串联。
 */
import { STYLES, type StyleDef } from './transferStyles';
import { buildTransferPrompt, type Exemplar } from './transferPrompt';
import { normalizePoem, shapeOf } from './poemShape';
import { checkMeter, meterFormFor, type MeterReport } from './meter';
import { checkPoemContent, type ContentIssues } from './transferCheck';
import { screenOutput } from './content-filter';

/** 固定使用童趣启蒙风格（五言绝句，浅白、朗朗上口，适合儿童跟读） */
export const KIDS_STYLE = STYLES.kids;

export type KidsAngle = {
  key: string;
  label: string;
  /** 注入创作 prompt 的差异化角度，保证多版之间不雷同 */
  hint: string;
  temperature: number;
};

/** 三个童趣观察角度：同一幅画写出三种不同味道，家长可对比挑选 */
export const KIDS_ANGLES: KidsAngle[] = [
  {
    key: 'scene',
    label: '眼前景物',
    hint: '这一版侧重画面里最显眼的颜色、景物与形状，让小朋友一眼就能对应上画里的东西。',
    temperature: 0.75,
  },
  {
    key: 'action',
    label: '趣味动作',
    hint: '这一版侧重画面里正在发生的小动作、小动物或风、光、水等会动的变化，写得活泼有生气。',
    temperature: 0.9,
  },
  {
    key: 'feeling',
    label: '暖暖心情',
    hint: '这一版侧重画面给人的温暖、快乐与好奇，语气像哄小朋友一样亲切明亮，不写淡淡的愁绪。',
    temperature: 0.65,
  },
];

export const KIDS_COUNT_DEFAULT = 3;
export const KIDS_COUNT_MAX = 4;

export function clampKidsCount(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return KIDS_COUNT_DEFAULT;
  return Math.max(2, Math.min(KIDS_COUNT_MAX, Math.round(n)));
}

/** 童趣专用系统提示：比通用古典创作更浅白、更阳光，但守住五言绝句的字数与押韵 */
export const KIDS_SYS =
  '你是专为小朋友写诗的AI启蒙老师。必须严格按五言绝句写 4 句、每句 5 字（不计标点），第 2、4 句押同一平声韵，只输出诗词正文、不解释。' +
  '用词浅白、具体、朗朗上口，多写孩子熟悉的自然景物、小动物与明确动作，语气温暖明亮、积极有趣；' +
  '禁止生僻字、典故、离愁别绪与「禅意」「意境」「氛围」「心灵」「治愈」等抽象现代词，禁止跨句重复同一实字。';

/** 在通用风格迁移 prompt 基础上叠加童趣角度要求 */
export function buildKidsPrompt(sceneText: string, angle: KidsAngle, s: StyleDef, exemplars: Exemplar[]): string {
  const base = buildTransferPrompt(sceneText, s, exemplars);
  return `${base}\n\n【本版创作角度】${angle.hint}\n【童趣要求】语言浅白如儿歌，简短好记，适合 3–8 岁孩子跟读；依然严格 4 句、每句 5 字、偶数句押韵。`;
}

export type VariantDraft = {
  poem: string;
  lines: string[];
  meter: MeterReport | null;
  /** 校验候选的优先级（越小越好，用于挑最好时排序） */
  rank: number;
  /** 内容校验问题（用于带原因重写） */
  issues: ContentIssues;
  angle: KidsAngle;
};

/** 规整一首童趣诗并做体裁 / 内容 / 格律校验，返回可排序的候选 */
export function evaluateKidsDraft(raw: string, angle: KidsAngle, exemplarSents: string[] = []): VariantDraft {
  const poem = normalizePoem(raw, { genre: '诗' });
  const lines = poem.split('\n').map((x) => x.trim()).filter(Boolean);
  const targetShape = KIDS_STYLE.shape.join(',');
  const shapeOk = lines.length === KIDS_STYLE.shape.length && shapeOf(lines) === targetShape;
  const issues = checkPoemContent(lines, exemplarSents);
  const meter = shapeOk ? checkMeter(lines, meterFormFor(KIDS_STYLE.shape, KIDS_STYLE.genre)) : null;
  const bad = issues.fillerLine || issues.modernWord || issues.copiedLine || issues.dupLine || issues.dupGram;
  const rank = bad ? 3 : !shapeOk ? 4 : (meter?.pass ? 0 : 1) + (issues.repeatedChar ? 1 : 0);
  return { poem, lines, meter, rank, issues, angle };
}

/** 统一 poem 文本的去重指纹（去空白与标点） */
export function poemFingerprint(poem: string): string {
  return poem.replace(/[^\u4e00-\u9fff]/g, '');
}

/**
 * 从若干候选中挑出最多 count 版：先按质量排序，再按文本去重，保证多版互不相同。
 * 只保留通过输出内容安全校验的稿件。
 */
export function pickKidsVariants(drafts: VariantDraft[], count: number): VariantDraft[] {
  const sorted = [...drafts].sort((a, b) => a.rank - b.rank);
  const seen = new Set<string>();
  const out: VariantDraft[] = [];
  for (const d of sorted) {
    if (!d.poem || !screenOutput(d.poem).ok) continue;
    const key = poemFingerprint(d.poem);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(d);
    if (out.length >= count) break;
  }
  return out;
}

/** 生成候选不合格时的带原因重写提示 */
export function kidsRewriteSuffix(d: VariantDraft): string {
  const targetShape = KIDS_STYLE.shape.join('·');
  const reasons: string[] = [];
  if (d.issues.modernWord) reasons.push(`不要出现现代词「${d.issues.modernWord}」`);
  if (d.issues.copiedLine) reasons.push('不要照抄范例句子');
  if (d.issues.dupLine) reasons.push('不要写两句一模一样的话');
  if (d.issues.dupGram) reasons.push(`「${d.issues.dupGram}」重复过多`);
  if (d.lines.length !== KIDS_STYLE.shape.length || shapeOf(d.lines) !== KIDS_STYLE.shape.join(',')) {
    reasons.push(`必须恰好 4 句、逐句字数 ${targetShape}`);
  } else if (d.issues.repeatedChar) {
    reasons.push(`「${d.issues.repeatedChar}」在两句里重复用字，请换一个景物字`);
  } else if (d.meter && !d.meter.pass) {
    reasons.push('第 2、4 句末字要押同一平声韵，注意平仄');
  }
  return reasons.length ? `【重写要求】${reasons.join('；')}。请重新独立创作，与上一版不同。` : '';
}
