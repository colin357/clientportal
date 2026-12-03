// ============================================================================
// /api/cron/daily-texts — the admin "Daily Texts" button, sent automatically
// ----------------------------------------------------------------------------
// Vercel Cron calls this at 21:00 and 22:00 UTC every day (see vercel.json).
// Only the call that lands in the 5 PM hour in New York sends, so it follows
// daylight saving time. A dailyTextRuns/{YYYY-MM-DD} document records each
// day's send (the manual button writes it too), so nobody gets the text twice.
//
// Who gets it: every main client account with Daily Text Notifications
// enabled, a phone number, and at least one event on TOMORROW's calendar
// (the heads-up gives them the evening to review it).
// Same message as the button.
//
// Auth: requests must carry "Authorization: Bearer <CRON_SECRET>" (Vercel
// Cron adds it automatically when the CRON_SECRET env var is set).
// Manual test: GET /api/cron/daily-texts?dryRun=1 with that header lists who
// would be texted without sending; &force=1 sends outside the 5 PM hour.
// ============================================================================

import { NextRequest, NextResponse } from 'next/server';
import { collection, doc, getDoc, getDocs, setDoc } from 'firebase/firestore';
import { requireDb } from '@/lib/portalApi';
import { getClientSmsRecipients } from '@/lib/smsRecipients';

export const dynamic = 'force-dynamic';

const TZ = 'America/New_York';
const SEND_HOUR = 17;
const SIGNATURE = '\n\n- The Team at Own It Social\nhttps://portal.ownitsocial.com';

function nyNow() {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' })
      .formatToParts(new Date())
      .map((p) => [p.type, p.value])
  );
  const date = `${parts.year}-${parts.month}-${parts.day}`;
  const t = new Date(`${date}T12:00:00Z`);
  t.setUTCDate(t.getUTCDate() + 1);
  return { date, tomorrow: t.toISOString().slice(0, 10), hour: Number(parts.hour) };
}

async function sendSms(to: string, body: string): Promise<boolean> {
  const sid = process.env.TWILIO_ACCOUNT_SID;
  const token = process.env.TWILIO_AUTH_TOKEN;
  const from = process.env.TWILIO_PHONE_NUMBER;
  if (!sid || !token || !from) throw new Error('Twilio is not configured');
  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString('base64')}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({ To: to, From: from, Body: body }),
  });
  if (!res.ok) console.error('Twilio error', res.status, await res.text().catch(() => ''));
  return res.ok;
}

export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const dbResult = requireDb();
  if ('error' in dbResult) return dbResult.error;
  const { db } = dbResult;

  const params = request.nextUrl.searchParams;
  const dryRun = params.get('dryRun') === '1';
  const force = params.get('force') === '1';
  const { date, tomorrow, hour } = nyNow();

  if (hour !== SEND_HOUR && !force && !dryRun) {
    return NextResponse.json({ skipped: `It is ${hour}:00 in New York, texts go out at 5 PM.`, date });
  }

  const runRef = doc(db, 'dailyTextRuns', date);
  const prior = await getDoc(runRef);
  if (prior.exists() && !dryRun) {
    return NextResponse.json({ skipped: 'Already sent today.', date, prior: prior.data() });
  }

  const [usersSnap, eventsSnap] = await Promise.all([
    getDocs(collection(db, 'users')),
    getDocs(collection(db, 'calendarEvents')),
  ]);
  const users = usersSnap.docs.map((d) => ({ ...(d.data() as any), id: d.id }));
  const todays = eventsSnap.docs.map((d) => ({ ...(d.data() as any), id: d.id })).filter((e) => e.date === tomorrow);

  const plan = users
    .filter((u) => !u.parentClientId && u.receiveDailyTexts && getClientSmsRecipients(u).length > 0)
    .map((u) => ({ user: u, events: todays.filter((e) => e.clientId === u.id) }))
    .filter((p) => p.events.length > 0);

  if (dryRun) {
    return NextResponse.json({
      dryRun: true,
      date,
      postsFor: tomorrow,
      alreadySentToday: prior.exists(),
      clients: plan.map((p) => ({ company: p.user.companyName, posts: p.events.map((e) => e.title), phones: getClientSmsRecipients(p.user).length })),
    });
  }

  // Claim the day before sending so a second cron call can't double-send.
  await setDoc(runRef, { date, postsFor: tomorrow, source: 'cron', startedAt: new Date().toISOString(), status: 'sending' });

  let sent = 0;
  let failed = 0;
  for (const { user, events } of plan) {
    const list = events.map((e) => `- ${e.title} (${e.type})`).join('\n');
    const message = `Hi ${user.firstName}! You have ${events.length} content piece${events.length > 1 ? 's' : ''} going out tomorrow:\n\n${list}\n\nReview them in your portal (link below)!${SIGNATURE}`;
    let ok = false;
    for (const r of getClientSmsRecipients(user)) {
      try {
        if (await sendSms(r.phoneNumber, message)) ok = true;
      } catch (err) {
        console.error('Daily text failed for', user.companyName, err);
      }
    }
    if (ok) sent++;
    else failed++;
  }

  await setDoc(runRef, { date, source: 'cron', finishedAt: new Date().toISOString(), status: 'sent', clientsTexted: sent, clientsFailed: failed }, { merge: true });
  return NextResponse.json({ date, clientsTexted: sent, clientsFailed: failed });
}
