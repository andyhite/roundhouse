# S07a: RPC-UI worker safety

Safety proof for `roundhouse#j9wk`, required before S08. It closes the five [S02 gaps](transport.md#missing-guarantees-block-s08)
with an isolated probe and states the contract S08 and S10 build on. S10 (`roundhouse#s2rf`) made the probe's owner the
production one: the owner, its cleanup and the process helper live in `src/integrations/headless/`, the headless host
(`roundhouse run --host headless`) starts one per attempt, and the probe now exercises that production code. See
[The production host](#the-production-host-s10).

## Recommendation

**S08 may build on `omp --mode rpc-ui`, provided S10 keeps the contract below.** Every guarantee the issue names held on
omp 19.8.2 with the real managed extension. Two gaps needed production changes, made with this proof:

- The idle rule ended a session while the inbox still held a line omp had not read. That line was then lost.
- `roundhouse answer` reported a missing receipt as a refusal. The outcome is unknown.

Both are below, under [Changes made](#changes-made). Two limits remain, and neither blocks S08:

- **macOS attribution.** It holds only while the owner lives.
- **The rpc-ui shutdown latch.** omp acts on the extension's shutdown request only when another stdin frame arrives.

## How it was measured

`bun test/integration/worker-safety-probe.js [--keep] [scenario…]` prints one JSON report: a pass or fail for each
guarantee, with the process identities and execution counts behind it. Its exit status is 1 if any guarantee fails. A full
run takes about five minutes. The redacted report from the run for this issue is attached to `roundhouse#j9wk`.

The cleanup's evidence rules (`src/integrations/headless/cleanup.ts`) also run in-process, in
`test/src/integrations/headless/cleanup.test.js`, part of the check. That test answers every `ps`, responsibility and
`lsof` call and every signal from a fake process table, so each lookup failure is injected deterministically and no real
process is signalled. The probe's `crash` and `unproven` scenarios were rerun on the fail-closed owner for `roundhouse#663f`
(omp 19.8.2, Bun 1.4.5, macOS 27.0.1 on arm64): every guarantee passed.

- **Versions:** omp 19.8.2 (the build Tern ships), Bun 1.4.5, macOS 27.0.1 on arm64.
- **Isolation:** as in [S02](transport.md#how-it-was-measured). The probe uses a temporary HOME, omp agent dir and git
  repo with a roundhouse identity, plus a fake `kata`. It drops every `PI_`, `OMP_`, `ROUNDHOUSE_`, `KATA_`, `TERN_` and `XDG_`
  variable. The model is a scripted OpenAI-compatible server on 127.0.0.1, so the probe uses no account, credentials or
  paid traffic. An `omp` shim answers `omp usage --json`. The probe uses neither the live project, the user's omp, a
  daemon nor Tern.
- **Real parts:** the installed omp in `--mode rpc-ui`, `omp/extensions/roundhouse.ts` unchanged except for the changes
  below, and real processes, signals and files.
- **Participants:** a supervisor starts a loop. The loop starts the attempt's owner detached, in a session of its own,
  then attaches as a client. A separate client also attaches. Each is a separate process
  (`test/integration/worker-safety/participant.js`), so the probe can kill any one of them alone.
- **Owner:** `src/integrations/headless/owner.ts` (until S10, a probe copy under `test/`), one per attempt; see the contract.
- **Identity:** a process is its pid plus its start time (`ps -o lstart`). A reused pid is never the same process.
- **Counts:** the scripted server counts every model request. Commands append to a counter file when they start and end.
  Cost is read from the extension's state file.

## Results

| # | Guarantee | Result | Evidence (from the report) |
| --- | --- | --- | --- |
| 1 | omp, its command and the owner survive killing the client, then the loop, then the supervisor | pass | the same pid and start time after each kill |
| 1 | A client reconnects by attempt and gets the journal it missed, then the live turn | pass | `attach` names the same omp; `tool_execution_start`, then `prompt_result` |
| 1 | The live command ran once and its result reached the model once | pass | counter `run`,`done`; one request carried the tool result |
| 1 | One worker: a second owner for a live attempt and an attach naming another attempt are refused | pass | exit 3, "is owned by live owner"; "this owner runs attempt …" |
| 1 | Owner killed alone: recovery is blocked, and what remains is reported | pass | omp exited after about 0.1 s, but its command **survived**; a new owner was refused ("lost its owner … needs a person"); the last lineage sample lists the command, alive |
| 2 | Idle: exit 10.1 to 10.8 s after the turn in every case, with only the scripted requests | pass | the bound is 9.5 to 13.5 s: the 10 s idle rule plus a 1 s heartbeat |
| 2 | A question open 15 s, a permission pending 15 s, a usage limit held 15 s: still running | pass | answered or denied or lifted, then exit within the bound; requests equal the script |
| 2 | Usage limit lifted: the loop's message runs exactly one turn, then a bounded exit | pass | one request after the reset |
| 2 | Retries: alive through omp's session retries (about 30 s of them), then a bounded exit | pass | three session retries after provider 503s; every request was scripted |
| 2 | A message sent while the last reply streams is delivered before the exit | pass | its turn ran, then exit |
| 2 | Lines written 9.4 and 9.8 s after a turn are delivered; one written at 10.2 s stays unread | pass | before the change, the 9.8 s line was left unread at exit |
| 3 | omp killed mid-command: the command, a `nohup` child and an escaped child are killed | pass | the escaped child had its own session and group, parent launchd |
| 3 | A registered service and an unrelated process survive | pass | the same pid and start time afterwards |
| 3 | Replacement only after proof; unattributable process: refused, reported, not harmed | pass | `replaceable` when proven; `blocked` with the suspect listed, still alive, attempt still claimed |
| 3 | A failed or partial lookup blocks: `ps` failing or missing the owner, a responsibility answer missing or failed for a live process, a services registry gone, unreadable or malformed, a working directory unreadable for a live suspect, an owned process only the final scan finds | pass | `cleanup.test.js`: `blocked`, each reason named, nothing signalled; a blocked attempt refuses `recover` |
| 3 | Proven cleanup still passes: owned processes killed, a service and its descendants kept, an unrelated process untouched, raced exits and a reused pid neither signalled nor blocking | pass | `cleanup.test.js`; the probe's `crash` scenario |
| 4 | Reopen needs `ack: "uncertain"`; it runs no turn | pass | refused without it; zero requests in 6 s; status `reopened`, outcome `uncertain` |
| 4 | No replayed side effect, prompt or usage | pass | counter still `run` only; cost unchanged; the transcript came back |
| 4 | Recovery is explicit and single | pass | `continue` refused without who decided; then exactly one request |
| 5 | A queued message the crash interrupted appears once, in the transcript, and the recovery turn carries it once | pass | `BEFORE-CRASH` ×1 |
| 5 | Lines taken in the offset-to-delivery window: no receipt, not delivered later, classified indeterminate | pass | text and answer: 0 requests, no receipt |
| 5 | An `ok` receipt followed by a kill: the answer is in the reopened transcript | pass | the receipt was true |
| 5 | Pending permission: the owner refuses a steer and a transport answer; the extension refuses the inbox answer; an inbox text neither runs the command nor clears the permission | pass | `waiting_approval` throughout; `PERM_RAN` absent |

## Contract for S08 and S10

### Ownership

- **One owner per attempt.** One process holds omp's stdin and stdout for the attempt's whole life. It does not belong to
  any client, loop, supervisor or daemon. It starts detached, in a session of its own, ignores SIGHUP, SIGINT, SIGTERM and
  SIGPIPE, and ends only after omp ends.
- **Lock.** `<attempt>.owner.lock` holds the owner's pid and start time. A live owner refuses a second owner. A lock whose
  owner died refuses every new owner until a person acts, because nothing can attribute the attempt's processes any more.
  The owner removes the lock only when it ends cleanly. A blocked attempt keeps its lock.
- **Record and journal.** The owner writes a record (`<attempt>.owner.json`): the identities of the owner and each omp
  launch, each exit, the status (`running`, `finished`, `interrupted`, `replaceable`, `blocked` or `reopened`), the
  outcome and the cleanup. The journal numbers every omp frame and every owner event. A client attaches by attempt id over
  a private socket and names the last sequence number it saw. The owner checks the attempt id, replays what the client
  missed, then streams live frames. A saved pid never stands in for the pipe.
- **What clients may send.** The owner forwards `abort`, `get_state` and `get_messages`, and the answer to a pending
  permission (the human's). It refuses `prompt`, `steer` and `follow_up` ("messages go through the inbox"), saying so
  while a permission is pending. It also refuses a transport answer to a question. The owner sends the launch prompt
  itself, once.
- **What a send's reply means.** A client's `send` may name the launch (`status` reports the running one as `launch`)
  and the session's state-file generation it looked at; the owner refuses it as stale when either changed. An answer
  to a permission reserves that request, so a competing answer is refused. The reply's `delivery` says what became of
  it: `written` (flushed into omp's stdin while that launch still ran; omp hasn't confirmed reading or applying it),
  `refused` or `stale` (nothing written), `failed` (the write threw: nothing reached omp, and the request is pending
  again) or `unknown` (the flush failed or omp exited first: some of it may have reached omp). An unknown one is never
  written again and its request stays reserved.

### Completion

- **The extension decides when a session is finished** (`omp/internal/idle.ts`). It waits while omp retries, while a
  usage limit is held, while messages are pending in omp or unread in the inbox, and while a turn is running (including
  an open question or permission). After 10 s idle it calls `ctx.shutdown()`.
- **The owner never ends omp.** rpc-ui acts on `ctx.shutdown()` only when the next stdin frame arrives. The owner sends a
  `get_state` heartbeat every second, so omp exits within a second of the decision. The owner never closes stdin and never
  signals omp to finish it. `session_settled` and `prompt_result` are observations only.
- **Exit evidence.** The owner records the exit code and time, whether a turn or tool was running, and how many tools were.
  A zero exit with no turn running is `finished`. Anything else leaves the outcome `uncertain`.

### Cleanup and replacement

- **Owned processes.** On macOS, a process belongs to the attempt if its responsible process is the owner. The owner is
  started through `posix_spawn` with responsibility disclaimed (`src/integrations/headless/proc.c`). Everything omp starts then
  reports the owner as responsible, at any depth, through `setsid`, `setpgid` and reparenting to launchd. omp's own
  per-user daemon disclaims itself, so it is not the attempt's and it survived. The owner's own short-lived queries
  (`ps`, `lsof`) are excluded.
- **Services.** A process the session started on purpose, and meant to outlive the attempt, is registered with its pid in
  the attempt's services registry, one `{"pid":…}` line each. Cleanup keeps it and everything below it. The owner creates
  the registry, empty, when it starts. A registry that is later gone, unreadable or holds a line that isn't
  `{"pid":<pid>}` can't be told from an empty one, so cleanup signals nothing and blocks.
- **Kill, then prove.** When omp exits uncertain, the owner SIGKILLs every owned process that is not a service. It repeats
  this for up to 5 s, until a complete scan finds none. Before each signal it checks the pid again: the same start time,
  not a zombie, and still responsible to the owner. A pid that has exited or been reused is skipped as a raced exit. A
  pid whose check fails is never signalled. The proof is one more complete observation after the kills: a complete scan,
  then the suspects' working directories. An owned process it finds, however late it appeared, is a survivor. Suspects
  are launchd children of this user, started after the launch, which the owner can't attribute, whose working directory
  is the checkout or below it, or can't be read while they still run. Suspects are never killed. An observation with a
  failed or missing lookup is taken again, whole, while the same 5 s budget lasts; only the last one counts, so a lookup
  still failing at the deadline blocks, and a survivor or suspect a complete observation finds is never retried away.
- **A missing proof is not evidence of absence.** Every lookup returns what it saw or an error. These are errors: `ps`
  failing, printing a line it can't parse, or leaving out the owner; the responsibility lookup failing or leaving a live
  process without an answer; the services registry as above. A process that has exited is valid absence: a pid `ps` no
  longer lists, a zombie, or a pid `lsof` skips because it has gone. Replacement is allowed (`replaceable`) only when the
  final scan is complete, no lookup failed, no owned process survived and no suspect exists. Otherwise the attempt is
  `blocked`. The record's `cleanup.why` names each reason with the pids and commands involved, and says that nothing
  unproven was signalled and what a person must check. A cleanup that throws is blocked the same way.
- **Sampling.** A lineage sample whose scan failed is not written, so `<attempt>.lineage.json` keeps the last complete
  sample.

### Recovery

- **Reopening needs an explicit request.** A client sends `recover` with `ack: "uncertain"`, and only a `replaceable`
  attempt accepts it. A `blocked` attempt refuses it with the block's reasons; no request reopens one, and a new owner
  for it is refused while its lock stands. The owner relaunches `--resume <session>` with no prompt, and the status
  becomes `reopened`. The outcome stays `uncertain`: a reopened transcript is not a resumed turn.
- **Continuing needs a named decision.** `continue` must name who decided and carry the text for the agent. It sends one
  prompt. It is never automatic, never a replay of the launch prompt, and refused while a turn runs.
- **Owner lost.** If the owner dies, omp loses its stdin and exits. Its running command can survive. Nobody can attribute
  processes any more: the kernel answers a process's own pid once its responsible process is gone. The attempt is blocked
  until a person acts. The owner's last lineage sample (`<attempt>.lineage.json`, at most 250 ms old) lists the processes
  to check. A listed process whose pid and start time still match is the attempt's, but a process started after that
  sample can't be ruled out.

### Delivery

- **The inbox is the only way messages reach the agent** (`src/loop/inbox.ts`, `omp/internal/inbox.ts`). The transport
  carries observation, permissions and cancellation.
- **A line is in one of four states.** The loop and S08 must classify each inbox line as exactly one:
  - **delivered:** it is in the session transcript.
  - **refused:** a receipt says why.
  - **indeterminate:** the offset is past it, but there is no receipt and no trace in the transcript.
  - **unread:** the offset is short of it.
- **Only the transcript proves delivery.** A text message has no receipt. An answer's `ok` receipt means omp took it; in
  the probe, the answer was in the transcript. An indeterminate line is never retried and never reported as delivered.
  The next turn is a person's decision.
- **The extension refuses a live answer while a permission is pending.** The owner refuses a steer then too. A plain
  inbox message neither approves nor denies the permission.

## Changes made

- **`omp/internal/idle.ts`, `inbox.ts`, `live.ts`.** The idle rule also waits while the inbox has a complete line past the
  offset. Once it calls `ctx.shutdown()`, the inbox takes nothing more until another turn starts. A line written after
  the decision therefore stays unread and visible to the loop; omp never takes it only to lose it. Covered by
  `test/omp/extensions/roundhouse-idle.test.js`.
- **`roundhouse answer`.** With no receipt within about 12 s it now says whether the agent got the answer is unknown,
  instead of "didn't take the answer". The exit status is still 1, and the answer is still never delivered later.

## Platform limits

- **macOS only.** Responsibility is private libsystem API: `responsibility_spawnattrs_setdisclaim` and
  `responsibility_get_pid_responsible_for_pid`. It is not measured anywhere else. macOS 27 also hides other processes'
  environment (`ps -E` and `KERN_PROCARGS2` return only argv), so an inherited marker variable such as `ROUNDHOUSE_LAUNCH`
  can't be read back to attribute a process.
- **Attribution ends with the owner.** After the owner dies, nothing attributes the attempt's processes (see
  [Owner lost](#recovery)).
- **Escapes nobody can attribute.** A process handed to launchd (`open`, `launchctl submit`) or started with
  responsibility disclaimed is not the attempt's. It is a suspect, which blocks replacement, only if its working directory
  is in the checkout. Elsewhere, it is invisible.
- **Linux and Windows (not measured).** On Linux, use a cgroup v2 per attempt (`systemd-run --user --scope`, or a
  delegated cgroup) and `PR_SET_CHILD_SUBREAPER` on the owner. On Windows, use a job object. S10 must prove whichever
  it ships before relying on it.
- **Start-time resolution.** `ps -o lstart` has one-second resolution. A pid reused within the same second would pass as
  the same process.
- **The rpc-ui shutdown latch.** omp acts on the extension's shutdown only at the next stdin frame. The heartbeat bounds
  the exit at the idle rule plus one heartbeat. If omp acted on shutdown at once, the heartbeat could go. While the latch
  is pending, the inbox takes nothing; a host with no heartbeat would hold such a session open.
- **Fail-closed cleanup (measured for `roundhouse#663f`).**
  - `responsibility_get_pid_responsible_for_pid` answers -1 for a zombie. A process the cleanup has just killed is often
    a zombie by the time of the lookup, so a -1 is checked again with `ps`. Without that check the probe's `crash`
    scenario blocked on its own killed processes, and an unrelated stopped `lsof` with a zombie child blocked every attempt.
  - `ps -p` exits 1 with no output for a pid that has gone, and `lsof` exits 1 when a listed pid has gone but still prints
    the others' rows. Any other failure of either counts as unknown.
  - A live launchd child of this user, started after the launch, whose working directory `lsof` can't read blocks the
    attempt, even when it has nothing to do with the checkout. On a busy machine this can block an attempt that was
    clean. A person then checks the listed pids.
  - The pid check before each signal narrows pid reuse to the moment between the check and the signal, plus the
    one-second resolution of `lstart`. It does not close that window.
  - In the probe's temporary HOME, the attempt started omp's `__omp_worker_daemon`. It was responsible to the owner and
    was killed with the attempt.

## Not covered

- A real model or provider, and a real `kata`.
- Compaction, and subagents' own processes. Subagents run inside omp, so their commands are attributed like the main
  agent's.
- The daemon (S11) starting a loop's owners itself, and Linux or Windows attribution.
- Several attempts sharing one checkout. Each attempt is attributed through its own owner, but a suspect in a shared
  checkout would block every attempt there.

## The production host (S10)

`src/integrations/headless-host.ts` is the `ExecutionHost` for `roundhouse run --host headless` (macOS only; elsewhere the
loop refuses to start, nothing claimed). It keeps the contract above, with these choices:

- **Files.** Each attempt is a folder, `<state dir>/workers/<attempt>/` (the attempt is the run's launch token): `spec.json`
  (what the owner runs), `owner.lock`, `owner.json`, `journal.jsonl`, `lineage.json`, `services.jsonl`, `omp<N>.stderr`
  and `owner.log` (`src/integrations/headless/worker.ts`). The owner's socket is under the temp dir, in a folder only the
  user can open. The session finds its services registry in `ROUNDHOUSE_SERVICES`.
- **Environment.** The loop's own environment (and any credential in it) reaches the owner and omp only by inheritance:
  the loop starts the owner with it, and the owner starts each launch of omp, a reopen too, with its own environment plus
  the spec's `env`. That `env` holds only the launch overlay: the session's variables (`KATA_AUTHOR`, `ROUNDHOUSE_*`,
  `PATH`, the same ones the run's env overlay file keeps) and `ROUNDHOUSE_SERVICES`. No file of the attempt, nor a launch's
  failure message, keeps a copy of the loop's environment. `BUN_FEATURE_FLAG_NO_ORPHANS` is never passed on.
- **Older attempt folders.** A `spec.json` written before this rule holds the loop's whole environment as it was then.
  Roundhouse deletes none of them. Once an attempt is over (its folder has `closed`, or `owner.json` has `ended` and no
  `owner.lock` is left), nothing needs its `spec.json` (`roundhouse worker list` then just shows no cwd for it), so
  removing that file, or the whole folder, is safe; leave a folder whose owner may still run (an `owner.lock`, or a
  blocked run) until that run is resolved.
- **Start.** The loop writes the spec, then starts `proc exec-disclaimed bun owner.ts <spec>` detached, in a session of its
  own, so killing the loop, its supervisor or a client leaves the owner, omp and its command running. The helper is
  compiled from `proc.c` with `cc` once per source into `<state home>/bin/`. A launch is done once the owner records
  omp's start; an owner that can't start omp records `failed`, removes its lock and ends, so a failed launch leaves no
  process. A launch with no answer in 30 s is a timeout: the loop adopts it later only by its launch token.
- **Write order.** The owner writes its lock whole (never empty), saves `owner.json` before it spawns omp, and saves
  `ended` before it removes its lock. So an owner that died with no record never ran omp, and its launch fails like any
  other (the claim is released). One that died with a record (or an unreadable one) may have: the launch is `unknown`,
  the loop adopts the attempt only by its launch token, keeps its claim and blocks it as a lost owner, never launching
  it again. Following an attempt, the host asks whether the owner lives before it reads the record, so an owner that
  ends between the two is seen ended, not lost; a dead owner never leaves the loop waiting, and a record that never
  ended with no lock left blocks the run too.
- **Bounded output.** Each launch's stderr keeps 1 MiB. The journal keeps omp's frames and clients' forwarded or refused
  frames up to 32 MiB, counted in UTF-8 bytes, and the owner's lifecycle events (start, launch, prompt, exit, cleanup,
  end, …) up to 1 MiB more, so the exit evidence stays (the record holds it too). Past them output is counted in the
  record (`dropped`), not kept, and the first drop is journaled once (`journal-full`). Each client has at most 4 MiB
  outstanding (`clientCap`), frames at most half of that, however large one frame is: a frame that doesn't fit whole,
  a client that falls behind, and every attach's replay are fed from the journal in pieces as its socket drains, never
  all at once and never truncated (a reply waits for the frame's last byte, and replies held that way count against
  `clientCap` and take at most half of it, so a frame can always progress; a client that asks for more is disconnected; a
  client cut off mid-frame has only a torn line, which is no frame), and frames the journal doesn't hold reach it as a gap frame naming where it resumes. A
  client that keeps up gets every frame that fits live, kept or not; a slow one never slows omp, the owner or another
  client.
- **Outcomes.** A clean exit finalizes as any session does. An uncertain exit whose cleanup was proven (`replaceable`)
  finalizes as a failed session: the worktree is kept, the claim is released and it counts as an infrastructure
  failure. Nothing reopens it or sends its prompt again, and the owner doesn't linger for a `recover` (`lingerMs` 0). A
  `blocked` cleanup or a lost owner blocks the run: the claim, worktree and attempt folder stay, the reason names what
  to check (the cleanup's `why`, or the owner's last lineage), and a blocked run stays blocked across loop restarts.
- **Continuity.** A restarted loop follows a live worker by its attempt folder: one owner, one omp, one prompt. A client
  (`roundhouse worker follow`) only observes; killing it changes nothing. `roundhouse worker abort` cancels the current
  turn of one worker through the owner's frame gate.
- **Evidence.** `test/integration/headless.test.js` drives `run --host headless` with `tern` absent from PATH, a fake
  rpc-ui omp and the real owner and helper: the generator and evaluator workflow, killing the loop, a client and the
  owner, background children and a registered service on a crash, a failed launch and an unproven cleanup.
  `test/src/loop/host-lifecycle.test.js` runs S07's lifecycle suite on this host in-process.
