import { describe, expect, it } from 'vitest';
import { parseVisionAnalysis, visionSceneText } from '../visionAnalyze';

/** 以图搜诗 / 以图赋诗共用的识图解析：宽松定位 JSON，字段做长度与字符收敛 */
describe('parseVisionAnalysis', () => {
  it('解析标准 JSON', () => {
    const a = parseVisionAnalysis('{"imagery":["月","舟"],"mood":"清冷孤寂","scene":"月下一叶孤舟","keywords":["夜江"]}');
    expect(a).not.toBeNull();
    expect(a!.imagery).toEqual(['月', '舟']);
    expect(a!.mood).toBe('清冷孤寂');
  });

  it('剥离 ```json 代码围栏与前后说明文字', () => {
    const raw = '```json\n{"imagery":["雪"],"scene":"雪夜柴门","mood":"清寒","keywords":[]}\n```';
    expect(parseVisionAnalysis(raw)!.imagery).toEqual(['雪']);
  });

  it('意象只保留 1-2 个汉字，去重并截断到 6 个', () => {
    const a = parseVisionAnalysis(
      '{"imagery":["明月","月","江水江","舟","山","雨","雪","风"],"mood":"","scene":"","keywords":[]}',
    );
    expect(a!.imagery).toEqual(['明月', '月', '舟', '山', '雨', '雪']);
  });

  it('字段全部缺失时视为解析失败', () => {
    expect(parseVisionAnalysis('{"foo":"bar"}')).toBeNull();
    expect(parseVisionAnalysis('抱歉，我无法识别')).toBeNull();
  });

  it('字段存在但为空时保留空结果（画面确无意象）', () => {
    const a = parseVisionAnalysis('{"imagery":[],"mood":"","scene":"","keywords":[]}');
    expect(a).not.toBeNull();
    expect(a!.imagery).toEqual([]);
  });
});

describe('visionSceneText', () => {
  it('把场景、意象、情绪拼成现代文描述', () => {
    const text = visionSceneText({ imagery: ['月', '舟'], mood: '清冷', scene: '月下孤舟', keywords: ['夜江'] });
    expect(text).toContain('月下孤舟');
    expect(text).toContain('月、舟');
    expect(text).toContain('清冷');
  });

  it('识图结果全空时给出可创作的最小场景，避免空串进模型', () => {
    const text = visionSceneText({ imagery: [], mood: '', scene: '', keywords: [] });
    expect(text.length).toBeGreaterThanOrEqual(6);
  });
});
