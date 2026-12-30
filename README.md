# Shift Sorting Hat

Fair shift schedules for volunteer events. Give it your shifts and everyone's
ranked preferences; it fills every slot and shares the good shifts around.

It runs entirely in your browser. There is no server, no account and no
tracking, and your file never leaves your computer.

## What you get

- Every slot filled, within your limits on hours and shifts per person
- The best possible deal for the least lucky person, then as many top choices as possible
- Nobody double-booked, or put on a shift they cannot work
- Back-to-back shifts avoided, or forbidden if you prefer
- A schedule you can edit by hand, with swap suggestions, pins and undo
- Downloads: Excel, daily sign-in sheets, personal schedules and calendar files

If your limits make it impossible to fill everything, they are loosened as
little as possible, and the schedule says exactly how.

## Input

An Excel file with two sheets. The app has a template, and can also build the
file from the answers to a sign-up form.

**Shifts**, one row each:

| Column | Meaning |
|---|---|
| `ShiftID` | A different one for each shift |
| `Date` | The day it starts. Real dates, or names such as "Friday" |
| `Role` | What the job is |
| `StartTime`, `EndTime` | An end earlier than the start means the next day |
| `Capacity` | People needed |
| `Hours` | What it counts for, which need not match the clock |
| `Block` | Optional. A shared name for shifts that belong together. Everyone takes at least one of them, unless you set a limit |
| `MaxPerPerson` | Optional. Goes with `Block`. The most shifts one person can get from that group |
| `Requires` | Optional. Skills someone must have to work it, separated by commas |

**Prefs**, one row per person:

| Column | Meaning |
|---|---|
| `Volunteer` | A different name for each person |
| One per shift, headed with its `ShiftID` | 1 is their favorite. X means they cannot work it. Blank is no preference |
| `PreAssignedHours` | Optional. Hours they already have from elsewhere |
| `Arrives`, `Leaves` | Optional. The first and last day they can work |
| `Skills` | Optional. Matched with `Requires` |

## Running it yourself

You need [Node.js](https://nodejs.org) 22 or later.

```bash
git clone https://github.com/julcoh/VolunteerSortingHat.git
cd VolunteerSortingHat/app
npm install
npm run dev
```

`npm run build` writes a static site to `app/dist` that any web host can serve.
On Cloudflare Pages or Netlify, `_headers` also applies a strict security policy.

## Contributing

`npm run check` in `app/` runs the type checker, linter and tests, using the
same optimizer that ships. [TECHNICAL.md](TECHNICAL.md) explains how it works.

## License

[MIT](LICENSE)
