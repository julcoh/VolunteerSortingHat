import { useEffect, useRef } from 'react';

/** Public by design: the matching secret is only in Cloudflare. */
const SITE_KEY = '0x4AAAAAAHKJNznl_EZmzON9';
/** Cloudflare's own key for testing, which always passes. */
const TEST_KEY = '1x00000000000000000000AA';
const SCRIPT = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

interface Turnstile {
  render(box: HTMLElement, options: Record<string, unknown>): string | undefined;
  remove(id: string): void;
}
declare global {
  interface Window { turnstile?: Turnstile }
}

let loading: Promise<Turnstile> | null = null;

/** Fetched the first time a form opens, so nobody else ever contacts it. */
function load(): Promise<Turnstile> {
  loading ??= new Promise<Turnstile>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = SCRIPT;
    script.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error('No bot check')));
    script.onerror = () => { script.remove(); reject(new Error('No bot check')); };
    document.head.append(script);
  }).catch(error => {
    loading = null; // So that opening the form again tries again.
    throw error;
  });
  return loading;
}

/** Cloudflare Turnstile. Hands over a token once it is satisfied, and null when that runs out. */
export function BotCheck({ dark, onToken, onFail }: {
  dark: boolean;
  onToken: (token: string | null) => void;
  onFail: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const report = useRef({ onToken, onFail });
  useEffect(() => { report.current = { onToken, onFail }; });

  useEffect(() => {
    let gone = false;
    let id: string | undefined;
    let api: Turnstile | undefined;
    load().then(turnstile => {
      if (gone || !box.current) return;
      api = turnstile;
      id = turnstile.render(box.current, {
        sitekey: ['localhost', '127.0.0.1'].includes(location.hostname) ? TEST_KEY : SITE_KEY,
        theme: dark ? 'dark' : 'light',
        size: 'flexible',
        callback: (token: string) => report.current.onToken(token),
        'expired-callback': () => report.current.onToken(null),
        'error-callback': () => { report.current.onToken(null); report.current.onFail(); return true; }
      });
    }).catch(() => { if (!gone) report.current.onFail(); });
    return () => {
      gone = true;
      if (api && id) api.remove(id);
    };
  }, [dark]);

  // As tall as the check itself, so nothing jumps when it arrives.
  return <div ref={box} className="min-h-[65px]" />;
}
