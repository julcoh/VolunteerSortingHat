import { ANSWERS_EXAMPLE } from '../lib/example';

const EXAMPLE_FORM = 'https://form.jotform.com/263635766094165';

/** What a form's answers have to look like, on the page that reads them and in the help. */
export function AnswerFormat() {
  const [headings, ...rows] = ANSWERS_EXAMPLE;
  return (
    <div className="space-y-4">
      <p>One row per person, with a column for their name and one for each choice, favorite first:</p>
      <div className="overflow-hidden rounded-lg border border-line">
        <table className="w-full table-fixed text-left text-sm">
          <caption className="sr-only">An example of form answers</caption>
          <colgroup><col className="w-16 sm:w-28" /><col /><col /></colgroup>
          <thead>
            <tr className="bg-line/60 align-bottom text-ink">
              {headings.map(h => <th key={h} scope="col" className="px-2 py-2 font-semibold sm:px-3">{h}</th>)}
            </tr>
          </thead>
          <tbody>
            {rows.map(([name, ...choices]) => (
              <tr key={name} className="border-t border-line align-top font-semibold text-good">
                <th scope="row" className="px-2 py-2 font-semibold sm:px-3">{name}</th>
                {choices.map((choice, i) => <td key={i} className="px-2 py-2 break-words sm:px-3">{choice}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className="max-w-3xl list-disc space-y-2 pl-5">
        <li>
          <strong className="text-ink">Offer one option for each shift, with its date, times and job,</strong> worded like
          “Friday, Aug 28, 9:00 AM - 11:00 AM: Kitchen”. Choose your shifts on the form answers page and it writes them all, ready to copy.
        </li>
        <li>
          <strong className="text-ink">Ask one question per choice, and number them,</strong> like “#1 Shift Preference”. Have as
          many as you like. Other questions, such as email, are ignored.
        </li>
        <li>
          <strong className="text-ink">Is your form worded differently?</strong> Add a column called “Form Label” to your Shifts
          sheet, holding each option exactly as the form shows it.
        </li>
      </ul>
      <p>
        We like Jotform (<a className="font-semibold text-ink underline underline-offset-2" href={EXAMPLE_FORM} target="_blank" rel="noopener noreferrer">see example form<span className="sr-only">, opens in a new tab</span></a>) but use whatever.
      </p>
    </div>
  );
}
