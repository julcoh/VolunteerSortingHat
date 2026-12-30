/** What the feedback form sends. Shared by the page and by `functions/api/feedback.ts`. */
export interface Feedback {
  message: string;
  /** Only given by people who want a reply. */
  email: string;
  /** Proof from the bot check. Works once, for a few minutes. */
  token: string;
  version: string;
}

export type FeedbackProblem = 'invalid' | 'robot' | 'unavailable';

export const LONGEST_MESSAGE = 4000;
export const LONGEST_EMAIL = 254;

/** Loose on purpose: it only has to be something a reply could go to. */
export const looksLikeEmail = (text: string) => text.length <= LONGEST_EMAIL && /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/.test(text);
