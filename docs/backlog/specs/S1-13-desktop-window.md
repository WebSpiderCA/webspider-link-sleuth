# S1-13: Desktop window

The app in a window of its own, with the new icon: `npm run gui`. It starts S1-11's server in Electron's main process
and shows S1-12's page. No installer and no packaged program: it runs from the project.

## Kept from the prototype

- `npm run gui` builds and opens the window. Its size and icon, a menu bar that stays hidden until Alt is pressed.
- The computer's own folder picker; showing a job's folder; links open in the user's normal browser.
- Closing the window ends the app.

**Changed:** no developer tools (F12): `webspider gui` in a browser has them. No preload script, no bridge and no
messages from the page: it uses the server's API, as in a browser.

## Design

| File | What |
|---|---|
| `electron/main.ts` | Puts it together. **The only file that imports Electron itself;** the others import its types and get the rest |
| `electron/appWindow.ts` | `AppWindow`: the one window: loads the page, comes to the front, asks and tells, picks folders |
| `electron/windowGuard.ts` | What the page may do: `guardContents` (where it may go), `guardSession` (permissions, downloads) |
| `electron/windowMenu.ts` | The menu for each system, and the one for the right mouse button |
| `electron/appEnding.ts` | `AppEnding`: asks when jobs still run, stops the server, then lets the app end |
| `electron/programWarnings.ts` | Logs the warnings of Node and Electron without the start code |
| `scripts/gui.ts`, with `electronProgram.ts` and `windowProgram.ts` | `npm run gui`: gets Electron's program the first time, starts the window, passes Ctrl+C on |

- **Why only `main.ts` imports Electron:** outside Electron, `import "electron"` downloads its program. Unit tests, and
  code reviews, which install packages without it, must not.
- **Built** into `bin/desktop.js`, beside `bin/app` with the page and the icons. `main` in `package.json` names it.
- **The server** gets a new question, `countActiveJobs()`, for the one the user is asked when closing.

### What the page may do

| Point | How |
|---|---|
| Isolation | `contextIsolation`, `sandbox` (for every page, `app.enableSandbox()`), `webSecurity`; no Node, no `<webview>`, no developer tools |
| Where it may go | Only `<app's address>/`, without a query. Everything else is refused, in frames and after redirects too |
| New windows | None. An `http`, `https` or `mailto` address opens in the user's browser or mail program, by S1-03's `getSafeHref`, which takes a login out. The app's own address never does |
| Permissions | All refused, devices and downloads included |
| What is kept | Nothing: its session is in memory, so the secret in `sessionStorage` never reaches the disk |
| Spelling | Off: Electron would download word lists from the internet |

The page's own Content-Security-Policy (S1-11) keeps it from asking other servers, so the window doesn't filter
requests once more.

### Opening a folder

The API takes a job's id, never a path. The window uses the server's own `openFolder` (`systemOpener.ts`), not
Electron's `shell.openPath` as S1-11's spec suggests: on macOS that one starts a folder named `something.app` as a
program. S1-11's checks that it is a folder, and names the file manager as the program that opens it.

### Ending

`AppEnding` holds `before-quit` and the window's `close` until `stop()` is done. Either would do while there is a
window: quitting closes it.

- **A job that runs or waits:** asks first. "Keep running" is what Enter and Esc choose.
- **While jobs stop,** the window stays, with the page showing them stop. Closing it again changes nothing. It takes at
  most a minute (S1-11), and a job that didn't stop by then is told to the user.
- **Ctrl+C, a closed terminal, or `SIGTERM`** end it without asking. A second Ctrl+C ends it at once.
- **Windows gives a windowed program no Ctrl+C,** and Node can only kill it there, which would lose the reports. So the
  launcher tells it over Node's message channel. That channel is between the two programs only; the page has none.

### The window

- **Size and place:** Electron's `windowStatePersistence`. It is marked experimental, so an end-to-end test covers it.
  It moves a window that would be off the screen back.
- **One copy at a time:** Electron's lock, by the folder of its settings. A second start brings the first to the front.
- **It appears when the page is loaded,** in the page's own background colour, light or dark.
- **When something fails:** the server or the page doesn't start: a message that says why, exit code 3. The page
  crashes later: a message with "Open it again", since the jobs go on. The address with the start code is in Electron's
  own error text, so only its code is shown. It is in a warning that Electron prints too, so `logWarnings` takes it out.
- **Zoom:** Ctrl and `+`, `=`, `-`, `0`, the number pad included. Reload: Ctrl+R, F5.

## The icon

`assets/icon.ico` has 16, 24, 32, 48, 64, 128 and 256 pixels, each the very file `icon-<size>.png`. They came with the
logo, before this part; how they were rendered isn't recorded, and any program that turns an SVG into a PNG does it. No
script for them: they change only with the logo. Windows gets the `.ico`; Linux and the macOS dock get the PNG of 512
pixels.

## Electron's program

`npm ci` doesn't download it (S1-02). `npm run gui` does the first time, about 160 MB, and says so. Without a network
it says that, and how to go on. Electron's own installer checks the download against the checksums in its package.

The icon is easy to tell at 16 and 32 pixels, on light and dark: there, the web between the brackets becomes a dot.

## How the callers use it

- **S1-14:** `npm run gui` is the command. On Linux without user namespaces for programs (Ubuntu since 23.10), Electron
  stops at once, and says that its `chrome-sandbox` must belong to root with mode 4755. Never suggest `--no-sandbox`.
- **Tests:** `startDesktopApp(home)` in `test/fixtures/desktopApp.ts` starts the built window with a home folder of its
  own. Use `getSkipReason()`: code reviews and computers without a screen have no window.
- **A file in `electron/`** other than `main.ts` must not import a value from Electron. A test checks the bundle.

## Known limits

- **macOS wasn't tried,** and CI doesn't run there.
- **The computer shutting down or the user signing out on Windows** ends the app without waiting for its jobs, as it
  ends `webspider gui`. A mirror's finished copy stays as it was.
- **The size and place** come from an experimental part of Electron. If it goes, the window opens at its first size.
- **A window that was put mostly off the screen** comes back with only a part of it on the screen, enough to drag it.
- The zoom isn't remembered, since nothing of the session is kept.
- `electron .` without the launcher works too, but on Windows Ctrl+C doesn't reach it.

## Tests

Unit tests for each module, without Electron. `test/e2e/desktop.test.ts` runs the built app in its real window with
Playwright, against the fixture site. Message boxes and what opens the browser are replaced in the running program, so
nothing opens outside it. CI downloads Electron in a cached step and gives Linux a virtual screen.

Each of 18 defences was switched off once. Two had no test that failed: the session in memory (the test looked for the
secret in the wrong encoding; it finds it now), and `before-quit`, which the window's `close` covers, as above.

**Learned from running them:**

- Start Electron in Playwright without `executablePath`: only then does Playwright hold the app back until it listens. With
  it, 2 of 80 starts waited forever.
- Electron on Windows sometimes crashes (5 of 600) when it ends in the moment it has started, so `failApp` waits 0.3
  seconds. A message box takes the user longer than that anyway.
- On Linux, Electron sets its own handlers for `SIGTERM` and the like while it starts. Ours must come after that.
- Electron isn't ready before `main.ts` has run to its end, so an `await` for it at the top would wait forever.
- `check.test.ts` "keeps to the site's crawl delay" fails now and then on GitHub, on other branches too (S1-07).

## Defects in the prototype

**Read** = seen in the code. Each has a test here.

| Defect | How |
|---|---|
| "Open folder" opens any path the page gives it, programs included | Read |
| The page's guard compares the start of an address: `http://127.0.0.1:50123.example.com` and `…:50123@example.com` pass for the app | Read |
| New windows on the app's own address open with the preload script, and mirrored sites were on that address | Read |
| The page isn't sandboxed (`sandbox: false`), and has permissions such as the camera | Read |
| Quitting doesn't wait for the server, so jobs are cut off and browsers can stay | Read |
| Closing the window with a running job ends it without a word | Read |
| A second start opens a second app | Read |
| A page that can't be loaded leaves the app running without any window | Read |
| Error boxes show a whole stack | Read |

## S1-13 review (PR #15)

| Finding | Outcome |
|---|---|
| 1. A second Ctrl+C ended `npm run gui` with 3 (failed), not 130 (cancelled) | Fixed. The start of the window is now in `scripts/windowProgram.ts`, with tests |
| 2. A second start while the app ends could reach a window that is gone | Fixed. Beside it: a message about a link that can't be opened, at the same moment, ended the app with an error |
| 3. The guard let the app's address with only a password in it pass | Fixed. It led nowhere else, and no other program got it |
| 4. A server that can't be stopped hid why the page wasn't shown | Fixed: both are logged, and the user sees the first |
| 5, 6, 7. A comment, names for the buttons' places, old file names in the plan | Fixed |
| 8. No test of `scripts/gui.ts`, and none of a page that can't be loaded in the real app | Fixed, and the second one found the next row |
| Beside it: when the page can't be loaded, Electron prints a warning with the whole address, the start code included | Fixed: `logWarnings` |
| 9. A second start is lost while the server starts | By design: the window is about to appear by itself, and `bringToFront` does nothing before that either |
| Fix check 1: nothing new. CI failed once: Windows took more than 30 seconds to list the programs, so the test couldn't see that all had ended | Fixed: it is asked again after 15 seconds, for up to a minute |

With S1-12's screens, tried in the real window, in light and dark: the folder picker (picked, closed, failed), links
with each mouse button and key, reload, a crash, and quitting with a job running. Tried from the page and refused: going to,
opening, framing, downloading from and sending a form to the app's address with a login, `view-source:`, `chrome:`,
`devtools:`, `file:`, `ms-settings:` and `blob:`. Neither the start code nor the secret was in a command line.

**Leftover nits (fix check 2):** `test/fixtures/processes.ts:17`: a list of programs that takes 15 to 30 seconds each time
now fails a test that would have waited. A longer limit, or one only in `waitForNoProcesses`, is better, and
`gui.test.ts:137,143` and `programEnd.test.ts:62,76` could use that function. `test/e2e/desktop.test.ts:44`: the waits of
the Ctrl+C test can add up to its whole time limit of 150 seconds; 180 leaves room.
