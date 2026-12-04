// ============================================================================
// /api/cron/task-reminders — texts clients about tasks due soon
// ----------------------------------------------------------------------------
// Vercel Cron calls this at 14:00 and 15:00 UTC (see vercel.json); only the
// call that lands in the 10 AM hour in New York sends, so it follows daylight
// saving time. For every open task (status todo / in_progress) with a due
// date it sends:
//   - a "due tomorrow" text the day before   (task.reminderDayBeforeAt)
//   - a "due today" text on the due date      (task.reminderDueDayAt)
// Each flag is written once the text goes out, so a task is never reminded
// twice, and one client gets one text listing all their tasks for that day.
//
// Auth: "Authorization: Bearer <CRON_SECRET>" (Vercel Cron adds it).
// Manual test: GET ?dryRun=1 lists what would be sent; &force=1 sends
// outside the 10 AM hour.
// ============================================================================

import { NextRequest, NextResponse } from 'next/server';
import { collection, doc, getDocs, updateDoc } from 'firebase/firestore';
import { requireDb } from '@/lib/portalApi';
import { getClientSmsRecipients } from '@/lib/smsRecipients';
import { nyClock, taskList, textClient } from '@/lib/serverSms';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const SEND_HOUR = 10;
const OPEN = ['todo', 'in_progress'];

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
  const { date, tomorrow, hour } = nyClock();

  if (hour !== SEND_HOUR && !force && !dryRun) {
    return NextResponse.json({ skipped: `It is ${hour}:00 in New York, task reminders go out at 10 AM.`, date });
  }

  const [usersSnap, tasksSnap] = await Promise.all([
    getDocs(collection(db, 'users')),
    getDocs(collection(db, 'clientTasks')),
  ]);
  const users = new Map(usersSnap.docs.map((d) => [d.id, { ...(d.data() as any), id: d.id }]));
  const open = tasksSnap.docs
    .map((d) => ({ ...(d.data() as any), id: d.id }))
    .filter((t) => OPEN.includes(t.status || 'todo') && t.dueDate);

  type Batch = { client: any; kind: 'today' | 'tomorrow'; tasks: any[] };
  const batches = new Map<string, Batch>();
  for (const t of open) {
    const kind = t.dueDate === date && !t.reminderDueDayAt ? 'today'
      : t.dueDate === tomorrow && !t.reminderDayBeforeAt ? 'tomorrow' : null;
    if (!kind) continue;
    const client = users.get(t.clientId);
    if (!client || getClientSmsRecipients(client).length === 0) continue;
    const key = `${t.clientId}_${kind}`;
    if (!batches.has(key)) batches.set(key, { client, kind, tasks: [] });
    batches.get(key)!.tasks.push(t);
  }

  if (dryRun) {
    return NextResponse.json({
      dryRun: true,
      date,
      texts: Array.from(batches.values()).map((b) => ({ company: b.client.companyName, due: b.kind, tasks: b.tasks.map((t) => t.title) })),
    });
  }

  let texted = 0;
  let failed = 0;
  for (const { client, kind, tasks } of Array.from(batches.values())) {
    const n = tasks.length;
    const head = kind === 'today'
      ? `⏰ Hi ${client.firstName}! ${n === 1 ? 'This task is' : `These ${n} tasks are`} due TODAY in your portal:`
      : `📌 Hi ${client.firstName}! Friendly reminder, ${n === 1 ? 'this task is' : `these ${n} tasks are`} due tomorrow in your portal:`;
    const sent = await textClient(client, `${head}\n\n${taskList(tasks)}\n\nOpen your Tasks page here: https://portal.ownitsocial.com`);
    if (sent > 0) {
      texted++;
      const field = kind === 'today' ? 'reminderDueDayAt' : 'reminderDayBeforeAt';
      const at = new Date().toISOString();
      await Promise.all(tasks.map((t) => updateDoc(doc(db, 'clientTasks', t.id), { [field]: at })));
    } else {
      failed++;
    }
  }
  return NextResponse.json({ date, texted, failed });
}
