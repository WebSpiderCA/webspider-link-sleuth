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
| `scripts/gui.ts`, `scripts/electronProgram.ts` | `npm run gui`: gets Electron's program the first time, starts the window, passes Ctrl+C on |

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

The page's own Content-Security-Policy (S1-11) keeps it from asking other servers, so the window doesn't filter requests
once more.

### Opening a folder

The API takes a job's id, never a path. The window uses the server's own `openFolder` (`systemOpener.ts`), not Electron's
`shell.openPath` as S1-11's spec suggests: on macOS that one starts a folder named `something.app` as a program. S1-11's
checks that it is a folder, and names the file manager as the program that opens it.

### Ending

`AppEnding` holds `before-quit` and the window's `close` until `stop()` is done.

- **A job that runs or waits:** asks first. "Keep running" is what Enter and Esc choose.
- **While jobs stop,** the window stays, with the page showing them stop. Closing it again changes nothing. It takes at
  most a minute (S1-11), and a job that didn't stop by then is told to the user.
- **Ctrl+C, a closed terminal, or `SIGTERM`** end it without asking. A second Ctrl+C ends it at once.
- **Windows gives a windowed program no Ctrl+C,** and Node can only kill it there, which would lose the reports. So the
  launcher tells it over Node's message channel. That channel is between the two programs only; the page has none.

### The window

- **Size and place:** Electron's `windowStatePersistence`. It is marked experimental, so an end-to-end test covers it. It
  moves a window that would be off the screen back.
- **One copy at a time:** Electron's lock, by the folder of its settings. A second start brings the first to the front.
- **It appears when the page is loaded,** in the page's own background colour, light or dark.
- **When something fails:** the server or the page doesn't start: a message that says why, exit code 3. The page crashes
  later: a message with "Open it again", since the jobs go on. The address with the start code is in Electron's own error
  text, so only its code is shown.
- **Zoom:** Ctrl and `+`, `=`, `-`, `0`, the number pad included. Reload: Ctrl+R, F5.

## The icon

`assets/icon.ico` has 16, 24, 32, 48, 64, 128 and 256 pixels, each the same picture as `icon-<size>.png`. They came with
the logo, before this part, rendered in a browser from the SVG files. No script for them: they change only with the logo.
Windows gets the `.ico`; Linux and the macOS dock get the PNG of 512 pixels.

## Electron's program

`npm ci` doesn't download it (S1-02). `npm run gui` does the first time, about 130 MB, and says so. Without a network it
says that, and how to go on. Electron's own installer checks the download against the checksums in its package.
