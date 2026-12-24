# S1-15: Dashboard

The app's page in one screen: the form, the list and the chosen job side by side. The look and the layout are the
prototype's, whose owner called it "better and more polished"; everything the page can do is S1-12's. Its server, its
API and its rules for the page (S1-11) don't change.

## The screen

| Where | What |
|---|---|
| Top | The logo and name, the browser that is used, the version. Lines about the connection come below it |
| Left | **The form.** It stays there while jobs run, and can start another one |
| Left, below | **Your checks and copies:** a dot, the site, what it found, and when |
| Right | **The job that was chosen,** or "Which website shall we look at?" |

- From 1,080 pixels two columns, which end at the same height: the activity fills what is left. Below that one column:
  form, job, list, with a link to the list at the top. It works from 360 pixels.
- **Always dark.** `color-scheme: dark` makes the browser's own parts match, and the desktop window has the same ground
  and a dark title bar. With forced colours (Windows' high contrast) the system's colours are used, and what only a
  colour says, such as a switch, is drawn with them.
- **The page's address** still names the job. `/` shows no job. "Change settings" is no place of its own any more: it
  fills the form in, and the job stays in sight.

### The form

- **Two tabs, which are radio buttons:** so the arrow keys work, and nothing has to be added for screen readers.
- **Always in sight:** the address, "Clicks deep", "Pages at once", "Address limit", two switches (links to other
  websites and to a part of a page for a check; only this folder and links that work offline for a copy), the folder,
  and the buttons. All else is under "More settings", in groups.
- **A short field has a short label** where the long one doesn't fit: `shortLabel` in `settingFields.ts`. `label` stays
  the setting's name everywhere else, and in the docs. The line of help of a field in sight is its tooltip, and a screen
  reader reads it.
- **The folder** is shown as text. In the desktop window "Browse…" stands beside it. The choices of S1-12 (a new folder
  with a name, in place of the earlier result, another folder) are under "More settings", and both show the same.
- **Filled in from the last one:** once the list of jobs is there, each tab takes the settings of the newest job of its
  kind. Never the address, and nothing of headers, cookies, the browser's name or logins. "Filled in from your last
  check" is shown when a setting then isn't as it is at first, with "Reset", which puts all of that tab back. What was
  typed before the list came stays.
- **After a start** the form keeps its settings, but not what can be a secret: the address comes back from the server
  without its user name and password, the secret fields are empty, and a notice says what has to be typed again. The
  folder is the usual one again, so that no result is replaced by mistake.
- **"Start"** is off while the app or a browser is missing, while a request is on its way, and when as many jobs wait as
  can. **"Stop"** belongs to the job at the right: "Take it out" while it waits, and off when there is nothing to stop.

### The job

- **Its head:** name, address, when, and a pill with the status, which counts the time while it runs.
- **While it runs:** the bar, "Now at", cards with the numbers, and the table of what is broken, which fills.
- **When it has ended:** the buttons, the sentence with the verdict and on how many pages the links are, the cards, then
  the tables of S1-12's lists in their order. Redirects, saved pages, what a copy left out and the settings are closed.
- **Tables:** "What's wrong" is a few words on a badge, and a sentence below it where those don't say all. In a narrow
  window each row becomes a block, with its headings in front.
- **Addresses of the site itself** are shown as their path; the tooltip and the link have all of it. The site is the
  origin of the first start address, or the one it redirects to.
- **Activity** is always open. It has the job's log and, between its lines, what the page hears anyway: the start and the
  end, each address that is broken, blocked or works after all, and the address that was last done.

### What the API doesn't have, and what the page shows instead

| The drawing | The page |
|---|---|
| A line for each address in "Activity" | Broken and blocked ones, and about four of the others each second: the server tells no more. They are there as long as the page shows the job: after a reload there are the log's lines, the start and the end |
| "Found on" while the job runs | A line that says that the result will have it |
| "Redirects" while the job runs | No card for it. It is in the result |
| "Checked" while the job runs | "Done": the number counts addresses that were left out too |

A log line for each address was left out by S1-11 on purpose: it would be kept on the disk, with whatever the address
has in it, and push older events out of the stream sooner.

## Design

S1-12's design stays: state only in `AppStore`, events change it, views read it, and only what differs is drawn.

| File in `src/app/` | What is new |
|---|---|
| `appStore.ts`, `appActions.ts` | `basis`, the job whose settings the form shows, is no longer a part of the place. `areJobsKnown` says when the form can be filled in |
| `activity.ts`, `activityView.ts` | The lines of a job from its log and its events; the panel that shows them. They replace `logView.ts` and the store's log |
| `startForm.ts`, `formNotices.ts` | The form, in place of `startView.ts`; its notices about secrets and the browser |
| `formValues.ts` | `getLastValues`, `isAsAtFirst` |
| `outputInput.ts`, `settingInputs.ts` | The folder's row; compact fields |
| `welcomeView.ts` | The right side without a job |
| `siteAddress.ts` | An address as its path when it is on the site itself |
| `dataTable.ts` | Tables, which `liveView.ts`, `resultList.ts`, `resultView.ts` and `mirrorView.ts` use |
| `timeTexts.ts` | "today 3:42 PM", "Yesterday", "Dec 22", taken out of `jobTexts.ts` |
| `palette.css` | Every colour and every gradient; `app.css`, `form.css`, `job.css` and `table.css` have none |

## Tests

S1-12's tests stay, with the new places of things. New unit tests: the activity, the site's own addresses, the times, the
filled-in values, the badges. `palette.test.ts` computes the contrast of each text on each of its grounds, also through
transparent colours and on both ends and the middle of the gradients.

New in the browser: the form filled in by kind and reset, secrets gone after a start, a second job started beside a
running one, "Stop" and its focus, a full queue, the folder's row, rows for files not saved and left out, "In place of the
earlier report", nothing that pulses with reduced motion, forced colours, and no overflow at 360, 800, 1,100, 1,400 and
1,920 pixels.

## Defects

| Defect | Where | Test |
|---|---|---|
| Every line of the log is read out by a screen reader | Prototype | `appForm` |
| Tabs that the arrow keys don't move | Prototype | `appForm` |
| A start button that is off while a job runs, though the queue has room | Prototype and drawing | `appForm` |
| Settings are kept in the browser, addresses with passwords among them | Prototype | `appForm` |
| A field that the server calls `toString` breaks the message | S1-12's nit | `startForm` looks it up in a `Map` |
| A row's time is formatted at each drawing | S1-12's nit | `jobList` keeps it until the day changes |
| A summary in a test without its blocked files | S1-12's nit | `appStates` |
