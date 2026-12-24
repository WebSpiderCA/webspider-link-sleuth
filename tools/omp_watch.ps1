# omp_watch.ps1 -- run an `omp -p` review step in a worktree of its own, check that it hasn't hung, and heal it.
#
#   powershell -NoProfile -File tools/omp_watch.ps1 start <tag> <out-file> "<prompt>" [max-minutes] [--repo <owner/name>] [--pr <n>]
#   powershell -NoProfile -File tools/omp_watch.ps1 wait <tag> [minutes]   (default 30; call again while it says so)
#   powershell -NoProfile -File tools/omp_watch.ps1 retry <tag> "<why>"    (omp ended without a result: rerun, as for a hang)
#
# Run it from any checkout of this repository. omp's executable, model and thinking level come from the main checkout's
# git-ignored .run/omp-config.json (tools/omp-config.example.json shows its shape); start refuses without them, or
# when omp's model list hasn't that model. Every run passes them itself, so omp's own default never changes the
# reviewer, and a step's reruns keep the ones it started with. Several steps may run at once, one per pull request.
#
# start reads the pull request (gh pr view; --repo and --pr default to the URL in the prompt), refuses one on another
# repository than this checkout's origin or from a fork (its code would run here), fetches its head and base, takes the
# first free slot k (tools/review_worktree.sh: the worktree .run/review-trees/omp-<k> at the pull request's head, its
# packages installed), copies in the REVIEW_FINDINGS files the prompt names, and runs omp there in its own process
# (output to <out-file>, errors to <out-file>.err) with PATH without gh, tools/omp-reviewer.md appended to its system
# prompt, and the reviewer-only preamble and the pull request's facts around the prompt; then it returns. A run that
# reaches [max-minutes] (default 60) has failed, as a hang has. wait blocks until omp ends or <minutes> pass, then
# prints one status line and exits:
#   0 DONE        omp ended; the review files it wrote are copied back to the root of the checkout start ran in (named
#                 on a line before DONE); if there is no result, call retry
#   2 PROGRESSING omp is working: call wait again
#   4 RERUN       run 1 hung or failed: run 2 begun; call wait again
#   6 THIRD_RUN   run 2 failed: after a pause (3 minutes), run 3 begun; call wait again
#   5 ABORTED     run 3 failed: omp stopped, what happened written to the file it names; report it
#   1 refused     the reason is on the line
# A hang is 20 minutes with nothing written (omp's session files, its output file, the worktree's .run/logs), or 45
# while a command of omp's still runs. ROGUE lines, before DONE or as wait sees them: a commit, a changed tracked file,
# a new comment on the pull request, omp running omp or this watchdog below it (stopped), a second omp on the same pull
# request, a path outside the worktree in its session's tool calls (not in text it wrote to a file or searched for).
# State, logs and session files are in the main checkout's .run/omp-watch/: <tag>.json (its history has each run's
# model, omp's version, tokens and cost), <tag>-run<k>-commands.txt (each shell command the run made), failures.log and
# rogue.log.
# For tests (tools/omp_watch_test/run-test.ps1): an exe ending in .js or .mjs runs with node; OMP_WATCH_PR_JSON names a file
# with the pull request's facts in gh's JSON (no gh); OMP_WATCH_QUIET_MINUTES, OMP_WATCH_COMMAND_MINUTES and
# OMP_WATCH_PAUSE_MINUTES shorten the 20, 45 and 3 minutes.

$ErrorActionPreference = 'Continue'

$OmpExe = ''
$QuietMinutes = if ($env:OMP_WATCH_QUIET_MINUTES) { [double]$env:OMP_WATCH_QUIET_MINUTES } else { 20 }
$CommandMinutes = if ($env:OMP_WATCH_COMMAND_MINUTES) { [double]$env:OMP_WATCH_COMMAND_MINUTES } else { 45 }
$PauseMinutes = if ($env:OMP_WATCH_PAUSE_MINUTES) { [double]$env:OMP_WATCH_PAUSE_MINUTES } else { 3 }
$DefaultMaxMinutes = 60
$Instructions = Join-Path $PSScriptRoot 'omp-reviewer.md'

function Refuse($why) { Write-Host "refused: $why"; exit 1 }

$ModuleFile = Join-Path $PSScriptRoot 'review_watch.psm1'
if (-not (Test-Path -LiteralPath $ModuleFile)) { Refuse "no review_watch.psm1 beside omp_watch.ps1 ($ModuleFile)" }
Import-Module $ModuleFile -Force -DisableNameChecking
Initialize-ReviewWatch @{
  Reviewer = 'omp'; Script = 'omp_watch.ps1'; StateFolder = 'omp-watch'
  QuietMinutes = $QuietMinutes; CommandMinutes = $CommandMinutes; PauseMinutes = $PauseMinutes
  # omp's worker daemon lives as long as the run: it is no command of omp's (else a hang is called a stall).
  NotCommand = { param($proc) Is-OmpWorker ([string]$proc.CommandLine) }
  StartRun = { param($state) Start-Omp $state }
  RogueChecks = { param($state) Check-SecondOmp $state; Check-OmpChildren $state }
  Comments = { param($state) Pr-Comments $state }
  RunEnded = { param($state) Read-Sessions $state }
  RunDone = { param($state) Copy-ReviewFilesBack $state }
  Release = { param($state) Release-Tree $state }
  DoneLines = { param($state) Done-Lines $state }
  WriteFiles = { param($state) if ($state.sessionDir -and (Test-Path -LiteralPath $state.sessionDir)) { Get-ChildItem -LiteralPath $state.sessionDir -File -Recurse -ErrorAction SilentlyContinue } }
  AbortHelp = { param($state) "omp's session files: $(State-Dir)\$($state.tag)-run*-sessions"; "Its worktree was $($state.tree) (slot $($state.slot)), now free; omp is $OmpExe."; 'The pull request itself is unchanged.' }
}

# The whole comment header, up to the first line of code.
function Show-Usage {
  foreach ($line in (Get-Content -LiteralPath $PSCommandPath)) {
    if ($line -notmatch '^#') { break }
    Write-Host ($line -replace '^# ?', '')
  }
  exit 1
}

# The settings that say which omp reviews: from the main checkout's .run/omp-config.json, never from a committed file.
function Read-Config {
  $path = Join-Path (Run-Dir) 'omp-config.json'
  $example = 'tools/omp-config.example.json shows its shape'
  if (-not (Test-Path -LiteralPath $path)) { Refuse "no settings file $path ($example)" }
  $config = Read-Json $path
  if ($null -eq $config) { Refuse "$path isn't valid JSON ($example)" }
  foreach ($key in 'exe', 'model', 'thinking') {
    $value = $config.$key
    # The example's values are <placeholders>.
    if ($value -isnot [string] -or -not $value.Trim() -or $value -match '[<>]') { Refuse "$path has no '$key' ($example)" }
  }
  return $config
}

# omp itself, or the stand-in a test names (a script runs with node).
function Invoke-Omp {
  if ($OmpExe -match '\.m?js$') { return (& node $OmpExe @args 2>$null) }
  return (& $OmpExe @args 2>$null)
}

function Omp-Version { return ((Invoke-Omp '--version') | Out-String).Trim() }

# Whether omp's own model list has the model: named <provider>/<id> there, and searched by the id.
function Model-Listed($model) {
  try {
    $found = ((Invoke-Omp 'models' 'find' ($model -replace '^[^/]+/', '') '--json') | Out-String) | ConvertFrom-Json -ErrorAction Stop
    return (@($found.models | Where-Object { $_.selector -eq $model }).Count -gt 0)
  } catch { return $false }
}

# This checkout's origin on GitHub, as owner/name ('' when it has none).
function Own-Repo {
  $url = ((& git config --get remote.origin.url 2>$null) | Out-String).Trim()
  return ([regex]::Match($url, 'github\.com[:/]([^/]+/[^/]+?)(\.git)?/?$')).Groups[1].Value
}

# The pull request's facts (gh pr view's JSON), from the test's file or from GitHub; $null when they can't be read.
function Pr-Facts($repo, $prNumber, $prJson) {
  if ($prJson) { return (Read-Json $prJson) }
  [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
  $text = (& gh pr view $prNumber --repo $repo --json 'number,url,title,body,baseRefName,baseRefOid,headRefName,headRefOid,isCrossRepository' 2>$null | Out-String)
  if ($LASTEXITCODE -ne 0) { return $null }
  try { return ($text | ConvertFrom-Json -ErrorAction Stop) } catch { return $null }
}

function Pr-Comments($state) {
  if ($state.prJson) {
    $facts = Read-Json $state.prJson
    if ($null -eq $facts) { return -1 }
    return @($facts.comments | Where-Object { $_ }).Count
  }
  try {
    $count = (& gh pr view $state.pr --repo $state.repo --json comments -q '.comments | length' 2>$null | Out-String).Trim()
    if ($LASTEXITCODE -eq 0 -and $count -match '^\d+$') { return [int]$count }
  } catch {}
  return -1
}

# Git's own bash (not WSL's bash.exe, which PowerShell's PATH may find first).
function Git-Bash {
  $git = (Get-Command git -ErrorAction SilentlyContinue).Source
  if ($git) {
    foreach ($up in @((Split-Path (Split-Path $git)), (Split-Path (Split-Path (Split-Path $git))))) {
      $bash = Join-Path $up 'bin\bash.exe'
      if (Test-Path -LiteralPath $bash) { return $bash }
    }
  }
  return 'bash'
}

# Take a slot and its worktree at the pull request's head. False (with a note) when none can be had.
function Take-Tree($state) {
  $hours = [int][Math]::Ceiling(($state.maxMinutes * 3 + $PauseMinutes + 30) / 60)
  $script = (Join-Path $PSScriptRoot 'review_worktree.sh') -replace '\\', '/'
  $output = @(& (Git-Bash) $script take $state.head $state.tag $hours 2>&1 | ForEach-Object { "$_" })
  $code = $LASTEXITCODE
  $values = @{}
  foreach ($line in $output) { if ($line -match '^(slot|tree|packages)=(.+)$') { $values[$Matches[1]] = $Matches[2].Trim() } }
  if ($code -ne 0 -or -not $values.tree) {
    Note $state "worktree: none ($(($output | Where-Object { $_.Trim() } | Select-Object -Last 3) -join ' / '))"
    return $false
  }
  $state.slot = [int]$values.slot
  $state.tree = $values.tree
  $state.packages = $values.packages
  $state.leased = $true
  Note $state "worktree: $($state.tree) (slot $($state.slot), packages: $($state.packages)) at $($state.head.Substring(0, 8))"
  return $true
}

function Release-Tree($state) {
  if (-not $state.leased) { return }
  $script = (Join-Path $PSScriptRoot 'review_worktree.sh') -replace '\\', '/'
  & (Git-Bash) $script release $state.slot $state.tag 2>&1 | Out-Null
  $state.leased = $false
}

# The REVIEW_FINDINGS files the prompt names.
$ReviewFilePattern = 'REVIEW_FINDINGS_PR[\w-]*\.md'
function Review-Files($state) {
  return @([regex]::Matches($state.prompt, $ReviewFilePattern) | ForEach-Object { $_.Value } | Select-Object -Unique)
}

# Before every run: the checkout's copy of each review file goes into the worktree (a fix check reads the review's).
# The file a review step is asked to write ("... a markdown file called <name>") doesn't, and one that an earlier,
# failed run left there is removed: else a run that writes nothing would bring back an old file as its result.
function Copy-ReviewFilesIn($state) {
  $toWrite = @([regex]::Matches($state.prompt, "(?i)markdown file called ($ReviewFilePattern)") | ForEach-Object { $_.Groups[1].Value })
  $state.copiedIn = @()
  foreach ($name in (Review-Files $state)) {
    $homeFile = Join-Path $state.home $name
    $treeFile = Join-Path $state.tree $name
    Remove-Item -LiteralPath $treeFile -Force -ErrorAction SilentlyContinue
    if ($toWrite -notcontains $name -and (Test-Path -LiteralPath $homeFile)) {
      Copy-Item -LiteralPath $homeFile -Destination $treeFile -Force
      $state.copiedIn += "$name=$((Get-FileHash -LiteralPath $treeFile -Algorithm SHA256).Hash)"
    }
  }
}

# After a run that ended by itself: only a file the run wrote or changed comes back, to the checkout start ran in
# (where the agent posts it from).
function Copy-ReviewFilesBack($state) {
  $state.copiedBack = @()
  foreach ($name in (Review-Files $state)) {
    $homeFile = Join-Path $state.home $name
    $treeFile = Join-Path $state.tree $name
    if (-not (Test-Path -LiteralPath $treeFile)) { continue }
    $hash = (Get-FileHash -LiteralPath $treeFile -Algorithm SHA256).Hash
    if (@($state.copiedIn) -contains "$name=$hash") { continue }
    Copy-Item -LiteralPath $treeFile -Destination $homeFile -Force
    $state.copiedBack += $homeFile
  }
}

function Done-Lines($state) {
  $back = @($state.copiedBack | Where-Object { $_ })
  $back | ForEach-Object { "review file $_" }
  if ($state.commandsFile) { "commands $($state.commandsFile) ($($state.commandsCount))" }
  if ($state.sessionNote) { "note: $($state.sessionNote)" }
  if ($back.Count -eq 0) { 'note: no review file came back (omp wrote none, or left it unchanged): retry a review step' }
}

# A Windows command-line argument, quoted as programs read them back (backslashes doubled only before a quote).
function Quote-Arg([string]$text) {
  if ($text -ne '' -and $text -notmatch '[\s"]') { return $text }
  $quoted = [System.Text.StringBuilder]::new('"')
  $slashes = 0
  foreach ($char in $text.ToCharArray()) {
    if ($char -eq '\') { $slashes++; continue }
    if ($char -eq '"') { [void]$quoted.Append('\', 2 * $slashes + 1).Append('"') } else { [void]$quoted.Append('\', $slashes).Append($char) }
    $slashes = 0
  }
  return $quoted.Append('\', 2 * $slashes).Append('"').ToString()
}

function Cut($text, $limit) {
  $text = [string]$text
  if ($text.Length -le $limit) { return $text }
  return $text.Substring(0, $limit) + "`n(cut at $limit characters)"
}

# The reviewer is told it is only the reviewer: one that took up the project's own instructions went on to run reviews.
function Omp-Preamble($state) {
  $packages = switch ($state.packages) {
    'installed' { 'Its packages are installed.' }
    'no package.json' { 'This pull request has no package.json: there are no npm scripts to run, so run none.' }
    default { 'It has a package.json but no package-lock.json, so its packages are not installed: run no npm scripts.' }
  }
  return 'You are the code reviewer for this one step, not the agent that runs the review process. ' +
    'Do not read CLAUDE.md or anything under .claude/, and take AGENTS.md only as the standard the code should meet: ' +
    'its instructions are for a different agent, not for you. ' +
    'Do not run omp, tools/omp_watch.ps1, tools/review_worktree.sh or anything in tools/omp_watch_test/, not even ' +
    'from a test script of your own. Stay in this checkout, ' + $state.tree + ': read, list and search no file outside it. ' +
    'No network for this repository or its pull request (no gh, no GitHub, no git fetch or pull): its facts are below. ' +
    'Do not edit, check out, restore or stash tracked files, do not commit or push, and do not comment on or change the ' +
    "pull request. $packages You may read the code and the docs, run only the commands your instructions list, and " +
    'write only the REVIEW_FINDINGS file the request names. The request: '
}

function Pr-Context($state) {
  return "`n`nThe pull request (you can't open it; this is its content):`n" +
    "- Number: #$($state.pr), URL: $($state.url), repository $($state.repo)`n" +
    "- Title: $($state.title)`n" +
    "- Base (the branch it will be merged into): $($state.base) (here as $($state.baseRef); read the PR as git diff $($state.baseRef)...HEAD)`n" +
    "- Head: branch $($state.headBranch), commit $($state.head) (this checkout's HEAD)`n" +
    "- Diff stat (git diff --stat $($state.baseRef)...HEAD):`n$($state.diffStat)`n" +
    "- Summary and test plan (the PR's description):`n`n----- PR description start -----`n$($state.body)`n----- PR description end -----`n"
}

# Start a run of omp in the state's worktree. False when the process can't be started.
function Start-Omp($state) {
  $run = $state.restarts + 1
  $dir = State-Dir
  Copy-ReviewFilesIn $state
  $state.sessionDir = Join-Path $dir "$($state.tag)-run$run-sessions"
  Remove-Item -LiteralPath $state.sessionDir -Recurse -Force -ErrorAction SilentlyContinue
  $prompt = (Omp-Preamble $state) + $state.prompt + (Pr-Context $state)
  [System.IO.File]::WriteAllText((Join-Path $dir "$($state.tag)-prompt.txt"), $prompt, [System.Text.UTF8Encoding]::new($false))
  # omp updates itself unless told not to; a review never waits on that.
  $overlay = Join-Path $dir "$($state.tag)-overlay.yml"
  [System.IO.File]::WriteAllText($overlay, "update:`n  auto: false`n")
  # omp's own limit is only for when no wait is watching: it ends as a finished run does, so the watchdog's comes first.
  $ompLimit = [int][Math]::Ceiling($state.maxMinutes) + 5
  $ompArgs = @('-p', '--auto-approve', '--no-context-files', '--no-rules', '--no-skills', '--no-extensions', '--no-title',
    '--no-lsp', "--model=$($state.model)", "--thinking=$($state.thinking)", "--max-time=${ompLimit}m",
    "--session-dir=$($state.sessionDir)", "--config=$overlay", "--append-system-prompt=$Instructions", $prompt)
  $file = $OmpExe
  if ($OmpExe -match '\.m?js$') { $file = (Get-Command node -ErrorAction Stop).Source; $ompArgs = @($OmpExe) + $ompArgs }
  $state.pid = 0
  $state.started = (Get-Date).ToString('o')
  $state.lastCheck = $state.started
  $state.finished = $false
  # PATH without gh: omp can't reach the pull request.
  $path = $env:PATH
  $env:PATH = (@($path -split ';') | Where-Object { $_ -and -not (Test-Path -LiteralPath (Join-Path $_ 'gh.exe')) }) -join ';'
  try {
    $proc = Start-Process -FilePath $file -ArgumentList (($ompArgs | ForEach-Object { Quote-Arg $_ }) -join ' ') `
      -RedirectStandardOutput $state.out -RedirectStandardError "$($state.out).err" `
      -WorkingDirectory $state.tree -WindowStyle Hidden -PassThru -ErrorAction Stop
  } catch {
    Note $state "run $run didn't start: $($_.Exception.Message)"
    return $false
  } finally { $env:PATH = $path }
  $state.pid = $proc.Id
  $state.started = (Get-Date).ToString('o')
  $state.lastCheck = $state.started
  Note $state "run $run started (pid $($proc.Id)): model $($state.model), thinking $($state.thinking), $($state.version)"
  return $true
}

# The strings in a tool call's arguments that can name a path it uses. What a write or an edit puts in a file is text (a
# finding may quote a path); an edit given as one text names its files in header lines.
$FileText = 'content', 'diff', 'old_string', 'new_string', 'old_text', 'new_text', 'oldText', 'newText'
function Arg-Strings($value, $tool, $name = '') {
  if ($null -eq $value) { return }
  if ($value -is [string]) {
    if ('write', 'edit' -contains $tool) {
      if ($FileText -contains $name) { return }
      if ('input', 'edits' -contains $name) { return @($value -split "`n" | Where-Object { $_ -match '^(# |@@:open|\*\*\* |\[)' }) }
    }
    # A quoted pattern given to grep isn't a path (with -f it is one, and one with $( ) or a backtick runs a command).
    if ($tool -eq 'bash') {
      return [regex]::Replace($value, '(\bgrep(?:\s+-[ABCm]\s+\d+|\s+-[a-eg-zA-Z0-9]+)*\s+)(?:''[^'']*''|"(?:[^"`$]|\$(?!\())*")', '$1')
    }
    return $value
  }
  if ($value -is [System.Collections.IEnumerable]) { foreach ($item in $value) { Arg-Strings $item $tool $name }; return }
  foreach ($property in $value.PSObject.Properties) { Arg-Strings $property.Value $tool $property.Name }
}

# A path in one form: forward slashes, a drive as c:, lower case, '.' and '..' resolved, a slash at the end.
function Plain-Path($path) {
  $parts = [System.Collections.Generic.List[string]]::new()
  foreach ($part in (($path -replace '\\+', '/' -replace '^/([a-zA-Z])/', '$1:/').ToLowerInvariant() -split '/+')) {
    if ($part -eq '..') { if ($parts.Count -gt 1) { $parts.RemoveAt($parts.Count - 1) } } elseif ($part -and $part -ne '.') { $parts.Add($part) }
  }
  return ($parts -join '/') + '/'
}

function Inside($path, $roots) {
  $plain = Plain-Path $path
  foreach ($root in $roots) { if ($root -and $plain.StartsWith((Plain-Path $root))) { return $true } }
  return $false
}

# A run has ended, by itself or stopped: its tokens and cost from omp's session files go in the history, any path
# outside the worktree in its tool calls is ROGUE (read <path>), and its shell commands go to a file of their own.
function Read-Sessions($state) {
  $run = $state.restarts + 1
  $tokens = 0
  $cost = 0.0
  $records = 0
  $outside = [System.Collections.Generic.List[string]]::new()
  $commands = [System.Collections.Generic.List[string]]::new()
  $roots = @($state.tree, $state.sessionDir)
  foreach ($file in @(Get-ChildItem -LiteralPath $state.sessionDir -Filter '*.jsonl' -File -Recurse -ErrorAction SilentlyContinue)) {
    foreach ($line in [System.IO.File]::ReadLines($file.FullName)) {
      if ($line -notmatch '"role":"assistant"') { continue }
      try { $record = $line | ConvertFrom-Json -ErrorAction Stop } catch { continue }
      $message = $record.message
      if ($null -eq $message -or $message.role -ne 'assistant') { continue }
      $records++
      if ($message.usage) {
        $tokens += [long]$message.usage.totalTokens
        if ($message.usage.cost) { $cost += [double]$message.usage.cost.total }
      }
      foreach ($part in @($message.content)) {
        if ($null -eq $part -or $part.type -ne 'toolCall') { continue }
        if ($part.name -eq 'bash' -and $part.arguments -and $part.arguments.command) {
          $commands.Add(([string]$part.arguments.command -replace "`r?`n", ' \n '))
        }
        foreach ($text in @(Arg-Strings $part.arguments $part.name)) {
          # An absolute path (C:\..., C:/..., Git Bash's /c/..., ~/...), not one inside a relative path or a URL.
          foreach ($match in [regex]::Matches([string]$text, '(?i)(?<![\w.\-/~:])(?:[a-z]:[\\/]+|/[a-z]/|~/)[^\s"''`;|&<>()]*')) {
            if (-not (Inside $match.Value $roots) -and -not $outside.Contains($match.Value)) { $outside.Add($match.Value) }
          }
        }
      }
    }
  }
  # No assistant turn read means omp's session files aren't where or what this expects: say so, not "0 tokens, $0" nor
  # an empty commands file, which would read as a run that ran none.
  $state.commandsFile = ''
  $state.commandsCount = 0
  if ($records -eq 0) {
    $state.sessionNote = "no session records read in $($state.sessionDir): tokens, cost, the read check and the commands file are off for run $run"
    Note $state $state.sessionNote
  } else {
    $state.sessionNote = ''
    Note $state "run ${run}: $tokens tokens, `$$([Math]::Round($cost, 4)) (omp's session files)"
  }
  foreach ($path in ($outside | Select-Object -First 10)) { Log-Rogue $state "read $path" }
  if ($records -eq 0) { return }
  # One command a line (a newline inside one shown as \n), for the agent's check against tools/omp-reviewer.md's
  # allowlist (docs/rules/code-reviews.md, "The commands check").
  $state.commandsFile = Join-Path (State-Dir) "$($state.tag)-run$run-commands.txt"
  [System.IO.File]::WriteAllLines($state.commandsFile, [string[]]$commands, [System.Text.UTF8Encoding]::new($false))
  $state.commandsCount = $commands.Count
}

# omp's own worker daemon (it starts one, and another after it is stopped) is part of the run, not a second reviewer
# and not a command: its omp with that one argument and nothing else.
function Is-OmpWorker([string]$line) {
  $leaf = Split-Path -Leaf $OmpExe
  return ($line -match ('(?i)' + [regex]::Escape($leaf) + '"?\s+__omp_worker_daemon\s*$'))
}

# omp running omp or this watchdog itself, below ours: logged as ROGUE and its process tree stopped. (A search for such
# a command line isn't flagged.)
function Check-OmpChildren($state) {
  $ours = [int]$state.pid
  if ($ours -le 0) { return }
  $since = [datetime]$state.started
  $leaf = Split-Path -Leaf $OmpExe
  $all = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue)
  $byId = @{}
  foreach ($proc in $all) { $byId[[int]$proc.ProcessId] = $proc }
  foreach ($proc in $all) {
    $line = [string]$proc.CommandLine
    if ([int]$proc.ProcessId -eq $ours -or -not $line) { continue }
    $watchCall = [regex]::Match($line, 'omp_watch\.ps1["'']?\s+["'']?(start|wait|retry)\b')
    $runsWatch = $proc.Name -match '^(powershell|pwsh)\.exe$' -and $watchCall.Success -and
      $line.Substring(0, $watchCall.Index) -notmatch '\b(Select-String|findstr|grep|rg|Get-Content|git)\b'
    $runsOmp = $proc.Name -eq $leaf -or $proc.Name -eq 'omp.exe' -or
      ($proc.Name -eq 'node.exe' -and $line.IndexOf($leaf, [System.StringComparison]::OrdinalIgnoreCase) -ge 0)
    if ((Is-OmpWorker $line) -or -not ($runsWatch -or $runsOmp)) { continue }
    $below = $false
    $child = $proc
    for ($depth = 0; $depth -lt 32; $depth++) {
      $parentId = [int]$child.ParentProcessId
      if ($parentId -eq $ours) { $below = ($child.CreationDate -ge $since.AddSeconds(-60)); break }
      $parent = $byId[$parentId]
      # A parent that started after its child is a recycled pid: the chain ends there.
      if ($null -eq $parent -or $parent.CreationDate -gt $child.CreationDate) { break }
      $child = $parent
    }
    if (-not $below) { continue }
    $what = if ($runsWatch) { 'omp_watch.ps1' } else { 'a reviewer' }
    $shown = if ($line.Length -gt 160) { $line.Substring(0, 160) + '...' } else { $line }
    Log-Rogue $state "omp ran $what itself (pid $($proc.ProcessId), stopped): $shown"
    Stop-Tree $proc.ProcessId $proc.CreationDate
  }
}

# Another run of this watchdog reviewing the same pull request while ours runs.
function Check-SecondOmp($state) {
  foreach ($file in @(Get-ChildItem -LiteralPath (State-Dir) -Filter '*.json' -File -ErrorAction SilentlyContinue)) {
    if ($file.BaseName -eq $state.tag) { continue }
    $other = Read-Json $file.FullName
    if ($null -eq $other -or [string]$other.pr -ne [string]$state.pr -or -not (Is-Alive $other)) { continue }
    Log-Rogue $state "a second omp is reviewing PR #$($state.pr) (tag $($other.tag), pid $($other.pid))"
  }
}

# How the run's last turn ended, by omp's session file: 'stop' when omp had finished; 'toolUse', 'aborted' or 'error' when
# it was cut off or broke down; '' when it can't be read.
function Last-Stop($state) {
  $stop = ''
  $file = Get-ChildItem -LiteralPath $state.sessionDir -Filter '*.jsonl' -File -ErrorAction SilentlyContinue | Sort-Object LastWriteTime | Select-Object -Last 1
  if (-not $file) { return $stop }
  foreach ($line in [System.IO.File]::ReadLines($file.FullName)) {
    if ($line -notmatch '"role":"assistant"') { continue }
    try { $message = ($line | ConvertFrom-Json -ErrorAction Stop).message } catch { continue }
    if ($message.role -eq 'assistant') { $stop = [string]$message.stopReason }
  }
  return $stop
}

# omp has ended. What a run left that didn't finish, or that wrote its last at or after its limit (omp's own --max-time,
# when no wait was watching), may be half a review: it has failed.
function Finish-Run($tag, $state) {
  if (-not $state.finished) {
    $stop = Last-Stop $state
    if ($stop -and $stop -ne 'stop') { Escalate $tag $state "ended in the middle of its work (its last turn: $stop)" }
    $ran = ((Last-Write $state) - [datetime]$state.started).TotalMinutes
    if ($ran -ge $state.maxMinutes) { Escalate $tag $state "ran to its $($state.maxMinutes)-minute limit" }
  }
  Report-Done $tag $state
}

# A retry in another process gave the run a new omp (or aborted it): this wait follows it.
function Sync-State($tag, $state) {
  $disk = Read-StateFile $tag
  if ($null -eq $disk) { return }
  if ([string]$disk.started -ne [string]$state.started -or [int]$disk.pid -ne [int]$state.pid -or
    [string]$disk.rerunning -ne [string]$state.rerunning -or [bool]$disk.aborted -ne [bool]$state.aborted) {
    $fresh = Load-State $tag
    $state.Clear()
    foreach ($key in @($fresh.Keys)) { $state[$key] = $fresh[$key] }
  }
}

# start's and retry's arguments: the positional ones, and --repo / --pr (as "--repo x" or "--repo=x").
$positional = [System.Collections.Generic.List[string]]::new()
$named = @{}
for ($index = 0; $index -lt $args.Count; $index++) {
  $arg = [string]$args[$index]
  if ($arg -match '^--(repo|pr)=(.*)$') { $named[$Matches[1]] = $Matches[2]; continue }
  if ($arg -match '^--(repo|pr)$' -and $index + 1 -lt $args.Count) { $named[$Matches[1]] = [string]$args[$index + 1]; $index++; continue }
  $positional.Add($arg)
}
if ($positional.Count -lt 2) { Show-Usage }
$mode = $positional[0]
$tag = $positional[1]
# The tag names files and a slot's lease.
if ($tag -notmatch '^\w[\w.-]*$') { Refuse "the tag '$tag' may hold only letters, digits, '.', '_' and '-'" }
if (-not (Run-Dir)) { Refuse 'run this from a checkout of the repository' }

if ($mode -eq 'start') {
  if ($positional.Count -lt 4) { Show-Usage }
  $prompt = $positional[3]
  $maxMinutes = [double]$DefaultMaxMinutes
  if ($positional.Count -ge 5 -and -not ([double]::TryParse($positional[4], [ref]$maxMinutes) -and $maxMinutes -gt 0)) {
    Refuse "max-minutes is '$($positional[4])': it must be a number above 0"
  }
  $earlier = Read-StateFile $tag
  if ($earlier -and (Is-Alive $earlier)) { Refuse "'$tag' is already running here (omp pid $($earlier.pid)); wait on it, or retry it" }
  $urlMatch = [regex]::Match($prompt, 'https://github\.com/([^/\s]+/[^/\s]+)/pull/(\d+)')
  $repo = if ($named.repo) { $named.repo } elseif ($urlMatch.Success) { $urlMatch.Groups[1].Value } else { '' }
  $prNumber = if ($named.pr) { $named.pr } elseif ($urlMatch.Success) { $urlMatch.Groups[2].Value } else { '' }
  if (-not $repo -or $prNumber -notmatch '^\d+$') { Refuse 'name the PR: --repo <owner/name> --pr <n> (or its URL in the prompt)' }
  $ownRepo = Own-Repo
  if ($repo -ne $ownRepo) { Refuse "$repo isn't this checkout's repository ($ownRepo)" }
  $config = Read-Config
  $OmpExe = $config.exe
  if (-not (Test-Path -LiteralPath $OmpExe -PathType Leaf)) { Refuse "no omp at $OmpExe ('exe' in .run/omp-config.json)" }
  if (-not (Model-Listed $config.model)) { Refuse "omp's model list has no $($config.model) ('model' in .run/omp-config.json)" }
  # A review with none of its instructions is no review.
  if (-not (Test-Path -LiteralPath $Instructions)) { Refuse "no omp-reviewer.md beside omp_watch.ps1 (omp's instructions)" }
  $prJson = if ($env:OMP_WATCH_PR_JSON) { [System.IO.Path]::GetFullPath($env:OMP_WATCH_PR_JSON) } else { '' }
  $facts = Pr-Facts $repo $prNumber $prJson
  if ($null -eq $facts -or -not $facts.headRefOid) { Refuse "can't read PR #$prNumber of $repo (gh pr view)" }
  # Only a plain false will do: an answer without the field says nothing about where the code is from.
  if ($facts.isCrossRepository -isnot [bool] -or $facts.isCrossRepository) {
    Refuse "PR #$prNumber comes from a fork, or GitHub didn't say: a review would run its code on this machine"
  }
  # One fetch per ref: git refuses a whole fetch when one refspec isn't on the remote, and a stacked PR's base branch
  # may be deleted (merged) while the PR is open. The head first; the base's failure is fine (baseRefOid below).
  & git fetch --quiet origin "pull/$prNumber/head" 2>$null
  if ($facts.baseRefName) { & git fetch --quiet origin $facts.baseRefName 2>$null }
  & git cat-file -e "$($facts.headRefOid)^{commit}" 2>$null
  if ($LASTEXITCODE -ne 0) { Refuse "the PR's head $($facts.headRefOid) isn't in this checkout (git fetch origin pull/$prNumber/head)" }
  # The base as origin/<base>, else a local branch of that name, else the commit GitHub names (a deleted base branch).
  $baseRef = ''
  foreach ($candidate in @("origin/$($facts.baseRefName)", [string]$facts.baseRefName, [string]$facts.baseRefOid)) {
    if (-not $candidate -or $candidate -eq 'origin/') { continue }
    & git rev-parse --verify --quiet "$candidate^{commit}" 2>$null | Out-Null
    if ($LASTEXITCODE -eq 0) { $baseRef = $candidate; break }
  }
  if (-not $baseRef) { Refuse "the PR's base $($facts.baseRefName) isn't in this checkout (git fetch origin $($facts.baseRefName))" }
  $out = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($positional[2])
  New-Item -ItemType Directory -Force (Split-Path -Parent $out) | Out-Null
  $state = [ordered]@{ tag = $tag; out = $out; prompt = $prompt; pid = 0; started = ''; lastCheck = ''; restarts = 0
    maxMinutes = $maxMinutes; history = @(); repo = $repo; pr = [int]$prNumber
    prJson = $prJson; url = [string]$facts.url; title = [string]$facts.title; base = [string]$facts.baseRefName
    baseRef = $baseRef; headBranch = [string]$facts.headRefName; head = [string]$facts.headRefOid
    body = (Cut $facts.body 12000); diffStat = ''; home = (Find-Root); slot = 0; tree = ''; packages = ''; leased = $false
    baseHead = ''; baseTracked = ''; baseComments = -1; rogue = @(); rerunning = ''; finished = $false; aborted = $false
    sessionDir = ''; sessionNote = ''; commandsFile = ''; commandsCount = 0; copiedIn = @(); copiedBack = @()
    exe = $OmpExe; version = (Omp-Version); model = $config.model; thinking = $config.thinking }
  if (-not (Take-Tree $state)) { Refuse "no worktree for omp ($(@($state.history)[-1]))" }
  $stat = ((& git -C $state.tree diff --stat=160 "$baseRef...HEAD" 2>$null) | Out-String).TrimEnd()
  $state.diffStat = if ($stat.Length -gt 8000) { $stat.Substring(0, 6000) + "`n(cut)`n" + ($stat -split "`n")[-1] } else { $stat }
  Note-Baseline $state
  if (-not (Start-Omp $state)) {
    Release-Tree $state
    Refuse (@($state.history)[-1])
  }
  Save-State $tag $state
  Write-Output "STARTED pid=$($state.pid) out=$($state.out) tree=$($state.tree)"
  exit 0
}

if ($mode -ne 'retry' -and $mode -ne 'wait') { Show-Usage }
$state = Load-State $tag
if ($state.aborted) { Report-Aborted $tag }
# The omp the step began with, whatever the settings file says now.
$OmpExe = $state.exe

if ($mode -eq 'retry') {
  $why = if ($positional.Count -ge 3) { $positional[2] } else { 'ended without a result' }
  # After DONE the worktree went back: take one again (a new run checks the PR's head out afresh).
  if (-not $state.leased) {
    if (-not (Take-Tree $state)) { Refuse "no worktree for omp ($(@($state.history)[-1]))" }
    Note-Baseline $state
  }
  Escalate $tag $state $why
}

$minutes = 30
if ($positional.Count -ge 3) { $minutes = [double]$positional[2] }
$deadline = (Get-Date).AddMinutes($minutes)
$secondChecked = [datetime]::MinValue
$quietRounds = 0
while ((Get-Date) -lt $deadline) {
  Sync-State $tag $state
  if ($state.aborted) { Report-Aborted $tag }
  if (-not (Is-Alive $state)) {
    if (Rerun-Pending $state) { Start-Sleep -Seconds 5; continue }
    Finish-Run $tag $state
  }
  # Every round: omp running a watchdog or a reviewer can start another review within seconds.
  $before = @(Rogue-List $state).Count
  Check-OmpChildren $state
  if (((Get-Date) - $secondChecked).TotalMinutes -ge 2) { $secondChecked = Get-Date; Check-SecondOmp $state }
  if (@(Rogue-List $state).Count -gt $before) {
    Save-State $tag $state
    foreach ($what in @(Rogue-List $state)[$before..(@(Rogue-List $state).Count - 1)]) { Write-Output "ROGUE $what" }
  }
  if (((Get-Date) - [datetime]$state.started).TotalMinutes -gt $state.maxMinutes) {
    Escalate $tag $state "ran past its $($state.maxMinutes)-minute limit"
  }
  # Quiet too long: the checks below decide. Two rounds in a row, as a long command may have ended just now.
  $quietRounds = if (Run-Active $state) { 0 } else { $quietRounds + 1 }
  if ($quietRounds -ge 2) { break }
  Start-Sleep -Seconds 15
}
Sync-State $tag $state
if ($state.aborted) { Report-Aborted $tag }
if (Rerun-Pending $state) {
  Write-Output "PROGRESSING a retry is starting the next run of '$tag' (since $(([datetime]$state.rerunning).ToString('h:mm tt'))); call wait again"
  exit 2
}
if (-not (Is-Alive $state)) { Finish-Run $tag $state }

$now = Get-Date
# One dated line per wait in the state's history, so a long run shows when things went quiet.
$lastWrite = Last-Write $state
$commands = Run-Commands $state
$outBytes = if (Test-Path -LiteralPath $state.out) { (Get-Item -LiteralPath $state.out).Length } else { 0 }
Note $state "check: last write $($lastWrite.ToString('h:mm tt')), $commands command(s) running, omp output $outBytes B"
if (Run-Active $state) {
  $state.lastCheck = $now.ToString('o')
  Save-State $tag $state
  Write-Output "PROGRESSING pid=$($state.pid) started $(([datetime]$state.started).ToString('h:mm tt')); checked $($now.ToString('h:mm tt')); last write $($lastWrite.ToString('h:mm tt'))"
  exit 2
}
if ($commands -gt 0) {
  Escalate $tag $state "stalled: a command of omp's still running, but nothing written for $CommandMinutes minutes (since $($lastWrite.ToString('h:mm tt')))"
}
Escalate $tag $state "hung: nothing from omp for $QuietMinutes minutes"
