// ============================================================================
// /api/portal/comments — client review of scheduled posts
// ----------------------------------------------------------------------------
// Clients can approve a scheduled post ("Looks good") or ask for a change
// from the post popup on their calendar. The team replies from the admin
// calendar, or from scripts through this endpoint.
//
// Each calendarEvents document can carry:
//   reviewStatus  "approved" | "changes_requested" | "updated" (absent = not reviewed)
//   reviewedAt    ISO time of the last status change
//   comments      [{ id, text, action, authorName, authorRole, createdAt }]
//
// GET  — list events that have review activity. Optional filters:
//          clientId / clientEmail / companyName — one client
//          ?status=approved|changes_requested|updated|open   (open = changes_requested)
//          ?since=ISO time  — only events with a comment or status change after it
//          ?from=YYYY-MM-DD&to=YYYY-MM-DD — post date range
// POST — add a comment and/or change the status:
//          { eventId, action, text?, authorName?, authorRole? }
//          action: "approve"          (client: Looks good)
//                  "request_changes"  (client: needs a change; text required)
//                  "comment"          (anyone: note only, status unchanged; text required)
//                  "updated"          (team: change made, asks the client to look again)
//          authorRole: "client" (default) | "team"
//        A client comment texts the admin number.
// ============================================================================

import { NextRequest, NextResponse } from 'next/server';
import { arrayUnion, collection, doc, getDoc, getDocs, updateDoc } from 'firebase/firestore';
import {
  asString,
  checkApiKey,
  CLIENT_NOT_FOUND,
  isDateString,
  loadClients,
  requireDb,
  resolveClientFromQuery,
  uniqueId,
} from '@/lib/portalApi';

const ADMIN_SMS_NUMBER = '+17867882699';
const ACTIONS = ['approve', 'request_changes', 'comment', 'updated'] as const;
type Action = (typeof ACTIONS)[number];
const STATUS_FOR: Record<Action, string | null> = {
  approve: 'approved',
  request_changes: 'changes_requested',
  comment: null,
  updated: 'updated',
};

function lastActivity(ev: any): string {
  const times = [ev.reviewedAt || '', ...((ev.comments || []).map((c: any) => c.createdAt || ''))];
  return times.sort().pop() || '';
}

export async function GET(request: NextRequest) {
  const unauthorized = checkApiKey(request);
  if (unauthorized) return unauthorized;
  const dbResult = requireDb();
  if ('error' in dbResult) return dbResult.error;
  const { db } = dbResult;

  const params = request.nextUrl.searchParams;
  const lookup = await loadClients(db);
  const client = resolveClientFromQuery(lookup, params);
  if (client === null) return CLIENT_NOT_FOUND;

  const from = asString(params.get('from'));
  const to = asString(params.get('to'));
  for (const [name, value] of [['from', from], ['to', to]] as const) {
    if (value && !isDateString(value)) {
      return NextResponse.json({ error: `"${name}" must be formatted as YYYY-MM-DD.` }, { status: 400 });
    }
  }
  let status = asString(params.get('status'));
  if (status === 'open') status = 'changes_requested';
  const since = asString(params.get('since'));

  const snapshot = await getDocs(collection(db, 'calendarEvents'));
  const events = snapshot.docs
    .map((d) => ({ ...(d.data() as any), id: d.id }))
    .filter((ev) => ev.reviewStatus || (ev.comments && ev.comments.length))
    .filter((ev) => !client || ev.clientId === client.id)
    .filter((ev) => !from || ev.date >= from)
    .filter((ev) => !to || ev.date <= to)
    .filter((ev) => !status || ev.reviewStatus === status)
    .filter((ev) => !since || lastActivity(ev) > since)
    .map((ev) => ({
      eventId: ev.id,
      clientId: ev.clientId,
      companyName: lookup.byId.get(ev.clientId)?.companyName || '',
      date: ev.date,
      title: ev.title,
      contentId: ev.contentId || null,
      reviewStatus: ev.reviewStatus || null,
      reviewedAt: ev.reviewedAt || null,
      lastActivity: lastActivity(ev),
      comments: ev.comments || [],
    }))
    .sort((a, b) => a.date.localeCompare(b.date) || a.companyName.localeCompare(b.companyName));

  return NextResponse.json({ count: events.length, events });
}

export async function POST(request: NextRequest) {
  const unauthorized = checkApiKey(request);
  if (unauthorized) return unauthorized;
  const dbResult = requireDb();
  if ('error' in dbResult) return dbResult.error;
  const { db } = dbResult;

  let body: any;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Body must be JSON.' }, { status: 400 });
  }

  const eventId = asString(body?.eventId);
  const action = asString(body?.action) as Action;
  const text = asString(body?.text).slice(0, 2000);
  const authorRole = asString(body?.authorRole) === 'team' ? 'team' : 'client';
  const authorName = asString(body?.authorName).slice(0, 100) || (authorRole === 'team' ? 'Own It Social' : 'Client');

  if (!eventId) return NextResponse.json({ error: '"eventId" is required.' }, { status: 400 });
  if (!ACTIONS.includes(action)) {
    return NextResponse.json({ error: `"action" must be one of ${ACTIONS.join(', ')}.` }, { status: 400 });
  }
  if ((action === 'request_changes' || action === 'comment') && !text) {
    return NextResponse.json({ error: 'Please include what should change ("text").' }, { status: 400 });
  }

  const ref = doc(db, 'calendarEvents', eventId);
  const snap = await getDoc(ref);
  if (!snap.exists()) return NextResponse.json({ error: 'Scheduled post not found.' }, { status: 404 });
  const event = snap.data() as any;

  const now = new Date().toISOString();
  const comment = { id: uniqueId(0), text, action, authorName, authorRole, createdAt: now };
  const update: Record<string, any> = { comments: arrayUnion(comment) };
  const newStatus = STATUS_FOR[action];
  if (newStatus) {
    update.reviewStatus = newStatus;
    update.reviewedAt = now;
  }
  await updateDoc(ref, update);

  // Let the team know right away when a client weighs in.
  let smsSent = false;
  if (authorRole === 'client') {
    const lookup = await loadClients(db);
    const company = lookup.byId.get(event.clientId)?.companyName || authorName;
    const when = new Date(`${event.date}T00:00:00`).toLocaleDateString('en-US', { weekday: 'short', month: 'numeric', day: 'numeric' });
    const head =
      action === 'approve' ? `✅ ${company} approved their ${when} post "${event.title}"` :
      action === 'request_changes' ? `✏️ ${company} wants a change on their ${when} post "${event.title}"` :
      `💬 ${company} commented on their ${when} post "${event.title}"`;
    const message = text ? `${head}:\n"${text}"` : head;
    try {
      const res = await fetch(`${request.nextUrl.origin}/api/send-sms`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ to: ADMIN_SMS_NUMBER, message }),
      });
      smsSent = res.ok;
    } catch (err) {
      console.error('Comment SMS failed:', err);
    }
  }

  return NextResponse.json({
    success: true,
    eventId,
    reviewStatus: newStatus || event.reviewStatus || null,
    comment,
    smsSent,
  });
}
