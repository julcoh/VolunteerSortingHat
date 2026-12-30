/**
 * POST /api/feedback: checks that a person sent it, then emails it to the owner.
 *
 * The only code of this app that runs on a server. Addresses and keys live in
 * the Cloudflare Pages settings, never here: this repository is public.
 */
import { LONGEST_MESSAGE, looksLikeEmail, type Feedback, type FeedbackProblem } from '../../src/lib/feedback';

export interface Env {
  FEEDBACK_TO?: string;
  FEEDBACK_FROM?: string;
  EMAIL_API_TOKEN?: string;
  TURNSTILE_SECRET?: string;
  CLOUDFLARE_ACCOUNT_ID?: string;
}

const LONGEST_REQUEST = 20_000;
const PATIENCE = 10_000;

const answer = (status: number, body: { ok: true } | { problem: FeedbackProblem; code?: string; missing?: string[] }) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });

/** The request as feedback, or null if it is not something the form could have sent. */
async function read(request: Request): Promise<Feedback | null> {
  try {
    const raw = await request.text();
    if (raw.length > LONGEST_REQUEST) return null;
    const data = JSON.parse(raw) as Partial<Record<keyof Feedback, unknown>> | null;
    const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
    const message = text(data?.message);
    const email = text(data?.email);
    const token = text(data?.token);
    if (!message || message.length > LONGEST_MESSAGE || !token || (email && !looksLikeEmail(email))) return null;
    return { message, email, token, version: text(data?.version).replace(/[^\d.]/g, '').slice(0, 20) };
  } catch {
    return null;
  }
}

/** Null for a person, otherwise why not. */
async function checkPerson(token: string, secret: string, ip: string | null): Promise<string | null> {
  const response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method: 'POST',
    body: new URLSearchParams({ secret, response: token, ...(ip ? { remoteip: ip } : {}) }),
    signal: AbortSignal.timeout(PATIENCE)
  });
  const result = await response.json() as { success?: boolean; 'error-codes'?: string[] };
  return result.success === true ? null : result['error-codes']?.[0] ?? 'refused';
}

/** Null once sent, otherwise Cloudflare's code for what went wrong. */
async function send(feedback: Feedback, env: Required<Env>): Promise<string | null> {
  const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(env.CLOUDFLARE_ACCOUNT_ID)}/email/sending/send`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.EMAIL_API_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      to: env.FEEDBACK_TO,
      from: { address: env.FEEDBACK_FROM, name: 'Shift Sorting Hat' },
      ...(feedback.email ? { reply_to: feedback.email } : {}),
      subject: 'Shift Sorting Hat feedback',
      // Plain text only, so nothing a stranger types can act as a web page.
      text: `${feedback.message}\n\n--\nReply to: ${feedback.email || 'no address given'}\nVersion: ${feedback.version || 'unknown'}\n`
    }),
    signal: AbortSignal.timeout(PATIENCE)
  });
  const result = await response.json().catch(() => null) as {
    success?: boolean; errors?: { code?: number }[]; result?: { permanent_bounces?: string[] };
  } | null;
  if (response.ok && result?.success === true) return result.result?.permanent_bounces?.length ? 'bounced' : null;
  // The number only: the wording could repeat an address.
  return String(Number(result?.errors?.[0]?.code) || `http-${response.status}`);
}

/** Pasted values often bring a space or a line break along. */
function settings(env: Env): { ready: Required<Env>; missing: string[] } {
  const value = (name: keyof Env) => env[name]?.trim() ?? '';
  const ready = {
    FEEDBACK_TO: value('FEEDBACK_TO'),
    FEEDBACK_FROM: value('FEEDBACK_FROM'),
    EMAIL_API_TOKEN: value('EMAIL_API_TOKEN'),
    TURNSTILE_SECRET: value('TURNSTILE_SECRET'),
    CLOUDFLARE_ACCOUNT_ID: value('CLOUDFLARE_ACCOUNT_ID')
  };
  return { ready, missing: Object.entries(ready).filter(([, text]) => !text).map(([name]) => name) };
}

/** The code tells the owner where to look, and says nothing about them. Codes are listed in TECHNICAL.md. */
function fail(status: number, code: string, missing?: string[]): Response {
  console.error('Feedback was not sent:', code, ...(missing ?? []));
  return answer(status, { problem: 'unavailable', code, missing });
}

export async function onRequestPost({ request, env }: { request: Request; env: Env }): Promise<Response> {
  if (request.headers.get('Origin') !== new URL(request.url).origin) return answer(403, { problem: 'invalid' });
  const feedback = await read(request);
  if (!feedback) return answer(400, { problem: 'invalid' });
  // Names only. They are public in this file already, and it saves the owner a hunt.
  const { ready, missing } = settings(env);
  if (missing.length > 0) return fail(503, 'setup', missing);

  let step = 'check';
  try {
    const refused = await checkPerson(feedback.token, ready.TURNSTILE_SECRET, request.headers.get('CF-Connecting-IP'));
    // A wrong secret is the owner's mistake, not the visitor's.
    if (refused?.endsWith('-input-secret')) return fail(502, 'check-secret');
    if (refused) return answer(403, { problem: 'robot' });
    step = 'email';
    const failed = await send(feedback, ready);
    return failed ? fail(502, `email-${failed}`) : answer(200, { ok: true });
  } catch {
    return fail(502, `${step}-no-answer`);
  }
}
