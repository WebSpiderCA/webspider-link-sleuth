# S1-08: Command line and build

`webspider check` and `webspider mirror`, and `npm run build`, which makes the program that ships. Uses S1-07's
`CheckProcessor` and S1-10's `MirrorProcessor`. S1-11 (app server) uses the settings reader below and adds
`webspider gui`.

## Settings, shared with the app server

For S1-11: these are ready to use, and don't depend on the command line.

| File | What |
|---|---|
| `src/types/options.ts` | `RawOptions`, `RunPlaces`, the types of the defaults and limits |
| `src/lib/optionLimits.ts` | `CHECK_DEFAULTS`, `MIRROR_DEFAULTS`, `NUMBER_LIMITS`. Imports nothing, so the screens can use it too |
| `src/lib/runOptions.ts` | `parseCheckOptions(raw, places)`, `parseMirrorOptions(raw, places)`: from what somebody gave to the settings the processors want |
| `src/lib/optionError.ts` | `OptionError`, with `getOption()` and `getProblem()`; `quoteValue(text)` |

```ts
const places = { outputDir, browser: { name, path }, profileDir }; // Chosen by us, never from a request.
const options = parseCheckOptions(request.options, places); // Throws an OptionError: answer 400.
await new CheckProcessor(logger, options, { signal, onEvent }).runCheckAction();
```

- **`raw`** has the names of `CheckOptions` and `MirrorOptions`: `startUrls`, `depth`, `delayMs`, `checkAnchors`, … Its
  values can be of their own type or texts, as a form or the command line gives them: `5` or `"5"`; `104857600` or
  `"100m"`; `["png", "jpg"]` or `"png,jpg"`. On and off are `true` and `false` only.
- **`headers`** is a list of `"Name: value"`, and **`cookies`** one of `"name=value"`. A later header replaces an earlier
  one with the same name.
- **What is left out, or an empty text,** gets its default. `depth: null` is no limit.
- **`outputDir`, `browser` and `profileDir` aren't settings:** in `raw` they are refused, as is every name we don't
  know. A request can therefore never name a program or a folder. S1-11 picks the browser from `findBrowsers()`.
- **An `OptionError`** is about the first setting that is wrong. `getProblem()` is the rest of a sentence: put the
  setting's label before it, as in "Time limit must be a whole number of milliseconds from 1000 to 3600000, not "30"."
  Neither it nor `message` holds a header's or cookie's value, or an address's login.
- Everything that can be known to be wrong without a browser or the disk is found here.

### Limits

The prototype had only lower ones.

| Setting | From | To | Why |
|---|---|---|---|
| `depth` | 0 | 1,000,000 | As many clicks as there can be addresses |
| `concurrency` | 1 | 32 | Each can be an open page in Chrome |
| `delayMs`, `waitMs` | 0 | 1 hour | |
| `timeoutMs` | 1,000 | 1 hour | `--timeout 30` is nearly always meant as seconds, and then every link looked broken |
| `maxUrls` | 1 | 1,000,000 | About 2 GB of memory |
| `maxFileBytes`, `maxTotalBytes` | 1 | | |
