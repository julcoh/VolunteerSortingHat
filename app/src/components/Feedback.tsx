import { Send } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { LONGEST_EMAIL, LONGEST_MESSAGE, type Feedback, type FeedbackProblem } from '../lib/feedback';
import { VERSION } from '../version';
import { BotCheck } from './BotCheck';
import { Button, Dialog, Field, Notice } from './ui';

type Problem = FeedbackProblem | 'offline' | 'blocked';

const PROBLEMS: Record<Problem, string> = {
  invalid: 'Check your message and email address, then try again.',
  robot: 'The bot check did not pass. Please try again.',
  unavailable: 'Your message could not be sent right now. Please try again later.',
  offline: 'Your message could not be sent. Check your connection and try again.',
  blocked: 'The bot check could not load. An ad blocker may be stopping it.'
};

interface Failure { problem: Problem; code?: string }

async function post(feedback: Feedback): Promise<Failure | null> {
  try {
    const response = await fetch('/api/feedback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(feedback)
    });
    const result = await response.json().catch(() => ({})) as { ok?: boolean; problem?: FeedbackProblem; code?: string };
    if (response.ok && result.ok) return null;
    return { problem: result.problem && result.problem in PROBLEMS ? result.problem : 'unavailable', code: result.code };
  } catch {
    return { problem: 'offline' };
  }
}

/** The way to write to whoever runs this, without showing their address. */
export function FeedbackLink({ dark }: { dark: boolean }) {
  // Kept here rather than in the form, so closing it by accident loses nothing.
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState('');
  const [email, setEmail] = useState('');
  const [token, setToken] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<'writing' | 'sending' | 'sent'>('writing');
  const [problem, setProblem] = useState<Failure | null>(null);

  const show = () => {
    setProblem(null);
    if (state === 'sent') setState('writing');
    setOpen(true);
  };
  const close = () => {
    setOpen(false);
    setToken(null);
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!token || state === 'sending') return;
    setState('sending');
    setProblem(null);
    const failed = await post({ message, email, token, version: VERSION });
    if (failed) {
      setState('writing');
      setProblem(failed);
      // Each token works once, so another go needs a new check.
      setToken(null);
      setAttempt(n => n + 1);
    } else {
      setState('sent');
      setMessage('');
    }
  };

  return (
    <>
      <button type="button" onClick={show} className="underline underline-offset-2 hover:text-ink">Send feedback</button>
      {open && (
        <Dialog title="Send feedback" onClose={close}>
          <div className="text-base text-ink">
            {state === 'sent' ? (
              <div className="space-y-4">
                <Notice tone="good" live title="Sent. Thank you!" />
                <div className="flex justify-end"><Button look="primary" autoFocus onClick={close}>Done</Button></div>
              </div>
            ) : (
              <form onSubmit={submit} className="space-y-4">
                <Field label="Message">
                  {ids => (
                    <textarea
                      id={ids.id} required rows={5} maxLength={LONGEST_MESSAGE} value={message}
                      onChange={e => setMessage(e.target.value)} className="input block h-auto w-full py-2"
                    />
                  )}
                </Field>
                <Field label="Email (optional)" hint="Only if you would like a reply">
                  {ids => (
                    <input
                      id={ids.id} aria-describedby={ids.describedBy} type="email" autoComplete="email" maxLength={LONGEST_EMAIL}
                      value={email} onChange={e => setEmail(e.target.value)} className="input w-full"
                    />
                  )}
                </Field>
                <BotCheck key={attempt} dark={dark} onToken={setToken} onFail={() => setProblem({ problem: 'blocked' })} />
                {problem && <Notice tone="bad" live title={PROBLEMS[problem.problem]}>{problem.code && `Code: ${problem.code}`}</Notice>}
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <p className="min-w-0 flex-1 basis-40 text-sm text-soft">Your event and schedule are not sent.</p>
                  <Button look="primary" type="submit" icon={Send} disabled={!token || state === 'sending'}>
                    {state === 'sending' ? 'Sending' : 'Send'}
                  </Button>
                </div>
              </form>
            )}
          </div>
        </Dialog>
      )}
    </>
  );
}
