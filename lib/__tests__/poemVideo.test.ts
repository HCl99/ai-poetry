import { describe, expect, it } from 'vitest';
import {
  buildTimeline,
  fitTimelineToAudio,
  getVideoStyle,
  lineDuration,
  lineOpacity,
  splitPoemLines,
  TAOHUAYUAN_JOURNEY,
  VIDEO_STYLES,
} from '../poemVideo';

/** 诗词动画的时间轴是纯函数：前端 Canvas 只按 t 取透明度，这里不依赖浏览器环境 */
describe('splitPoemLines', () => {
  it('按句末标点拆句并保留标点', () => {
    expect(splitPoemLines('床前明月光，疑是地上霜。\n举头望明月，低头思故乡。')).toEqual([
      '床前明月光，',
      '疑是地上霜。',
      '举头望明月，',
      '低头思故乡。',
    ]);
  });

  it('丢弃空行与纯标点行', () => {
    expect(splitPoemLines('\n\n，\n。\n')).toEqual([]);
  });

  it('最多返回指定句数', () => {
    expect(splitPoemLines('一，二，三，四，五，', 3)).toHaveLength(3);
  });
});

describe('lineDuration', () => {
  it('按汉字数计时，并有最短停留', () => {
    expect(lineDuration('二', 1000, 130)).toBe(1000);
    expect(lineDuration('床前明月光，', 1000, 130)).toBe(1000);
    expect(lineDuration('一二三四五六七八九十', 1000, 130)).toBe(1300);
  });
});

describe('buildTimeline', () => {
  const tl = buildTimeline(['床前明月光，', '疑是地上霜。']);

  it('片头之后逐句推进，时间单调递增', () => {
    expect(tl.introMs).toBe(2600);
    expect(tl.lines[0].start).toBe(2600);
    expect(tl.lines[1].start).toBe(tl.lines[0].end);
    expect(tl.lines[1].end).toBeLessThan(tl.totalMs);
  });

  it('总时长包含片尾留白', () => {
    expect(tl.totalMs).toBe(tl.lines[1].end + tl.tailMs);
  });

  it('空诗句得到只有片头片尾的空时间轴', () => {
    const empty = buildTimeline([]);
    expect(empty.lines).toEqual([]);
    expect(empty.totalMs).toBe(empty.introMs + empty.tailMs);
  });
});

describe('fitTimelineToAudio', () => {
  it('配音更长时按比例拉长诗句停留', () => {
    const tl = buildTimeline(['床前明月光，', '疑是地上霜。']);
    const fitted = fitTimelineToAudio(tl, 12_000);
    expect(fitted.totalMs).toBeGreaterThan(tl.totalMs);
    expect(fitted.lines).toHaveLength(2);
    expect(fitted.lines[1].start).toBe(fitted.lines[0].end);
  });

  it('配音更短时不缩短画面', () => {
    const tl = buildTimeline(['床前明月光，', '疑是地上霜。']);
    expect(fitTimelineToAudio(tl, 1000)).toBe(tl);
  });
});

describe('lineOpacity', () => {
  const seg = { text: '床前明月光，', start: 1000, end: 2000 };

  it('未到该句时为 0，淡入后为 1，过去后变淡', () => {
    expect(lineOpacity(seg, 900)).toBe(0);
    expect(lineOpacity(seg, 1200)).toBeCloseTo(0.476, 2);
    expect(lineOpacity(seg, 1500)).toBe(1);
    expect(lineOpacity(seg, 2100)).toBe(0.55);
  });
});

describe('沉浸长卷配置', () => {
  it('支持五种视觉风格，非法值回退水墨', () => {
    expect(Object.keys(VIDEO_STYLES)).toEqual(['ink', 'realistic', 'animation', 'kids', 'rain']);
    expect(getVideoStyle('rain')).toBe('rain');
    expect(getVideoStyle('unknown')).toBe('ink');
    expect(getVideoStyle(undefined)).toBe('ink');
  });

  it('桃花源记分为五个唯一节点，每幕最多四个镜头且有环境动态', () => {
    const scenes = TAOHUAYUAN_JOURNEY.scenes;
    expect(scenes).toHaveLength(5);
    expect(new Set(scenes.map((s) => s.id)).size).toBe(5);
    for (const scene of scenes) {
      expect(scene.lines.length).toBeGreaterThan(0);
      expect(scene.lines.length).toBeLessThanOrEqual(4);
      expect(scene.ambience.length).toBeGreaterThan(0);
      expect(TAOHUAYUAN_JOURNEY.anchor).toContain('同一位中年渔人');
    }
  });
});
