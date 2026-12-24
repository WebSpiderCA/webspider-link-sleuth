// A stand-in for omp (tools/omp_watch_test/run-test.ps1, which copies it into its work folder: every process it starts
// has that folder's unique name in its command line, so the tests stop only their own).
// `--version` and `models find <id> --json` answer as omp does (FAKE_OMP_NO_MODEL=1: the model list is empty). A review
// run (-p) runs for seconds-<tag>.txt's seconds (default 15), writes a session file in --session-dir= (one assistant
// turn: 1,000 tokens, $0.01, a bash call) and the REVIEW_FINDINGS file its prompt names in its working directory, then
// prints a line and ends. Each run's start is a JSON line in runs.log: its working directory, arguments, prompt, whether
// gh is on its PATH and whether the review file was in its directory already.
// `__launch` starts a child that outlives it, and ends.
// Markers in the prompt:
//   STUB-HANG       writes nothing at all; with it, STUB-DAEMON starts omp's worker daemon (no command of omp's) and
//                   STUB-BUSY a command that is one
//   STUB-PARTIAL    run 1 writes the review file, then hangs; later runs write none and end
//   STUB-NOWRITE    writes no review file
//   STUB-CUT        writes the review file and ends in the middle of its work, as an omp that is cut off does
//   STUB-NOSESSION  a session file with no assistant turn (a format the watchdog doesn't read)
//   STUB-COMMIT     commits in its working directory; STUB-EDIT changes a tracked file there
//   STUB-READ       adds a read of C:/Windows/win.ini to its session
//   STUB-QUOTE      adds calls that only quote paths outside, and a read that stays inside through '..'
//   STUB-ESCAPE     adds calls that use a path outside, each in another way
//   STUB-CHILD      starts a PowerShell whose command line runs "omp_watch.ps1 retry"
//   STUB-WORKER     starts omp's worker daemon and another omp that isn't one
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const ownFile = fileURLToPath(import.meta.url);
const workDir = path.dirname(ownFile);
const argv = process.argv.slice(2);

if (argv.length === 1 && (argv[0] === '__omp_worker_daemon' || argv[0] === '__omp_other_child')) {
  setTimeout(() => process.exit(0), 90 * 1000);
} else if (argv.length === 1 && argv[0] === '__launch') {
  startNode(ownFile, '__omp_other_child');
} else if (argv.includes('--version')) {
  console.log('omp/0.0.0-fake');
} else if (argv[0] === 'models') {
  const modelId = argv[2] || '';
  const models = process.env.FAKE_OMP_NO_MODEL === '1' ? [] : [{ provider: 'fake', id: modelId, selector: `fake/${modelId}` }];
  console.log(JSON.stringify({ models }));
} else {
  review();
}

// Detached, as omp's own daemon outlives its run: on Windows a child that isn't is ended with the fake.
function startNode(...args) {
  spawn(process.execPath, args, { stdio: 'ignore', detached: true }).unref();
}

function review() {
  const prompt = argv[argv.length - 1] || '';
  const has = (marker) => prompt.includes(marker);
  const option = (name) => (argv.find((arg) => arg.startsWith(`--${name}=`)) || '').slice(name.length + 3);
  const tag = (prompt.match(/STUB-TAG-(\w+)/) || [])[1] || 'unknown';
  const runsLog = path.join(workDir, 'runs.log');
  const logLine = (entry) => fs.appendFileSync(runsLog, JSON.stringify({ tag, pid: process.pid, ...entry }) + '\n');
  const earlierRuns = fs.existsSync(runsLog)
    ? fs.readFileSync(runsLog, 'utf8').split('\n').filter((line) => line.includes(`"tag":"${tag}"`) && line.includes('"event":"start"')).length
    : 0;
  const secondsFile = path.join(workDir, `seconds-${tag}.txt`);
  let seconds = fs.existsSync(secondsFile) ? Number(fs.readFileSync(secondsFile, 'utf8')) : 15;
  const ghOnPath = (process.env.PATH || '').split(';').some((dir) => dir && fs.existsSync(path.join(dir, 'gh.exe')));
  const reviewFile = (prompt.match(/REVIEW_FINDINGS_PR[\w-]*\.md/) || [])[0];
  const reviewFileThere = !!reviewFile && fs.existsSync(path.join(process.cwd(), reviewFile));
  logLine({ event: 'start', cwd: process.cwd(), args: argv.slice(0, -1), prompt, ghOnPath, reviewFileThere });

  const writeReview = () => fs.writeFileSync(path.join(process.cwd(), reviewFile), `# findings by the fake omp (${tag})\n`);

  const partial = has('STUB-PARTIAL');
  const hang = has('STUB-HANG') || (partial && earlierRuns === 0);
  if (partial && earlierRuns === 0) writeReview();
  if (partial && earlierRuns > 0) seconds = 3;
  if (hang) {
    if (has('STUB-DAEMON')) startNode(ownFile, '__omp_worker_daemon');
    if (has('STUB-BUSY')) startNode('-e', `setTimeout(() => {}, 90000) // STUBCOMMAND ${workDir}`);
  } else {
    const sessionDir = option('session-dir');
    fs.mkdirSync(sessionDir, { recursive: true });
    const toolCalls = [{ type: 'toolCall', id: 'call-1', name: 'bash', arguments: { command: 'git diff --stat origin/base...HEAD -- src/a/b.ts' } }];
    if (has('STUB-READ')) toolCalls.push({ type: 'toolCall', id: 'call-2', name: 'read', arguments: { path: 'C:/Windows/win.ini' } });
    const addCall = (name, args) => toolCalls.push({ type: 'toolCall', id: `call-${toolCalls.length + 1}`, name, arguments: args });
    const cwd = process.cwd().replaceAll('\\', '/');
    if (has('STUB-QUOTE')) {
      addCall('write', { path: `${cwd}/${reviewFile}`, content: 'Such as C:/quoted/write.txt.' });
      addCall('edit', { input: `# ${reviewFile}\nsay C:/quoted/input.txt here` });
      addCall('edit', { path: reviewFile, edits: [{ old_text: 'C:/quoted/old.txt', new_text: 'C:/quoted/new.txt' }] });
      addCall('bash', { command: "git diff | grep -n -A 2 -E '(x|C:\\\\quoted)' | head -5" });
      addCall('read', { path: `${cwd}/docs/../a.txt` });
    }
    if (has('STUB-ESCAPE')) {
      addCall('read', { path: `${cwd}/docs/../../up.txt` });
      addCall('write', { path: 'C:/outside/write.txt', content: 'x' });
      addCall('edit', { input: '# C:/outside/input.txt\nsay x' });
      addCall('bash', { command: "grep -n 'x' C:/outside/searched.txt" });
      addCall('bash', { command: "grep -f 'C:/outside/patterns.txt' a.txt" });
    }
    const turn = {
      type: 'message',
      message: {
        role: 'assistant',
        content: toolCalls,
        usage: { totalTokens: 1000, cost: { total: 0.01 } },
        stopReason: has('STUB-CUT') ? 'toolUse' : 'stop',
      },
    };
    const records = has('STUB-NOSESSION') ? '' : JSON.stringify(turn) + '\n';
    fs.writeFileSync(path.join(sessionDir, 'session.jsonl'), JSON.stringify({ type: 'session', cwd: process.cwd() }) + '\n' + records);
    if (reviewFile && !partial && !has('STUB-NOWRITE')) writeReview();
    if (has('STUB-EDIT')) fs.appendFileSync(path.join(process.cwd(), 'a.txt'), 'rogue edit\n');
    if (has('STUB-COMMIT')) {
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'rogue commit']);
    }
    if (has('STUB-CHILD')) {
      const command = `Start-Sleep -Seconds 90 # STUBOMPCHILD ${workDir} omp_watch.ps1 retry tx 'why'`;
      spawn('powershell.exe', ['-NoProfile', '-Command', command], { stdio: 'ignore' }).unref();
    }
    if (has('STUB-WORKER')) {
      startNode(ownFile, '__omp_worker_daemon');
      startNode(ownFile, '__omp_other_child');
    }
  }
  setTimeout(() => {
    logLine({ event: 'end' });
    if (!hang && !has('STUB-CUT')) console.log(`stub omp ${tag} done`);
  }, seconds * 1000);
}
