// Server-side Twilio sender for the automatic client texts (task texts,
// reminders). Uses the same signature as the admin portal's texts.

import { getClientSmsRecipients } from '@/lib/smsRecipients';

export const PORTAL_URL = 'https://portal.ownitsocial.com';
export const SMS_SIGNATURE = `\n\n- The Team at Own It Social\n${PORTAL_URL}`;

export async function sendSms(to: string, body: string): Promise<boolean> {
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

// Text every number on the client's account. Returns how many went through.
export async function textClient(client: any, message: string): Promise<number> {
  let sent = 0;
  for (const r of getClientSmsRecipients(client)) {
    try {
      if (await sendSms(r.phoneNumber, `${message}${SMS_SIGNATURE}`)) sent++;
    } catch (err) {
      console.error('Text failed for', client?.companyName, err);
    }
  }
  return sent;
}

// "Fri 12/4" from YYYY-MM-DD, without timezone drift.
export function shortDate(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d, 12));
  return dt.toLocaleDateString('en-US', { weekday: 'short', month: 'numeric', day: 'numeric', timeZone: 'UTC' });
}

// Today / tomorrow and the hour in New York.
export function nyClock(now = new Date()) {
  const fmt = (d: Date) => {
    const p = Object.fromEntries(
      new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' })
        .formatToParts(d)
        .map((x) => [x.type, x.value])
    );
    return { date: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) };
  };
  const { date, hour } = fmt(now);
  const [y, m, d] = date.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + 1, 12));
  const tomorrow = t.toISOString().slice(0, 10);
  const plus = (n: number) => new Date(Date.UTC(y, m - 1, d + n, 12)).toISOString().slice(0, 10);
  return { date, tomorrow, hour, plus };
}

export function taskList(tasks: any[]): string {
  return tasks.map((t) => `- ${t.title}`).join('\n');
}
