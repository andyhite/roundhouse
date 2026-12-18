# Roundhouse without a required terminal host

Target design, not shipped · Kata epic `roundhouse#k1av` · [Implementation backlog](backlog.md) · [Interface parity](parity.md)

A user can install Roundhouse on a machine without Tern, manage Kata issues with Kata, and operate the entire workflow from the CLI. Another user can spend the day in Tern, inspect a worker in its native OMP tab and steer it. The same user can do both at once against the same running project.

## Scope and prerequisites

This release supports one harness (OMP), two execution hosts (headless and Tern), and three clients (CLI, OpenTUI and Tern). Tern remains the flagship integration. No Herdr implementation, additional harness, generic plugin SDK, remote network service, terminal emulator, or replacement for Kata. SSH means running a local client on the same machine as the daemon.

These prerequisites are on `main`. Build on their interfaces:

- **roundhouse#d549:** use its platform resolver, committed `.roundhouse/config.json`, ignored main-checkout identity and private state under `$XDG_STATE_HOME/roundhouse/projects/<uuid>/` or the platform equivalent. Preserve its checkout validation, migration, locks and recovery. No second identity scheme or state migration.
- **OMP restructuring:** consume the unified `roundhouse.ts` entry, native tool wrappers and shared `roundhouse handoff` and verification logic. Do not repeat the extraction. The independent, optional global Kata extension ignores non-Kata and managed sessions. Roundhouse neither installs nor updates it, and never restores per-worktree links.

The separate [agent-managed plans initiative](#agent-managed-implementation-plans) consumes these boundaries. Its features are not standalone release requirements.

## Cutover baseline

S01 (`roundhouse#g665`) reconciled `main` through `13aaae56`. XDG landed in `80f5e498` through `a4d0d52d` (`roundhouse#d549`); the checkout config moved in `66541b04`. The OMP change on main is `1f8f7f22`. The Dashboard accent fixes (`9dda2865`, `3af9d523`), installed redesign verification (`roundhouse#33ns`) and final acceptance (`roundhouse#k7jz`) are complete. Retain the isolated reload, timed-out decision and combined smoke coverage. Do not start a second supervisor.

**Shipped since the design:** preserve [Criterion verification](../loop.md#acceptance-and-verification) (`3aca53c5`) and the Markdown inspector (`59148e17` through `13aaae56`). Criteria are still `acceptance` children; with none active the Issue body is the contract. Markdown checkboxes are not individual verification records. Preserve evaluator-only findings, evidence receipts, stale results and `work.verification` revalidation at publication. Existing handoff rules still apply without verification records.

**Not part of this baseline:** the native todo backend (`roundhouse#et2c`), persistent Task workflows and delegate attribution. Do not depend on unpublished branches, create Tasks or enable a todo writer.

### Approved decisions

Andy approved these limits at `roundhouse#dwar`. They supersede conflicting recommendations in the reports. Approval selects a direction, not a claim that the implementation or every platform is proven.

- **S02 → S07a, S08, S10:** [RPC-UI](transport.md), not ACP. OMP 19.8.2 preserved preassigned session identity and notified the host when an ask was superseded. Keep restoration, guards, compaction, native tools, idle and usage-limit decisions in-process. Keep inbox steering and answer receipts authoritative; never steer during a pending permission. Use RPC-UI for observation, typed dialogs, permission responses and cancellation without duplicating delivery. An offset is not a delivery receipt. [S07a](backlog.md#s07a--prove-rpc-ui-worker-safety) must pass before S08; its [worker-safety contract](worker-safety.md) is what S08 and S10 keep.
- **S03 → S09, S18, S27:** [visible native Tern tabs](parking.md). Manual parking remains available through Tern. Do not automate it with a window sweep or substitute headless execution. Reconsider only after upstream fixes and a clean rerun of the isolated parking probe. Preserve the `cqgz` prompt-replay fix and prove it with a real isolated restart.
- **S04 → S19–S23:** [OpenTUI core](opentui.md) pinned to `0.9.19`, lazy, no React or Solid. Use 80×24 as the minimum and S04's width classes. The nine PTY text captures reviewed on `wh5p` support the table/rails, stacked board, graph outline and scrollable Criterion evidence. They also show mid-word ellipses, a paste joining lines and multiple row markers. End-truncate by grapheme display width, preserve newlines in free text, separate lines with spaces in single-line fields, and distinguish active focus from retained selection without relying on color. Guard renderer creation and restore terminal modes on failure. Verify real terminals before release; xterm.js is not GUI coverage.
- **S05 → S24–S28:** [versioned Bun releases](distribution.md), not a compiled CLI. Validate a signed release index against a trusted key before using its digests. Ship and test the pinned runtime. Resolve one immutable release per launch, including managed prompts, extension and CLI. A shared `current` prompt link cannot pin two concurrent versions. Prove rollback, collection of unused versions and platform-specific launchers in isolation; build-only targets remain unverified.

### Current commands and consumers

`bin/roundhouse` dispatches through `apps/cli/main.ts` after S06. The [CLI reference](../cli.md) covers the public commands. These are the boundaries that move; the rest of this specification describes the target.

| Surface today | Current consumer and contract | Cutover |
| --- | --- | --- |
| `project candidates`, `add`, `relocate`, `setup` | `tern/host/projects.luau` calls `src/projects/project.ts` for picker, binding, relocation checks and in-process init. These helpers do not own membership. | S15 moves all internal callers and fixtures to plural `projects` operations before S19 assigns `project [name]` to the TUI. Do not interpret an old setup invocation as a project selection. |
| `supervise --projects JSON` | `tern/host/supervisor.luau` polls `src/projects/supervise.ts`, applies its bookkeeping, launches children, tracks exits and adopts live owners. | S13 reuses the policy. S18 retires plugin polling and private supervision arguments when the daemon takes over. Quiesce the old writer first. |
| `run --session <name>` | The supervisor launches the returned argv; `tern/host/project.luau` requests `--issue` or `--epic`. Operators and scripts also use `--runs`, model overrides, signals and control flags. The loop runs without a pane, but its agents need Tern. | S15 keeps explicit `--session` as a Tern request, adds a standalone host choice and follows daemon-owned work. Test foreground exit and interrupt semantics. Client disconnect alone no longer controls loop lifetime. |
| `tower --watch`, `--outage`, `--forget` | `tern/host/watcher.luau` sends project and window inputs, consumes the stream and requests stale views; `projects.luau` forgets a snapshot on removal. | S14 reuses TypeScript projections and watch behavior. S18 switches the private plugin stream to the versioned bridge; use `projects status --json --watch` for scripts. Never import a stale snapshot as intent. |
| `next`, `verify`, `handoff`, `merge` | `omp/prompts/roundhouse-next.md` distinguishes manual `next --claim` from an assigned session. Managed generators use native `verify` → `src/publish/session-verify.ts` → `verify --pre`. Managed handoffs use the native tool, not shell `handoff`. A passing evaluator invokes `merge <branch> --verified <sha>`. | Preserve role, claim, verification, guarded-file and publication checks. Keep `handoff <run-id> --json` on stdin for eligible non-managed callers. No automatic claim or privileged fallback through the daemon. |
| `plan`, `unblock`, `answer`, `reply`, `approve` | `plan` and `unblock` open interactive OMP tabs. Live answers name an ask; durable replies name a hold; proposal decisions can pin the patch digest. | S16–S17 add foreground conversations outside Tern. Keep these targets separate from tool permissions and preserve native Tern interaction. |

### State and migration inventory

- `src/runtime/project-state.ts` resolves the main checkout for linked worktrees. Use `state-dir` for read-only discovery, `init --reconnect <uuid>` for lost identity and `init --new` for a copy. Never derive identity from the display name or a worktree file. Keep `loop.lock` in resolved state and `roundhouse-merge.lock` in the Git common directory. A per-user daemon alone cannot prove cross-user exclusion; exercise both roots in S13.
- `tern/host/base.luau` and `supervisor.luau` use the ordered KV `projects` list. Export `path`, `name`, `slots` and explicit `run` intent. Reconcile `since`, `restart` and `pid` with live locks; never replay them as commands. Process handles, exits and retry bookkeeping in the VM are not a durable registry. If reading KV fails, abort import rather than replacing the list with an empty one.
- Keep `views`, `shown` and `indicator` as presentation preferences. `tower` and `summary` are projections; `agents`, `asked`, `interactive` and `discuss` carry native interaction data. None establishes checkout identity or loop ownership. Preserve the KV data until the UUID mappings and stopped states have been verified.
- R12 (`roundhouse#mq3e`, `2e682cf`) retained visible tabs after seven failed parking cases. `src/integrations/tern-view.ts` recognizes parked blocks and `tern/window/block.luau` can reveal one. S03 (`roundhouse#g0rq`) reran them on Tern 0.9.60 with the daemon-driven cases: parked launch, session naming, CLI reveal and window-close sync all still fail, and [parking.md](parking.md) has the results and the upstream blockers. Do not report parked launch as shipped.

### OMP integration to preserve

`omp/extensions/roundhouse.ts` restores the overlay's environment **before** registering guards, verification and session events. `omp/internal/guards.ts` intercepts bash before execution, supplies compaction context and checks main-agent completion. The native handoff tool and CLI share `src/issues/record-handoff.ts`; `src/issues/handoff-command.ts` validates the running record, token, role and worktree and rejects managed shells. Reuse `src/issues/session-context.ts`, `src/loop/inbox.ts` and `src/status/reported.ts`. Do not reintroduce the old two-entry installation or the Kata worktree exception.

S02 compares transports against `runs/<run>` sidecars: `.config.yml` and `.env` for restoration, `.omp.json` for session and transcript identity, `.state.json` for activity and usage, `.inbox.jsonl` with `.offset` and `.answers` for delivery and receipts. Keep subagent costs without replacing main-agent state. Pending messages, retries and usage limits affect idle completion. Replace each channel only after proving equivalent behavior; observing a command after execution cannot replace a guard.

### Release and recovery today

The root `package.json` supplies `--version` (since S06; `plugin.toml` keeps the Tern package version) and Tern installs the whole repository. `tern/host/base.luau` constructs PATH and invokes Bun on `tern.plugin.dir/bin/roundhouse`. `src/runtime/tool-root.ts` resolves prompts and the managed extension, and hashes `bin`, `src`, `omp` and `apps` for loop update notices. Keep runtime package moves covered while excluding plugin-only assets. S24–S25 replace plugin-relative launchers and shell links with one stable installation; export legacy KV **before** replacing the old plugin. Keep linked development installs untouched.

Today, follow [Update](../setup.md#update): replace the installed copy, restart outdated loops and reload the plugin or restart Tern if host and window disagree. There is no coordinated binary rollback. For a failed release, stop writers and restore the known-good compatible package. `upgrade` migrates **project state**, not binaries: retry an interrupted migration with the same command. Crossing back to a pre-XDG version requires the separate [state rollback procedure](../files.md#upgrading) with writers stopped. Never downgrade by switching the plugin alone across that boundary.

## One owner for each decision

| Owner | Writes or decides | Does not own |
| --- | --- | --- |
| Kata | Tickets, relationships and work metadata via its supported interfaces | Roundhouse runtime state |
| Per-user daemon | Registry, desired loop state, supervision, command routing, subscriptions | Agent business decisions or terminal layout |
| Project loop | Admission, claims, worktrees, scheduling, Runs, finalization and recovery under the checkout lock | Other projects or client lifetime |
| Core operations | Handoff, verify, publication, approvals and their existing validation and locks | OMP events or UI state |
| Execution host | Process lifetime, observation, native handle, termination, reattachment | Whether an issue is eligible or a run succeeded |
| Harness | Agent invocation, protocol, session identity mapping, interaction and native guards | Policy or host layout |
| Clients | Navigation, focus, local drafts, rendering and user intent | Restart timers, claims, authoritative state or policy |

Use one daemon per user and runtime namespace, with isolated project loop processes. A client may disappear at any time. A daemon restart must not require killing a healthy loop; a loop restart must not require killing a healthy worker. Retain the existing cross-user and cross-state-root checkout exclusion. The daemon is not a replacement for repository locks.

### State and supervision

Distinguish a **known** checkout (history exists), a **registered** checkout (in the user's project list), and a **supervised** checkout (the daemon is responsible for keeping its loop up). These sets differ. Store registry membership, order, display name, slot preference and optional host preference by validated checkout UUID in private user state. Keep checkout location authoritative in d549's resolver. Keep host choices out of committed config. A setup candidate without a validated identity can be shown for setup but cannot run.

Import the old Tern list through a one-time, restartable export/import. Preview matches and conflicts. Preserve names, order, slot settings and prior host intent; resolve aliases; report missing, moved, uninitialized or conflicting checkouts. Never adopt a checkout by name alone. Preserve the original until verified. Do not convert historical membership into an instruction to start work. Removing a stopped project unregisters it, not its history; refuse removal with live or unresolved work.

Persist desired state separately from observed state. Serialize changes per checkout; publish the accepted intent before starting a process. Reuse the current `supervise` policy for exit classification and backoff. On startup reconcile locks, pending operations, Runs and workers before scheduling. Adopt a verified existing loop, wait on an uncertain owner, and restart only on confirmed absence plus active intent. A manually stopped loop stays stopped. A paused loop stays paused. A Runs-only loop is not continuous scheduling.

| Action | Result |
| --- | --- |
| Close a CLI, TUI or Tern window | Disconnect only. No change to desired state or host. |
| Pause / resume | Change scheduling under the existing loop rules. Keep active work and explicit Run controls distinct. |
| Drain / stop now | Persist stopped intent first. Drain waits for active work; stop now leaves agents recoverable, not cancelled. |
| Restart loop | Reconcile its existing sessions before admitting new work. Do not reset the host or lose paused/Run state. |
| Restart daemon | Reconnect clients via fresh snapshots; adopt healthy loops and recover pending commands. No duplicate supervisor. |
| Stop daemon | Refuse while responsible for active loops, detached work or unresolved launches; name what to drain or resolve. Never equate daemon stop with cancelling agents. |
| Crash or stale data | Show last known state as stale. Disable unsafe actions until reconciliation proves current ownership. |

`roundhouse run` remains a foreground user experience: the CLI requests daemon-managed work and follows it. Preserve documented one-issue/epic completion, exit codes and explicit interrupt semantics. Terminal loss alone is not a stop command. Only a private worker entry runs a loop process. Preserve existing scripted behavior or document and test an explicit breaking change before cutover.

### Local API

Use versioned JSON-RPC over a user-private Unix socket or user-restricted Windows named pipe. Never expose a TCP listener. Use a bounded framing format, validate untrusted input and check peer access. Do not accept arbitrary shell commands, executable paths or raw environment overrides through the protocol. Keep secrets, transcript contents and request answers out of general logs. Same-user processes remain inside the [existing trust boundary](../trust.md); a private socket does not sandbox an agent.

- **Connect:** a client needing live service starts it on demand under a singleton lock. Negotiate protocol range, release, daemon instance and capabilities before mutation. `--help`, version, daemon status, offline diagnostics and existing read-only reports must not initialize, migrate or repair a checkout. A read-only offline snapshot is labeled as such, never an alternate writer.
- **Query:** send a scoped snapshot with daemon instance and revision, then ordered changes. A gap, reconnect, slow consumer or daemon replacement triggers a fresh snapshot, not unbounded buffering. Reuse tower's file watching and refresh external Kata and liveness changes even with no local file event. Keep transcripts on demand.
- **Mutate:** bind to a resolved target, operation ID and applicable expected revision, request ID or patch digest. Revalidate at the owner. For retries, persist enough to reconcile the outcome; identical retries return the known result, conflicting reuse fails. An unknown external effect is not permission to replay it. Return distinct stale, unavailable, unsupported, refused and indeterminate outcomes with a next action.
- **Bulk operations:** preview exact checkout IDs and revisions. Execute only that set, report each result, and skip changed or missing targets. Never substitute another project of the same name.
- **Worker path:** preserve existing local handoff, verify, merge and lock boundaries. A daemon request must not hold a lock while waiting on a worker that needs the same lock or a daemon callback. Managed sessions cannot acquire new human-only privileges through a client command.

The CLI and OpenTUI share a TypeScript client. Tern uses a long-lived, version-matched CLI bridge carrying structured requests, responses and subscriptions; it can retain native window metadata without owning the project list. No client starts a replacement loop on connection failure.

## Execution and interaction

Choose the host once at loop start: explicit selection, saved local preference, then initiating interface default (Tern plugin → Tern; standalone CLI/TUI → headless). Launching the CLI inside a Tern terminal alone does not select Tern. Show the effective host before start. A conflicting start reports the existing owner. A change of preference affects future starts only. Require a clean stop with no outstanding workers before switching. Never fail over silently.

Record a Roundhouse attempt ID before launch, distinct from a manual Run ID, host handle and harness conversation ID. Persist checkout, role, worktree, release, host and harness, launch token, selected transport and recovery evidence. Host handles are opaque outside the adapter. A pane number, PID, path or ticket ID alone cannot prove identity.

1. Reserve the attempt under the existing claim and checkout rules. Persist launch intent before any external spawn.
2. Launch with a correlatable token. Persist the returned handle and harness identity. On timeout after possible creation, query the original host before retrying.
3. Reconcile as live, exited with evidence, confirmed never started, or unknown. Unknown blocks replacement, release of the claim and destructive cleanup. Expose a recovery instruction through `status` and `doctor`.
4. Reattach to a live worker without resending its prompt. Restore a conversation only after ruling out the original process and verifying the harness supports safe continuation. A transcript is not proof that a turn can be replayed.
5. Finalize once using the existing handoff and publication rules. An exit code or a completed model turn alone does not demonstrate a valid handoff.

**Tern host:** use native visible OMP tabs. Preserve native questions, approvals, steering, transcripts and restoration. Track manually parked workers; advertise reveal only where an appropriate window can move the pane to its own tab. Do not disturb Dojo. Distinguish a missing window from a dead worker. Persist the intended Tern instance/session without assuming the daemon inherited a window's environment.

**Headless host:** the owner of OMP's stdio must outlive both a TUI and a project loop. Prove a durable per-session owner or a supported reconnectable harness transport. A saved PID cannot reconstruct a pipe. Retain bounded diagnostics and exit evidence. Verify cancellation and descendant cleanup without killing unrelated services. Distinguish loss of the transport from confirmed agent exit.

### Harness and normalized events

Roundhouse specifies the work and its guarantees. OMP prepares native invocation, maps events, exposes supported interactions and loads only the in-process hooks required for that mode. A host manages the resulting process. Keep transport choices inside the OMP package, not in workflow policy or a user-facing provider matrix.

Each normalized **session** event identifies checkout, attempt, source generation, sequence and time. Capture lifecycle, activity/tool progress, question opened/resolved, permission requested/resolved, usage, completion and failure. Preserve unknown usage as unknown. Do not count restored history as fresh usage. Derive capability flags per running session, not from the client viewing it. Distinguish view transcript, reveal pane, steer, cancel, answer, approve and resume. Return unsupported rather than simulating a native action.

One authoritative interaction channel per request. An answer targets a live question, a reply targets a durable Kata decision, a permission targets a specific tool request, and guarded-file approval targets a reviewed patch. Never translate one into another. Competing native and remote answers require a receipt from the actual runtime; a stale, duplicate, expired or superseded response must not become a steer or satisfy a later request. If a transport cannot guarantee that, disable that route pending a safe implementation. No implicit approvals on disconnect or timeout.

### Agent-managed implementation plans

**Future plan features only.** Preserve the shipped Criteria and evidence behavior above. Humans define what to deliver and how to verify it. Agents plan how to do the work. Roundhouse owns plan persistence, reconciliation, attribution, evidence and recovery through its existing workflow operations. Kata preserves the history. The plans initiative owns the implementation; it adds no execution host, harness framework, protocol, daemon or supervisor.

| Domain term | Meaning in shared views | Scheduling and completion |
| --- | --- | --- |
| Epic | Group of related deliverables; roll up Issues, not every Kata descendant | Selects a scope of Issues. Keep existing grouped integration and publication policy distinct from the grouping itself. |
| Issue | Deliverable with its own Criteria, attempts and role-specific plans | Unit of scheduling, evaluation and publication. A policy may combine delivery into an Epic publication. Adding a Task never changes the Issue's role or publication target. |
| Criterion | Individually verifiable requirement of one Issue | Never dispatched. Record coverage, evaluation result, evidence and verification history separately from author checkmarks and Task progress. |
| Task | Agent-managed step within one Issue's plan, persisted as a specifically identified Kata child | Never independently admitted, claimed by the loop, assigned a slot or worktree, evaluated as a deliverable or published. A subagent assignment is not an Issue claim. |

Use explicit domain kinds in shared reads, not raw child counts or the presence of a checkbox. Preserve tracker mirrors as non-dispatchable source records. Existing nested groups and actionable parent Issues need a compatibility rule before changing their behavior; represent any actual integration work as an Issue rather than silently dropping it. An Epic Run is not a plan, and the publication plan is not an agent todo list.

**Plan identity survives sessions.** Resolve a durable plan by Kata project and Issue identity, role (generator implementation or evaluator verification) and plan lineage, not by checkout path, attempt, pane or OMP session. Keep stable Task identities and version changes; record the originating checkout, attempt, review round and commit where relevant. The same Issue seen from two checkouts must not acquire two independent writers. Use the existing claim and attempt checks plus an expected plan revision. An obsolete writer cannot change the replacement's plan.

On interruption or replacement, reconcile the last durable revision and outstanding assignments before exposing the plan or accepting a native todo update. Distinguish no plan from a failed read or an empty newly attached client. Never clear durable work on reconnect. On rejection, retain prior findings and verification history, resume or revise the generator plan, and start the next verification round against the new candidate. Do not carry a passing result across changed requirements or commits. Preserve completed, superseded and unfinished work with reasons; losing an agent is not a completion event.

**Criteria migration is undecided.** If structured Markdown is adopted, parse only a defined Criteria section, not arbitrary checklists. Normalize legacy `acceptance` children and Markdown into one Issue-scoped view. Preserve stable identity across reorder and checkbox toggles; version substantive edits. Resolve duplicates and mixed representations explicitly rather than matching by list position or silently counting both. Keep historical handoff references resolvable. A generator's coverage claim, an evaluator's result on a specific revision and commit, and the checkbox state are separate facts. A Task may supply evidence for several Criteria without proving any of them.

**Optional harness capabilities.** Advertise native todo integration, native plan restoration and delegation attribution independently for each session and mode. OMP's proposed `registerTodoBackend` binding belongs in the consolidated managed extension; subagent hooks report observations. Use `Dangerboi/kata-plugin` as a reference only, not a dependency or second writer. Check for competing registrations before enabling a backend. A harness without those hooks can still read the saved plan through Roundhouse. Restoring a plan does not require conversation resume. Missing attribution stays unknown; never infer an assignment from concurrent activity.

**Events use the existing stream.** The following are candidate meanings, not new required protocol methods. Keep the existing session envelope for observations. A durable plan update may happen without a live session: identify the Issue, role, plan and revision, with the originating attempt only when known. Do not fabricate a session to render history.

| Event | Meaning |
| --- | --- |
| Plan changed | A committed revision added, reordered, revised or superseded steps. A native todo edit is a request, not confirmation of persistence. |
| Task progressed | A stable Task changed state or reported progress, with optional findings and evidence references. |
| Delegation assigned / ended | Associate a delegation ID, Task, parent attempt and known agent with assignment, outcome, findings and remaining work. Reassignment preserves prior attempts. Ending delegation does not automatically finish the Task. |
| Criterion evaluated | An evaluator recorded a result against a Criterion revision and candidate commit with evidence. Not an Issue verdict. |

Deduplicate by operation or source event identity. Do not apply a stale event to a newer generation. On gaps, re-read authoritative state rather than replaying delegation, counting usage again or manufacturing a result. Where the runtime cannot identify the Task, retain the observation at attempt level. See [CLI and view projections](parity.md#implementation-plan-visibility) and [sequencing gates](backlog.md#coordination-with-agent-managed-plans).


### Evidence required before transport selection

Compare [OMP RPC-UI and ACP](https://github.com/can1357/oh-my-pi) against the same installed OMP version and the post-restructure extension. Use [ACP session negotiation](https://agentclientprotocol.com/protocol/session-setup) and [tern-orchestration's runtime](https://github.com/spiwar/tern-orchestration/blob/main/src/acp-runtime.ts) as references, not runtime dependencies. Do not assume protocol support implies preservation of a Roundhouse guarantee.

| Experiment | Passing evidence |
| --- | --- |
| Real generator and evaluator in an isolated checkout | Native tools discoverable, verify result and handoff validated, forbidden action prevented before execution, no duplicate submission. |
| Question, multi-field form, permission and subagent request | Request identity, answer/deny receipts, timeout, stale rejection and concurrent native/client response documented independently. |
| Activity, steer, transcript and cost | Live versus queued steer semantics, cancellation, tool order, transcript continuity and accounting across reconnect. |
| Kill client, daemon, loop and transport owner separately | Identify surviving work, prove no replay, verify exit evidence, child cleanup and explicit recovery on uncertainty. |
| Remove one extension responsibility at a time | Record which signals moved to transport and which still require in-process tools, guards or hooks. No duplicated events. |

The [approved decisions](#approved-decisions) select RPC-UI conditionally. No permanent requirement for extension file channels; no removal of guards based on after-the-fact events.

S02's measurements, responsibility table and recommendation: [OMP transport and hook ownership](transport.md).

## Interfaces and packaging

[Interface parity](parity.md) defines the workflows. Use the [redesign references](../redesign/references/README.md) as the visual baseline, not a new sidebar layout. One OpenTUI package exposes two lazy CLI entry points. Dashboard → Project is in-process navigation; Back restores selection, folds, filters and scroll. Direct Project launch operates independently. Native Tern navigation focuses the correct block. Dojo stays Tern-only.

Use one Bun workspace, strict TypeScript and one release version. These are responsibility boundaries, not independently published libraries:

| Location | Contents |
| --- | --- |
| `apps/cli`, `apps/daemon` | Dispatch, install/update and bridge; daemon composition, local API and process ownership |
| `apps/tui`, `apps/tern` | OpenTUI views; native Luau plugin including its own `plugin.toml` |
| `packages/core`, `packages/runtime` | Workflow rules and domain operations; persisted lifecycle, locks, supervision and host contracts |
| `packages/protocol`, `packages/client`, `packages/views` | Validated wire types, connection logic and shared presentation decisions |
| `packages/host-headless`, `packages/host-tern`, `packages/harness-omp` | Concrete adapters; managed OMP extension and prompts under the harness |

Keep imports pointed inward: applications compose adapters, adapters implement contracts, core does not import concrete hosts, UI libraries or harnesses. Keep platform resolution and release asset discovery centralized. Preserve the no-emission TypeScript check and JavaScript tests. Never require OpenTUI native bindings for CLI or daemon startup.

### Installation and update contract

Install Roundhouse first. `roundhouse tern install` links the bundled plugin's immutable directory using Tern's supported commands. Record ownership and the actual target: Tern resolves symlinks, so switching `current` alone cannot upgrade the plugin. Relink on update and rollback only if the ownership record and live target agree. Never replace a developer link or foreign copy. The plugin resolves a stable launcher, not a shell-specific PATH assumption. `tern status`, `tern doctor` and `tern uninstall` below `roundhouse` report versions, compatibility and ownership. Removing the plugin must not remove project data or strand active sessions.

`roundhouse update --check` is read-only. `roundhouse update` coordinates one verified release for CLI, daemon, internal packages, TUI, managed OMP assets and the installed managed Tern plugin only. Report installed vs running versions and any deferred work. Never update OMP, Tern, Kata or an independent global extension as a side effect.

Stage separately, verify authenticity and compatibility, then switch a stable launcher. Pin live work to its original assets until safe retirement. Defer incompatible changes until drained. Record progress across daemon restart and plugin replacement; these are not one atomic filesystem operation. Verify loaded plugin and daemon after activation, restore the prior compatible set on failure or report exact recovery when rollback is unsafe. Never roll state backward blindly. Tern plugin changes can reload other plugins; surface this before applying them. Prove packaging, platform support and rollback in isolation before choosing the installer format.

## Repository rules

[AGENTS.md](../../AGENTS.md#standalone-architecture-rules) is authoritative. Andy applies future guarded map, command and verification changes on main after reviewing the proposal from the ticket that moves each boundary. Managed branches do not edit guarded files. S28 reconciles the final map.
