import { db } from '@/lib/portal-db';
import { graderToken } from '@/lib/schedule-auth';
import { kindFromNote, memberFrom, weekAt, weeksFromNote, type PaymentKind } from '@/lib/payments';
import { lowScorer } from '@/lib/sleeper';

// Venmo receipts sent by the Claude Venmo routine (PORTAL_GRADER_TOKEN). The routine
// reads the commissioner's Venmo emails and sends two kinds:
// - "received": a payment to the commissioner, recorded only when it's from a league
//   member and its note is about the bet (mega, megalay, bet, re-up, boost, juice, week N);
// - "fanduel": the commissioner funding FanDuel from Venmo, recorded as a deposit.
// Everything else is skipped and not stored. The Venmo transaction ID is the record's
// ID, so sending the same receipt again changes nothing. A payment whose note names
// several weeks ("Week 13 and 15 mega's") is split evenly across them, one record per
// week: the first keeps the transaction ID, the others add "w" and the week.
type Receipt = { id?: unknown; type?: unknown; paidAt?: unknown; from?: unknown; amount?: unknown; note?: unknown };
const str = (v: unknown) => typeof v === 'string' ? v.trim() : '';

export async function POST(request: Request) {
  if (!graderToken(request)) return Response.json({ error: 'Not authorized to record payments.' }, { status: 401 });
  let body: { payments?: unknown };
  try { body = await request.json(); } catch { return Response.json({ error: 'Send JSON.' }, { status: 400 }); }
  if (!Array.isArray(body.payments) || body.payments.length > 200) return Response.json({ error: 'Send {payments: [...]} (at most 200).' }, { status: 400 });
  const settings = await db().prepare('SELECT season, active_week AS activeWeek FROM portal_settings WHERE id = 1').first<{ season: string; activeWeek: number }>();
  if (!settings) return Response.json({ error: 'League settings are unavailable.' }, { status: 503 });
  const finalized = (await db().prepare('SELECT week, finalized_at AS finalizedAt FROM weekly_cycles WHERE season = ?').bind(settings.season).all<{ week: number; finalizedAt: string }>()).results;
  const basePayers = new Map<number, string | null>();
  const basePayer = async (week: number) => {
    if (!basePayers.has(week)) basePayers.set(week, (await lowScorer(week - 1))?.member ?? null);
    return basePayers.get(week)!;
  };
  const recorded: { id: string; week: number; member: string; kind: PaymentKind; amount: number }[] = [], skipped: { id: string; reason: string }[] = [];
  const now = new Date().toISOString();
  for (const raw of body.payments as Receipt[]) {
    const id = str(raw.id), type = str(raw.type), paidAt = str(raw.paidAt), note = str(raw.note).slice(0, 200), amount = Number(raw.amount);
    const skip = (reason: string) => { skipped.push({ id: id || '(no id)', reason }); };
    if (!/^[A-Za-z0-9]{6,40}$/.test(id)) { skip('missing or invalid Venmo transaction ID'); continue; }
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?Z$/.test(paidAt)) { skip('paidAt must be an ISO time in UTC'); continue; }
    if (!Number.isFinite(amount) || amount <= 0 || amount > 10000) { skip('invalid amount'); continue; }
    let member = '', parts: { week: number; kind: PaymentKind }[] = [];
    const openWeek = weekAt(paidAt, finalized, settings.activeWeek);
    if (type === 'fanduel') parts = [{ week: openWeek, kind: 'deposit' }];
    else if (type === 'received') {
      member = memberFrom(str(raw.from));
      if (!member) { skip('not from a league member'); continue; }
      const named = weeksFromNote(note), weeks = named.length ? named : [openWeek];
      const late = weeks.find(w => w < 0 || w > settings.activeWeek);
      if (late !== undefined) { skip(`note names week ${late}, which isn't open yet`); continue; }
      const share = amount / weeks.length;
      for (const week of weeks) {
        const kind = kindFromNote(note, share, (await basePayer(week)) === member);
        if (kind) parts.push({ week, kind });
      }
      if (parts.length !== weeks.length) { skip('note is not about the bet'); continue; }
    } else { skip('type must be "received" or "fanduel"'); continue; }
    const share = Math.round(100 * amount / parts.length) / 100;
    for (const [n, { week, kind }] of parts.entries()) {
      const rowId = n ? `${id}w${week}` : id;
      const saved = await db().prepare(`INSERT INTO payments (id, season, week, member, kind, amount, note, paid_at, source, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'venmo', ?) ON CONFLICT(id) DO NOTHING`).bind(rowId, settings.season, week, member, kind, share, note, paidAt, now).run();
      if (saved.meta.changes) recorded.push({ id: rowId, week, member, kind, amount: share });
      else skip('already recorded');
    }
  }
  return Response.json({ recorded, skipped });
}
