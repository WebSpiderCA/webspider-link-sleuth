<p align="center">
<picture>
<source media="(prefers-color-scheme: dark)" srcset="../assets/mark-dark.svg">
<img src="../assets/mark-light.svg" width="120" height="120" alt="WebSpider Link Sleuth's logo: a web inside a magnifying glass">
</picture>
</p>

# WebSpider Link Sleuth

[![CI](https://github.com/WebSpiderCA/webspider-link-sleuth/actions/workflows/ci.yml/badge.svg)](https://github.com/WebSpiderCA/webspider-link-sleuth/actions/workflows/ci.yml)

WebSpider Link Sleuth finds the broken links of a website, and saves copies of websites that work offline. It runs on
your computer, from the command line or as an app, and opens the pages in the Chrome, Edge or Chromium you already have.

Use it on sites that are yours, or that you have permission to test.

**On this page:** [What it does](#what-it-does) · [What you need](#what-you-need) · [Installing it](#installing-it) ·
[First check](#your-first-check) · [First offline copy](#your-first-offline-copy) · [The app](#the-app-in-your-browser)
· [Results](#reading-the-results) · [Options](#all-options) · [Exit codes](#exit-codes) · [CI](#using-it-in-ci) ·
[Logins](#sites-that-need-a-login) · [Blocked sites](#sites-that-block-checkers) · [Limits](#known-limits) ·
[Troubleshooting](#troubleshooting)

## What it does

**A link check** starts at an address, follows the links to the other pages of the site, and checks everything it finds:

- links to pages and files, on the site and elsewhere;
- pictures, scripts, styles, fonts, video and frames, also those named in style sheets;
- links to a part of a page, such as `/prices.html#yearly`: is that part there?
- mail links: is the address written correctly? With `--check-mailto` also: can its domain get mail?

It reads each page after its scripts have run, so it finds links that aren't in the page's source. The result is a
report that says what is broken and on which pages.

**A mirror** is a copy of a site in a folder: its pages, and the pictures, styles and other files they use. Links
between the saved pages lead to the copy, and all others to the live site.

It never sends a form. For everything else it does what a visitor's browser does: it opens addresses.

## What you need

- **Node.js** 22 (22.22.1 or newer), 24 or 26.
- **Chrome, Edge or Chromium,** installed the usual way. The tool finds it by itself.
- **Git,** or a download of this repository from GitHub ("Code", "Download ZIP").

It is tested on Windows and Linux. macOS should work, but hasn't been tried.

## Installing it

The commands are the same in PowerShell and in bash:

```bash
git clone https://github.com/WebSpiderCA/webspider-link-sleuth.git
cd webspider-link-sleuth
npm ci
npm run build
npm link
```

With a download instead of Git: unpack it, go to the folder with `package.json` in it, and begin at `npm ci`.

`npm link` makes the command `webspider` work in every folder. Without it, or when it ends with `EACCES` because npm's
folder belongs to the system, stay in the project's folder and type `node bin/webspider.js` where this page says
`webspider`.

To update it later: `git pull`, `npm ci`, `npm run build`. To take the command away again:
`npm uninstall --global webspider-link-sleuth`.

## Your first check

```bash
webspider check https://example.com/
```

It says what it is doing, and ends with a summary such as this one:

```text
Check done after 5.96s
  Start:      https://example.com/
  Addresses:  35: 28 ok, 4 broken, 2 redirects, 1 skipped
  Pages:      13 read
  Also:       2 broken anchors
  Report:     C:\sites\webspider-out\check-example.com-20261224-132725\report.html
  JSON:       C:\sites\webspider-out\check-example.com-20261224-132725\report.json
```

Open `report.html` in your browser. Each run gets a new folder in `webspider-out`, in the folder you are in. Its name
has the site and the time, so only two runs of one site that start in the same second share a folder.

More examples:

```bash
# Only pages up to three clicks away, and no links to other sites. The report goes to the folder "report".
webspider check https://example.com/ --depth 3 --no-external -o report

# Leave out a calendar, which has no last page.
webspider check https://example.com/ --exclude "*/calendar/*"
```

**Ctrl+C** ends a run early and still writes what was found. A second Ctrl+C stops at once, without a result.

## Your first offline copy

```bash
webspider mirror https://example.com/
```

```text
Mirror done after 5.80s
  Start:      https://example.com/
  Saved:      13 pages, 13 files, 53.9 KB
  Not saved:  4 failed, 2 skipped
  Folder:     C:\sites\webspider-out\mirror-example.com-20261224-132731
  Open:       C:\sites\webspider-out\mirror-example.com-20261224-132731\example.com\index.html
  List:       C:\sites\webspider-out\mirror-example.com-20261224-132731\mirror.json
```

Open the file after `Open:` in your browser.

- **A mirror goes five clicks deep** unless `--depth` says otherwise, and stops at 5 GB unless `--max-total-size` does.
- **To take one part of a site:** `webspider mirror https://example.com/guide/ --no-parent -o guide`.
- **To bring a copy up to date,** give the same folder again with `-o`. Files that you edited aren't replaced, and files
  that are gone from the site stay. When the update is stopped or fails, the finished copy stays as it was.
- **The folder must be empty or have an earlier mirror in it,** so your own files can't be overwritten.
  `--skip-existing` takes a folder with other files too, and leaves alone what is there. Only one with a `mirror.json`
  that isn't this tool's is always refused.

### What doesn't work in a copy

- **Opened from disk,** Chrome blocks module scripts (`type="module"`), pictures that SVG's `<use>` takes from another
  file, captions of videos, and CSS masks. The files are in the copy, and work when a web server sends them. If you have
  Python, this is one, for your computer only:

  ```bash
  python -m http.server 8000 --bind 127.0.0.1 --directory guide
  ```

  Then open `http://127.0.0.1:8000/`, and the site's folder there. A copy made in the app needs none of this: "Open the
  copy" there does the same.
- **What a page fetches when you use it** isn't in the copy, such as search results, or more posts when you scroll.
- **Forms** are sent to the live site.
- **Scripts run again** when you open a page, although it was saved after they had run. Now and then a part of a page
  then shows twice.
- **Video that a player puts together from pieces** (HLS, DASH) isn't saved.

## The app in your browser

```bash
webspider gui
```

This opens the app in your normal browser. It checks links and saves copies as the command line does, shows what it
finds as it goes, and lists your earlier checks and copies.

![The app's first page: check links or save a copy, the address of the website, and two settings](images/app-start-light.png)

![A finished link check in the app, in dark colours: 6 links need repair, with the broken links listed below](images/app-result-dark.png)

- **The app runs in the terminal** you started it from. Ctrl+C there ends it: jobs that still run stop, and write what
  they found.
- **Press Enter in the terminal to open the app again.** Only a tab that was opened for you is connected to it. The same
  address typed into another tab isn't.
- **`webspider gui --no-open`** prints the address instead of opening it. It works once, within 10 minutes. Don't share
  it: whoever opens it first can use the app.
- **`webspider gui --port 8080`** uses that port, not just any free one.
- **Results** go to the folder `WebSpiderOut` in your home folder.
- **Two jobs run at once,** up to 10 wait, and the last 100 stay in the list. "Remove from the list" doesn't delete the
  job's files.

Only your computer can reach the app. In the app a mirror is called a copy, and times are in seconds. The
[option tables](#all-options) name each setting of the app beside its option.

## The app in its own window

In the project's folder:

```bash
npm run gui
```

This is the same app in a window of its own, and it can save to any folder you pick. It has the same list of jobs.

- **The first start downloads Electron,** which shows the window: about 160 MB, once.
- **Closing the window ends the app.** When something still runs, it asks first, and then saves what was found. Ctrl+C
  in the terminal ends it without asking.
- **Signing out of Windows or shutting it down doesn't wait for running jobs,** so their results are lost. A finished
  copy that was being updated stays as it was. The same goes for `webspider gui`.
- **On newer versions of Ubuntu** (23.10 and later) the window doesn't start until a helper program of Electron's
  belongs to root. After the first try, which downloads it:

  ```bash
  sudo chown root:root node_modules/electron/dist/chrome-sandbox
  sudo chmod 4755 node_modules/electron/dist/chrome-sandbox
  ```

  This keeps the browser's sandbox on. It protects your computer from the pages you open, so don't switch it off
  instead.

## Reading the results

### What the words mean

| Word | Meaning |
|---|---|
| ok | It works |
| broken | It doesn't work: an error such as 404 or 500, no answer, a wrong security certificate, or a redirect that ends at one of these |
| blocked | The site turned the checker away. It may well work for a visitor: see [Sites that block checkers](#sites-that-block-checkers) |
| redirect | It works, but leads to another address. Worth updating when the old address may go one day |
| skipped | Left out on purpose: `robots.txt`, `--include`, `--exclude` or `--no-external` |
| not checked | The check ended before its turn, or a mail domain couldn't be looked up |
| broken anchor | The page works, but doesn't have the part that the link names after `#` |
| invalid address | No browser can open what is written there |

**A partial report** misses something, and says what: the check was stopped, it reached `--max-urls`, a page couldn't be
opened or read, or an address is "not checked". A site with more than 5,000 addresses reaches the limit unless you raise
it.

### The files of a check

| File | What |
|---|---|
| `report.html` | The report for people: one file that works offline, with search, filters and the site as a tree |
| `report.json` | Everything, for programs |
| `urls.csv` | Every address with its result, for a spreadsheet |
| `broken.txt` | What is broken and where it was found, one a line, with tabs between |
| `sitemap.xml` | The site's pages, for search engines |

### The files of a mirror

The copy has a folder for each host. Beside them is `mirror.json`: what was saved, what failed and what was left out.

### Before you share a result

- **Reports and `mirror.json` keep addresses as they were found,** with any tokens in them, such as `?token=…`. User
  names and passwords in web addresses are taken out, and so are the values you gave with `--header` and `--cookie`.
- **A copy of a site you were signed in to has your private pages in it.** Keep it to yourself.

## All options

`webspider help check`, `webspider help mirror` and `webspider help gui` show them too. The last column is the setting's
name in the app. Where an option starts with `--no-`, switch that setting off.

### For checks and mirrors

| Option | What it does | Default | In the app |
|---|---|---|---|
| `--url-file <file>` | Reads start addresses from a file, one a line. They can hold a user name and password | | |
| `-d`, `--depth <n>` | How many clicks from the start address to follow. The start address itself is 0. A check still looks at whether the links on the last pages work | check: no limit; mirror: 5 | Clicks from the start page |
| `--max-urls <n>` | Stops after this many addresses, files included | 5000 | Address limit |
| `--include <pattern>` | Only addresses that match. Repeatable | | Only these addresses |
| `--exclude <pattern>` | No addresses that match. Repeatable | | Leave out these addresses |
| `--same-domain` | For `example.com`, takes `shop.example.com` as a part of the site too | | Include subdomains |
| `--ignore-robots` | Doesn't follow the site's `robots.txt`: neither its rules nor the delay it asks for | | Ignore the site's robots.txt |
| `-o`, `--output <folder>` | Where the result goes | a new folder in webspider-out | |
| `-c`, `--concurrency <n>` | How many pages to open at once, at most 32 | 4 | Pages at once |
| `--delay <ms>` | The shortest time between two requests to one site, in milliseconds. What an open page loads by itself doesn't wait | 100 | Seconds between requests |
| `--timeout <ms>` | The longest wait for an answer, in milliseconds: 30 seconds is `30000`. At least 1000 | 30000 | Seconds to wait for an answer |
| `--wait <ms>` | An extra wait for each page, for content that comes late, in milliseconds | 0 | Extra seconds for each page |
| `--block-media` | Opens pages without their pictures, video, sound and fonts, which is faster. These are still checked or saved | | Open pages without pictures and video |
| `--browser <name\|path>` | `chrome`, `msedge`, `chromium`, or the path of its program | the first one found | Browser |
| `--headed` | Shows the browser's window | | Show the browser while it works |
| `--lang <code>` | The language that the browser asks sites for | en-US | Language |
| `--user-agent <text>` | Replaces what the browser calls itself | Chrome's, with this tool's name after it | Browser name to send (user agent) |
| `--ignore-https-errors` | Accepts wrong security certificates, such as those of a test site | | Accept wrong security certificates |
| `--profile <folder>` | A browser profile of the tool's own, which keeps logins from run to run | | Stay signed in from one time to the next |
| `--header "Name: value"` | Sends this header to the site. Repeatable | | Headers to send |
| `--header-file <file>` | Reads headers from a file, one a line | | |
| `--cookie "name=value"` | Sets this cookie for the site. Repeatable | | Cookies to send |
| `--cookie-file <file>` | Reads cookies from a file, one a line | | |
| `--verbose` | Prints what came of each address | | |
| `--quiet` | Prints only the summary and errors | | |
| `--json` | Prints only the summary, as JSON, and errors | | |
| `-h`, `--help` | Shows the command's help | | |

**Patterns:** `*` is any text and `?` is one character. With one of them, a pattern must match the whole address, or its
path. Without them, it can be anywhere in the address. `re:` starts a regular expression, such as `re:/20\d\d/`.

### Only for checks

| Option | What it does | Default | In the app |
|---|---|---|---|
| `--no-external` | Doesn't check links to other sites | | Check links to other websites too |
| `--no-anchors` | Doesn't check links to a part of a page | | Check links to a part of a page |
| `--check-mailto` | Looks up whether the domains of mail links can get mail. Sends none | | Check mail addresses |
| `--fail-on-broken` | Ends with exit code 1 when a link is broken, or a page's links couldn't be read. Blocked links don't count | | |

### Only for mirrors

| Option | What it does | Default | In the app |
|---|---|---|---|
| `--no-parent` | Only pages, frames and linked files in the start address's folder, and below it. Pictures, styles and other files that a page uses are saved from anywhere | | Only this folder of the site |
| `--span-hosts` | Follows links to other sites too. This can become very large | | Follow links to other websites |
| `--accept <ext,ext>` | Only files with these extensions, and those without one | | Only these file types |
| `--reject <ext,ext>` | No files with these extensions | | Leave out these file types |
| `--max-size <size>` | Leaves out larger files. Such as `500k` or `50m` | 100 MB | Largest file |
| `--max-total-size <size>` | Stops when the copy is this large. Such as `500m` or `20g` | 5.00 GB | Most to save in all |
| `--no-convert-links` | Leaves the links in the saved pages as they are | | Make the links work offline |
| `--no-host-dirs` | Doesn't make a folder for each host | | A folder for each website |
| `--skip-existing` | Leaves alone the files that are in the folder already | | Keep files that are there already |

`--no-parent` is the exception to the rule about `--no-`: switch "Only this folder of the site" on.

### For the app

| Option | What it does | Default |
|---|---|---|
| `--port <n>` | Uses this port of your computer | 0, any free one |
| `--no-open` | Prints the address that opens the app, instead of opening it | |
| `-h`, `--help` | Shows the command's help | |

## Exit codes

| Code | `check` and `mirror` | `gui` |
|---|---|---|
| 0 | Done, whatever was found | Ended with Ctrl+C, and every result is written |
| 1 | Done, but something is broken. Only with `--fail-on-broken` | |
| 2 | The command line is wrong. Nothing was started | The command line is wrong. Nothing was started |
| 3 | Something went wrong, such as a browser that didn't start | Something went wrong, such as a port that is in use |
| 130 | Cancelled, such as with Ctrl+C | Ended at once, with a second Ctrl+C |

A mirror that saved nothing at all ends with 3, unless it was cancelled.

## Using it in CI

With `--fail-on-broken`, the check ends with exit code 1 when something is broken, and that makes the build fail. On a
build computer that has Node.js and Chrome:

```bash
git clone https://github.com/WebSpiderCA/webspider-link-sleuth.git
cd webspider-link-sleuth
npm ci
npm run build
node bin/webspider.js check https://example.com/ --fail-on-broken --no-external -o report
```

- **Keep the folder `report`** as a file of the build, so that you can read it when the check fails.
- **`--no-external`** keeps a problem on somebody else's site from failing your build.
- **Codes 2 and 3** mean that the check itself didn't work. Don't take them for broken links.
- **`--json`** prints the summary for a script. Messages about errors go to stderr.
- **On Linux, don't run it as root,** as many containers do: Chrome's sandbox doesn't work there, and the tool doesn't
  run without it.

## Sites that need a login

**Opening a link can do something.** A signed-in check opens every link it finds, and on some sites a plain link signs
you out or deletes something. Leave those out, as in `--exclude "*logout*"`, and use an account that can't do harm.

### Sign in by hand, once

Give the tool a browser profile of its own, and open the sign-in page in a window. `--wait 120000` leaves you two
minutes to sign in:

```bash
webspider check https://example.com/login --profile shop-profile --headed --depth 0 --wait 120000
```

Later checks and mirrors with the same `--profile` are signed in:

```bash
webspider check https://example.com/ --profile shop-profile --exclude "*logout*"
```

- **Tick "Remember me"** or the like when you sign in. Chrome forgets a login that is only for the session when it
  closes.
- **Your everyday browser profile can't be used:** Chrome doesn't allow it. The profile mustn't be open in a browser
  either.
- **In the app:** switch on "Stay signed in from one time to the next". For the one check in which you sign in, also
  switch on "Show the browser while it works", and set "Clicks from the start page" to 0 and "Extra seconds for each
  page" to 120.

**To clear the kept logins,** delete the profile's folder: the one you gave with `--profile`, or for the app
`WebSpiderOut/.webspider-app/browser-profile` in your home folder. End the app first.

### With a header, a cookie or a password

Other users of the computer can see what is on a command line, and your shell remembers it. So put secrets in a file
that only you can read, and don't type them in a command.

In bash, the first line waits for what goes in the file. Type or paste `Authorization: Bearer <your token>`, press
Enter, and then Ctrl+D:

```bash
(umask 077; cat > headers.txt)
webspider check https://example.com/ --header-file headers.txt
```

In PowerShell, do this in your home folder or one below it, which other users can't read (administrators can). The first
line asks for what goes in the file:

```powershell
Read-Host 'Header' | Set-Content headers.txt
webspider check https://example.com/ --header-file headers.txt
```

| File | A line in it |
|---|---|
| `--header-file` | `X-Check: let-me-in` |
| `--cookie-file` | `session=abc123` |
| `--url-file` | `https://name:password@example.com/`, for sites where the browser itself asks for a password |

Empty lines are skipped, and so are those that start with `#`. Delete the files when you are done.

**Who gets them,** whether they come from a file or from `--header` and `--cookie`:

- **Headers** go with every request to the site you check: the start address's host, over `http` as well as `https`, and
  with `--same-domain` the hosts below it. When the start address leads to the same name with or without `www.`, that
  host counts as your site too, from the second page on. Links to other sites, and pictures and scripts from there, are
  asked for without them.
- **One exception is a redirect to another site.** When the browser opens a page of your site, or loads a picture,
  script or other file from it, and is redirected to another site, that site gets the headers too, `Authorization`
  included. Files and links that are checked without the browser don't do this. So give a secret header only when you
  trust the sites that yours redirects to.
- **Cookies** go to the start address's host only: not to the hosts below it, and not along with a redirect to another
  host. If `example.com` leads to `www.example.com`, start at that one.
- **A user name and password** go only to the scheme, host and port of the address they are in.

## Sites that block checkers

**Blocked isn't broken.** Some sites let people in, but turn programs away. The report lists such an address as
"blocked" when it answers 401, 403, 429, 451 or 999, or with a bot check that it recognises. Whether the link works,
only a visit in your own browser can tell.

**What this tool does, and doesn't:**

- It says who it is: `WebSpiderLinkSleuth` and its version are at the end of the user agent, after Chrome's own.
- It follows `robots.txt`, and the delay asked for there. The addresses you give it are opened in any case.
- It waits when a site says that there were too many requests.
- **It doesn't get around bot checks, CAPTCHAs or blocks,** and has no option for it.

**`--ignore-robots`** makes it open pages that the site asks crawlers to stay away from, and pay no attention to the
delay the site asks for. It opens no door: a page that is blocked stays blocked. Use it only for your own site.

**To let it in on a site of your own:**

- In your firewall or bot protection, allow requests whose user agent has `WebSpiderLinkSleuth` in it. Anybody can send
  that name, so this is right only for pages that anybody may see.
- Better: allow requests with a secret header, and send it with `--header-file`.
- In `robots.txt`, the tool follows the rules for `webspider`, or else those for `*`:

  ```text
  User-agent: webspider
  Allow: /
  ```

## Known limits

- **A bot check that looks like an ordinary page,** with an ordinary answer, counts as a page.
- **Links to `#/page` and `#!page`** aren't checked as parts of a page: single-page apps use them as addresses.
- **Text in a script that only looks like an address** isn't checked. Neither is where a form is sent to.
- **Very large sites:** an address takes about 2 KB of memory, and 1,000,000 is the most.
- **One login for each run:** start addresses with two different user names are refused.
- **When a site forgets to send a part of its certificate,** its addresses are checked through the browser, which is
  slower.
- **Scripts of a copied site run when you open the copy.** In the app they can't reach the app or your other results.
  They can send requests to other programs on your computer and network, as any website can, but not read the answers.
- **Not tested so far:** macOS, and the app shown in Firefox or Safari. Safari may not open reports and copies from the
  app, as their addresses end in `.localhost`. The files can be opened from their folder.

## Troubleshooting

| What you see | What to do |
|---|---|
| `No Chrome, Edge or Chromium found` | Install one, or set the variable `CHROME_PATH` to the path of its program |
| `CHROME_PATH names a browser that isn't there` | Correct the variable, or remove it |
| `It can't use its sandbox here` | On Linux, don't run it as root, and use the Chrome that Google's package installs |
| `The profile "…" is open in a browser` | Close that browser |
| `--timeout must be a whole number of milliseconds from 1000 to 3600000` | It is in milliseconds: `--timeout 60000` is a minute |
| `The folder '…' has files that this tool didn't make` | Give a mirror an empty folder, or use `--skip-existing` |
| `Can't use port …: another program uses it` | Choose another port, or leave `--port` out |
| Many links are broken that work in your browser | The site may be slow or overloaded: try `--concurrency 1 --delay 1000 --timeout 60000` |
| Only one page is found | The site may be on another host, such as one that the start address leads to: give that address. Or `robots.txt` doesn't allow the rest: the report says so under "Not checked" |
| A page's content is missing | It may come late: try `--wait 3000` |
| It is slow | The site may ask for a delay in `robots.txt`: the tool then says so when it starts on the site |
| In Git Bash on Windows, `--exclude /calendar/` does nothing | Git Bash turns what starts with `/` into a Windows path. Write `--exclude "*/calendar/*"` |
| PowerShell says that `running scripts is disabled on this system` | Use the Command Prompt instead, or type `npm.cmd` and `webspider.cmd` for `npm` and `webspider` |
| The app says "Open the app again" | Press Enter in the terminal where it runs |

For more detail, add `--verbose`. If it looks like a mistake of the tool, please
[open an issue](https://github.com/WebSpiderCA/webspider-link-sleuth/issues). Take tokens and private addresses out of
what you paste there: issues are public.

## Developing it

- [DESIGN.md](DESIGN.md) explains how it works, and why.
- [AGENTS.md](../AGENTS.md) has the coding standard and the rules for everyone who works on it.
- [docs/rules](rules) has the steps for sprints, reviews and versions.

After `npm ci`, run the tests with `npm test`. They need Chrome, and check only a small site of their own.

## Licence

[MIT](../LICENSE).

The idea comes from Xenu's Link Sleuth. This project isn't connected with it or its author.
