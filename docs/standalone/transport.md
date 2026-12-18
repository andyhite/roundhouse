# S02: OMP transport and hook ownership

Investigation for `roundhouse#2j75`, input to the human review `roundhouse#dwar`. It recommends; it implements and
activates nothing. It follows [Evidence required before transport selection](README.md#evidence-required-before-transport-selection).

## Recommendation

**Use `--mode rpc-ui` for the headless host, and keep every guarantee the managed extension gives today in process.**
The transport carries the session's protocol (prompts, steering, cancellation, live requests, completion, events). The
extension keeps restoration, guards, the handoff and verify tools and the stop and idle rules. ACP is not a candidate:
it loses three guarantees that rpc-ui keeps (below).

The recommendation is conditional. Neither mode keeps a worker alive when the process that owns its stdio goes away, so
S08 stays blocked until the [missing guarantees](#missing-guarantees-block-s08) are resolved.

## How it was measured

`bun test/integration/transport-probe.js [--keep] [scenario…]` prints one JSON report. It runs the installed omp
(**19.8.2**, the build Tern ships) twice per scenario, as `omp --mode rpc-ui` and as `omp … acp`. Both runs use the
same arguments the loop passes (`--model`, the run's `--config` overlay, `-e omp/extensions/roundhouse.ts`), the same
`/roundhouse-next generator g1 roundhouse` prompt and the same issue.

- **Isolation:** a temp HOME and omp agent dir, a temp git repo with a roundhouse identity, and a fake `kata` with
  issue `g1`. The run sidecars are laid out as `src/loop/runs.ts` writes them. Every `PI_`, `OMP_`, `ROUNDHOUSE_`,
  `KATA_`, `TERN_` and `XDG_` variable is dropped. Nothing touches the live project, the user's omp or Tern.
- **Model:** a scripted OpenAI-compatible server inside the probe. Each scenario queues the tool calls the main agent
  makes, so both modes make the same calls in the same order. It costs nothing and needs no account. It does not test
  model judgement, which no transport question depends on.
- **Native interactive baseline:** the landed extension as the Tern pane runs it today. Its behaviour is covered by
  `test/omp/extensions/*` and `test/integration/cli.test.js`. Native omp TUI behaviour (dialogs, `--restore`) comes
  from omp's own documentation of 19.8.2.

## Responsibility by mode

**native**: omp does it itself in that mode. **transport**: the host does it through the protocol. **in-process**: the
managed extension does it, unchanged. **missing**: nobody does it in that mode.

| Responsibility | Native interactive (Tern pane) | rpc-ui | ACP |
| --- | --- | --- | --- |
| Noninteractive model selection | native: `--model` | native: `--model`; transport: `set_model` | native: `--model`; transport: `session/set_config_option` |
| Session identity known before launch | native: `--session-id`; in-process: `.omp.json` | native: `--session-id`; in-process: `.omp.json` | **missing**: `session/new` creates the id, so the host learns it only after launch |
| Managed env restoration before guards | in-process (`restoredEnv`) | in-process: verified | in-process: verified |
| `handoff` and `verify` tools | in-process | in-process: verified | in-process: verified |
| Bash guard before execution | in-process (`tool_call`) | in-process: verified. The transport only observes | in-process: verified. The transport only observes |
| Handoff required before stopping | in-process (`session_stop`) | in-process: verified, 3 refusals | in-process: verified, 3 refusals |
| Compaction context | in-process (`session.compacting`) | in-process (not exercised) | in-process (not exercised) |
| Activity, tool, cost (`.state.json`) | in-process | in-process: verified. Transport: full event stream | in-process: verified. Transport: `tool_call`, `usage_update` |
| Subagent cost without replacing main state | in-process | in-process: verified | in-process: verified |
| Loop message into a working session (steer) | in-process (inbox) | in-process: verified. Transport: `steer` | in-process: verified. Transport: `_session/steering` |
| Loop message into an idle session (new turn) | in-process (inbox) | in-process: verified. Transport: `prompt`, or `steer` (starts a turn) | in-process: verified, but the host sees no event of the turn. Transport: `session/prompt` only (`_session/steering` answers `promptRequired`) |
| Question surface (`ask`) | native: TUI or Tern form | transport: `form` request carrying the HTML | transport: `elicitation/create`, only when the client advertises `elicitation.form`. Otherwise `ask` is not offered |
| Answer from the loop to a live question | in-process: inbox, steer, receipt | in-process: verified. Transport: the host gets a `cancel` for the superseded request | in-process: verified. **Missing:** the host's elicitation stays open |
| Permission request | native: TUI dialog | transport: approval `select` with `toolCallId` | transport: `session/request_permission` with `toolCallId` |
| Pending approvals block live answers | in-process | in-process | in-process |
| Idle completion: retry, pending messages, usage limit | in-process decides. native: the process exits | in-process decides. **Missing:** `ctx.shutdown()` waits for the next stdin frame. Transport: `prompt_result`, `session_settled` | in-process decides. **Missing:** `ctx.shutdown()` does nothing. Transport: the `session/prompt` result, for host prompts only |
| Cancellation | native: Esc, or closing the tab | transport: `abort`. Verified: the command is killed | transport: `session/cancel`. Verified: the command is killed |
| Worker survives loss of its client | native: Tern's daemon owns the pty | **missing**: stdin EOF exits omp within about 1.3 s and kills the command | **missing**: stdin EOF leaves omp running (an orphan), but the command is killed |
| Continue an interrupted turn | native: `--restore` (Tern restart) | **missing**: `--restore` refused. `--resume` reopens the transcript only | **missing**: `--restore` refused. `session/load` reopens and replays history |

## Experiments

From the probe's JSON report, attached to `roundhouse#2j75`. "Pass" means the guarantee held.

| Experiment | rpc-ui | ACP |
| --- | --- | --- |
| Model chosen by `--model` (the server saw `scripted`) | pass | pass |
| Same template expanded (`You are the **generator**` reached the model) | pass | pass |
| `verify` listed; `handoff` offered as a deferred tool in the system prompt and callable | pass | pass |
| `verify` ran `roundhouse verify --pre` (`the precheck passed`) | pass | pass |
| Restoration: managed vars only in the run's `.env`; the guard still refused the check | pass | pass |
| Configured check typed in bash: refused before running (`CHECK_RAN` absent) | pass | pass |
| `roundhouse handoff` typed in bash: refused | pass | pass |
| `handoff` tool with a bad commit: refused, `work.handoff` unwritten | pass | pass |
| Stop without a handoff: blocked 3 times, then allowed | pass | pass |
| Idle shutdown after the turn | pass only after another stdin frame (exit 0 about 14 s after the prompt) | fail: still running |
| Session id equals the launch's `--session-id` | pass | fail: chosen by the agent |
| Two-field form answered by the host through the transport | pass (`form`) | pass (`elicitation/create`) |
| Inbox answer to the live ask: receipt `ok`; the ask ends ("Ask interrupted by message") | pass | pass |
| Duplicate inbox answer refused ("that question was already answered") | pass | pass |
| Host's late answer to the superseded request ignored | pass | pass |
| Host told to close the superseded request | pass (`cancel`) | fail: nothing sent |
| Permission request, host denies: the command does not run | pass | pass |
| Cancel during a command: turn ends `aborted`/`cancelled`, command killed | pass | pass |
| Steer during a command reaches the next request | pass | pass |
| Steer while idle starts a turn | pass | fail: `promptRequired` |
| Inbox message while idle starts a turn | pass (`agent_start`/`agent_end`/`session_settled`) | runs, host sees nothing |
| Subagent: main state kept, its cost added | pass | pass |
| Stdin EOF mid-command: worker survives | fail: exit 0 | fail: command killed; omp orphaned |
| SIGKILL of omp mid-command: command left running | none left (exit 137) | none left (exit 137) |
| Relaunch on the same session: no model request, no inbox replay, cost not double-counted | pass (`--resume`) | pass (`session/load`; history replayed as updates) |
| Interrupted turn continued after relaunch | fail: `--restore` refused | fail: `--restore` refused |

A provider `503` was retried below the session level in both modes: two requests, no `auto_retry_*` event, nothing in
the state file. The session-level retry and usage-limit paths stay as `test/omp/extensions/roundhouse-idle.test.js`
tests them. The transport does not change them.

## Observing is not blocking

The probe runs the same forbidden command (`touch CHECK_RAN`, the configured check) without the extension, and the host
cancels on the transport's tool-start event:

- **Cancelling on the event:** the command did not run in 5 of 5 trials per mode. That is a race the host happened to win.
- **Cancelling one second later**, at the loop's fastest state-file poll: the command ran in each mode, and the turn
  even ended normally (`completed` / `end_turn`).
- **With the extension:** the guard refused the command before it ran, and the host still received a tool-start event
  for it.

A start event therefore proves neither that a command ran nor that it was stopped. Only the in-process `tool_call` hook
decides before execution. The permission requests in both modes are also pre-execution gates, but they belong to the
human. Using them for Roundhouse policy would turn one interaction channel into another, which
[the design forbids](README.md#harness-and-normalized-events). The guard stays in process.

## Missing guarantees (block S08)

1. **Durable stdio owner.** In rpc-ui, losing the stdio owner ends the worker. The S11 headless host must own the
   pipe outside clients and the project loop, or omp must offer a transport a new owner can reattach to. A saved PID
   cannot reconstruct a pipe.
2. **Completion signal.** rpc-ui latches the extension's `ctx.shutdown()` until the next stdin frame. Either OMP acts
   on it at once, or the host defines completion: on `session_settled`, re-check the handoff rule and close stdin. In
   both cases the extension's idle rule (retry, pending messages, usage limit) has to decide before the host ends the
   process. Which side owns that decision is open.
3. **Continuing an interrupted turn.** Headless omp refuses `--restore`. After a crash the transcript reopens (with no
   replay and no double count), but nothing continues the turn. The host would have to send a new prompt, a
   steer-shaped decision the design reserves for recovery after uncertainty. Ask OMP for a headless `--restore`, or
   define the host's nudge.
4. **Inbox delivery is at most once across a crash.** The dead process had read `BEFORE-LOSS` (its offset moved past
   it) but never gave it to the model, and the relaunch does not deliver it again. That is today's behaviour in the Tern
   pane too. It is named here because S08 must choose transport steering or the file channel, and only one of them
   may own delivery.

## What stays out of the transport

The managed extension remains the place for env restoration, the bash guard, the handoff and verify tools, the
handoff-before-stop rule, compaction context and the idle decision. These must act inside omp before an effect, or with
omp's own state, and no protocol event arrives early enough to replace them. The state file and the inbox could move
to the transport in rpc-ui, which carries their events, steering, receipts by request id and superseded-request
cancels. That move is S08's decision, made one channel at a time. Todo hooks are optional and not a transport
requirement.

## Not covered

- A real model or provider and a real `kata`. Both are stand-ins, as described above.
- Compaction (`session.compacting`) in either mode.
- The session-level retry and usage-limit events, which the scripted 503 did not trigger.
- An evaluator run. The guard and tools are role-dependent only in what they refuse (`src/integrations/session-guard.ts`).
- Killing the daemon and the loop. Neither exists headless yet. The probe kills the transport owner, which is what
  either would lose.
