import { getSatisfactionWeight } from './dataModel';

/**
 * The little event on the front page: six one-person jobs, two each.
 *
 * `hat` is what the optimizer really does with these wish lists; a test runs it
 * to make sure this stays true.
 */
export const EXAMPLE_JOBS = ['Bar', 'Stage', 'Gate', 'Kitchen', 'Dishes', 'Trash'] as const;
type Job = (typeof EXAMPLE_JOBS)[number];

export const EXAMPLE_PEOPLE: { name: string; wishes: Job[]; hat: Job[] }[] = [
  { name: 'Ana', wishes: ['Bar', 'Stage', 'Gate', 'Kitchen'], hat: ['Bar', 'Dishes'] },
  { name: 'Ben', wishes: ['Stage', 'Bar', 'Kitchen', 'Gate'], hat: ['Stage', 'Trash'] },
  { name: 'Cy', wishes: ['Bar', 'Gate', 'Stage', 'Kitchen'], hat: ['Gate', 'Kitchen'] }
];

export interface ExampleResult {
  name: string;
  jobs: { job: Job; rank: number | null }[];
  score: number;
}

function describe(name: string, wishes: Job[], jobs: Job[]): ExampleResult {
  const ranked = jobs.map(job => ({ job, rank: wishes.includes(job) ? wishes.indexOf(job) + 1 : null }));
  const score = ranked.reduce((sum, j) => sum + getSatisfactionWeight(j.rank ?? Infinity), 0) / ranked.length;
  return { name, jobs: ranked, score };
}

/** People sign up in order, each taking the best two jobs still free. */
export function signUpSheet(): ExampleResult[] {
  const free = new Set<Job>(EXAMPLE_JOBS);
  return EXAMPLE_PEOPLE.map(({ name, wishes }) => {
    const wanted = [...wishes, ...EXAMPLE_JOBS.filter(j => !wishes.includes(j))];
    const jobs = wanted.filter(j => free.has(j)).slice(0, 2);
    jobs.forEach(j => free.delete(j));
    return describe(name, wishes, jobs);
  });
}

export function sortingHat(): ExampleResult[] {
  return EXAMPLE_PEOPLE.map(({ name, wishes, hat }) => describe(name, wishes, hat));
}

/** The shape of a form's answers, as shown beside the converter. A test converts it. */
export const ANSWERS_EXAMPLE = [
  ['Name', '#1 Shift Preference', '#2 Shift Preference'],
  ['Ana', 'Friday, Aug 28, 9:00 AM - 11:00 AM: Kitchen', 'Saturday, Aug 29, 9:00 PM - 1:00 AM: Bar'],
  ['Ben', 'Saturday, Aug 29, 5:00 PM - 9:00 PM: Bar', 'Saturday, Aug 29, 9:00 PM - 1:00 AM: Bar']
];
