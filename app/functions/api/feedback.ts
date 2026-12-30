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

const answer = (status: number, body: { ok: true } | { problem: FeedbackProblem; missing?: string[] }) =>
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

async function isPerson(token: string, secret: string, ip: string | null): Promise<boolean> {
  const response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method: 'POST',
    body: new URLSearchParams({ secret, response: token, ...(ip ? { remoteip: ip } : {}) }),
    signal: AbortSignal.timeout(PATIENCE)
  });
  const result = await response.json() as { success?: boolean; 'error-codes'?: string[] };
  if (!result.success) console.error('Bot check said no', result['error-codes']);
  return result.success === true;
}

async function send(feedback: Feedback, env: Required<Env>): Promise<boolean> {
  const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/email/sending/send`, {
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
  const result = await response.json() as { success?: boolean; errors?: { code: number; message: string }[]; result?: { permanent_bounces?: string[] } };
  const sent = response.ok && result.success === true && !result.result?.permanent_bounces?.length;
  // Codes only: the message itself is not ours to keep in a log.
  if (!sent) console.error('Email was not sent', response.status, result.errors?.map(e => `${e.code} ${e.message}`));
  return sent;
}

export async function onRequestPost({ request, env }: { request: Request; env: Env }): Promise<Response> {
  if (request.headers.get('Origin') !== new URL(request.url).origin) return answer(403, { problem: 'invalid' });
  const feedback = await read(request);
  if (!feedback) return answer(400, { problem: 'invalid' });

  const { FEEDBACK_TO, FEEDBACK_FROM, EMAIL_API_TOKEN, TURNSTILE_SECRET, CLOUDFLARE_ACCOUNT_ID } = env;
  if (!FEEDBACK_TO || !FEEDBACK_FROM || !EMAIL_API_TOKEN || !TURNSTILE_SECRET || !CLOUDFLARE_ACCOUNT_ID) {
    const missing = ['FEEDBACK_TO', 'FEEDBACK_FROM', 'EMAIL_API_TOKEN', 'TURNSTILE_SECRET', 'CLOUDFLARE_ACCOUNT_ID'].filter(name => !env[name as keyof Env]);
    console.error('Not set in Cloudflare:', missing.join(', '));
    // Names only. They are public in this file already, and it saves the owner a hunt.
    return answer(503, { problem: 'unavailable', missing });
  }
  try {
    if (!await isPerson(feedback.token, TURNSTILE_SECRET, request.headers.get('CF-Connecting-IP'))) return answer(403, { problem: 'robot' });
    const sent = await send(feedback, { FEEDBACK_TO, FEEDBACK_FROM, EMAIL_API_TOKEN, TURNSTILE_SECRET, CLOUDFLARE_ACCOUNT_ID });
    return sent ? answer(200, { ok: true }) : answer(502, { problem: 'unavailable' });
  } catch (error) {
    console.error('Feedback failed', error instanceof Error ? error.name : 'unknown');
    return answer(502, { problem: 'unavailable' });
  }
}
