import { auth } from '@/auth';
import { prisma } from '@/lib/prisma';
import { checkAiRateLimit } from '@/lib/rateLimit';
import { screenInput } from '@/lib/content-filter';
import { getTextAiClient as getAiClient, TEXT_MODEL } from '@/lib/aiClient';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const client = getAiClient();

const strip = (s: string) => s.replace(/[，。？！、；：''""\s《》·\-—]/g, '');

interface Source { title: string; author: string; dynasty: string }
interface PoemRow { id: string; title: string; author: string; dynasty: string; paragraphs_simp: string | null; paragraphs: string }

/** 从正文 JSON（可能是字符串或 $queryRaw 已解析的数组）里取出包含令字的那个单句 */
function lineContaining(val: unknown, char: string): string | null {
  let arr: unknown = val;
  if (typeof val === 'string') {
    try { arr = JSON.parse(val); } catch { return null; }
  }
  if (Array.isArray(arr)) {
    for (const l of arr) {
      if (typeof l === 'string' && strip(l).includes(char)) return l;
    }
  }
  return null;
}

export async function POST(req: Request) {
  const session = await auth();
  if (!session?.user?.id) return Response.json({ error: '未登录' }, { status: 401 });
  const limited = await checkAiRateLimit(session.user.id, 'feihua', 12);
  if (limited) return limited;

  const { char, played, playerLine } = (await req.json()) as { char?: string; played?: string[]; playerLine?: string };
  if (!char || !/^[\u4e00-\u9fa5]$/.test(char)) return Response.json({ error: '令字必须是单个汉字' }, { status: 400 });
  if (!playerLine?.trim()) return Response.json({ error: '请输入诗句' }, { status: 400 });

  const screen = screenInput(playerLine);
  if (!screen.ok) return Response.json({ error: screen.reason }, { status: 400 });

  const used = (played || []).map(strip);
  const norm = strip(playerLine);

  /* ---- 硬校验 0：乱码/非法输入拦截（省 GLM 审校开销） ---- */
  if (/[\u0000-\u001f\uFFFD]/.test(playerLine)) {
    return Response.json({ valid: false, reason: '输入包含乱码或非法字符，请重新输入' });
  }
  const hanCount = (norm.match(/[\u4e00-\u9fa5]/g) || []).length;
  if (hanCount < 2) {
    return Response.json({ valid: false, reason: '请输入中文诗句（至少含两个汉字）' });
  }
  if (norm.length > 40) {
    return Response.json({ valid: false, reason: '单句过长（40 字以内），请核对后重新输入' });
  }

  /* ---- 硬校验 1：必须包含令字 ---- */
  if (!norm.includes(char)) {
    return Response.json({ valid: false, reason: `诗句中需要包含令字「${char}」` });
  }
  /* ---- 硬校验 2：不能重复 ---- */
  if (used.includes(norm)) {
    return Response.json({ valid: false, reason: '这句已经有人说过了，换一句' });
  }

  /* ---- 库内验证：全库 LIKE 精确匹配该句 ---- */
  const rows = await prisma.$queryRaw<PoemRow[]>`
    SELECT id, title, author, dynasty, paragraphs_simp, paragraphs
    FROM poems
    WHERE CONCAT(IFNULL(paragraphs_simp,''), paragraphs) LIKE ${'%' + playerLine.trim() + '%'}
    LIMIT 5`;
  let source: Source | null = null;
  let judged = false;
  if (rows.length > 0) {
    source = { title: rows[0].title, author: rows[0].author, dynasty: rows[0].dynasty };
  } else {
    /* ---- 库中未命中 → GLM 判定是否为真实古典诗句 ---- */
    try {
      const jr = await client.chat.completions.create({
        model: TEXT_MODEL,
        messages: [
          { role: 'system', content: '你是诗词审校专家，只输出 JSON，不输出任何其他文字。' },
          {
            role: 'user',
            content: `令字为「${char}」。用户给出的诗句：「${playerLine.trim().slice(0, 60)}」。请判断：(1) 是否为中国古典诗词（先秦至清代）中真实存在的诗句或广为流传的名句；(2) 该句是否包含令字「${char}」。若两项都满足输出 {"ok":true,"reason":"20字内理由"}，否则输出 {"ok":false,"reason":"20字内理由"}。`,
          },
        ],
        temperature: 0.1,
        max_tokens: 100,
      });
      const txt = jr.choices?.[0]?.message?.content || '';
      const m = txt.match(/\{[\s\S]*\}/);
      const j = m ? JSON.parse(m[0]) : { ok: false, reason: '无法核实该句真伪' };
      if (!j.ok) return Response.json({ valid: false, reason: `查无此句：${j.reason || '请确认是真实诗句'}` });
      judged = true;
    } catch {
      return Response.json({ valid: false, reason: '查无此句，请输入古籍中真实存在的诗句' });
    }
  }

  /* ---- AI 应战：从全库随机取含令字的诗句（保证真实可溯源） ---- */
  const pool = await prisma.$queryRaw<PoemRow[]>`
    SELECT id, title, author, dynasty, paragraphs_simp, paragraphs
    FROM poems
    WHERE CONCAT(IFNULL(paragraphs_simp,''), paragraphs) LIKE ${'%' + char + '%'}
    ORDER BY RAND()
    LIMIT 80`;
  const candidates: { text: string; source: Source }[] = [];
  for (const row of pool) {
    const line = lineContaining(row.paragraphs_simp ?? row.paragraphs, char);
    if (!line) continue;
    if (used.includes(strip(line))) continue;
    candidates.push({ text: line, source: { title: row.title, author: row.author, dynasty: row.dynasty } });
    if (candidates.length >= 12) break;
  }

  let aiLine: { text: string; source: Source } | null = null;
  if (candidates.length > 0) {
    aiLine = candidates[Math.floor(Math.random() * candidates.length)];
  } else {
    // AI 无句可应 → 用户获胜，记入学习历史与对战记录
    const userCount = used.length + 1;
    await Promise.all([
      prisma.history.create({
        data: {
          userId: session.user.id,
          actionType: 'feihua',
          title: `飞花令「${char}」获胜`,
          detail: `AI 无句可应 · 你共对出 ${userCount} 句`,
        },
      }),
      prisma.feihuaRecord.create({
        data: {
          userId: session.user.id,
          char,
          result: 'win',
          rounds: Math.ceil((userCount + 0) / 1),
          userLines: userCount,
          aiLines: used.length,
        },
      }),
    ]);
  }

  return Response.json({ valid: true, judged, source, aiLine });
}

/** 认输 / 结束对局时记录结果 */
export async function PUT(req: Request) {
  const session = await auth();
  if (!session?.user?.id) return Response.json({ error: '未登录' }, { status: 401 });
  const { char, result, userLines, aiLines } = (await req.json()) as { char?: string; result?: string; userLines?: number; aiLines?: number };
  if (!char || !/^[\u4e00-\u9fa5]$/.test(char)) return Response.json({ error: '令字非法' }, { status: 400 });
  if (!['win', 'lose'].includes(result || '')) return Response.json({ error: '结果非法' }, { status: 400 });
  const rec = await prisma.feihuaRecord.create({
    data: {
      userId: session.user.id,
      char,
      result: result!,
      userLines: userLines || 0,
      aiLines: aiLines || 0,
      rounds: Math.max(1, (userLines || 0)),
    },
  });
  return Response.json({ id: String(rec.id) });
}

/** 飞花令对战历史记录 */
export async function GET() {
  const session = await auth();
  if (!session?.user?.id) return Response.json({ error: '未登录' }, { status: 401 });
  const [records, agg] = await Promise.all([
    prisma.feihuaRecord.findMany({ where: { userId: session.user.id }, orderBy: { createdAt: 'desc' }, take: 20 }),
    prisma.feihuaRecord.aggregate({ where: { userId: session.user.id }, _count: { _all: true } }),
  ]);
  const wins = records.filter((r) => r.result === 'win').length;
  return Response.json({
    records: records.map((r) => ({
      id: String(r.id),
      char: r.char,
      result: r.result,
      userLines: r.userLines,
      aiLines: r.aiLines,
      rounds: r.rounds,
      createdAt: r.createdAt.toISOString(),
    })),
    stats: { total: agg._count._all, wins, winRate: agg._count._all ? Math.round((wins / agg._count._all) * 100) : 0 },
  });
}
