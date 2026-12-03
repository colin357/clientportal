// ============================================================================
// POST /api/client-emails  { clientId }
// ----------------------------------------------------------------------------
// Called by the portal right after a client signs up, submits the onboarding
// form, or saves social media logins. Sends whichever automatic emails that
// client is now due and hasn't received (see src/lib/clientEmails.ts). The
// eligibility check reads the client's saved record, so calling this when
// nothing new happened sends nothing.
// ============================================================================

import { NextRequest, NextResponse } from 'next/server';
import { doc, getDoc } from 'firebase/firestore';
import { requireDb } from '@/lib/portalApi';
import { sendDueClientEmails } from '@/lib/clientEmails';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  const dbResult = requireDb();
  if ('error' in dbResult) return dbResult.error;
  const { db } = dbResult;

  const { clientId } = await request.json().catch(() => ({}));
  if (!clientId || typeof clientId !== 'string') {
    return NextResponse.json({ error: 'clientId is required' }, { status: 400 });
  }

  const snap = await getDoc(doc(db, 'users', clientId));
  if (!snap.exists()) return NextResponse.json({ error: 'Client not found' }, { status: 404 });

  const result = await sendDueClientEmails(db, { ...(snap.data() as any), id: snap.id }, 'event');
  return NextResponse.json(result);
}
