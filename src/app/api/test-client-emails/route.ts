// ============================================================================
// GET /api/test-client-emails?secret=<CRON_SECRET>&to=<email>&name=<first name>
// ----------------------------------------------------------------------------
// Sends all five automatic client emails to one address, through the real
// Outlook setup, so you can see exactly what clients will get. Nothing is
// recorded in clientEmailLog, so it doesn't affect any real client.
// Protected by CRON_SECRET so only the team can use it.
// ============================================================================

import { NextRequest, NextResponse } from 'next/server';
import { ClientEmailKey, renderEmail, sendOutlookEmail } from '@/lib/clientEmails';

export const dynamic = 'force-dynamic';

const KEYS: ClientEmailKey[] = ['welcome', 'onboarding_done', 'social_logins', 'day_6', 'day_30'];

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const secret = process.env.CRON_SECRET;
  if (!secret || params.get('secret') !== secret) {
    return NextResponse.json({ error: 'Unauthorized: add ?secret=<your CRON_SECRET> to the link' }, { status: 401 });
  }
  const to = (params.get('to') || '').trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
    return NextResponse.json({ error: 'Add &to=<email address> to the link' }, { status: 400 });
  }
  const firstName = (params.get('name') || 'Colin').trim();

  const results = [];
  for (const key of KEYS) {
    const { subject, html } = renderEmail(key, { firstName });
    try {
      await sendOutlookEmail(to, `[TEST] ${subject}`, html);
      results.push({ email: key, subject, sent: true });
    } catch (err: any) {
      results.push({ email: key, subject, sent: false, error: String(err?.message || err) });
    }
  }
  const allSent = results.every((r) => r.sent);
  return NextResponse.json({ to, allSent, results }, { status: allSent ? 200 : 500 });
}
