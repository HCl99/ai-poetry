/**
 * 诗词动画的时间轴计算（纯函数，便于单测）。
 * 前端 Canvas 只负责按时间绘制：给定 t（毫秒）就能算出每句该不该出现、以什么透明度出现。
 */
export interface VideoLine {
  text: string;
  /** 该句开始淡入的时间（毫秒） */
  start: number;
  /** 该句完全落定的时间（毫秒） */
  end: number;
}

export interface VideoTimeline {
  /** 片头（题名 + 作者）停留时长 */
  introMs: number;
  /** 片尾留白 */
  tailMs: number;
  lines: VideoLine[];
  totalMs: number;
}

export interface TimelineOptions {
  introMs?: number;
  tailMs?: number;
  /** 每句最短停留（毫秒），避免二字句一闪而过 */
  minLineMs?: number;
  /** 每个汉字增加的停留（毫秒） */
  msPerChar?: number;
}

export const VIDEO_STYLES = {
  ink: {
    label: '水墨写意',
    description: '宣纸淡墨，留白与晕染',
    prompt: '中国传统水墨动画，宣纸纹理，淡墨晕染，大面积留白，墨色与淡彩，笔触自然流动',
  },
  realistic: {
    label: '写实电影',
    description: '自然光影，真实材质与景深',
    prompt: '写实古装电影质感，自然光影，真实材质，细腻景深，克制柔和的暖色调',
  },
  animation: {
    label: '东方动画',
    description: '柔和体积光，唯美国风场景',
    prompt: '东方美学三维动画，柔和体积光，细腻材质，层次丰富，唯美自然的国风场景',
  },
  kids: {
    label: '童趣启蒙',
    description: '明亮柔和，可爱角色与明确动作',
    prompt: '中国古代儿童启蒙三维卡通动画，明亮柔和的色彩，圆润可爱的角色造型，动作清晰易懂，温暖安全的自然场景，画面干净，适合儿童诗词启蒙',
  },
  rain: {
    label: '江南烟雨',
    description: '细雨薄雾，水面涟漪与湿石',
    prompt: '江南烟雨电影感，持续细雨与薄雾，湿润青石，水面涟漪，青灰冷色，空气通透',
  },
} as const;

export type VideoStyleKey = keyof typeof VIDEO_STYLES;

export function getVideoStyle(value: unknown): VideoStyleKey {
  return typeof value === 'string' && value in VIDEO_STYLES ? (value as VideoStyleKey) : 'ink';
}

export interface JourneyScene {
  id: string;
  title: string;
  subtitle: string;
  ambience: string;
  lines: string[];
}

/** 原文精选五幕；每幕独立生成，避免长文一次请求数十个视频任务。 */
export const TAOHUAYUAN_JOURNEY: {
  title: string;
  author: string;
  dynasty: string;
  anchor: string;
  scenes: JourneyScene[];
} = {
  title: '桃花源记',
  author: '陶渊明',
  dynasty: '东晋',
  anchor: '东晋武陵；同一位中年渔人，戴斗笠、穿褐色粗布衣；人物服饰与木船等道具前后一致',
  scenes: [
    {
      id: 'river',
      title: '缘溪寻源',
      subtitle: '溪水引路，落英缤纷',
      ambience: '溪水持续流淌，桃花瓣随风飘落水面，渔船缓慢前行',
      lines: [
        '晋太元中，武陵人捕鱼为业。',
        '缘溪行，忘路之远近。',
        '忽逢桃花林，夹岸数百步。',
        '中无杂树，芳草鲜美，落英缤纷。',
      ],
    },
    {
      id: 'cave',
      title: '穿山见光',
      subtitle: '山口微光，豁然开朗',
      ambience: '洞口光束轻颤，尘埃浮动，水滴落下，出洞后衣袂被微风轻拂',
      lines: [
        '林尽水源，便得一山。',
        '山有小口，仿佛若有光。',
        '便舍船，从口入。',
        '初极狭，才通人。复行数十步，豁然开朗。',
      ],
    },
    {
      id: 'village',
      title: '桃源田园',
      subtitle: '良田美池，鸡犬相闻',
      ambience: '桑叶轻摇，池水泛波，田间作物摆动，远处鸡犬活动、村民耕作',
      lines: [
        '土地平旷，屋舍俨然，有良田、美池、桑竹之属。',
        '阡陌交通，鸡犬相闻。',
        '其中往来种作，男女衣着，悉如外人。',
        '黄发垂髫，并怡然自乐。',
      ],
    },
    {
      id: 'feast',
      title: '村中设酒',
      subtitle: '村民相迎，把酒问讯',
      ambience: '炊烟袅袅，酒热蒸腾，灯火轻晃，院外竹叶随风摇动',
      lines: [
        '见渔人，乃大惊，问所从来。',
        '具答之。便要还家，设酒杀鸡作食。',
        '村中闻有此人，咸来问讯。',
        '此中人语云：不足为外人道也。',
      ],
    },
    {
      id: 'return',
      title: '寻路再迷',
      subtitle: '处处作志，终失桃源',
      ambience: '行船划开波纹，沿途树枝留下标记，山雾渐浓，最后林叶与水面渐归平静',
      lines: [
        '既出，得其船，便扶向路，处处志之。',
        '及郡下，诣太守，说如此。',
        '寻向所志，遂迷，不复得路。',
        '后遂无问津者。',
      ],
    },
  ],
};

const SENTENCE_RE = /[^，。！？；、]*[，。！？；、]|[^，。！？；、]+$/g;
const HAN_RE = /[\u4e00-\u9fff]/g;

/** 把诗词原文拆成逐句（保留句末标点），空行与纯标点行丢弃 */
export function splitPoemLines(raw: string, max = 8): string[] {
  const out: string[] = [];
  for (const line of (raw || '').split(/\n+/)) {
    const t = line.trim();
    if (!t) continue;
    const parts = t.match(SENTENCE_RE) || [t];
    for (const p of parts) {
      const q = p.trim();
      if (!q) continue;
      if (!(q.match(HAN_RE) || []).length) continue;
      out.push(q);
      if (out.length >= max) return out;
    }
  }
  return out;
}

/** 估算每句停留：汉字越多停留越久，但有下限，保证短句也看得清 */
export function lineDuration(text: string, minLineMs = 1000, msPerChar = 130): number {
  const han = (text.match(HAN_RE) || []).length;
  return Math.max(minLineMs, Math.round(han * msPerChar));
}

export function buildTimeline(lines: string[], opts: TimelineOptions = {}): VideoTimeline {
  const introMs = opts.introMs ?? 2600;
  const tailMs = opts.tailMs ?? 1400;
  const minLineMs = opts.minLineMs ?? 1000;
  const msPerChar = opts.msPerChar ?? 130;
  let t = introMs;
  const segs: VideoLine[] = lines
    .filter((l) => l.trim())
    .map((text) => {
      const dur = lineDuration(text, minLineMs, msPerChar);
      const seg = { text, start: t, end: t + dur };
      t += dur;
      return seg;
    });
  return { introMs, tailMs, lines: segs, totalMs: t + tailMs };
}

/**
 * 让时间轴与配音对齐：配音比画面长时，按比例拉长每句停留，
 * 避免「诗念完了画面还在原地」或「画面结束了声音还在响」。
 * 配音更短则保持原时间轴（画面略慢于声音可接受，反之会显得仓促）。
 */
export function fitTimelineToAudio(tl: VideoTimeline, audioMs: number): VideoTimeline {
  const need = (audioMs || 0) + 800;
  if (!tl.lines.length || need <= tl.totalMs) return tl;
  const speechTotal = tl.lines.reduce((a, l) => a + (l.end - l.start), 0);
  if (speechTotal <= 0) return tl;
  const scale = (need - tl.introMs - tl.tailMs) / speechTotal;
  let t = tl.introMs;
  const lines = tl.lines.map((l) => {
    const dur = Math.round((l.end - l.start) * scale);
    const seg = { text: l.text, start: t, end: t + dur };
    t += dur;
    return seg;
  });
  return { ...tl, lines, totalMs: t + tl.tailMs };
}

/** 某一句在时刻 t 的透明度：淡入 420ms，未到 0，当前句 1，已过句 0.55 */
export function lineOpacity(seg: VideoLine, t: number): number {
  if (t < seg.start) return 0;
  const fade = 420;
  if (t < seg.start + fade) return (t - seg.start) / fade;
  return t <= seg.end ? 1 : 0.55;
}
