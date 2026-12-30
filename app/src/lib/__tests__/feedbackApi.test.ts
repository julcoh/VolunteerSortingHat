import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { onRequestPost, type Env } from '../../../functions/api/feedback';
import { LONGEST_MESSAGE, looksLikeEmail } from '../feedback';

const env: Env = {
  FEEDBACK_TO: 'owner@example.com', FEEDBACK_FROM: 'hat@example.org', EMAIL_API_TOKEN: 'token',
  TURNSTILE_SECRET: 'secret', CLOUDFLARE_ACCOUNT_ID: 'account'
};
const good = { message: ' Lovely hat ', email: '', token: 'person', version: '0.2.036' };
const calls: { url: string; body: string }[] = [];
let person = true;
let refusal = 'invalid-input-response';
let mail: () => Response;

const post = (body: unknown, options: { env?: Env; origin?: string | null } = {}) => onRequestPost({
  request: new Request('https://hat.example/api/feedback', {
    method: 'POST',
    headers: options.origin === null ? {} : { Origin: options.origin ?? 'https://hat.example' },
    body: typeof body === 'string' ? body : JSON.stringify(body)
  }),
  env: options.env ?? env
});
const emails = () => calls.filter(c => c.url.includes('/email/')).map(c => JSON.parse(c.body));

beforeEach(() => {
  calls.length = 0;
  person = true;
  refusal = 'invalid-input-response';
  mail = () => Response.json({ success: true, result: { delivered: ['owner@example.com'], permanent_bounces: [] } });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    calls.push({ url, body: String(init.body) });
    return url.includes('siteverify') ? Response.json({ success: person, 'error-codes': person ? [] : [refusal] }) : mail();
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('sending feedback', () => {
  it('emails the owner, as plain text', async () => {
    const response = await post(good);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(emails()).toHaveLength(1);
    expect(emails()[0]).toMatchObject({ to: 'owner@example.com', from: { address: 'hat@example.org' } });
    expect(emails()[0].text).toMatch(/^Lovely hat\n/);
    expect(emails()[0]).not.toHaveProperty('html');
    expect(emails()[0]).not.toHaveProperty('reply_to');
  });

  it('makes a reply go to the sender, if they left an address', async () => {
    await post({ ...good, email: 'ana@example.net' });
    expect(emails()[0].reply_to).toBe('ana@example.net');
  });

  it('sends nothing when the bot check says no', async () => {
    person = false;
    const response = await post(good);
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ problem: 'robot' });
    expect(emails()).toEqual([]);
  });

  it('turns away anything the form could not have sent', async () => {
    const bad = [
      'not json', 'null', {}, { ...good, message: '  ' }, { ...good, message: 'x'.repeat(LONGEST_MESSAGE + 1) },
      { ...good, token: '' }, { ...good, email: 'ana' }, { ...good, email: 'a@b.co\nBcc: c@d.co' }, { ...good, message: ['a'] }
    ];
    for (const body of bad) expect((await post(body)).status).toBe(400);
    expect((await post(good, { origin: 'https://elsewhere.example' })).status).toBe(403);
    expect((await post(good, { origin: null })).status).toBe(403);
    expect(calls).toEqual([]);
  });

  it('gives a code for what went wrong, and nothing else', async () => {
    const replies: [string, () => Response][] = [
      ['email-10101', () => Response.json({ success: false, errors: [{ code: 10101, message: 'owner@example.com' }] }, { status: 401 })],
      ['email-bounced', () => Response.json({ success: true, result: { permanent_bounces: ['owner@example.com'] } })],
      ['email-http-500', () => new Response('<html>owner@example.com', { status: 500 })],
      ['email-no-answer', () => { throw new Error('owner@example.com'); }]
    ];
    for (const [code, reply] of replies) {
      mail = reply;
      const response = await post(good);
      expect(response.status).toBe(502);
      expect(await response.text()).toBe(`{"problem":"unavailable","code":"${code}"}`);
    }
  });

  it('names a setting that is missing, and shows no values', async () => {
    const response = await post(good, { env: { ...env, FEEDBACK_TO: undefined, EMAIL_API_TOKEN: '' } });
    expect(response.status).toBe(503);
    expect(await response.text()).toBe('{"problem":"unavailable","code":"setup","missing":["FEEDBACK_TO","EMAIL_API_TOKEN"]}');
    expect(calls).toEqual([]);
  });

  it('does not blame the visitor for a wrong secret', async () => {
    person = false;
    refusal = 'invalid-input-secret';
    expect(await (await post(good)).json()).toEqual({ problem: 'unavailable', code: 'check-secret' });
    expect(emails()).toEqual([]);
  });

  it('forgives a space or line break around a setting', async () => {
    await post(good, { env: { ...env, FEEDBACK_TO: ' owner@example.com\n', CLOUDFLARE_ACCOUNT_ID: 'account\n' } });
    expect(emails()[0].to).toBe('owner@example.com');
    expect(calls[1].url).toContain('/accounts/account/email/');
  });
});

it('knows an email address when it sees one', () => {
  for (const ok of ['a@b.co', 'first.last+tag@sub.example.org']) expect(looksLikeEmail(ok)).toBe(true);
  for (const no of ['a', 'a@b', 'a b@c.co', '<a@b.co>', 'a@b.co,c@d.co', `${'a'.repeat(250)}@b.co`]) expect(looksLikeEmail(no)).toBe(false);
});
