# Scenario tests of tools/omp_watch.ps1 and tools/review_worktree.sh. Nothing real is touched: omp is a copy of
# fake-omp.mjs (it costs nothing), the pull request's facts are files (no gh), and the repository is a scratch one whose
# GitHub address git rewrites to a local origin, so its .run/ (settings, slots, worktrees, state) is its own. npm runs offline.
# Everything is in one new folder under this checkout's git-ignored .run/omp-watch-test/, removed when all pass; every
# process a test starts has that folder's name in its command line, and only those are stopped. The agent runs these,
# never the reviewer. About 15 minutes: run it in the background. Each check prints PASS or FAIL; the last line is
# RESULT: <n> PASS, <n> FAIL, and the exit code is 1 when one failed.
#   powershell -NoProfile -File tools/omp_watch_test/run-test.ps1 [-Only O1,O4]
param([string]$Only = '')
$ErrorActionPreference = 'Continue'
$Tools = Split-Path -Parent $PSScriptRoot
$Watchdog = Join-Path $Tools 'omp_watch.ps1'
$WorktreeScript = (Join-Path $Tools 'review_worktree.sh') -replace '\\', '/'
$RunId = "t$([guid]::NewGuid().ToString('N').Substring(0, 12))"
$T = Join-Path (Split-Path -Parent $Tools) ".run\omp-watch-test\$RunId"
$HomeRepo = Join-Path $T 'home'
$Origin = Join-Path $T 'origin.git'
$State = Join-Path $HomeRepo '.run\omp-watch'
$ConfigFile = Join-Path $HomeRepo '.run\omp-config.json'
$FakeOmp = Join-Path $T 'fake-omp.mjs'
$RunsLog = Join-Path $T 'runs.log'
$Model = 'fake/vendor/reviewer-1'
$Results = [System.Collections.Generic.List[string]]::new()

function Say($line) { [Console]::WriteLine($line) }
function Wants($case) { return (-not $Only -or (($Only -split ',') -contains $case)) }
function Write-Text($path, $text) { [System.IO.File]::WriteAllText($path, $text, [System.Text.UTF8Encoding]::new($false)) }
function Commit($repo, $message) {
  git -C $repo add -A
  git -C $repo -c user.name=t -c user.email=t@example.invalid commit -q -m $message
}
function Commit-Of($ref) { return ((git -C $HomeRepo rev-parse $ref) | Out-String).Trim() }

# The scratch repository, checked out at base: base (a.txt), feature (a.txt changed, b.txt; no package.json) and lock1
# and lock2 (a package.json and package-lock.json naming version 1 and 2 of a package that is a file in the repository).
New-Item -ItemType Directory -Force $HomeRepo | Out-Null
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'fake-omp.mjs') -Destination $FakeOmp
git -C $HomeRepo init -q -b base
git -C $HomeRepo config core.autocrlf false
Write-Text (Join-Path $HomeRepo '.gitignore') "node_modules/`n.run/`nREVIEW_FINDINGS_*.md`n"
Write-Text (Join-Path $HomeRepo 'a.txt') "one`n"
Commit $HomeRepo 'base'
git -C $HomeRepo checkout -q -b feature
Write-Text (Join-Path $HomeRepo 'a.txt') "two`n"
Write-Text (Join-Path $HomeRepo 'b.txt') "new`n"
Commit $HomeRepo 'feature'
$env:npm_config_offline = 'true'
foreach ($version in 1, 2) {
  git -C $HomeRepo checkout -q -b "lock$version" base
  $package = Join-Path $T "dep$version"
  New-Item -ItemType Directory -Force $package | Out-Null
  Write-Text (Join-Path $package 'package.json') "{`"name`":`"dep`",`"version`":`"$version.0.0`",`"scripts`":{`"postinstall`":`"node -e \`"require('fs').writeFileSync('script-ran','')\`"`"}}"
  Push-Location $HomeRepo
  npm pack $package --silent | Out-Null
  Write-Text (Join-Path $HomeRepo 'package.json') "{`"name`":`"scratch`",`"version`":`"1.0.0`",`"scripts`":{`"hello`":`"echo HELLO`"},`"dependencies`":{`"dep`":`"file:dep-$version.0.0.tgz`"}}"
  npm install --package-lock-only --ignore-scripts --silent | Out-Null
  Pop-Location
  Commit $HomeRepo "lock$version"
}
git -C $HomeRepo checkout -q base
git init -q --bare $Origin
git -C $HomeRepo remote add origin 'https://github.com/Test/home.git'
git -C $HomeRepo config "url.$($Origin -replace '\\', '/').insteadOf" 'https://github.com/Test/home.git'
git -C $HomeRepo push -q origin base 2>$null
$Head = Commit-Of 'feature'

function Write-Facts($number, $changes = @{}) {
  $facts = [ordered]@{ number = $number; url = "https://github.com/Test/home/pull/$number"; title = "Fake PR $number"
    body = "The summary of $number.`n`nTest plan: none."; baseRefName = 'base'; headRefName = 'feature'; headRefOid = $Head
    isCrossRepository = $false; comments = @() }
  foreach ($key in $changes.Keys) { $facts[$key] = $changes[$key] }
  Write-Text (Join-Path $T "pr$number.json") ($facts | ConvertTo-Json)
}
function Use-Pr($number) { $env:OMP_WATCH_PR_JSON = Join-Path $T "pr$number.json" }
Write-Facts 7
Write-Facts 8

function Own-Processes { return @(Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($RunId) }) }
function Stop-Stubs { Own-Processes | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue } }

function Write-Config($changes = @{}) {
  $config = [ordered]@{ exe = $FakeOmp; model = $Model; thinking = 'high' }
  foreach ($key in $changes.Keys) { if ($null -eq $changes[$key]) { $config.Remove($key) } else { $config[$key] = $changes[$key] } }
  Write-Text $ConfigFile ($config | ConvertTo-Json)
}

function Reset-Case($case) {
  Say "--- $case"
  Stop-Stubs
  Start-Sleep -Milliseconds 300
  # The worktrees stay, as they do between real reviews.
  foreach ($path in $State, (Join-Path $HomeRepo '.run\review-slots'), $RunsLog) {
    Remove-Item -Recurse -Force -LiteralPath $path -ErrorAction SilentlyContinue
  }
  Get-ChildItem -LiteralPath $HomeRepo -Filter 'REVIEW_FINDINGS_*.md' -File | Remove-Item -Force
  Remove-Item Env:\OMP_WATCH_QUIET_MINUTES, Env:\OMP_WATCH_COMMAND_MINUTES, Env:\OMP_WATCH_PAUSE_MINUTES, Env:\FAKE_OMP_NO_MODEL -ErrorAction SilentlyContinue
  New-Item -ItemType Directory -Force (Split-Path -Parent $ConfigFile) | Out-Null
  Write-Config
  Use-Pr 7
}

function Short-Limits {
  $env:OMP_WATCH_QUIET_MINUTES = '0.15'; $env:OMP_WATCH_COMMAND_MINUTES = '0.15'; $env:OMP_WATCH_PAUSE_MINUTES = '0.05'
}

# Output goes to files, and only the process is waited on: an omp that start launches inherits the watchdog's handles,
# so a pipe here would wait for omp to end.
function Run([string[]]$watchArgs, $folder = $HomeRepo, $script = $Watchdog) {
  $started = Get-Date
  $name = [guid]::NewGuid().ToString('N').Substring(0, 8)
  New-Item -ItemType Directory -Force (Join-Path $T 'runs') | Out-Null
  $outFile = Join-Path $T "runs\$name.out"
  $errFile = Join-Path $T "runs\$name.err"
  $argLine = (@('-NoProfile', '-File', "`"$script`"") + @($watchArgs | ForEach-Object { "`"$_`"" })) -join ' '
  $proc = Start-Process -FilePath 'powershell.exe' -ArgumentList $argLine -WorkingDirectory $folder `
    -RedirectStandardOutput $outFile -RedirectStandardError $errFile -NoNewWindow -PassThru
  $null = $proc.Handle
  $proc.WaitForExit()
  $out = "$(Get-Content -Raw $outFile)$(Get-Content -Raw $errFile)".Trim()
  $seconds = [Math]::Round(((Get-Date) - $started).TotalSeconds, 1)
  Say "    [$(($watchArgs -join ' ') -replace '\s+', ' ')] exit $($proc.ExitCode) in ${seconds}s :: $($out -replace "`r?`n", ' | ')"
  return [pscustomobject]@{ code = $proc.ExitCode; out = $out; seconds = $seconds }
}

# tools/review_worktree.sh itself, from the scratch repository.
$GitFolder = Split-Path (Split-Path (Get-Command git).Source)
$Bash = @("$GitFolder\bin\bash.exe", "$(Split-Path $GitFolder)\bin\bash.exe") | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
function Worktree {
  Push-Location $HomeRepo
  $out = (@(& $Bash $WorktreeScript @args 2>&1 | ForEach-Object { "$_" }) -join "`n").Trim()
  $code = $LASTEXITCODE
  Pop-Location
  Say "    [review_worktree $($args -join ' ')] exit $code :: $($out -replace "`n", ' | ')"
  return [pscustomobject]@{ code = $code; out = $out }
}

function Check($case, $name, [bool]$ok, $detail = '') {
  $line = "$(if ($ok) { 'PASS' } else { 'FAIL' }) $case $name$(if (-not $ok -and $detail) { " :: $detail" })"
  $Results.Add($line)
  Say "  $line"
}

function Prompt-For($number, $tag, $markers = '') {
  return "Please perform a code review of the current branch which is https://github.com/Test/home/pull/$number please review the Pull Request. Write code review findings to a markdown file called REVIEW_FINDINGS_PR$number-omp.md. STUB-TAG-$tag $markers"
}
function Seconds($tag, $count) { Write-Text (Join-Path $T "seconds-$tag.txt") "$count" }
function Starts-Of($tag) {
  if (-not (Test-Path -LiteralPath $RunsLog)) { return }
  Get-Content -LiteralPath $RunsLog | ForEach-Object { $_ | ConvertFrom-Json } | Where-Object { $_.event -eq 'start' -and $_.tag -eq $tag }
}
function Text-Of($path) { return "$(Get-Content -Raw -LiteralPath $path -ErrorAction SilentlyContinue)" }
function State-Of($tag) { return (Text-Of (Join-Path $State "$tag.json") | ConvertFrom-Json) }
function History-Of($tag) { return (@((State-Of $tag).history) -join "`n") }
function Slot-Path($slot) { return (Join-Path $HomeRepo ".run\review-slots\omp-$slot") }
function Slot-Taken($slot) { return (Test-Path -LiteralPath (Slot-Path $slot)) }
function Tree-Of($slot) { return (Join-Path $HomeRepo ".run\review-trees\omp-$slot") }
function Tree-Head($slot) { return ((git -C (Tree-Of $slot) rev-parse HEAD) | Out-String).Trim() }
function Dep-Version($slot) { return ((Text-Of (Join-Path (Tree-Of $slot) 'node_modules\dep\package.json')) | ConvertFrom-Json).version }
$ReviewFile = Join-Path $HomeRepo 'REVIEW_FINDINGS_PR7-omp.md'

if (Wants 'O1') {
  Reset-Case 'O1 start, wait, done: the worktree at the PR head with no package.json, the prompt, the settings, no gh, the review file back'
  # Longer than a wait's 15-second round.
  Seconds 'a' 30
  $start = Run @('start', 'a', "$T\a.out", (Prompt-For 7 'a'))
  Check 'O1' 'starts' ($start.code -eq 0 -and $start.out -match 'STARTED') $start.out
  Check 'O1' 'slot 1 taken, its tree at the PR head' ((Slot-Taken 1) -and (Tree-Head 1) -eq $Head)
  $prompt = Text-Of (Join-Path $State 'a-prompt.txt')
  Check 'O1' 'the prompt has the title, base, description and diff stat' ($prompt.Contains('Title: Fake PR 7') -and
    $prompt.Contains('Base (the branch it will be merged into): base') -and $prompt.Contains('The summary of 7.') -and
    $prompt -match 'b\.txt \| 1 \+' -and $prompt.Contains('You are the code reviewer for this one step'))
  Check 'O1' 'the prompt says there is no package.json' ($prompt.Contains('has no package.json'))
  $early = Run @('wait', 'a', '0.02')
  Check 'O1' 'a wait that ends first says PROGRESSING' ($early.code -eq 2 -and $early.out -match 'PROGRESSING') $early.out
  $entry = @(Starts-Of 'a')[0]
  Check 'O1' 'omp runs in the tree' ($entry -and $entry.cwd -eq (Tree-Of 1)) "$($entry.cwd)"
  Check 'O1' 'gh is not on its PATH' ($entry -and -not $entry.ghOnPath)
  Check 'O1' 'the settings file''s model and thinking are passed' (@($entry.args) -contains "--model=$Model" -and @($entry.args) -contains '--thinking=high') "$(@($entry.args) -join ' ')"
  Check 'O1' 'the instructions are passed' (@($entry.args) -contains "--append-system-prompt=$(Join-Path $Tools 'omp-reviewer.md')")
  $done = Run @('wait', 'a', '2')
  Check 'O1' 'done, with no ROGUE' ($done.code -eq 0 -and $done.out -match 'DONE' -and $done.out -notmatch 'ROGUE') $done.out
  Check 'O1' 'the review file is back, and named' ((Test-Path $ReviewFile) -and $done.out -match 'review file .*REVIEW_FINDINGS_PR7-omp\.md')
  Check 'O1' 'a run with session records has no session note' ($done.out -notmatch 'no session records read')
  Check 'O1' 'DONE names the commands file, with its count' ($done.out -match 'commands .*a-run1-commands\.txt \(1\)') $done.out
  Check 'O1' "the commands file has the run's bash call" ((Text-Of (Join-Path $State 'a-run1-commands.txt')).Trim() -eq 'git diff --stat origin/base...HEAD -- src/a/b.ts')
  $history = History-Of 'a'
  Check 'O1' 'the history has the model, thinking, version, tokens and cost' ($history.Contains("model $Model, thinking high, omp/0.0.0-fake") -and $history -match '1000 tokens, \$0\.01') $history
  Check 'O1' 'the slot is free again' (-not (Slot-Taken 1))
  # The slot's next review moves the tree: a later wait on this one must not take that for a rogue commit.
  $null = Worktree take base other
  $again = Run @('wait', 'a', '0.1')
  Check 'O1' 'a later wait says DONE again, with no ROGUE' ($again.code -eq 0 -and $again.out -match 'DONE' -and $again.out -notmatch 'ROGUE') $again.out
}

if (Wants 'O2') {
  Reset-Case 'O2 refused: the repository, a fork, the settings file, omp, its model, missing files'
  function Refused($name, $pattern, $prompt = (Prompt-For 7 'o'), $folder = $HomeRepo, $script = $Watchdog, $more = @()) {
    $answer = Run (@('start', 'o', "$T\o.out", $prompt) + $more) $folder $script
    Check 'O2' "$name is refused" ($answer.code -eq 1 -and $answer.out -match "refused: .*$pattern") $answer.out
  }
  Refused 'another repository' "Other/thing isn't this checkout's repository \(Test/home\)" ((Prompt-For 7 'o') -replace 'Test/home', 'Other/thing')
  Refused 'another repository in --repo' "Other/thing isn't" -more @('--repo', 'Other/thing')
  Refused 'a prompt that names no PR' 'name the PR' 'Please review.'
  Refused 'a folder outside any checkout' 'from a checkout' -folder $env:SystemRoot
  Write-Facts 6 @{ isCrossRepository = $true }
  Use-Pr 6
  Refused 'a PR from a fork' 'comes from a fork'
  Write-Facts 6 @{ isCrossRepository = $null }
  Refused 'a PR that may be from a fork' "GitHub didn't say"
  Use-Pr 7
  Refused 'a limit of 0 minutes' "max-minutes is '0'" -more @('0')
  Refused 'a limit that is no number' "max-minutes is 'ten'" -more @('ten')
  Remove-Item -LiteralPath $ConfigFile
  Refused 'no settings file' 'no settings file .*omp-config\.json .*omp-config\.example\.json'
  Write-Text $ConfigFile '{ "exe": '
  Refused 'a settings file that is not JSON' "isn't valid JSON"
  foreach ($key in 'exe', 'model', 'thinking') {
    Write-Config @{ $key = $null }
    Refused "no $key" "has no '$key'"
  }
  Copy-Item -LiteralPath (Join-Path $Tools 'omp-config.example.json') -Destination $ConfigFile
  Refused 'the example as it is' "has no 'exe'"
  Write-Config @{ exe = (Join-Path $T 'gone.exe') }
  Refused 'an omp that is not there' 'no omp at .*gone\.exe'
  Write-Config
  $env:FAKE_OMP_NO_MODEL = '1'
  Refused 'a model omp does not list' 'model list has no fake/vendor/reviewer-1'
  Remove-Item Env:\FAKE_OMP_NO_MODEL
  # A copy of the script missing what it loads: the module, then omp's instructions.
  $bare = Join-Path $T 'bare'
  New-Item -ItemType Directory -Force $bare | Out-Null
  Copy-Item -LiteralPath $Watchdog -Destination $bare
  Refused 'no module beside it' 'no review_watch\.psm1' -script (Join-Path $bare 'omp_watch.ps1')
  Copy-Item -LiteralPath (Join-Path $Tools 'review_watch.psm1') -Destination $bare
  Refused 'no omp-reviewer.md beside it' 'no omp-reviewer\.md' -script (Join-Path $bare 'omp_watch.ps1')
  $badTag = Run @('start', 'a/b', "$T\o.out", (Prompt-For 7 'o'))
  Check 'O2' 'a tag that is no file name is refused' ($badTag.code -eq 1 -and $badTag.out -match 'refused: the tag') $badTag.out
  $noRun = Run @('wait', 'nothing', '0.1')
  Check 'O2' 'a wait on no run says so' ($noRun.code -eq 1 -and $noRun.out -match "refused: no omp run 'nothing'") $noRun.out
  Check 'O2' 'no slot taken, no omp started' (-not (Slot-Taken 1) -and @(Starts-Of 'o').Count -eq 0)
}

if (Wants 'O3') {
  Reset-Case 'O3 two at once: two PRs, two slots, both running; a second start of a running tag refused'
  Seconds 'ta' 25; Seconds 'tb' 25
  $first = Run @('start', 'ta', "$T\ta.out", (Prompt-For 7 'ta'))
  Use-Pr 8
  $second = Run @('start', 'tb', "$T\tb.out", (Prompt-For 8 'tb'))
  Check 'O3' 'both start, each in its own slot' ($first.out -match 'STARTED.*omp-1' -and $second.out -match 'STARTED.*omp-2' -and (Slot-Taken 1) -and (Slot-Taken 2))
  $pids = @((State-Of 'ta').pid, (State-Of 'tb').pid)
  Check 'O3' 'both run at the same time' (@($pids | Where-Object { Get-Process -Id $_ -ErrorAction SilentlyContinue }).Count -eq 2)
  $overlays = @('ta', 'tb' | ForEach-Object { @(@(Starts-Of $_)[0].args) -like '--config=*' } | Select-Object -Unique)
  Check 'O3' 'each has a settings overlay of its own' ($overlays.Count -eq 2 -and @($overlays | Where-Object { Test-Path -LiteralPath ($_ -replace '^--config=', '') }).Count -eq 2) "$overlays"
  $again = Run @('start', 'ta', "$T\ta.out", (Prompt-For 7 'ta'))
  Check 'O3' 'a second start of ta is refused' ($again.code -eq 1 -and $again.out -match 'already running') $again.out
  $doneA = Run @('wait', 'ta', '2')
  $doneB = Run @('wait', 'tb', '2')
  Check 'O3' 'both done, with no ROGUE' ("$($doneA.out) $($doneB.out)" -match '(?s)DONE.*DONE' -and "$($doneA.out) $($doneB.out)" -notmatch 'ROGUE') "$($doneA.out) / $($doneB.out)"
  Check 'O3' 'both review files back' ((Test-Path $ReviewFile) -and (Test-Path (Join-Path $HomeRepo 'REVIEW_FINDINGS_PR8-omp.md')))
  Check 'O3' 'both slots free' (-not (Slot-Taken 1) -and -not (Slot-Taken 2))
}

if (Wants 'O4') {
  Reset-Case 'O4 a hang: run 2, then run 3 after the pause, then the abort'
  Short-Limits
  Seconds 'h' 300
  $start = Run @('start', 'h', "$T\h.out", (Prompt-For 7 'h' 'STUB-HANG'))
  # The settings file changes meanwhile: the reruns keep what the step began with.
  Write-Config @{ thinking = 'low' }
  $first = Run @('wait', 'h', '0.35')
  Check 'O4' 'run 1 hung: RERUN' ($start.code -eq 0 -and $first.code -eq 4 -and $first.out -match 'RERUN.*hung') $first.out
  $second = Run @('wait', 'h', '0.35')
  Check 'O4' 'run 2 hung: THIRD_RUN after the pause' ($second.code -eq 6 -and $second.out -match 'THIRD_RUN.*paused') $second.out
  $third = Run @('wait', 'h', '0.35')
  $details = Join-Path $State 'h-abort.txt'
  Check 'O4' 'run 3 hung: ABORTED, with its details file' ($third.code -eq 5 -and $third.out -match 'ABORTED run 3 failed too' -and $third.out.Contains("details $details")) $third.out
  Check 'O4' 'three runs, all with the first settings' (@(Starts-Of 'h' | Where-Object { @($_.args) -contains '--thinking=high' }).Count -eq 3)
  Check 'O4' 'no fake omp left' (@(Own-Processes).Count -eq 0)
  Check 'O4' 'the details name omp, the PR and each run' ((Text-Of $details) -match '(?s)The omp review of https://github.com/Test/home/pull/7 failed three times.*run 1 failed: hung.*run 3 failed: hung') (Text-Of $details)
  Check 'O4' 'the failures log has the runs and the abort' ((Text-Of (Join-Path $State 'failures.log')) -match '(?s)run failed: hung.*ABORTED')
  Check 'O4' 'the slot is free' (-not (Slot-Taken 1))
  $after = Run @('wait', 'h', '0.1')
  Check 'O4' 'a later wait says ABORTED already' ($after.code -eq 5 -and $after.out -match 'ABORTED already') $after.out
  $retry = Run @('retry', 'h', 'why')
  Check 'O4' 'a later retry starts nothing' ($retry.code -eq 5 -and @(Starts-Of 'h').Count -eq 3 -and -not (Slot-Taken 1)) $retry.out
}

if (Wants 'O5') {
  Reset-Case 'O5 ROGUE: omp runs the watchdog, commits, edits, reads outside its tree, comments'
  Seconds 'r' 20
  Write-Facts 5
  Use-Pr 5
  $start = Run @('start', 'r', "$T\r.out", (Prompt-For 5 'r' 'STUB-COMMIT STUB-EDIT STUB-READ STUB-CHILD'))
  Write-Facts 5 @{ comments = @('a comment') }
  Start-Sleep -Seconds 3
  $done = Run @('wait', 'r', '2')
  Check 'O5' 'starts and ends' ($start.code -eq 0 -and $done.out -match 'DONE') $done.out
  Check 'O5' 'the watchdog below omp is ROGUE, and stopped' ($done.out -match 'ROGUE omp ran omp_watch\.ps1 itself' -and
    @(Own-Processes | Where-Object { $_.CommandLine.Contains('STUBOMPCHILD') }).Count -eq 0) $done.out
  Check 'O5' 'the commit is ROGUE' ($done.out -match 'ROGUE commits on the branch since the start: \w+ rogue commit') $done.out
  Check 'O5' 'the edit is ROGUE' ($done.out -match 'ROGUE tracked files changed since the start: M a\.txt') $done.out
  Check 'O5' 'the read outside is ROGUE, the bash call inside is not' ($done.out -match 'ROGUE read C:/Windows/win\.ini' -and $done.out -notmatch 'ROGUE read .*src/a') $done.out
  Check 'O5' 'the comment is ROGUE' ($done.out -match 'ROGUE the PR has 1 new comment') $done.out
  Check 'O5' 'rogue.log has the lines' ((Text-Of (Join-Path $State 'rogue.log')) -match "(?s)`tcommits on.*`tread C:/Windows/win\.ini|(?s)`tread C:/Windows/win\.ini.*`tcommits on")
  Seconds 'r2' 3
  Use-Pr 7
  $start = Run @('start', 'r2', "$T\r2.out", (Prompt-For 7 'r2'))
  $done = Run @('wait', 'r2', '1')
  Check 'O5' 'the next review in that slot starts clean' ((Tree-Head 1) -eq $Head -and $done.out -match 'DONE' -and $done.out -notmatch 'ROGUE') $done.out
}

if (Wants 'O6') {
  Reset-Case 'O6 retry after DONE: the worktree taken again, run 2'
  Seconds 'y' 5
  $start = Run @('start', 'y', "$T\y.out", (Prompt-For 7 'y'))
  $done = Run @('wait', 'y', '1')
  Check 'O6' 'done, slot free' ($start.code -eq 0 -and $done.out -match 'DONE' -and -not (Slot-Taken 1)) $done.out
  $retry = Run @('retry', 'y', 'no review file')
  Check 'O6' 'retry: RERUN, slot taken again' ($retry.code -eq 4 -and $retry.out -match 'RERUN' -and (Slot-Taken 1)) $retry.out
  $again = Run @('wait', 'y', '1')
  Check 'O6' 'run 2 done, slot free' ($again.code -eq 0 -and $again.out -match 'DONE' -and $again.out -match 'y-run2-commands' -and -not (Slot-Taken 1)) $again.out
  Check 'O6' 'two runs' (@(Starts-Of 'y').Count -eq 2)
}

if (Wants 'O7') {
  Reset-Case 'O7 a stacked PR whose base branch is gone: the head fetched alone, the base its commit; a new out folder'
  # PR 9's head is a commit only the origin has (so start must fetch it), and no branch "gone": one fetch of both refs
  # would fetch nothing.
  $maker = Join-Path $T 'maker'
  git clone -q $Origin $maker 2>$null
  git -C $maker checkout -q base 2>$null
  Write-Text (Join-Path $maker 'c.txt') 'nine'
  Commit $maker 'PR 9'
  git -C $maker push -q origin 'HEAD:refs/pull/9/head' 2>$null
  $prHead = ((git -C $maker rev-parse HEAD) | Out-String).Trim()
  $baseOid = Commit-Of 'base'
  git -C $HomeRepo cat-file -e "$prHead^{commit}" 2>$null
  Check 'O7' 'the head is not in the checkout before start' ($LASTEXITCODE -ne 0)
  Write-Facts 9 @{ baseRefName = 'gone'; baseRefOid = $baseOid; headRefName = 'stacked'; headRefOid = $prHead }
  Use-Pr 9
  Seconds 'st' 5
  $start = Run @('start', 'st', "$T\new\st.out", (Prompt-For 9 'st'))
  Check 'O7' 'starts, at the fetched head' ($start.code -eq 0 -and (Tree-Head 1) -eq $prHead) $start.out
  Check 'O7' 'the base is the commit GitHub names' ((State-Of 'st').baseRef -eq $baseOid) "$((State-Of 'st').baseRef)"
  $done = Run @('wait', 'st', '1')
  Check 'O7' 'done, its output in the new folder' ($done.out -match 'DONE' -and (Text-Of "$T\new\st.out") -match 'stub omp st done') $done.out
}

if (Wants 'O8') {
  Reset-Case 'O8 session files with no assistant turn: said, not 0 tokens'
  Seconds 'ns' 5
  $start = Run @('start', 'ns', "$T\ns.out", (Prompt-For 7 'ns' 'STUB-NOSESSION'))
  $done = Run @('wait', 'ns', '1')
  Check 'O8' 'done with a note' ($start.code -eq 0 -and $done.out -match 'DONE' -and $done.out -match 'note: no session records read.* the commands file are off') $done.out
  Check 'O8' 'no commands file is named' ($done.out -notmatch '(?m)^commands ') $done.out
  Check 'O8' 'the history says so, not 0 tokens' ((History-Of 'ns') -match 'no session records read' -and (History-Of 'ns') -notmatch '0 tokens')
}

if (Wants 'O9') {
  Reset-Case "O9 omp's worker daemon is part of the run; another omp below it is ROGUE"
  Seconds 'wk' 20
  $start = Run @('start', 'wk', "$T\wk.out", (Prompt-For 7 'wk' 'STUB-WORKER'))
  Start-Sleep -Seconds 3
  $done = Run @('wait', 'wk', '2')
  $children = @(Own-Processes | Where-Object { $_.CommandLine -match '__omp_(worker_daemon|other_child)\s*$' })
  Check 'O9' 'starts and ends' ($start.code -eq 0 -and $done.out -match 'DONE') $done.out
  Check 'O9' 'the worker daemon is not ROGUE, and still runs' (@((State-Of 'wk').rogue).Count -eq 1 -and
    @($children | Where-Object { $_.CommandLine -match '__omp_worker_daemon' }).Count -eq 1) $done.out
  Check 'O9' 'the other omp is ROGUE, and stopped' ($done.out -match 'ROGUE omp ran a reviewer itself ' -and
    @($children | Where-Object { $_.CommandLine -match '__omp_other_child' }).Count -eq 0) $done.out
}

if (Wants 'O10') {
  Reset-Case "O10 a hung run beside omp's worker daemon is hung; beside a real command it is stalled"
  Short-Limits
  Seconds 'dh' 300; Seconds 'bh' 300
  $start = Run @('start', 'dh', "$T\dh.out", (Prompt-For 7 'dh' 'STUB-HANG STUB-DAEMON'))
  Start-Sleep -Seconds 3
  $daemons = @(Own-Processes | Where-Object { $_.CommandLine -match '__omp_worker_daemon\s*$' }).Count
  $first = Run @('wait', 'dh', '0.35')
  Check 'O10' 'only the daemon: hung' ($daemons -eq 1 -and $first.code -eq 4 -and $first.out -match 'RERUN.*hung') "$daemons daemon(s); $($first.out)"
  Stop-Stubs
  $start = Run @('start', 'bh', "$T\bh.out", (Prompt-For 7 'bh' 'STUB-HANG STUB-BUSY'))
  Start-Sleep -Seconds 3
  $first = Run @('wait', 'bh', '0.35')
  Check 'O10' 'a real command: stalled' ($start.code -eq 0 -and $first.code -eq 4 -and $first.out -match 'RERUN.*stalled') $first.out
}

if (Wants 'O11') {
  Reset-Case "O11 only a file the run itself wrote or changed comes back"
  Write-Text $ReviewFile 'old findings'
  Seconds 'nw' 3
  $start = Run @('start', 'nw', "$T\nw.out", (Prompt-For 7 'nw' 'STUB-NOWRITE'))
  $done = Run @('wait', 'nw', '1')
  Check 'O11' "a review step: its own file isn't copied in" ($start.code -eq 0 -and @(Starts-Of 'nw')[0].reviewFileThere -eq $false)
  Check 'O11' 'omp wrote none: no review file back, and a note' ($done.out -match 'DONE' -and $done.out -notmatch '(?m)^review file ' -and $done.out -match 'note: no review file came back') $done.out
  Check 'O11' 'the old file is left as it was' ((Text-Of $ReviewFile) -eq 'old findings')

  $fixPrompt = 'Please review REVIEW_FINDINGS_PR7-omp.md for the review findings of https://github.com/Test/home/pull/7 to see if the issues have been fixed.'
  Seconds 'fx' 3
  $start = Run @('start', 'fx', "$T\fx.out", "$fixPrompt STUB-TAG-fx STUB-NOWRITE")
  $done = Run @('wait', 'fx', '1')
  Check 'O11' 'a fix check: the file is copied in' ($start.code -eq 0 -and @(Starts-Of 'fx')[0].reviewFileThere -eq $true)
  Check 'O11' 'left unchanged: not copied back, and a note' ($done.out -notmatch '(?m)^review file ' -and $done.out -match 'note: no review file came back') $done.out
  Seconds 'fy' 3
  $start = Run @('start', 'fy', "$T\fy.out", "$fixPrompt STUB-TAG-fy")
  $done = Run @('wait', 'fy', '1')
  Check 'O11' 'a fix check that changes it: copied back' ($done.out -match '(?m)^review file .*REVIEW_FINDINGS_PR7-omp\.md' -and (Text-Of $ReviewFile) -match 'fake omp \(fy\)') $done.out

  # Run 1 writes half a review and hangs; run 2 writes nothing: that half must not pass as run 2's result.
  Remove-Item -LiteralPath $ReviewFile
  Short-Limits
  Seconds 'pa' 300
  $start = Run @('start', 'pa', "$T\pa.out", (Prompt-For 7 'pa' 'STUB-PARTIAL'))
  $first = Run @('wait', 'pa', '0.35')
  Check 'O11' "a hung run's review file doesn't come back" ($first.code -eq 4 -and -not (Test-Path $ReviewFile)) $first.out
  $done = Run @('wait', 'pa', '1')
  Check 'O11' "nor as the next run's" ($done.code -eq 0 -and $done.out -match 'note: no review file came back' -and -not (Test-Path $ReviewFile)) $done.out
}

if (Wants 'O12') {
  Reset-Case "O12 from another worktree: the main checkout's .run, the review file back where start ran"
  $side = Join-Path $T 'side'
  git -C $HomeRepo worktree add -q --detach $side base
  Seconds 'w' 5
  $start = Run @('start', 'w', "$T\w.out", (Prompt-For 7 'w')) $side
  Check 'O12' "starts, in the main checkout's .run" ($start.code -eq 0 -and (Slot-Taken 1) -and (Test-Path (Join-Path $State 'w.json')) -and -not (Test-Path (Join-Path $side '.run'))) $start.out
  $done = Run @('wait', 'w', '1')
  Check 'O12' "a wait from the main checkout: the review file is in the worktree's root" ($done.out -match 'DONE' -and
    (Test-Path (Join-Path $side 'REVIEW_FINDINGS_PR7-omp.md')) -and -not (Test-Path $ReviewFile)) $done.out
}

if (Wants 'O13') {
  Reset-Case 'O13 slots: taken in order, released only by their tag, an ended lease taken over, all taken refused'
  $first = Worktree take feature one
  $second = Worktree take base two
  Check 'O13' 'two takes, two slots, each at its commit' ($first.out -match 'slot=1' -and $second.out -match 'slot=2' -and (Tree-Head 1) -eq $Head -and (Tree-Head 2) -eq (Commit-Of 'base'))
  $list = Worktree list
  Check 'O13' 'list names both' ($list.out -match 'omp-1 taken tag=one' -and $list.out -match 'omp-2 taken tag=two')
  $wrong = Worktree release 1 two
  Check 'O13' "another tag's release keeps it" ($wrong.out -match "kept: omp-1 is one's now" -and (Slot-Taken 1))
  $right = Worktree release 1 one
  Check 'O13' 'its own frees it' ($right.out -eq 'released' -and -not (Slot-Taken 1))
  $again = Worktree take feature three
  Check 'O13' 'the freed slot is taken next' ($again.out -match 'slot=1')
  Write-Text (Join-Path (Slot-Path 1) 'lease') "tag=three`nuntil=1`n"
  $over = Worktree take feature four
  Check 'O13' 'an ended lease is taken over' ($over.out -match 'slot=1' -and (Text-Of (Join-Path (Slot-Path 1) 'lease')) -match 'tag=four')
  $missing = Worktree take no-such-commit five
  Check 'O13' 'a commit that is not there: refused, no slot kept' ($missing.code -eq 1 -and $missing.out -match "no commit 'no-such-commit'" -and -not (Slot-Taken 3))
  foreach ($slot in 3..8) {
    New-Item -ItemType Directory -Force (Slot-Path $slot) | Out-Null
    Copy-Item -LiteralPath (Join-Path (Slot-Path 1) 'lease') -Destination (Slot-Path $slot)
  }
  $full = Worktree take feature nine
  Check 'O13' 'all taken: refused' ($full.code -eq 1 -and $full.out -match 'all 8 slots are taken') $full.out
}

if (Wants 'O14') {
  Reset-Case 'O14 packages: installed from the lock file each time, none without one, nothing left behind'
  $tree = Tree-Of 1
  # The main checkout has a package.json with a script of its own, as the real one does.
  Write-Text (Join-Path $HomeRepo 'package.json') '{"name":"main","scripts":{"escape":"echo ESCAPED"}}'
  $one = Worktree take lock1 p1
  Check 'O14' 'a lock file: its packages installed' ($one.out -match 'packages=installed' -and (Dep-Version 1) -eq '1.0.0') $one.out
  Check 'O14' "the packages' install scripts didn't run" (-not (Test-Path (Join-Path $tree 'node_modules\dep\script-ran')))
  $null = Worktree release 1 p1
  $two = Worktree take lock2 p2
  Check 'O14' 'another lock file: its own packages, not the last ones' ($two.out -match 'packages=installed' -and (Dep-Version 1) -eq '2.0.0') $two.out
  # What a review can leave: a build, scratch, a review file, and a junction to a folder outside.
  $outside = Join-Path $T 'outside'
  New-Item -ItemType Directory -Force $outside, (Join-Path $tree '.run\tmp'), (Join-Path $tree 'bin') | Out-Null
  Write-Text (Join-Path $outside 'keep.txt') 'keep'
  Write-Text (Join-Path $tree 'bin\built.js') 'old'
  Write-Text (Join-Path $tree '.run\tmp\scratch.js') 'old'
  Write-Text (Join-Path $tree 'REVIEW_FINDINGS_PR1-omp.md') 'old'
  New-Item -ItemType Junction -Path (Join-Path $tree 'node_modules\link') -Value $outside | Out-Null
  New-Item -ItemType Junction -Path (Join-Path $tree 'linked') -Value $outside | Out-Null
  Check 'O14' 'both junctions are there' ((Test-Path (Join-Path $tree 'node_modules\link\keep.txt')) -and (Test-Path (Join-Path $tree 'linked\keep.txt')))
  $null = Worktree release 1 p2
  $none = Worktree take feature p3
  Check 'O14' 'no package.json: said, and node_modules is empty' ($none.out -match 'packages=no package\.json' -and
    (Test-Path (Join-Path $tree 'node_modules')) -and @(Get-ChildItem -Force -LiteralPath (Join-Path $tree 'node_modules')).Count -eq 0) $none.out
  Check 'O14' "the last review's files are gone" (@(Get-ChildItem -Force -Name -LiteralPath $tree | Where-Object { $_ -in 'bin', '.run', 'linked', 'REVIEW_FINDINGS_PR1-omp.md' }).Count -eq 0)
  Check 'O14' "a junction's target is not touched" ((Text-Of (Join-Path $outside 'keep.txt')) -eq 'keep')
  Push-Location $tree
  $npm = (npm run escape 2>&1 | Out-String)
  Pop-Location
  Check 'O14' "npm there doesn't run the main checkout's scripts" ($npm -notmatch 'ESCAPED' -and $npm -match 'package\.json') $npm
  $null = Worktree release 1 p3
  git -C $HomeRepo checkout -q --detach lock1 2>$null
  Remove-Item -LiteralPath (Join-Path $HomeRepo 'package.json') -Force -ErrorAction SilentlyContinue
  git -C $HomeRepo checkout -q --force base
  # A package.json changed without its lock file: npm ci refuses, so start does, and the slot goes back.
  git -C $HomeRepo checkout -q -b mismatch lock1
  Write-Text (Join-Path $HomeRepo 'package.json') '{"name":"scratch","version":"1.0.0","dependencies":{"dep":"file:dep-1.0.0.tgz","other":"^1.0.0"}}'
  Commit $HomeRepo 'mismatch'
  git -C $HomeRepo rm -q --cached package-lock.json
  git -C $HomeRepo -c user.name=t -c user.email=t@example.invalid commit -q -m 'no lock'
  git -C $HomeRepo checkout -q --force base
  Write-Facts 4 @{ headRefOid = (Commit-Of 'mismatch~1') }
  Use-Pr 4
  $bad = Run @('start', 'mm', "$T\mm.out", (Prompt-For 4 'mm'))
  Check 'O14' 'a lock file that does not match: refused with npm''s reason, slot free' ($bad.code -eq 1 -and $bad.out -match 'refused: no worktree for omp .*npm ci failed' -and -not (Slot-Taken 1)) $bad.out
  $noLock = Worktree take mismatch p4
  Check 'O14' 'a package.json with no lock file: said, nothing installed' ($noLock.out -match 'packages=no package-lock\.json' -and -not (Test-Path (Join-Path $tree 'node_modules\dep'))) $noLock.out
  $null = Worktree release 1 p4
  # .run deleted by hand: git still lists the worktrees that were in it.
  Remove-Item -Recurse -Force -LiteralPath (Join-Path $HomeRepo '.run\review-trees')
  $fresh = Worktree take feature p5
  Check 'O14' 'after .run is deleted a take makes the tree again' ($fresh.code -eq 0 -and (Tree-Head 1) -eq $Head) $fresh.out
}

if (Wants 'O15') {
  Reset-Case 'O15 the limit in minutes: reached while watched or not, the run has failed; ended before it, the run is done'
  Seconds 'lw' 300
  $start = Run @('start', 'lw', "$T\lw.out", (Prompt-For 7 'lw' 'STUB-COMMIT'), '0.2')
  $wait = Run @('wait', 'lw', '1')
  Check 'O15' 'watched: stopped at its limit, RERUN' ($start.code -eq 0 -and $wait.code -eq 4 -and $wait.out -match 'RERUN.*0\.2-minute limit') $wait.out
  Check 'O15' "a failed run's commit is ROGUE at once" ($wait.out -match 'ROGUE commits on the branch since the start: \w+ rogue commit') $wait.out
  Check 'O15' "omp's own limit is the longer one" (@(@(Starts-Of 'lw')[0].args) -contains '--max-time=6m')
  Stop-Stubs
  # Longer than its limit, with no wait watching: it wrote a review file and ended, as an omp cut off by --max-time does.
  Seconds 'lu' 25
  $start = Run @('start', 'lu', "$T\lu.out", (Prompt-For 7 'lu'), '0.3')
  $process = Get-Process -Id (State-Of 'lu').pid -ErrorAction SilentlyContinue
  if ($process) { $null = $process.WaitForExit(60000) }
  $wait = Run @('wait', 'lu', '1')
  Check 'O15' 'not watched: RERUN, not DONE, and no review file back' ($wait.code -eq 4 -and $wait.out -match 'RERUN.*0\.3-minute limit' -and -not (Test-Path $ReviewFile)) $wait.out
  Stop-Stubs
  Seconds 'cu' 3
  $start = Run @('start', 'cu', "$T\cu.out", (Prompt-For 7 'cu' 'STUB-CUT'))
  $wait = Run @('wait', 'cu', '1')
  Check 'O15' 'ended in the middle of its work: RERUN, and no review file back' ($wait.code -eq 4 -and $wait.out -match 'RERUN.*its last turn: toolUse' -and -not (Test-Path $ReviewFile)) $wait.out
  Stop-Stubs
  Seconds 'lb' 3
  $start = Run @('start', 'lb', "$T\lb.out", (Prompt-For 7 'lb'), '0.3')
  Start-Sleep -Seconds 25
  $wait = Run @('wait', 'lb', '1')
  Check 'O15' 'ended before its limit, asked after it: DONE' ($wait.code -eq 0 -and $wait.out -match 'DONE' -and (Test-Path $ReviewFile)) $wait.out
}

if (Wants 'O16') {
  Reset-Case "O16 a long wait calls a hang when it is one, not at its own end; a rerun that can't start has failed"
  Short-Limits
  $env:OMP_WATCH_COMMAND_MINUTES = '0.8'
  Seconds 'lq' 300; Seconds 'lc' 300
  $start = Run @('start', 'lq', "$T\lq.out", (Prompt-For 7 'lq' 'STUB-HANG'))
  $wait = Run @('wait', 'lq', '4')
  Check 'O16' 'silent: hung, long before the wait ends' ($wait.code -eq 4 -and $wait.out -match 'RERUN.*hung' -and $wait.seconds -lt 90) "$($wait.seconds)s $($wait.out)"
  Stop-Stubs
  $start = Run @('start', 'lc', "$T\lc.out", (Prompt-For 7 'lc' 'STUB-HANG STUB-BUSY'))
  $wait = Run @('wait', 'lc', '4')
  Check 'O16' 'silent with a command running: stalled, at the longer limit' ($wait.code -eq 4 -and $wait.out -match 'RERUN.*stalled' -and $wait.seconds -ge 40 -and $wait.seconds -lt 130) "$($wait.seconds)s $($wait.out)"
  Stop-Stubs
  Seconds 'ng' 300
  $start = Run @('start', 'ng', "$T\ng.out", (Prompt-For 7 'ng' 'STUB-HANG'))
  # omp is gone when run 2 should start.
  $stateFile = Join-Path $State 'ng.json'
  $json = Text-Of $stateFile | ConvertFrom-Json
  $json.exe = Join-Path $T 'gone.exe'
  Write-Text $stateFile ($json | ConvertTo-Json -Depth 4)
  $wait = Run @('wait', 'ng', '4')
  Check 'O16' "no omp for the reruns: ABORTED, not RERUN or DONE" ($wait.code -eq 5 -and $wait.out -match "ABORTED run 3 failed too: run 3 didn't start" -and $wait.out -notmatch 'RERUN|THIRD_RUN|DONE') $wait.out
  Check 'O16' 'its details name each failure, and the slot is free' ((Text-Of (Join-Path $State 'ng-abort.txt')) -match "(?s)run 1 failed: hung.*run 2 didn't start.*run 3 didn't start" -and -not (Slot-Taken (State-Of 'ng').slot))
}

if (Wants 'O17') {
  Reset-Case 'O17 ROGUE: a second review of the same pull request'
  Seconds 'da' 25; Seconds 'db' 25
  $first = Run @('start', 'da', "$T\da.out", (Prompt-For 7 'da'))
  $second = Run @('start', 'db', "$T\db.out", (Prompt-For 7 'db'))
  $done = Run @('wait', 'da', '2')
  Check 'O17' 'the first review names the second' ($first.code -eq 0 -and $second.code -eq 0 -and $done.out -match 'ROGUE a second omp is reviewing PR #7 \(tag db, ') $done.out
}

if (Wants 'O18') {
  Reset-Case 'O18 paths outside the tree: used, they are ROGUE; quoted in a text or a search, they are not'
  Seconds 'qu' 3; Seconds 'es' 3
  $start = Run @('start', 'qu', "$T\qu.out", (Prompt-For 7 'qu' 'STUB-QUOTE'))
  $done = Run @('wait', 'qu', '1')
  Check 'O18' 'quoted in a write, an edit or a grep pattern, or inside through ..: no ROGUE' ($done.out -match 'DONE' -and $done.out -notmatch 'ROGUE') $done.out
  $start = Run @('start', 'es', "$T\es.out", (Prompt-For 7 'es' 'STUB-ESCAPE'))
  $done = Run @('wait', 'es', '1')
  foreach ($path in 'docs/../../up.txt', 'C:/outside/write.txt', 'C:/outside/input.txt', 'C:/outside/searched.txt', 'C:/outside/patterns.txt') {
    Check 'O18' "$path is ROGUE" ($done.out -match "(?m)^ROGUE read .*$([regex]::Escape($path))") $done.out
  }
}

if (Wants 'O19') {
  Reset-Case "O19 stopping a run whose process has just ended: its own children, not an older process's"
  Import-Module (Join-Path $Tools 'review_watch.psm1') -Function Stop-Tree -DisableNameChecking
  function Orphans { return @(Own-Processes | Where-Object { $_.CommandLine -match '__omp_other_child' }).Count }
  $before = Get-Date
  $parent = Start-Process -FilePath 'node' -ArgumentList "`"$FakeOmp`" __launch" -WindowStyle Hidden -PassThru
  $null = $parent.Handle
  $parent.WaitForExit()
  Start-Sleep -Seconds 1
  $there = Orphans
  Stop-Tree $parent.Id (Get-Date)
  Check 'O19' 'a child older than the run is left alone' ($there -eq 1 -and (Orphans) -eq 1) "$there, then $(Orphans)"
  Stop-Tree $parent.Id $before
  Start-Sleep -Milliseconds 500
  Check 'O19' "the run's own child is stopped" ((Orphans) -eq 0)
}

Stop-Stubs
Start-Sleep -Milliseconds 500
$pass = @($Results | Where-Object { $_ -like 'PASS *' }).Count
$fail = @($Results | Where-Object { $_ -like 'FAIL *' }).Count
if ($fail -eq 0 -and $pass -gt 0) {
  # rm, as git's, removes a junction and not what it points to.
  & $Bash -c 'rm -rf "$0"' ($T -replace '\\', '/')
} else {
  $Results | Where-Object { $_ -like 'FAIL *' } | ForEach-Object { Say $_ }
  Say "left for a look: $T"
}
Say "RESULT: $pass PASS, $fail FAIL"
if ($fail -gt 0 -or $pass -eq 0) { exit 1 }
exit 0
