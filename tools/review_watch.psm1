# review_watch.psm1 -- the part of a review watchdog that isn't about one reviewer: the state file, the logs, the ROGUE
# checks, hang detection and the escalation (run 2, a pause, run 3, then the abort). tools/omp_watch.ps1 is the one
# watchdog that uses it. What is the reviewer's own is passed in once by Initialize-ReviewWatch: names, limits and
# hooks (script blocks of the watchdog's own, which may call its functions):
#   Reviewer, Script, StateFolder   names ('omp', 'omp_watch.ps1', 'omp-watch')
#   QuietMinutes, CommandMinutes    a hang: that long with nothing written; or, while a command runs, the longer one
#   PauseMinutes              the pause before run 3
#   NotCommand($process)      whether a child of the reviewer is part of it, not a command it runs
#   StartRun($state)          start the reviewer (its pid and start in the state); false when it can't be started
#   RogueChecks($state)       the reviewer's own ROGUE checks (a second reviewer, one run below it)
#   Comments($state)          the pull request's comment count, or -1 when it can't be read
#   RunEnded($state)          a run has ended (done or failed): its session files are read here
#   RunDone($state)           a run ended by itself: its review files are copied back here
#   Release($state)           give back what the run holds (its worktree)
#   DoneLines($state)         lines printed before DONE
#   WriteFiles($state)        files whose writes show the reviewer working, beside its out-file and the tree's .run/logs
#   AbortHelp($state)         lines for the abort's details file
# Everything it writes goes to the main checkout's git-ignored .run/, whichever worktree it is run from.
# Tests: tools/omp_watch_test/run-test.ps1.

$script:Watch = @{}
$script:RunFolder = ''

function Initialize-ReviewWatch($config) { $script:Watch = $config }

# A hook's answer, or nothing when the watchdog has none.
function Call-Hook($name) {
  $hook = $script:Watch[$name]
  if ($null -eq $hook) { return }
  & $hook @args
}

# The checkout the watchdog is run from, or '' outside one.
function Find-Root {
  $top = ((& git rev-parse --show-toplevel 2>$null) | Out-String).Trim()
  return ($top -replace '/', '\')
}

# The main checkout's .run folder (the same for all its worktrees), or '' outside a checkout.
function Run-Dir {
  if (-not $script:RunFolder) {
    $common = ((& git rev-parse --path-format=absolute --git-common-dir 2>$null) | Out-String).Trim() -replace '/', '\'
    if (-not $common -or (Split-Path -Leaf $common) -ne '.git') { return '' }
    $script:RunFolder = Join-Path (Split-Path -Parent $common) '.run'
  }
  return $script:RunFolder
}

function State-Dir {
  $dir = Join-Path (Run-Dir) $script:Watch.StateFolder
  New-Item -ItemType Directory -Force $dir | Out-Null
  return $dir
}

function State-Path($tag) { return (Join-Path (State-Dir) "$tag.json") }

# Write a file whole or not at all, so a reader never finds it half-written: the text goes to a temp file in the same
# folder, which is then renamed over the old one. True when written.
function Write-Atomic($path, $text) {
  $tmp = Join-Path (Split-Path -Parent $path) "tmp-$PID-$([DateTime]::UtcNow.Ticks).part"
  try { [System.IO.File]::WriteAllText($tmp, $text, [System.Text.UTF8Encoding]::new($false)) } catch { return $false }
  for ($try = 0; $try -lt 40; $try++) {
    try {
      if ([System.IO.File]::Exists($path)) {
        # No backup: [NullString]::Value, as PowerShell would pass $null to .NET as "" (an illegal path).
        [System.IO.File]::Replace($tmp, $path, [NullString]::Value)
      } else {
        [System.IO.File]::Move($tmp, $path)
      }
      return $true
    } catch { Start-Sleep -Milliseconds 50 }
  }
  Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue
  return $false
}

# A JSON file's content, or $null when it is missing or can't be read (tried a few times: a rename over it may be under
# way).
function Read-Json($path) {
  for ($try = 0; $try -lt 5; $try++) {
    try { return (Get-Content -LiteralPath $path -Raw -Encoding UTF8 -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop) } catch {}
    if (-not (Test-Path -LiteralPath $path)) { return $null }
    Start-Sleep -Milliseconds 50
  }
  return $null
}

function Save-State($tag, $state) {
  Write-Atomic (State-Path $tag) ($state | ConvertTo-Json -Depth 4) | Out-Null
}

# The state file as read, or $null when there is none (or it can't be read).
function Read-StateFile($tag) {
  $statePath = State-Path $tag
  if (-not (Test-Path -LiteralPath $statePath)) { return $null }
  return (Read-Json $statePath)
}

function Load-State($tag) {
  $statePath = State-Path $tag
  $reviewer = $script:Watch.Reviewer
  if (-not (Test-Path -LiteralPath $statePath)) { Write-Host "refused: no $reviewer run '$tag' (start it first)"; exit 1 }
  $json = Read-StateFile $tag
  if ($null -eq $json) { Write-Host "refused: $reviewer run '$tag' has a state file that can't be read ($statePath)"; exit 1 }
  $state = [ordered]@{}
  $json.PSObject.Properties | ForEach-Object { $state[$_.Name] = $_.Value }
  $state.history = @($state.history)
  return $state
}

function Note($state, $line) {
  $state.history = @($state.history) + "$((Get-Date).ToString('h:mm:ss tt'))  $line"
}

function Step-Name($state) {
  if ($state.prompt -match 'to see if the issues have been fixed') { return 'fix check' }
  return 'review'
}

# One line appended to a log in the state folder (kept across runs), its first line saying what it holds.
function Add-LogLine($state, $file, $title, $what) {
  $logPath = Join-Path (State-Dir) $file
  if (-not (Test-Path -LiteralPath $logPath)) {
    Set-Content -LiteralPath $logPath -Encoding utf8 -Value "# $($script:Watch.Script): ${title}: time`ttag`tPR`tstep`trun`twhat"
  }
  $line = "$((Get-Date).ToString('yyyy-MM-dd HH:mm:ss'))`t$($state.tag)`t$($state.url)`t$(Step-Name $state)`t$($state.restarts + 1)`t$what"
  Add-Content -LiteralPath $logPath -Encoding utf8 -Value $line
}

# Every failed run and abort, so how often the reviewer fails can be checked.
function Log-Issue($state, $what) { Add-LogLine $state 'failures.log' 'failed runs' $what }

# The reviewer going past its review: `start` notes the tree's HEAD, its tracked changes and the pull request's comment
# count; every `wait` then checks for a second reviewer, and when a run has ended, done or failed, for a new commit, a changed tracked file or a new
# comment. Each thing found is printed as a ROGUE line (the item stops for the owner) and logged once in rogue.log.
function Git-Head($state) { return ((& git -C $state.tree rev-parse HEAD 2>$null) | Out-String).Trim() }
function Git-Tracked($state) { return ((& git -C $state.tree status --porcelain --untracked-files=no 2>$null) | Out-String).Trim() }

function Note-Baseline($state) {
  $state.baseHead = Git-Head $state
  $state.baseTracked = Git-Tracked $state
  $state.baseComments = [int](Call-Hook 'Comments' $state)
  $state.rogue = @()
}

function Rogue-List($state) { return @(@($state.rogue) | Where-Object { $_ }) }

function Log-Rogue($state, $what) {
  if ((Rogue-List $state) -contains $what) { return }
  $state.rogue = @(Rogue-List $state) + $what
  Note $state "ROGUE: $what"
  Add-LogLine $state 'rogue.log' 'a reviewer going past its review' $what
}

function Check-Rogue($state) {
  Call-Hook 'RogueChecks' $state
  $head = Git-Head $state
  if ($head -and $state.baseHead -and $head -ne $state.baseHead) {
    $made = ((& git -C $state.tree log --format='%h %s' "$($state.baseHead)..$head" 2>$null) | Out-String).Trim() -replace "`r?`n", '; '
    Log-Rogue $state "commits on the branch since the start: $made"
  }
  $tracked = Git-Tracked $state
  if ($tracked -ne $state.baseTracked) {
    Log-Rogue $state "tracked files changed since the start: $($tracked -replace "`r?`n", '; ')"
  }
  $comments = [int](Call-Hook 'Comments' $state)
  if ($comments -ge 0 -and $state.baseComments -ge 0 -and $comments -gt $state.baseComments) {
    Log-Rogue $state "the PR has $($comments - $state.baseComments) new comment(s) since the start"
  }
}

function Report-Done($tag, $state) {
  # Once per run: after it the worktree is free, and may hold another pull request when a later wait asks again.
  if (-not $state.finished) {
    Call-Hook 'RunEnded' $state
    Check-Rogue $state
    Call-Hook 'RunDone' $state
    Call-Hook 'Release' $state
    $state.finished = $true
    Save-State $tag $state
  }
  foreach ($what in (Rogue-List $state)) { Write-Output "ROGUE $what" }
  foreach ($line in @(Call-Hook 'DoneLines' $state)) { if ($line) { Write-Output $line } }
  Write-Output "DONE pid=$($state.pid) out=$($state.out)"
  exit 0
}

# Stop a process (started at $since) and everything below it. A "child" older than its parent belongs to an earlier
# process that had the same id: it isn't ours. The parent may have ended meanwhile, so its start comes from the caller.
function Stop-Tree($procId, [datetime]$since) {
  Get-CimInstance Win32_Process -Filter "ParentProcessId=$procId" |
    Where-Object { $_.CreationDate -ge $since } |
    ForEach-Object { Stop-Tree $_.ProcessId $_.CreationDate }
  Stop-Process -Id $procId -Force -ErrorAction SilentlyContinue
}

# Whether the process a state names still runs. A recycled pid isn't ours: our process started when we started it.
function Is-Alive($state) {
  if ([int]$state.pid -le 0 -or -not $state.started) { return $false }
  $proc = Get-Process -Id ([int]$state.pid) -ErrorAction SilentlyContinue
  if (-not $proc -or -not $proc.StartTime) { return $false }
  return ([Math]::Abs(($proc.StartTime - [datetime]$state.started).TotalSeconds) -lt 60)
}

# How many commands the reviewer has running: its children (it runs its tools itself) and theirs. A child the
# NotCommand hook names isn't one, nor is anything below it.
function Run-Commands($state) {
  $children = @(Get-CimInstance Win32_Process -Filter "ParentProcessId=$($state.pid)" |
    Where-Object { $_.Name -ne 'conhost.exe' -and -not (Call-Hook 'NotCommand' $_) })
  $count = $children.Count
  foreach ($child in $children) {
    $count += @(Get-CimInstance Win32_Process -Filter "ParentProcessId=$($child.ProcessId)" | Where-Object { $_.Name -ne 'conhost.exe' }).Count
  }
  return $count
}

# The newest write among what a working reviewer writes: its session files, its output file and the tree's .run/logs.
function Last-Write($state) {
  $files = @(Call-Hook 'WriteFiles' $state | Where-Object { $_ })
  if (Test-Path -LiteralPath $state.out) { $files += Get-Item -LiteralPath $state.out }
  $logs = Join-Path $state.tree '.run\logs'
  if (Test-Path -LiteralPath $logs) { $files += @(Get-ChildItem -LiteralPath $logs -File -ErrorAction SilentlyContinue) }
  if ($files.Count -eq 0) { return [datetime]$state.started }
  return ($files | Sort-Object LastWriteTime -Descending | Select-Object -First 1).LastWriteTime
}

# Whether the reviewer is still working. Anything written in the last QuietMinutes counts. The model being idle isn't a
# hang by itself: a reviewer that runs the tests waits on them, so a command it is running also counts, but only while
# something was written in the last CommandMinutes (a command that never ends would otherwise keep a run going forever).
function Run-Active($state) {
  $silent = ((Get-Date) - (Last-Write $state)).TotalMinutes
  if ($silent -lt $script:Watch.QuietMinutes) { return $true }
  return ($silent -lt $script:Watch.CommandMinutes -and (Run-Commands $state) -gt 0)
}

# A retry (or this wait's own escalation, in another process) is between stopping the old reviewer and starting the
# next: for up to 30 minutes, the run isn't done.
function Rerun-Pending($state) {
  if (-not $state.rerunning) { return $false }
  return (((Get-Date) - [datetime]$state.rerunning).TotalMinutes -lt 30)
}

function Report-Aborted($tag) {
  Write-Output "ABORTED already (see $(Join-Path (State-Dir) "$tag-abort.txt")); start a new run"
  exit 5
}

function Abort($tag, $state, $why) {
  Note $state "aborted: $why"
  $state.aborted = $true
  $state.rerunning = ''
  Call-Hook 'Release' $state
  Save-State $tag $state
  $lines = @("The $($script:Watch.Reviewer) $(Step-Name $state) of $($state.url) failed three times and was stopped.", '',
    "Why: $why", '', 'What happened:') + @($state.history | ForEach-Object { "  $_" }) + '' + @(Call-Hook 'AbortHelp' $state)
  $details = Join-Path (State-Dir) "$tag-abort.txt"
  Set-Content -LiteralPath $details -Value $lines -Encoding utf8
  Log-Issue $state "ABORTED: $why"
  Write-Output "ABORTED $why; details $details"
  exit 5
}

# A failed run (hung, too long, or ended without a result): run 1 -> run again; run 2 -> a pause, run 3; run 3 -> abort.
function Escalate($tag, $state, $why) {
  # A wait that watches this run meanwhile sees the rerun coming and doesn't call the run done.
  $state.rerunning = (Get-Date).ToString('o')
  Save-State $tag $state
  # started is noted just after the process starts, and its first child may be as old as that.
  if (Is-Alive $state) { Stop-Tree $state.pid ([datetime]$state.started).AddSeconds(-5) }
  # A retry after DONE: that run's session files were read then.
  if (-not $state.finished) {
    $before = @(Rogue-List $state).Count
    Call-Hook 'RunEnded' $state
    Check-Rogue $state
    foreach ($what in @(Rogue-List $state | Select-Object -Skip $before)) { Write-Output "ROGUE $what" }
  }
  Note $state "run $($state.restarts + 1) failed: $why"
  Log-Issue $state "run failed: $why"
  if ($state.restarts -ge 2) { Abort $tag $state "run 3 failed too: $why" }
  $state.restarts++
  if ($state.restarts -eq 2) {
    Note $state "pausing $($script:Watch.PauseMinutes) minute(s) before run 3"
    Start-Sleep -Seconds ([int]($script:Watch.PauseMinutes * 60))
  }
  # A run that can't be started has failed too: on to the next one, or the abort.
  if (-not (Call-Hook 'StartRun' $state)) { Escalate $tag $state "run $($state.restarts + 1) didn't start" }
  $state.rerunning = ''
  Save-State $tag $state
  if ($state.restarts -eq 1) {
    Write-Output "RERUN run 1 failed ($why); run 2 pid=$($state.pid)"
    exit 4
  }
  Write-Output "THIRD_RUN after: $why; paused $($script:Watch.PauseMinutes) minute(s); run 3 pid=$($state.pid)"
  exit 6
}

Export-ModuleMember -Function *
