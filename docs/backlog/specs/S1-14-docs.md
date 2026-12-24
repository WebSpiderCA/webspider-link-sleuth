# S1-14: Docs

The project's two public documents, `docs/README.md` and `docs/DESIGN.md`, checked against what was built, and a test
that keeps them true. GitHub shows `docs/README.md` as the project's front page, since the root has none.

## Design

| File | For | What |
|---|---|---|
| `docs/README.md` | Somebody who has never seen the tool | What it is, installing it, the first check and copy, the app, results, every option, CI, logins, blocked sites, limits, troubleshooting |
| `docs/DESIGN.md` | Somebody who will change the code | The parts, a check and a copy from start to end, the app's security, and the reasons for what surprises. Points to the specs for detail |
| `docs/images/` | The README | Two screenshots of the app, one light and one dark |
| `scripts/docs.test.ts` | The tests | Compares both documents with the code |

- **Sources, in this order:** the code, what the built program prints, the specs. Not the prototype.
- **Words** are the ones the tool prints: broken, blocked, skipped, not checked, partial. The command line says "mirror"
  and "depth", the app "copy" and "clicks from the start page"; the option tables name both.
- **No version number** but Node's, and none in the pictures.

### What the test checks

| Checked | Against |
|---|---|
| Every option, in the table for the commands that have it, with its short name, value and default; and no others | The help that `renderHelp` prints |
| The app's name for each option | `src/app/settingFields.ts` |
| The exit codes and their meaning, for the crawls and for the app | `exitCodes.ts` |
| Node's versions | `engines` in `package.json` |
| Every relative link and picture of both documents exists, and every `#heading` it names | The files |

The test is in `scripts/`, which is for development. It has no module of its own beside it: what it tests are documents.

### Examples and pictures

- **Real output, shortened.** The commands ran with the built program against the fixture site of the tests
  (`addSamplePages`). In the text, its address is replaced by `https://example.com/`, and the folder by a neutral one.
  Nothing else is changed: numbers and times are as printed.
- **The pictures** show the bundled app, `webspider gui`, in Chrome with a real check of the fixture site. Before they
  were taken, a script replaced the home folder in the page's text by `C:\Users\you` and took the version out of the
  bottom line.

## Tried for the docs

| Statement | How |
|---|---|
| Installing from a clone: `git clone`, `npm ci`, `npm run build`, `npm link` | In a new folder, from this branch. `npm link` with a temporary prefix |
| From disk, Chrome blocks module scripts, `<use>` of other files, captions and CSS masks. With `python -m http.server` all four work | A page with the four, mirrored and opened both ways |
| A kept profile keeps a login that has an end date, but not one for the session only | A sign-in page on the fixture site, `--profile` with `--headed` and `--wait`, then a second check. Chrome drops session cookies when it closes |
| Files with headers, cookies and addresses | The fixture site printed what it was sent |
| Exit codes 0, 1, 2 and 3 | One run for each. 130 is covered by `test/e2e/programEnd.test.ts` |
| A port in use, a wrong `CHROME_PATH`, a folder with other files, a mistyped option | The messages under "Troubleshooting" |

**Not run here:** `npm run gui`. It is S1-13's, which wasn't merged when this was written. What the documents say of it
comes from that part's code and spec.

## Defects in the prototype's documents

The plan lists none. Found by comparing them with what is built now:

| Defect | Here |
|---|---|
| The lists of options and exit codes are written by hand, and nothing notices when the code changes | The test |
| `--max-size` is listed for `check`, where it does nothing | The option is gone there, and the tables are for each command |
| Nothing says that a signed-in check opens every link, "Log out" included | "Sites that need a login" |
| A header and a cookie are shown on the command line only | The files for them, and why |
| "Works offline from `file://`" without what doesn't | "What doesn't work in a copy" |
| Marketing words ("futuristic") | None |
