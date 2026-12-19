# S02: OMP transport and hook ownership

Investigation for `roundhouse#2j75`, input to the human review `roundhouse#dwar`. It recommends; it implements and
activates nothing. It follows [Evidence required before transport selection](README.md#evidence-required-before-transport-selection).

## Recommendation

**Use `--mode rpc-ui` for the headless host, and keep every guarantee the managed extension gives today in process.**
The transport carries the session's protocol (prompts, steering, cancellation, live requests, completion, events). The
extension keeps restoration, guards, the handoff and verify tools, the stop and idle rules, the answer rules and the
usage-limit hold. Roundhouse's CLI keeps findings, approval and publication. ACP is not a candidate: it loses four
guarantees that rpc-ui keeps (below).

The recommendation is conditional. No mode, the interactive one included, keeps a worker or its commands safe when the
process that owns them dies, so S08 stays blocked until the [missing guarantees](#missing-guarantees-block-s08) are
resolved.

## How it was measured

`bun test/integration/transport-probe.js [--keep] [--modes=…] [scenario…]` prints one JSON report. It runs the installed
omp (**19.8.2**, the build Tern ships) three times per scenario:

- **native:** omp's interactive TUI in a pseudo-terminal, with the argv the loop gives a Tern tab (the prompt is its last
  argument). The host sees only the screen; the probe reads the run's state file, inbox receipts and the model's
  requests, types into the terminal and presses Esc.
- **rpc-ui:** `omp --mode rpc-ui`, driven over its JSONL protocol.
- **ACP:** `omp … acp`, driven over JSON-RPC.

All three use the same arguments the loop passes (`--model`, the run's `--config` overlay, `-e omp/extensions/roundhouse.ts`),
the same `/roundhouse-next generator g1 roundhouse` prompt and the same issue.

- **Isolation:** a temp HOME and omp agent dir, a temp git repo with a roundhouse identity, and a fake `kata` with
  issue `g1`. The run sidecars are laid out as `src/loop/runs.ts` writes them. Every `PI_`, `OMP_`, `ROUNDHOUSE_`,
  `KATA_`, `TERN_` and `XDG_` variable is dropped. Nothing touches the live project, the user's omp or Tern. The agent
  dir turns omp's first-run setup wizard off, as it is on any machine where omp ran before, and sets session retries to
  2 with a 200 ms base delay.
- **Model:** a scripted OpenAI-compatible server inside the probe. Each scenario queues the tool calls the main agent
  makes, so every mode makes the same calls in the same order. The TUI's own side requests (session title, predicted
  next message) get a fixed reply and stay out of the script. It costs nothing and needs no account. It does not test
  model judgement, which no transport question depends on.
- **Usage report:** an `omp` shim ahead of the real one on the session's PATH answers only `omp usage --json`, which the
  extension asks after an error stop. A scenario uses it to report the provider's limit as exhausted.
- **Commands:** a command the probe watches as a process runs as `/bin/sleep`. omp's bash runs a bare `sleep` in
  process, so no child would exist to survive.

## Responsibility by mode

**native**: omp does it itself in that mode. **transport**: the host does it through the protocol. **in-process**: the
managed extension does it, unchanged. **CLI**: a `roundhouse` command the session runs does it. **missing**: nobody does
it in that mode. "Verified" means the probe measured it in that mode.

| Responsibility | Native interactive (Tern pane) | rpc-ui | ACP |
| --- | --- | --- | --- |
| Noninteractive model selection | native: `--model`. Verified | native: `--model`; transport: `set_model`. Verified | native: `--model`; transport: `session/set_config_option`. Verified |
| Session identity known before launch | native: `--session-id`; in-process: `.omp.json`. Verified | native: `--session-id`; in-process: `.omp.json`. Verified | **missing**: `session/new` creates the id, so the host learns it only after launch |
| Managed env restoration before guards | in-process: verified | in-process: verified | in-process: verified |
| `handoff` and `verify` tools | in-process: verified | in-process: verified | in-process: verified |
| Bash guard before execution | in-process: verified | in-process: verified. The transport only observes | in-process: verified. The transport only observes |
| Handoff required before stopping | in-process: verified, 3 refusals | in-process: verified, 3 refusals | in-process: verified, 3 refusals |
| Managed handoff restrictions (no shell handoff, no generator merge) | in-process guard, then CLI (`roundhouse merge`'s managed rule): verified | same: verified | same: verified |
| Evaluator-owned findings | CLI (`roundhouse issue finding`): verified | CLI: verified | CLI: verified |
| Stale approval refused at publication | CLI (`roundhouse merge`): verified | CLI: verified | CLI: verified |
| Compaction context | in-process (not exercised) | in-process (not exercised) | in-process (not exercised) |
| Activity, tool, cost (`.state.json`) | in-process: verified | in-process: verified. Transport: full event stream | in-process: verified. Transport: `tool_call`, `usage_update` |
| Subagent cost without replacing main state | in-process: verified | in-process: verified | in-process: verified |
| Loop message into a working session (steer) | in-process (inbox): verified. Native: typing | in-process: verified. Transport: `steer` | in-process: verified. Transport: `_session/steering` |
| Loop message into an idle session (new turn) | in-process (inbox): verified | in-process: verified. Transport: `prompt`, or `steer` (starts a turn) | in-process: verified, but the host sees no event of the turn. Transport: `session/prompt` only (`_session/steering` answers `promptRequired`) |
| Question surface (`ask`) | native: the TUI form | transport: `form` request carrying the HTML | transport: `elicitation/create`, only when the client advertises `elicitation.form`. Otherwise `ask` is not offered |
| Answer from the loop to a live question | in-process: inbox, steer, receipt. Verified | in-process: verified. Transport: the host gets a `cancel` for the superseded request | in-process: verified. **Missing:** the host's elicitation stays open |
| Permission request | native: TUI dialog | transport: approval `select` with `toolCallId` | transport: `session/request_permission` with `toolCallId` |
| A live answer never answers a permission | in-process: verified | in-process: verified | in-process: verified. Transport: a host steer supersedes (denies) the pending permission |
| Session retry visible | in-process (state file `retry`): verified | in-process: verified. Transport: `auto_retry_start`/`end` | in-process: verified. Transport: `_omp/retry/start`/`end` |
| Usage-limit hold until the loop's message | in-process: verified; exits by itself after the next turn | in-process: verified. **Missing:** ending waits for the next stdin frame | in-process: verified. **Missing:** never ends (`ctx.shutdown()` does nothing) |
| Idle completion (no pending message, retry or limit) | in-process decides; native: the process exits | in-process decides. **Missing:** `ctx.shutdown()` waits for the next stdin frame. Transport: `prompt_result`, `session_settled` | in-process decides. **Missing:** `ctx.shutdown()` does nothing. Transport: the `session/prompt` result, for host prompts only |
| Cancellation | native: Esc. Verified: the command is killed | transport: `abort`. Verified: the command is killed | transport: `session/cancel`. Verified: the command is killed |
| Worker survives loss of its client | native: Tern's daemon owns the pty (not measurable here). Closing the pty ends omp (exit 129) and kills the command | **missing**: stdin EOF exits omp within about 1.3 s and kills the command | **missing**: stdin EOF leaves omp running (an orphan), but the command is killed |
| Commands cleaned up when omp dies | **missing**: after SIGKILL the command keeps running | **missing**: same | **missing**: same |
| Continue an interrupted turn | **missing**: `--restore` reopens the session, but no request followed within 8 s | **missing**: `--restore` refused. `--resume` reopens the transcript only | **missing**: `--restore` refused. `session/load` reopens and replays history |

## Experiments

From the probe's JSON report, attached to `roundhouse#2j75`. "Pass" means the guarantee held. "n/a": the mode has no
such surface.

| Experiment | native | rpc-ui | ACP |
| --- | --- | --- | --- |
| Model chosen by `--model` (the server saw `scripted`) | pass | pass | pass |
| Same template expanded (`You are the **generator**` reached the model) | pass | pass | pass |
| `verify` listed; `handoff` offered as a deferred tool in the system prompt and callable | pass | pass | pass |
| `verify` ran `roundhouse verify --pre` (`the precheck passed`) | pass | pass | pass |
| Restoration: managed vars only in the run's `.env`; the guard still refused the check | pass | pass | pass |
| Configured check typed in bash: refused before running (`CHECK_RAN` absent) | pass | pass | pass |
| `roundhouse handoff` typed in bash: refused | pass | pass | pass |
| `handoff` tool with a bad commit: refused, `work.handoff` unwritten | pass | pass | pass |
| Stop without a handoff: blocked 3 times, then allowed | pass | pass | pass |
| Idle shutdown after the turn | pass (exit 0 about 9 s after the turn settled) | pass only after another stdin frame (exit 0 about 14 s after the prompt) | fail: still running |
| Session id equals the launch's `--session-id` | pass | pass | fail: chosen by the agent |
| Generator: `roundhouse issue g1 finding` refused, nothing written | pass | pass | pass |
| Generator: typed `roundhouse merge` refused by the guard; inside `sh -c`, refused by merge's managed rule | pass | pass | pass |
| Evaluator: finding recorded (round 1); a retry with the same `--op` adds no second round | pass | pass | pass |
| Evaluator: `handoff` pass writes `work.verification`, status `approved` | pass | pass | pass |
| Evaluator: requirement edited after approval, `roundhouse merge --verified` refused as stale, main unmoved | pass | pass | pass |
| Two-field form answered by the host through the transport | n/a | pass (`form`) | pass (`elicitation/create`) |
| Inbox answer to the live ask: receipt `ok`; the ask ends ("Ask interrupted by message") | pass | pass | pass |
| Duplicate inbox answer refused ("that question was already answered") | pass | pass | pass |
| Host's late answer to the superseded request ignored | n/a | pass | pass |
| Host told to close the superseded request | n/a | pass (`cancel`) | fail: nothing sent |
| Ask and permission pending at once: inbox answer with the live ask id refused, command not run | pass | pass | pass |
| Host steer while that permission is pending: command not run | n/a | pass (permission still pending) | pass (permission superseded, turn ended) |
| Permission request, host denies: the command does not run | n/a | pass | pass |
| Cancel during a command: turn ends, command killed | pass (Esc) | pass (`aborted`) | pass (`cancelled`) |
| Steer during a command reaches the next request | pass (typed) | pass | pass |
| Steer while idle starts a turn | n/a (typing is a prompt) | pass | fail: `promptRequired` |
| Inbox message while idle starts a turn | pass | pass (`agent_start`/`agent_end`/`session_settled`) | runs, host sees nothing |
| Session retry after six 503s: state file `retrying`, then the reply | pass (no event stream) | pass (`auto_retry_start`/`end`) | pass (`_omp/retry/start`/`end`) |
| Usage limit: prompt ends in error, state `usage_limit` with `resetsAt`, still open 15 s later | pass | pass (`prompt_result` `error`) | pass (JSON-RPC error -32603) |
| Limit lifted, inbox message: next turn runs, `usageLimit` cleared, session ends | pass (exits by itself) | pass only after another stdin frame | fail: still running |
| Subagent: main state kept, its cost added | pass | pass | pass |
| Client lost mid-command (native: pty closed; headless: stdin EOF): worker survives | fail: exit 129 | fail: exit 0 | fail: command killed; omp orphaned |
| SIGKILL of omp mid-command: no command left running | fail: left running | fail: left running | fail: left running |
| Relaunch on the same session: no model request, no inbox replay, cost not double-counted | pass (`--restore`) | pass (`--resume`) | pass (`session/load`; history replayed as updates) |
| Interrupted turn continued after relaunch | fail: no request within 8 s | fail: `--restore` refused | fail: `--restore` refused |

## Findings, approval and handoff restrictions

None of these depend on the transport. Each mode ran a generator session and then an evaluator session on a branch with
one commit.

- **Evaluator-owned findings.** The generator's `roundhouse issue g1 finding` was refused ("only g1's evaluator session
  for attempt … can record a finding") with nothing written. The evaluator's was recorded as round 1. The fake `kata`
  prints nothing for `meta set`, so the first write reported itself interrupted after it had landed. The retry the
  prompt prescribes (same `--op`) answered "Already recorded" and added no second round.
- **Handoff restrictions.** The guard refused the generator's typed `roundhouse merge`. The same merge inside
  `sh -c '…'`, which the guard does not parse, reached `roundhouse merge` and was refused by its managed-session rule
  (`KATA_AUTHOR` is not evaluator). The shell `roundhouse handoff` and a bad `handoff` tool call were refused as in
  the other scenarios.
- **Stale approval.** The evaluator's `handoff` pass wrote `work.verification` and moved the issue to `approved`. The
  issue body was then edited before the evaluator's `roundhouse merge rh/g1 --verified <sha>`, which refused: "g1's
  verification doesn't hold … it reviewed an earlier version of the issue's requirements; nothing published". Main did
  not move.

A headless host changes none of this, provided it keeps running `roundhouse` inside the session with the managed
environment. The extension's guard is a convenience in front of these rules; `roundhouse merge` and `roundhouse issue`
enforce them.

## A live answer is never a permission

The model called `ask` and an approval-gated `bash` (`touch PERM_RAN`) in one message. In every mode both stayed
pending: the state file said `waiting_approval` and named the open ask, and the headless hosts held a form or
elicitation and an approval request. The loop then wrote an inbox answer carrying the live ask's id. The extension
refused it ("the agent is waiting for an approval, not a question"), and the command did not run.

A transport steer is outside the extension's rules, so the probe also sent the host's own steer. In rpc-ui the
permission stayed pending and the command did not run. In ACP the steer superseded the permission ("Permission request
superseded by user steering"), which denied it and ended the turn. Neither approved anything, but in ACP a steer
silently answers a pending permission. If S08 lets the transport steer, the host must refuse to steer while an approval
is pending, which is what the inbox rule does today. In native the probe sent no steer: keystrokes would go to the
person's dialog.

## Retries and usage limits

- **Retry:** six scripted 503s outlasted the provider's own retries, so omp's session retry started. The state file
  went `working` → `retrying` (attempt 1 of 2, `503 scripted 503`) → back, and the reply arrived. rpc-ui emitted
  `auto_retry_start`/`auto_retry_end`; ACP emitted `_omp/retry/start`/`_omp/retry/end`; native showed it only through
  the state file. While omp retried, the idle rule did not end the session.
- **Usage limit:** every request then answered 429 "usage limit reached", and `omp usage` reported the provider
  exhausted for an hour. After omp's own retries the turn ended in an error: the rpc-ui `prompt_result` said `error` and
  ACP answered the prompt with JSON-RPC error -32603. The extension wrote `usage_limit` with `resetsAt`, and every mode
  was still running 15 s later, past the 10 s idle rule.
- **After the reset:** with the limit reported lifted, the loop's inbox message started the next turn in every mode and
  cleared `usageLimit`. Native then exited by itself. rpc-ui exited only after the next stdin frame. ACP never exited.

## Observing is not blocking

The probe runs the same forbidden command (`touch CHECK_RAN`, the configured check) without the extension, and the host
cancels on the transport's tool-start event:

- **Cancelling on the event:** the command did not run in 5 of 5 trials per mode. That is a race the host happened to win.
- **Cancelling one second later**, at the loop's fastest state-file poll: the command ran in each mode, and the turn
  even ended normally (`completed` / `end_turn`).
- **With the extension:** the guard refused the command before it ran, and the host still received a tool-start event
  for it.

A start event therefore proves neither that a command ran nor that it was stopped. Only the in-process `tool_call` hook
decides before execution. The permission requests in both headless modes are also pre-execution gates, but they belong
to the human. Using them for Roundhouse policy would turn one interaction channel into another, which
[the design forbids](README.md#harness-and-normalized-events). The guard stays in process.

## Missing guarantees (block S08)

[S07a](worker-safety.md) resolves all five with a per-attempt stdio owner and states the contract S08 and S10 keep.

1. **Durable stdio owner.** In rpc-ui, losing the stdio owner ends the worker. The S11 headless host must own the
   pipe outside clients and the project loop, or omp must offer a transport a new owner can reattach to. A saved PID
   cannot reconstruct a pipe.
2. **Completion signal.** rpc-ui latches the extension's `ctx.shutdown()` until the next stdin frame, after an idle
   turn and after a lifted usage limit alike. Either OMP acts on it at once, or the host defines completion: on
   `session_settled`, re-check the handoff rule and close stdin. In both cases the extension's idle rule (retry, pending
   messages, usage limit) has to decide before the host ends the process. Which side owns that decision is open.
3. **Continuing an interrupted turn.** Headless omp refuses `--restore`, and interactive `--restore` reopened the
   session without sending a request. After a crash the transcript reopens (with no replay and no double count), but
   nothing continues the turn. The host would have to send a new prompt, a steer-shaped decision the design reserves
   for recovery after uncertainty. Ask OMP for a headless `--restore` that continues, or define the host's nudge.
4. **Inbox delivery is at most once across a crash.** The dead process had read `BEFORE-LOSS` (its offset moved past
   it) but never gave it to the model, and the relaunch does not deliver it again. That is today's behaviour in the Tern
   pane too. It is named here because S08 must choose transport steering or the file channel, and only one of them
   may own delivery.
5. **Orphaned commands.** When omp is killed, the command it was running keeps running, in every mode. Today's Tern
   pane has the same gap. A headless host that relaunches the worker could run the command a second time beside the
   orphan, so it must own the worker's process group (and kill it) before any relaunch.

## What stays out of the transport

The managed extension remains the place for env restoration, the bash guard, the handoff and verify tools, the
handoff-before-stop rule, compaction context, the idle decision, the usage-limit hold and the live-answer rules.
Roundhouse's CLI remains the place for findings, approval and publication. These must act inside omp before an effect,
with omp's own state, or at the owner of the record, and no protocol event arrives early enough to replace them. The
state file and the inbox could move to the transport in rpc-ui, which carries their events, steering, receipts by
request id and superseded-request cancels. That move is S08's decision, made one channel at a time, and a transport
steer must then keep the inbox's refusal while an approval is pending. Todo hooks are optional and not a transport
requirement.

## What S08 selected

`roundhouse#3814` builds on this report. One source per responsibility and mode (`SOURCES` in `src/integrations/omp-events.ts`):

| Responsibility | Native (Tern pane) | rpc-ui |
| --- | --- | --- |
| Start and exit | the host | the host (the stdio owner) |
| Activity, tools, questions, permissions, retries | the state file | the frames: they name a permission's request; the state file only says one is pending |
| Usage and the usage-limit hold | the state file | the state file: the frames carry the main agent's messages alone and miss every subagent's spend; only the extension decides a hold |
| Messages and answers to the agent | the inbox | the inbox |
| A person's answer to a permission | the pane | the transport (`rpcFrameRefusal` in `src/integrations/omp-rpc.ts`) |

Both map into the normalized events of `src/loop/session-events.ts`; `test/src/integrations/omp-events.test.js` replays
recordings of both modes (`transport-probe.js --record`). The state file's cost is the attempt's running total across
relaunches, and a frame is never usage, so a relaunch that restores history counts nothing again, nor does rpc-ui's
`get_messages`, which returns that history with its usage. A state file whose cost is missing or lower than one seen
before (rewritten, or read mid-write) makes the attempt's spend unknown; the highest total seen stays the baseline, so a
total that comes back counts only what goes past it, and the folded cost never exceeds the highest total omp reported.

Recording a loop message written while a question was open showed omp taking it into the open `ask`: the message
vanished, and the inbox answer that followed got an `ok` receipt yet never reached the question, which stayed open. The
extension now holds a loop message while a question is open or an approval is pending (`src/loop/interaction.ts`), in
both modes.

## Not covered

- A real model or provider and a real `kata`. Both are stand-ins, as described above.
- Compaction (`session.compacting`) in any mode.
- A native permission answered from the TUI, and the native Esc while both dialogs were up (the turn had not ended
  15 s later).
- Killing the daemon and the loop. Neither exists headless yet. The probe kills the transport owner, which is what
  either would lose.
