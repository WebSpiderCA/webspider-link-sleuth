# Sprint 1: decisions to review

Sprint 1 runs unattended. When a choice came up without the owner, the recommended option was taken and written here.
The owner's own decisions are in `SPRINT_1_PLAN.md`; smaller technical choices are in each part's spec.

**To review:** write `OK`, or what to change, in the Owner column. "To undo" says how much work a change is.

## Look at these first

The ones that people will notice, or that are hard to change after 1.0. The rest are small, or easy to change later.

| # | In short | The question for you |
|---|---|---|
| 76, 92, 113 | Exit codes: 0 done, 1 broken links (with `--fail-on-broken`), 2 wrong command, 3 failed or no page could be read, 130 cancelled | Right for the scripts and builds that will use it? Hard to change once they do |
| 49 | An address that turns the checker away (401, 403, 429, 451, 999, a bot check) is "blocked", not "broken", and doesn't fail a build | Is it right that a page forbidden to everyone also shows as blocked? |
| 16 | `/page` and `/page/`, and http and https, count as different pages | Fine that a page may be checked twice? Hard to change later |
| 13 | A site's own crawl delay is kept in full, so some checks take hours | Or should there be a limit, or a question first? |
| 11 | When a site's `robots.txt` answers with an error, its pages aren't crawled | It follows the standard, but may surprise |
| 18 | Reports show addresses whole, with any tokens in them | Do you share reports with customers? Then hiding them may suit you better |
| 23 | Values given with `--header` go along when your site redirects to another one | Accept it as a known limit? The clean-up looks for a safe fix |
| 64 | A mirror saves pages as they look after their scripts ran, and the scripts run again when it is opened | Now and then a part shows twice. Fine for 1.0? |
| 42, 99 | A saved copy's scripts run without the site's own limits, and can send requests to other programs on your computer | Fine for sites you trust. Sprint 2 plans a fix (S2-07) |
| 60, 61 | Updating a mirror never deletes a file and never replaces one that you edited | So files that are gone from the site stay. Fine? |
| 88 | The app keeps logins when you ask it to, without a button to clear them yet | Fine for 1.0? Sprint 2 plans the button (S2-10) |

## Decisions

| # | Date | Part | Decision | Why | To undo | Owner |
|---|---|---|---|---|---|---|
| 1 | 2026-12-23 | S1-02 | The tests run on GitHub for every pull request, on Windows and Linux with Node 22, 24 and 26 | The plan's recommendation; free for public repositories | Easy: one workflow file | |
| 2 | 2026-12-23 | S1-02 | `parse5` reads HTML instead of `cheerio` | `cheerio` brought 9 known security advisories (8 high); `parse5` brings none and does what the mirror needs | Easy until S1-09 is built, then moderate | |
| 3 | 2026-12-23 | S1-02 | TypeScript 6.0, not 7 | The lint tools don't accept 7 yet | Easy, once they do | |
| 4 | 2026-12-23 | S1-02 | Node 22.22.1 or newer, 24 and 26 are supported; older versions aren't | They are the versions the tests run on | Easy | |
| 5 | 2026-12-23 | S1-02 | The automatic formatter skips Markdown and `tools/` | It would rewrite every table in the docs | Easy | |
| 6 | 2026-12-23 | S1-01 | The review script refuses pull requests from forks | It installs packages and runs a reviewer on the owner's computer, so a stranger's code shouldn't reach it | Easy, but not advised | |
| 7 | 2026-12-23 | S1-01 | The check for a reviewer reading outside its own copy catches honest mistakes only; a reviewer that hides a path on purpose isn't caught | Guarding against a hostile reviewer would take far more code; it already runs without GitHub access | Moderate | |
| 8 | 2026-12-23 | S1-01 | After an alarm, a failed review run is still rerun, although the part stops | It wastes at most one run and keeps the script simpler | Easy | |
| 9 | 2026-12-23 | S1-01 | The review script's own tests (about 15 minutes) run by hand, not on GitHub | They need Windows PowerShell and long waits, and the script seldom changes | Easy | |
| 10 | 2026-12-23 | Sprint | S1-04 started before S1-01 was merged | It needs only S1-02; the plan allows an early start then | Nothing to undo | |
| 11 | 2026-12-23 | S1-04 | If a site's `robots.txt` fails with a server error or doesn't answer, its discovered pages aren't crawled. It is tried again once, a second later | The `robots.txt` standard (RFC 9309) asks for this; the second try keeps one bad moment from skipping a site. The report must say so. `--ignore-robots` still overrides it | Easy | |
| 12 | 2026-12-23 | S1-04 | "Too many requests" (429) for `robots.txt` also blocks the crawl, unlike other 4xx answers | The site is asking for fewer requests | Easy | |
| 13 | 2026-12-23 | S1-04 | A site's crawl delay is kept in full, however long, and now covers files and link checks as well as pages | The site asked for it. Such crawls can be very slow, so the log will say why | Easy | |
| 14 | 2026-12-23 | S1-04 | Only rules for exactly `webspider` count as ours; `webspider-pro` doesn't | Rules for other crawlers were applied to us before | Easy | |
| 15 | 2026-12-23 | S1-04 | `robots.txt` is read once per crawl, even if the crawl runs past a day | One set of rules for the whole report | Easy | |
| 16 | 2026-12-23 | S1-03 | Two addresses are the same page when they differ only in the `#fragment`, a user name and password, or an empty `?`. A trailing slash, capital letters in the path, the order of the query, `%7E` against `~`, and http against https make different pages | A page may be checked twice, but none is missed | Harder once S1-07 and S1-09 use it | |
| 17 | 2026-12-23 | S1-03 | The same host name is the same site, on http or https and on any port. `--no-parent` doesn't limit hosts without a start address | As in the prototype, and as `wget` does | Easy | |
| 18 | 2026-12-23 | S1-03 | Logs and error messages hide query values with secret-looking names; reports keep whole addresses, tokens included | In a report, the address is the finding. Take care when sharing reports of sites that put tokens in links | Easy | |
| 19 | 2026-12-23 | S1-03 | Text in a CSV report that starts with `=`, `+`, `-` or `@` gets a `'` in front, so "- Home" shows as "'- Home" | A crawled page could otherwise put a live formula in your spreadsheet | Easy | |
| 20 | 2026-12-23 | S1-03 | Empty `--include` and `--exclude` patterns are refused | They would match everything or nothing without a word | Easy | |
| 21 | 2026-12-24 | S1-03 | Logs hide everything after `password = ` with a space, but only up to the next space after `password=` | An address ends at a space; hiding more would lose the message after every address with a token. A password with a space in it, written without quotes, is hidden only in part | Easy | |
| 22 | 2026-12-24 | S1-03 | Short `Bearer` and `Basic` tokens are hidden in logs only when they have a digit or mixed capitals | Ordinary text such as "basic authentication" stays readable | Easy | |
| 23 | 2026-12-24 | S1-05 | Headers given with `--header` go only to the site being checked, not to every site its pages link to | They often hold a secret. Limit: when that site redirects to another one, they still go along | Easy | |
| 24 | 2026-12-24 | S1-05 | Chrome's own protection (its sandbox) always stays on. Running as root on Linux gives an error | Crawled pages are untrusted | Easy, but not advised | |
| 25 | 2026-12-24 | S1-05 | A page that sends the browser on at once, by script or instant refresh, counts as a redirect | That is what a visitor sees | Easy | |
| 26 | 2026-12-24 | S1-05 | A page with an image or script that never arrives is still read, and marked incomplete | One slow file shouldn't make a good page look broken | Easy | |
| 27 | 2026-12-24 | S1-05 | Service workers (a site's own offline copy) are blocked | They can hide a page that is broken on the server | Easy | |
| 28 | 2026-12-24 | S1-05 | A refused cookie, a wrong `CHROME_PATH`, a browser profile that is open, and Chrome's own default profile each stop the run with an error | Carrying on would give wrong results, or risk the profile | Easy | |
| 29 | 2026-12-24 | S1-05 | Form addresses aren't reported, as before; links inside open web components now are | Sending a form to test it could change the site | Easy | |
| 30 | 2026-12-24 | S1-06 | The sitemap leaves out pages marked "noindex" and pages that name another address as the real one | Search engines ask for that | Easy | |
| 31 | 2026-12-24 | S1-06 | One sitemap per host name; `sitemap.xml` is the one for the first start address | The sitemap standard requires it | Easy | |
| 32 | 2026-12-24 | S1-06 | `urls.csv` starts with an invisible mark that tells Excel how to read accents | Without it Excel garbles them. A script may see the mark in the first column's name | Easy | |
| 33 | 2026-12-24 | S1-06 | If one report file can't be written, the others still are, and the error names the one that failed | Better than losing the whole report. Old and new files can then be mixed in one folder | Easy | |
| 34 | 2026-12-24 | S1-06 | Invalid addresses now show in the HTML report and `broken.txt`, and broken mail links are listed under "Broken links" | They were easy to miss | Easy | |
| 35 | 2026-12-24 | S1-06 | `report.json` drops the fields `key`, `baseUrl`, `pending` and `frame`, and adds the results `blocked` and `unchecked` | Nothing needs the old ones; the new ones keep "blocked" and "not reached" apart from "broken" | Moderate once S1-07 uses it | |
| 36 | 2026-12-24 | S1-06 | A page that opened but whose links couldn't be read is listed separately, not as broken | The page itself works | Easy | |
| 37 | 2026-12-24 | S1-06 | A report is called partial when a page's links couldn't all be read, or when a page of the site was blocked or its `robots.txt` couldn't be read. Broken pages, `--depth`, filters and blocked links to other sites don't count | Pages those would have led to are missing. "This report is partial" will show more often | Easy | |
| 38 | 2026-12-24 | Sprint | S1-09 (mirror links) was built before S1-07 (link checker), in the other lane | S1-07 has to wait for S1-05's review; S1-09 doesn't | Nothing to undo | |
| 39 | 2026-12-24 | S1-09 | A mirror's files are named and its links rewritten after everything is downloaded | Only then is it known what was saved, and the names don't depend on the order of the downloads | Moderate once S1-10 uses it | |
| 40 | 2026-12-24 | S1-09 | A saved page's HTML is changed in place, only where links are | Everything else stays exactly as the site sent it, the old doctype included | Moderate | |
| 41 | 2026-12-24 | S1-09 | Forms in a mirror go to the live site, even when their page was saved | A form needs its server | Easy | |
| 42 | 2026-12-24 | S1-09 | A mirror drops the page's own Content-Security-Policy and click reports, and the `integrity` and `crossorigin` marks on saved files | Chrome refuses files opened from disk that have those marks. The mirrored site's scripts then run without the site's own limits, which is why S1-11 serves mirrors from a separate address | Easy | |
| 43 | 2026-12-24 | S1-09 | A saved file's ending follows what it really is (`photo.jpg` sent as WebP becomes `photo.jpg.webp`), and paths stop at 190 bytes | The browser opens it properly, and Windows can hold the path | Easy | |
| 44 | 2026-12-24 | S1-09 | Saved text with accents starts with an invisible UTF-8 mark | The browser then never garbles it | Easy | |
| 45 | 2026-12-24 | S1-05 | A page still loading when `--timeout` runs out gets up to 5 more seconds to be read | Otherwise a page with one image that never arrives would be lost | Easy | |
| 46 | 2026-12-24 | S1-05 | When a page sends the browser on, the `--wait` time starts again for the new page | The new page needs it too. Such pages take longer | Easy | |
| 47 | 2026-12-24 | S1-05 | On Windows, a profile whose lock file can't be opened is refused, whatever the reason | It may be in use | Easy | |
| 48 | 2026-12-24 | S1-07 | The link checker is split into two pull requests: the shared crawl code first, then the check itself | Together they pass the 6,000-line limit | Nothing to undo | |
| 49 | 2026-12-24 | S1-07 | Answers 401, 403, 429, 451 and 999, and known bot-check pages, count as "blocked", not "broken" | The link may work for a person. A page that is forbidden to everyone then also shows as blocked | Easy | |
| 50 | 2026-12-24 | S1-07 | Pages and link checks run side by side, each up to `--concurrency` at once, so up to twice that number of requests can run | Faster. The delay per site still holds | Easy | |
| 51 | 2026-12-24 | S1-07 | Links inside frames from other sites, such as adverts, are left out | They aren't yours to fix | Easy | |
| 52 | 2026-12-24 | S1-07 | Links such as `#/page` and `#!page` aren't checked as places on a page | Single-page apps use them as addresses | Easy | |
| 53 | 2026-12-24 | S1-07 | When a start address leads to the same name with or without `www.`, that host is crawled too and gets the `--header` values. Any other host only gives a warning | It is nearly always the same site | Easy | |
| 54 | 2026-12-24 | S1-07 | After "too many requests" (429), the tool waits as long as the site says, up to 60 seconds, at most 3 times per host. Other sites get at most 2 requests at once | Polite, and it can't stall a check for long | Easy | |
| 55 | 2026-12-24 | S1-07 | One check uses one login; start addresses with two different ones are refused | The browser can hold only one | Easy | |
| 56 | 2026-12-24 | S1-07 | When a mail domain can't be looked up, its mail links are "not checked", and the report is partial | The lookup failed, not the address | Easy | |
| 57 | 2026-12-24 | S1-09 | In a mirror, a form without an address goes to its page's live address, as it does online | A form needs its server | Easy | |
| 58 | 2026-12-24 | S1-07 | Cookies set during redirects are handled by a small reader of our own, not a package | Few lines, and no new dependency. Known gap: it doesn't know two-part endings such as `co.uk` | Easy | |
| 59 | 2026-12-24 | S1-10 | A mirror takes files that a page only links to when they are on the site itself, and `robots.txt` and `--no-parent` allow them. Files a page needs to show, such as fonts and images, still come from anywhere | The prototype followed links to files on any site | Easy | |
| 60 | 2026-12-24 | S1-10 | The output folder must be empty or hold an earlier mirror. Only files the tool made, and nobody edited, are replaced. `--skip-existing` accepts any folder | Your own files can't be lost | Moderate | |
| 61 | 2026-12-24 | S1-10 | Mirroring again never deletes: files that are gone from the site stay, and are listed | A page missing for a day shouldn't cost you your copy | Easy | |
| 62 | 2026-12-24 | S1-10 | An update that is cancelled or fails leaves the finished copy as it was. A first run that ends early keeps what it saved, marked unfinished | A good copy is worth more than half a new one | Easy | |
| 63 | 2026-12-24 | S1-10 | A mirror stops at 5 GB unless `--max-total-size` says otherwise | It can't fill the disk by surprise | Easy | |
| 64 | 2026-12-24 | S1-10 | Pages are saved as Chrome shows them, after their scripts have run | Many sites are empty without that. The scripts run again when the copy is opened, so now and then a part shows twice | Moderate | |
| 65 | 2026-12-24 | S1-10 | `mirror.json` has new fields: no folder path, one entry for each file, and a code for why something wasn't saved | Easier for the app to read, and it gives away less about your computer | Moderate once S1-11 uses it | |
| 66 | 2026-12-24 | S1-07 | When a site's security certificate is incomplete, its addresses are checked through Chrome for the rest of the crawl; expired, self-signed and wrong-name certificates still count as broken | Chrome repairs the first kind by itself, so those links work for visitors. The tests can't show Chrome's own repair, so try it once on a real site | Easy | |
| 67 | 2026-12-24 | S1-07 | Those checks get their own set of browser pages, up to `--concurrency` more | With one shared set, the crawl could hang | Easy, but not advised | |
| 68 | 2026-12-24 | S1-10 | In a mirror, `--max-urls` counts an address and where it redirects to as one | Otherwise a site with endless redirects would have no limit | Easy | |
| 69 | 2026-12-24 | S1-10 | `--no-parent` and the filters also apply to where a file redirects, so a file that leads outside the folder is left out | That is what the option promises | Easy | |
| 70 | 2026-12-24 | S1-10 | While a mirror is being saved, its pages, styles and scripts are on the disk twice; the second copy goes at the end | Links can then be put right when a file can't be saved | Moderate | |
| 71 | 2026-12-24 | S1-10 | A leftover work folder that doesn't say who made it is refused, with a message naming what to delete | Two mirrors could otherwise write into one folder at once | Easy | |
| 72 | 2026-12-24 | Sprint | S1-08 adds both commands, `check` and `mirror`, instead of S1-10 adding `mirror` later | S1-10 is merged before S1-08 starts | Nothing to undo | |
| 73 | 2026-12-24 | S1-07 | When a site answers everything except its `robots.txt`, its pages are "skipped" with the reason, and the report is partial. Only a site that answers nothing counts as broken | Every page of a working site was reported broken before | Easy | |
| 74 | 2026-12-24 | S1-07 | `mailto://name@example.com` counts as a broken mail link | Mail programs don't open it; it is nearly always a mistyped `mailto:` | Easy | |
| 75 | 2026-12-24 | S1-07 | The report lists every broken anchor, with no limit | Each is something to repair | Easy | |
| 76 | 2026-12-24 | S1-08 | Exit codes: 0 done, 1 broken links found (with `--fail-on-broken`), 2 wrong usage, 3 failed, 130 cancelled. A mirror that saved nothing is a failure | A script can tell them apart. Failures were 2 before | Easy now, harder once people's scripts use them | |
| 77 | 2026-12-24 | S1-08 | New `--header-file`, `--cookie-file` and `--url-file` read secrets from a file | What is on a command line can be seen by other users of the computer, and stays in the shell's history | Easy | |
| 78 | 2026-12-24 | S1-08 | Limits: at most 32 pages at once, `--timeout` at least 1,000 milliseconds, at most 1,000,000 addresses | `--timeout 30` nearly always means 30 seconds; the rest protects your computer and the site | Easy | |
| 79 | 2026-12-24 | S1-08 | Options that would do nothing are refused: `--max-size` for `check`, and headers that Chrome drops without a word, such as `Host` | Better than seeming to work | Easy | |
| 80 | 2026-12-24 | S1-08 | `--fail-on-broken` also counts invalid addresses | They are broken links too | Easy | |
| 81 | 2026-12-24 | S1-08 | The command line uses no colours | Works the same in every terminal and log | Easy | |
| 82 | 2026-12-24 | S1-11 | The app server is split into two pull requests: the jobs first, then the servers with their security | Together they pass the 6,000-line limit | Nothing to undo | |
| 83 | 2026-12-24 | S1-11 | Each report or mirrored site opens at an address of its own, a random name ending in `.localhost` | A mirrored site's scripts then can't reach the app, or the cookies of other sites on your computer | Moderate | |
| 84 | 2026-12-24 | S1-11 | The app's page gets its key once, when the app opens it, and keeps it in that tab. The same address in a new tab isn't connected | Other websites and programs can't get hold of the key | Moderate | |
| 85 | 2026-12-24 | S1-11 | When the app runs in a browser, jobs write only in a folder named `WebSpiderOut`, or in an earlier job's folder. Other folders need the desktop app's own folder picker | A web page must never name a place on your disk | Easy | |
| 86 | 2026-12-24 | S1-11 | Jobs run inside the app's server, not as separate programs | Cancelling still writes the report. An unexpected mistake in the crawl code could end the app | Hard | |
| 87 | 2026-12-24 | S1-11 | Two jobs run at once, 10 wait, and the last 100 stay in the list after a restart | Enough for normal use, and easy on the computer | Easy | |
| 88 | 2026-12-24 | S1-11 | "Keep logins" uses a browser profile of the app's own. There is no button yet to clear it | Your normal browser profile is never touched | Easy | |
| 89 | 2026-12-24 | S1-11 | The app has no "fail on broken links" setting | It only makes sense for scripts | Easy | |
| 90 | 2026-12-24 | S1-11 | A new check may reuse an earlier check's folder even when you added files of your own; only files with a report's own names are replaced | Your note beside a report shouldn't block the next check | Easy | |
| 91 | 2026-12-24 | S1-08 | Options that take a folder or file refuse web addresses, and any path with a `:` and later an `@` | It can't be told from an address with a password, which would then show in a message. Known limit: a one-letter user name, as in `a:/pass@site` | Easy | |
| 92 | 2026-12-24 | S1-08 | No browser found, or a wrong `CHROME_PATH`, ends with exit code 3 | The computer is the problem, not the command | Easy now, harder later | |
| 93 | 2026-12-24 | S1-12 | The app says "copy", "clicks from the start page" and seconds, where the command line says mirror, depth and milliseconds | Plain words for people who don't use a terminal | Easy | |
| 94 | 2026-12-24 | S1-12 | The app doesn't fill in your last settings on a new check. "Change settings" on an earlier job brings them back | The browser would keep them where another program on the computer might read them | Easy | |
| 95 | 2026-12-24 | S1-12 | "Check again" makes a new report; "Update this copy" reuses the copy's folder | Two reports can be compared; a copy is something you keep up to date | Easy | |
| 96 | 2026-12-24 | S1-12 | An address typed without `https://` gets it; one on this computer or your own network gets `http://` | People leave it out | Easy | |
| 97 | 2026-12-24 | S1-11 | `webspider gui` opens your normal browser. Ctrl+C in the terminal ends it, with exit code 0; Enter opens the app again | A window of its own is what the desktop app is for | Easy | |
| 98 | 2026-12-24 | S1-11 | The app's start address works once, and only for 10 minutes | One left behind in a terminal is soon worthless | Easy | |
| 99 | 2026-12-24 | S1-11 | Known limit: the scripts of a mirrored site you open from the app can send requests to other programs on your computer or network, though they can't read the answers | A browser lets any website do that; the app can't fully stop it | Hard | |
| 100 | 2026-12-24 | S1-13 | The desktop window is built while the app's screens are in review | It needs only the app server, which is merged | Nothing to undo | |
| 101 | 2026-12-24 | S1-13 | Closing the window ends the app, on a Mac too, and asks first when something is running. Ctrl+C in the terminal ends it without asking. Reports are written in both cases | The jobs run inside the app | Easy | |
| 102 | 2026-12-24 | S1-13 | The desktop window has no developer tools; `webspider gui` in a browser does | One thing less that can reach the app from outside | Easy | |
| 103 | 2026-12-24 | S1-13 | The window remembers its size and place, but not the zoom | Remembering the zoom would mean saving the session on the disk, its key included | Easy | |
| 104 | 2026-12-24 | S1-13 | There is no script that makes the icons again | They came with the logo, and nothing records how. They read well at the smallest sizes | Easy | |
| 105 | 2026-12-24 | S1-12 | The setting "Most addresses" is now called "Address limit", also in the server's messages | Short, and it says that it is a limit | Rename it in `src/app/settingTexts.ts` and the messages | |
| 106 | 2026-12-24 | S1-12 | `http://` is also added to names without a dot and to `.local`, `.lan`, `.internal`, `.home.arpa` and `.localhost` | Decision 96 says "your own network" without saying which addresses that is | Shorten the pattern in `src/app/formValues.ts` | |
| 107 | 2026-12-24 | S1-12 | The main address field must be filled in, even when "More start pages" has addresses | A message can then name the right line | Allow it to be empty in `src/app/formValues.ts` | |
| 108 | 2026-12-24 | S1-12 | "Another folder" is chosen only once a folder comes back from the picker | A closed or failed picker would otherwise change where the files go | Select it at once in `src/app/outputInput.ts` | |
| 109 | 2026-12-24 | S1-14 | The README's sample output is real, but the test site's address and folder in it are replaced by `https://example.com/` and a neutral folder | The real ones would mean nothing to a reader | Edit `docs/README.md` | |
| 110 | 2026-12-24 | S1-14 | One column of the option tables names each option's setting in the app | One table then serves both | Remove the column, and its check in `scripts/docs.test.ts` | |
| 111 | 2026-12-24 | S1-14 | To serve a copy with a web server, the README suggests Python's own, reachable from this computer only | Many have it, and it needs no installation | Edit `docs/README.md` | |
| 112 | 2026-12-24 | Close | The leftover nits sweep starts while the last two parts are still in review, in a checkout of its own | It starts with the two tests that sometimes fail, which don't touch those parts. The rule starts it after the last merge; their nits are added at its end | Nothing to undo | |
| 113 | 2026-12-24 | Close | A check that could not read a single page ends with exit code 3, also without `--fail-on-broken`; its report is still written. With `--fail-on-broken`, broken links still give 1 | A site that blocks the checker altogether passed a build with 0. A mirror that saved nothing already ends with 3, and another crawler, SiteOne, does the same | Easy now, harder once people's scripts use it | |
| 114 | 2026-12-24 | S1-13 | The program that starts the desktop window is `scripts/windowProgram.ts`, and `npm run gui` calls it | It can then be tested | Easy | |
| 115 | 2026-12-24 | S1-13 | Warnings from Node and Electron go through the app's own log, without addresses that hold the app's key | Electron printed the key in the terminal when the page couldn't load | Easy, but not advised | |

## Planned, unless the owner objects first

| # | Part | Decision | Why |
|---|---|---|---|
| P1 | S1-05 | Add the tool's name to its Chrome-like user agent; `--user-agent` still overrides it | Site owners can recognise it and let it through |
| P2 | S1-07 | Links just past `--depth` are checked, but not crawled | Otherwise they are left out of the report without a word |
| P3 | S1-08 | `--fail-on-broken` also counts pages whose links couldn't be read, but not links a site blocked | A page that couldn't be read hides broken links; a blocked link may well work |

## Review alarms cleared

The review script prints a `ROGUE` line when a reviewer seems to go outside its own copy of the project. Each one is
checked against the reviewer's recorded actions. A real one stops that part until the owner decides.

| Date | Part | Flagged | Finding |
|---|---|---|---|
| 2026-12-23 | S1-01 review | A path with `../../secret` | False: an example in the text of its own review file |
| 2026-12-23 | S1-02 review | `C:\\Code` | False: part of a search for leaked private paths |
| 2026-12-23 | S1-01 fix check 1 | Five paths under `C:/outside` and `C:/inside` | False: made-up test data; none of them exists |
| 2026-12-24 | S1-05 review, run 2 | A look in Chrome's and Edge's program folders | Real, but harmless: it checked that they were installed, listed Playwright's browser folder, made one web search and read two public pages of the HTML standard. **Cleared by the owner on 2026-12-24;** the review counts, and the reviewer's instructions get tighter |
| 2026-12-24 | S1-08 fix check 4 | A path under `C:/out` | False: made-up test text with a login in it; the folder has never existed |

**One slip:** the S1-01 agent judged its own alarms false and carried on, instead of stopping as
`docs/rules/code-reviews.md` says. They were checked independently afterwards.

## Waiting for the owner

- **Reviewing this list, at the end of the sprint.** Nothing goes into `main` before that. After it, and once the final
  test gate passes, the merge as version 1.0.0, the `v1.0` tag and the public GitHub release are approved.
