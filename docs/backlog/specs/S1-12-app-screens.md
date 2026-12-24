# S1-12: App screens

**S1-15 (`S1-15-dashboard.md`) replaces the look and the layout below. All other rules here stay.**

The page of the app: start a link check or a copy of a site, watch it, look at what it found, and find earlier ones. It
talks to S1-11's server, whose spec has the API and "Rules for the page". S1-13 shows the same page in a window of its
own.

## Kept from the prototype

- One page, without a framework or anything from another server.
- A link check and a mirror from one form, with every setting of the command line that makes sense in an app.
- Progress, numbers and a log while a job runs; a stop button; the job goes on when the page is reloaded.
- Results with a button for the report, the copy and the folder.

Changed on purpose:

- **The look:** the logo and its blues, in light and dark, with the colours of the reports. Not the purple and cyan.
- **Words:** "copy" instead of "mirror", "clicks" instead of "depth", seconds instead of milliseconds. The command
  line's words stay as they are.
- **What the form remembers:** nothing after the page is closed. Settings come back from an earlier job ("Change
  settings"), which the server keeps. The page's address has another port each time, so the browser would forget them
  anyway, or hand them to whatever program uses that port next.
- **No "fail when links are broken" and no profile folder:** S1-11 has neither.

## The page

One column, and from 1,060 pixels a second one at the right for the list of jobs. In a narrow window the list is below,
and a link at the top leads to it.

- **Start** (`/`): what to do (two choices), the address, two or three settings, the button, and "More settings".
- **A job** (`/#job=<id>`): what it is, how it goes or went, what to do next, the result, the settings and the log. The
  address is in the history, so back and reload work.
- **The list:** jobs that run or wait, and earlier ones, newest first.

### States

| State | What the page shows |
|---|---|
| Nothing yet | One sentence about what the app does, one field, one button |
| Queued | That it waits for its turn, and why. A button to take it out |
| Running | What it is doing, a bar, the numbers, the address it is at, and problems as they are found |
| Stopping | That what was found is being written |
| Finished | A sentence with the verdict, then what to repair |
| Cancelled, with a result | The same, and that it is partial, with the reasons |
| Cancelled or failed without one | Why, and what to do: try again, or change the settings |
| A finished copy kept after a failed update | That the earlier copy is still there, unchanged, and that the numbers are of the failed run |
| Connection lost | A line at the top. The page tries again by itself, and what it shows stays |
| App closed | A line at the top that says so. Reports and copies are in their folder |
| No browser | What to install, and a button to look again. The form's button is off |
| No session | Only "Open the app again" |

### Results

- **What is broken comes first, and one row is one repair:** an address that doesn't work, with all the places where it
  is found. Links to a missing part of a page are one row for each part, and addresses nobody can open one for each
  text.
- **Then what isn't known:** blocked addresses and unread pages, each with a sentence that says why they aren't broken.
- **Then what works but may be worth a look:** redirects, closed at first.
- A list shows the first 100. When there are more, it says so and leads to the report.

## Design

State is in one place, `AppStore`. Events change it, and views read it. What changed is drawn at most ten times a second,
and only where a text or a row is different. Another place is drawn at once: text typed before that would go into the
form that is left.

```text
ApiClient ── EventFeed ──> AppStore ──> views (StartView, JobPage, JobList, Announcer)
    └──────── AppActions <───────────── buttons
```

| File in `src/app/` | What |
|---|---|
| `app.ts` | Makes the parts and connects them |
| `apiClient.ts`, `eventFeed.ts` | Requests with the secret; the stream, connected again when it breaks |
| `appStore.ts`, `appActions.ts` | What the page shows, and which event is newer than which reply; what buttons do |
| `settingFields.ts`, `formValues.ts` | The table of settings; from settings to the texts of a form, and back |
| `settingTexts.ts`, `jobTexts.ts`, `problemTexts.ts` | The words for settings, jobs, problems and reasons, also where the server names an option |
| `repairs.ts` | Groups what is broken, one entry for each repair |
| `dom.ts`, `keyedList.ts` | Makes elements from text; changes only the rows that differ |
| `startView.ts`, `settingInputs.ts`, `outputInput.ts` | The form |
| `jobPage.ts` and `liveView.ts`, `resultView.ts`, `mirrorView.ts`, `resultList.ts`, `logView.ts` | A job |
| `jobList.ts`, `connectionView.ts`, `announcer.ts` | The list, the lines about the connection, what a screen reader hears |
| `index.html`, `app.css` with `palette.css`, `form.css`, `job.css` | The page and its styles |

- **An address without `https://`** gets it, but `http://` when its host is on this computer or the user's own network:
  a name without a dot or ending in `.localhost`, `.local`, `.lan`, `.internal` or `.home.arpa`, or an address in
  10/8, 127/8, 169.254/16, 172.16/12, 192.168/16, `::1`, `fc00::/7` or `fe80::/10`.
- **Colours:** `palette.css` has them, and a test checks that they are the same as in the reports
  (`src/lib/reportStyles.ts`), and that each text has a contrast of at least 4.5:1 on its ground, in light and dark.
- **Hostile text** only ever becomes a text node (`dom.ts` has no other way), and an address becomes a link only through
  `getSafeHref`. `toSingleLine` takes out characters that turn the text around them.
- **Events and replies cross.** A reply has the number of the last event in it. The store drops older events, keeps
  newer ones, and holds back those of a job while its details are on the way.
- **Many events:** each costs a little work in the store and none on the page. The page shows the first 100 problems and
  the last 500 lines of the log. The server tells only the first 100 problems too, so the count comes from the progress.
- **What is typed in a secret field** goes to the server in the request, and nowhere else: not into storage, an address
  or a message. After the start the form is made anew.

## Tests

Unit tests for the modules without a page: the client, the feed, the store, the form's values, the words, the groups, the
palette. `jobTexts.test.ts` also covers `problemTexts.ts`, `repairs.ts` and `announcer.ts`. There is no page in the unit
tests, and no package that stands in for one, so the views are tested in a real Chrome (`test/e2e/app*.test.ts`)
against the real server: whole jobs on the fixture site, and each state with jobs that the test ends itself. Every one of
those tests fails when the page logs an error or breaks its Content-Security-Policy.

## Defects in the prototype

| Defect | Test |
|---|---|
| Start addresses are kept in the browser with their user names and passwords | `appForm`: storage has nothing but the session's secret |
| One failed request while a job runs shows the job as failed, for good, though it goes on | `eventFeed`, `appStates` |
| A number that can't be read, such as "3o", counts as empty, so the default is used without a word | `formValues` |
| Messages about mistakes disappear after 4.6 seconds, and don't say which field | `appForm` |
| Every line of the log is read out by a screen reader | `appForm` |
| The log jumps to its end with each line, also while the user reads further up | `appStates` |
| Links with an address that can't be opened lead to "#", the page itself | `appStates` |
| Only one job can be seen; earlier ones can't be found | `appJobs` |
| Tabs that can't be used with the arrow keys, though they say they are tabs | `appForm` |
| Colours are set in the script, so there is no light theme | `palette` |
| The numbers while a job runs are read out of the log's text | `appStore`, `appJobs` |

## Known limits

- The list of a result shows at most three places for a broken link: the server sends no more. The report has them.
- "In place of the earlier report" can be chosen only in the form. "Check again" always makes a new report, so that the
  two can be compared.
- Firefox and Safari weren't tried.

## For later parts

- **S1-13:** the page needs nothing from the window: no preload script and no bridge. Folders are picked and opened
  through the API. With `pickFolder`, the form has one more choice, "Another folder". Links have `target="_blank"`, so
  the window gets them as new windows, and must open them in the user's browser.
- **S1-13:** "Open the app again" is shown when the window is reloaded after the server was started anew. The window then
  loads a new start address.
- **S1-14:** the words of the form are in `settingFields.ts`; the docs should use the same ones.

## S1-12 review (PR #13)

| Finding | Outcome |
|---|---|
| 1. An address on the user's own network got `https://`, against decision 96 | Fixed. The rule is under "Design" |
| 2. A kind of job chosen before the app said what it is was shown, but the other one was started | Fixed |
| 3. After a failed folder picker, "Another folder" was chosen but the result went into the usual one | Fixed: it is chosen once there is a folder. A closed picker changes nothing either |
| 4. A job that was gone left its badge, links and buttons on the page | Fixed |
| 5. A cut list of what a copy couldn't save didn't say where the whole one is | Fixed |
| 6. The form's button came back while the app didn't answer | Fixed |
| Nits: missing JSDoc, texts from the server not cleaned, a slow date format, a wrong start page shown at the first address, the folder's message and "Open the app again" not told to a screen reader, "Look again" forgot the folder, a test named wrongly, a cancelled fake job that looked good, `PAGE_SOURCE` in S1-11's spec | Fixed |
| Fix check 1: the wrong line was named when others were empty, also for headers and cookies; the keyboard's place was lost when a job was gone | Fixed |
| Beside it: a page that was reloaded while no events came showed nothing of its job | Fixed |
| Fix check 2: nothing new. CI failed once: the keyboard test pressed Enter before the page was connected | Fixed: it waits for the button |
| Nit: `@param` for one-parameter methods such as `update` | By design: `AGENTS.md` allows one line for a small helper |

**Leftover nits (fix check 1):** `startView.ts:277`: a field that the server names `toString` breaks the message (it
never does); a `Map` is safer. `jobList.ts:88`: a row's time is formatted at each drawing. `appStates.test.ts:74`: the
summary has no blocked files. No test of "In place of the earlier report" and of rows for files not saved or left out.
