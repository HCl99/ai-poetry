import { describe, expect, it } from 'vitest';
import {
  KIDS_ANGLES,
  KIDS_STYLE,
  KIDS_SYS,
  buildKidsPrompt,
  clampKidsCount,
  evaluateKidsDraft,
  kidsRewriteSuffix,
  pickKidsVariants,
  poemFingerprint,
} from './kidsPoem';

const GOOD = '小小河边草，\n黄鹂枝上叫。\n风来花点头，\n儿童拍手笑。';
const OTHER = '白白云一朵，\n慢慢过山头。\n小鸟跟着飞，\n娃娃挥小手。';

describe('亲子启蒙 · 多版童趣诗纯逻辑', () => {
  it('固定童趣风格为五言绝句，提供三个差异化角度', () => {
    expect(KIDS_STYLE.name).toBe('童趣启蒙');
    expect(KIDS_STYLE.shape).toEqual([5, 5, 5, 5]);
    expect(KIDS_ANGLES.map((a) => a.key)).toEqual(['scene', 'action', 'feeling']);
    expect(new Set(KIDS_ANGLES.map((a) => a.temperature)).size).toBe(3);
  });

  it('clampKidsCount 限制在 2–4 版并兜底默认值', () => {
    expect(clampKidsCount(undefined)).toBe(3);
    expect(clampKidsCount('abc')).toBe(3);
    expect(clampKidsCount(1)).toBe(2);
    expect(clampKidsCount(9)).toBe(4);
    expect(clampKidsCount(3.4)).toBe(3);
  });

  it('系统提示与角度提示守住浅白、4 句 5 字与押韵约束', () => {
    expect(KIDS_SYS).toContain('4 句');
    expect(KIDS_SYS).toContain('5 字');
    expect(KIDS_SYS).toContain('押');
    const prompt = buildKidsPrompt('画面：小草与黄鹂', KIDS_ANGLES[1], KIDS_STYLE, []);
    expect(prompt).toContain(KIDS_ANGLES[1].hint);
    expect(prompt).toContain('适合 3–8 岁孩子跟读');
  });

  it('evaluateKidsDraft 对合规五言绝句给低 rank，对字数不对的稿给高 rank', () => {
    const ok = evaluateKidsDraft(GOOD, KIDS_ANGLES[0]);
    expect(ok.lines).toHaveLength(4);
    expect(ok.rank).toBeLessThanOrEqual(1);
    const bad = evaluateKidsDraft('床前明月光，疑是地上霜。', KIDS_ANGLES[0]);
    expect(bad.rank).toBeGreaterThanOrEqual(3);
  });

  it('pickKidsVariants 按质量排序并去重，数量不超过 count', () => {
    const a = evaluateKidsDraft(GOOD, KIDS_ANGLES[0]);
    const b = evaluateKidsDraft(OTHER, KIDS_ANGLES[1]);
    const dup = evaluateKidsDraft(GOOD.replace(/，/g, '，').replace(/\n/g, ''), KIDS_ANGLES[2]);
    const picked = pickKidsVariants([a, b, dup], 3);
    expect(picked).toHaveLength(2);
    expect(picked.map((p) => poemFingerprint(p.poem))).toEqual(
      expect.arrayContaining([poemFingerprint(GOOD), poemFingerprint(OTHER)]),
    );
    expect(pickKidsVariants([a, b], 2)).toHaveLength(2);
  });

  it('kidsRewriteSuffix 针对现代词与字数问题给出重写原因', () => {
    const modern = evaluateKidsDraft('手机放在桌上，\n小朋友看动画。\n妈妈喊吃饭啦，\n大家一起笑哈哈。', KIDS_ANGLES[0]);
    expect(kidsRewriteSuffix(modern)).toContain('现代词');
    const short = evaluateKidsDraft('花开了，\n鸟飞了。', KIDS_ANGLES[0]);
    expect(kidsRewriteSuffix(short)).toContain('4 句');
  });
});
