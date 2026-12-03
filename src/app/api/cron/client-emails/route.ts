// ============================================================================
// /api/cron/client-emails — daily sweep of the automatic client emails
// ----------------------------------------------------------------------------
// Vercel Cron calls this once a day (see vercel.json). It sends the 6-day and
// 30-day emails, and retries any signup / onboarding / social-logins email
// that failed when it should have gone out instantly. See
// src/lib/clientEmails.ts for the emails and rules.
//
// Auth: "Authorization: Bearer <CRON_SECRET>" (Vercel Cron adds it).
// Manual test: GET /api/cron/client-emails?dryRun=1 with that header lists
// who would get which email without sending anything.
// ============================================================================

import { NextRequest, NextResponse } from 'next/server';
import { collection, getDocs } from 'firebase/firestore';
import { requireDb } from '@/lib/portalApi';
import { dueEmailKeys, isEmailableClient, sendDueClientEmails } from '@/lib/clientEmails';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const dbResult = requireDb();
  if ('error' in dbResult) return dbResult.error;
  const { db } = dbResult;

  const [usersSnap, logSnap] = await Promise.all([
    getDocs(collection(db, 'users')),
    getDocs(collection(db, 'clientEmailLog')),
  ]);
  const alreadySent = new Set(logSnap.docs.map((d) => d.id));
  const clients = usersSnap.docs
    .map((d) => ({ ...(d.data() as any), id: d.id }))
    .filter(isEmailableClient)
    .map((u) => ({ user: u, pending: dueEmailKeys(u).filter((k) => !alreadySent.has(`${u.id}_${k}`)) }))
    .filter((c) => c.pending.length > 0);

  if (request.nextUrl.searchParams.get('dryRun') === '1') {
    return NextResponse.json({
      dryRun: true,
      clients: clients.map((c) => ({ company: c.user.companyName, email: c.user.email, wouldSend: c.pending })),
    });
  }

  const results = [];
  for (const { user } of clients) {
    const r = await sendDueClientEmails(db, user, 'cron');
    results.push({ company: user.companyName, ...r });
  }
  return NextResponse.json({
    emailsSent: results.reduce((n, r) => n + r.sent.length, 0),
    emailsFailed: results.reduce((n, r) => n + r.failed.length, 0),
    results,
  });
}
