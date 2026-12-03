// ============================================================================
// Automatic client emails, sent from Outlook (Microsoft 365 via Graph API)
// ----------------------------------------------------------------------------
// Five emails per client, each sent at most once:
//
//   welcome            right when they sign up for the portal
//   onboarding_done    when they submit the onboarding form
//   social_logins      the first time they save social media logins
//   day_6              6 days after signing up
//   day_30             30 days after signing up
//
// The first three are sent the moment the client does the thing (the portal
// calls POST /api/client-emails). The daily cron (/api/cron/client-emails)
// sends day_6 and day_30, and also catches any of the first three that failed.
//
// Each send is recorded in clientEmailLog/{clientId}_{key}, which is how we
// guarantee nobody gets the same email twice. Delete that doc to resend.
//
// Only clients created on or after START_DATE get these emails, so turning
// this on doesn't blast every existing client. Override with the
// CLIENT_EMAILS_START_DATE env var (ISO date, e.g. 2026-12-03).
//
// Env vars (Azure app registration with Mail.Send *application* permission):
//   MS_TENANT_ID, MS_CLIENT_ID, MS_CLIENT_SECRET
//   MS_SENDER_EMAIL   the Outlook mailbox the emails come from
// ============================================================================

import { Firestore, doc, runTransaction, setDoc, deleteDoc } from 'firebase/firestore';

const START_DATE = process.env.CLIENT_EMAILS_START_DATE || '2026-12-03';
const PORTAL_URL = 'https://portal.ownitsocial.com';
const DAY_MS = 24 * 60 * 60 * 1000;

export type ClientEmailKey = 'welcome' | 'onboarding_done' | 'social_logins' | 'day_6' | 'day_30';

// ---------------------------------------------------------------------------
// Email copy. Edit freely: {name} is the client's first name.
// ---------------------------------------------------------------------------

type Template = { subject: string; paragraphs: string[]; button?: string };

const TEMPLATES: Record<ClientEmailKey, Template> = {
  welcome: {
    subject: 'Welcome to Own It Social!',
    paragraphs: [
      'Hi {name},',
      "Welcome to the Own It Social client portal! We're excited to start creating content for you.",
      "Your first step is your onboarding form. It takes about 10 minutes and tells us about your business, your brand and your goals, so the content we create sounds like you.",
      "While you're in the portal, add your social media logins under Settings so we can post for you.",
    ],
    button: 'Open your portal',
  },
  onboarding_done: {
    subject: 'We got your onboarding form',
    paragraphs: [
      'Hi {name},',
      "Thanks for completing your onboarding form! Our team is reviewing your answers now.",
      "Next, we'll create your first posts and put them on your content calendar. When they're ready, open each one and tap \"Looks good\" or \"Request a change\".",
      "If you haven't yet, add your social media logins under Settings so we can publish for you.",
    ],
    button: 'Go to your portal',
  },
  social_logins: {
    subject: 'Your social media logins are saved',
    paragraphs: [
      'Hi {name},',
      'Thanks for adding your social media logins. We now have what we need to publish your content.',
      "If you ever change a password or turn on two-factor authentication, please update it in the portal or let us know so posting isn't interrupted.",
    ],
    button: 'View your portal',
  },
  day_6: {
    subject: "How's your first week going?",
    paragraphs: [
      'Hi {name},',
      "You've been with us for almost a week. We wanted to check in!",
      "Take a look at your content calendar to review your upcoming posts, and browse Content Ideas for things you'd like us to create.",
      'Questions or ideas? Just reply to this email. We read every one.',
    ],
    button: 'See your calendar',
  },
  day_30: {
    subject: 'One month with Own It Social',
    paragraphs: [
      'Hi {name},',
      "It's been a month since you joined Own It Social. Thank you for trusting us with your social media!",
      "We'd love to hear how things are going. Reply to this email with anything you'd like more of, less of, or done differently.",
      'Know another business owner who could use help with social media? You can refer them right from your portal.',
    ],
    button: 'Open your portal',
  },
};

// ---------------------------------------------------------------------------
// Who is due which email
// ---------------------------------------------------------------------------

const hasSocialLogins = (u: any) =>
  !!u.socialLogins && Object.values(u.socialLogins).some((v) => typeof v === 'string' && v.trim() !== '');

// Main client accounts only (not team members), created after START_DATE, with an email.
export function isEmailableClient(u: any): boolean {
  if (!u || u.parentClientId || !u.email || !u.createdAt) return false;
  const created = Date.parse(u.createdAt);
  return !Number.isNaN(created) && created >= Date.parse(START_DATE);
}

// Calendar date in New York, so "6 days after signup" means the 6th day on
// the calendar, whatever time of day they signed up or the cron runs.
const nyDay = (ms: number) =>
  Date.parse(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(ms)));

export function dueEmailKeys(u: any, now = Date.now()): ClientEmailKey[] {
  if (!isEmailableClient(u)) return [];
  const daysSinceSignup = Math.round((nyDay(now) - nyDay(Date.parse(u.createdAt))) / DAY_MS);
  const keys: ClientEmailKey[] = ['welcome'];
  if (u.onboardingFormCompletedAt) keys.push('onboarding_done');
  if (hasSocialLogins(u)) keys.push('social_logins');
  if (daysSinceSignup >= 6) keys.push('day_6');
  if (daysSinceSignup >= 30) keys.push('day_30');
  return keys;
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function renderEmail(key: ClientEmailKey, u: any): { subject: string; html: string } {
  const t = TEMPLATES[key];
  const name = escapeHtml(String(u.firstName || '').trim() || 'there');
  const paras = t.paragraphs
    .map((p) => `<p style="margin:0 0 16px">${escapeHtml(p).replace(/\{name\}/g, name)}</p>`)
    .join('');
  const button = t.button
    ? `<p style="margin:24px 0"><a href="${PORTAL_URL}" style="background:#18181b;color:#ffffff;padding:12px 22px;border-radius:10px;text-decoration:none;font-weight:600;display:inline-block">${escapeHtml(t.button)}</a></p>`
    : '';
  const html = `<!doctype html><html><body style="margin:0;background:#f4f4f5;padding:24px 12px;font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;color:#18181b;font-size:15px;line-height:1.55">
<div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:14px;padding:28px">
${paras}${button}
<p style="margin:24px 0 0">The Team at Own It Social<br><a href="${PORTAL_URL}" style="color:#52525b">portal.ownitsocial.com</a></p>
</div></body></html>`;
  return { subject: t.subject.replace(/\{name\}/g, String(u.firstName || '').trim()), html };
}

// ---------------------------------------------------------------------------
// Outlook sending via Microsoft Graph
// ---------------------------------------------------------------------------

let cachedToken: { value: string; expires: number } | null = null;

export const isOutlookConfigured = () =>
  !!(process.env.MS_TENANT_ID && process.env.MS_CLIENT_ID && process.env.MS_CLIENT_SECRET && process.env.MS_SENDER_EMAIL);

async function getGraphToken(): Promise<string> {
  if (cachedToken && cachedToken.expires > Date.now() + 60_000) return cachedToken.value;
  const res = await fetch(`https://login.microsoftonline.com/${process.env.MS_TENANT_ID}/oauth2/v2.0/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: process.env.MS_CLIENT_ID!,
      client_secret: process.env.MS_CLIENT_SECRET!,
      scope: 'https://graph.microsoft.com/.default',
      grant_type: 'client_credentials',
    }),
  });
  if (!res.ok) throw new Error(`Microsoft sign-in failed (${res.status}): ${await res.text().catch(() => '')}`);
  const data = await res.json();
  cachedToken = { value: data.access_token, expires: Date.now() + (data.expires_in || 3600) * 1000 };
  return cachedToken.value;
}

async function sendOutlookEmail(to: string, subject: string, html: string): Promise<void> {
  if (!isOutlookConfigured()) throw new Error('Outlook is not configured (MS_* env vars missing)');
  const token = await getGraphToken();
  const sender = encodeURIComponent(process.env.MS_SENDER_EMAIL!);
  const res = await fetch(`https://graph.microsoft.com/v1.0/users/${sender}/sendMail`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      message: {
        subject,
        body: { contentType: 'HTML', content: html },
        toRecipients: [{ emailAddress: { address: to } }],
      },
      saveToSentItems: true,
    }),
  });
  if (!res.ok) throw new Error(`Outlook send failed (${res.status}): ${await res.text().catch(() => '')}`);
}

// ---------------------------------------------------------------------------
// Send everything a client is due and hasn't received yet
// ---------------------------------------------------------------------------

export async function sendDueClientEmails(db: Firestore, u: any, source: 'event' | 'cron') {
  const sent: ClientEmailKey[] = [];
  const failed: { key: ClientEmailKey; error: string }[] = [];

  for (const key of dueEmailKeys(u)) {
    const ref = doc(db, 'clientEmailLog', `${u.id}_${key}`);

    // Claim this email so a simultaneous cron run / second click can't double-send.
    const claimed = await runTransaction(db, async (tx) => {
      const snap = await tx.get(ref);
      if (snap.exists()) return false;
      tx.set(ref, { clientId: u.id, key, to: u.email, status: 'sending', source, startedAt: new Date().toISOString() });
      return true;
    });
    if (!claimed) continue;

    try {
      const { subject, html } = renderEmail(key, u);
      await sendOutlookEmail(u.email, subject, html);
      await setDoc(ref, { status: 'sent', sentAt: new Date().toISOString(), subject }, { merge: true });
      sent.push(key);
    } catch (err: any) {
      console.error(`Client email ${key} to ${u.companyName || u.id} failed`, err);
      // Release the claim so the next cron run tries again.
      await deleteDoc(ref).catch(() => {});
      failed.push({ key, error: String(err?.message || err) });
    }
  }
  return { sent, failed };
}
