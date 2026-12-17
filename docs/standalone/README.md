# Roundhouse without a required terminal host

Design proposal · not shipped · no tickets filed. [Implementation backlog](backlog.md) · [Interface parity](parity.md)

A user can install Roundhouse on a machine without Tern, manage Kata issues with Kata, and operate the entire workflow from the CLI. Another user can spend the day in Tern, open a parked worker in the native OMP interface, steer it, and return it to the background. The same user can do both at once against the same running project.

## Scope and prerequisites

This release supports one harness (OMP), two execution hosts (headless and Tern), and three clients (CLI, OpenTUI and Tern). Tern remains the flagship integration. No Herdr implementation, additional harness, generic plugin SDK, remote network service, terminal emulator, or replacement for Kata. SSH means running a local client on the same machine as the daemon.

Start implementation only after these independent changes land. Review the resulting interfaces, not their pre-migration filenames:

- **roundhouse#d549:** use its platform resolver, committed `.roundhouse/config.json`, ignored main-checkout identity and private state under `$XDG_STATE_HOME/roundhouse/projects/<uuid>/` or the platform equivalent. Preserve its checkout validation, migration, locks and recovery. No second identity scheme or state migration.
- **OMP restructuring:** consume the unified `roundhouse.ts` entry, native tool wrappers and shared `roundhouse handoff` and verification logic. Do not repeat the extraction. The independent, optional global Kata extension ignores non-Kata and managed sessions. Roundhouse neither installs nor updates it, and never restores per-worktree links.

Reconcile parked-worker work against the landed implementation. Tracking a parked pane and revealing it are not proof that launch, restoration and exit reporting all work while parked.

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

**Tern host:** use native coordination and parked OMP panes. Retain peek/reveal, native questions and approvals, steering, transcript access, re-parking and restoration. Distinguish a missing window from a dead worker. Persist the intended Tern instance/session without assuming the daemon inherited a window's environment. If parking cannot meet the lifecycle contract, record the failed case and gate release of that behavior; never substitute headless execution. Keep native layouts, Dojo and Discuss in Tern.

**Headless host:** the owner of OMP's stdio must outlive both a TUI and a project loop. Prove a durable per-session owner or a supported reconnectable harness transport. A saved PID cannot reconstruct a pipe. Retain bounded diagnostics and exit evidence. Verify cancellation and descendant cleanup without killing unrelated services. Distinguish loss of the transport from confirmed agent exit.

### Harness and normalized events

Roundhouse specifies the work and its guarantees. OMP prepares native invocation, maps events, exposes supported interactions and loads only the in-process hooks required for that mode. A host manages the resulting process. Keep transport choices inside the OMP package, not in workflow policy or a user-facing provider matrix.

Each normalized event identifies checkout, attempt, source generation, sequence and time. Capture lifecycle, activity/tool progress, question opened/resolved, permission requested/resolved, usage, completion and failure. Preserve unknown usage as unknown. Do not count restored history as fresh usage. Derive capability flags per running session, not from the client viewing it. Distinguish view transcript, reveal pane, steer, cancel, answer, approve and resume. Return unsupported rather than simulating a native action.

One authoritative interaction channel per request. An answer targets a live question, a reply targets a durable Kata decision, a permission targets a specific tool request, and guarded-file approval targets a reviewed patch. Never translate one into another. Competing native and remote answers require a receipt from the actual runtime; a stale, duplicate, expired or superseded response must not become a steer or satisfy a later request. If a transport cannot guarantee that, disable that route pending a safe implementation. No implicit approvals on disconnect or timeout.

### Evidence required before transport selection

Compare [OMP RPC-UI and ACP](https://github.com/can1357/oh-my-pi) against the same installed OMP version and the post-restructure extension. Use [ACP session negotiation](https://agentclientprotocol.com/protocol/session-setup) and [tern-orchestration's runtime](https://github.com/spiwar/tern-orchestration/blob/main/src/acp-runtime.ts) as references, not runtime dependencies. Do not assume protocol support implies preservation of a Roundhouse guarantee.

| Experiment | Passing evidence |
| --- | --- |
| Real generator and evaluator in an isolated checkout | Native tools discoverable, verify result and handoff validated, forbidden action prevented before execution, no duplicate submission. |
| Question, multi-field form, permission and subagent request | Request identity, answer/deny receipts, timeout, stale rejection and concurrent native/client response documented independently. |
| Activity, steer, transcript and cost | Live versus queued steer semantics, cancellation, tool order, transcript continuity and accounting across reconnect. |
| Kill client, daemon, loop and transport owner separately | Identify surviving work, prove no replay, verify exit evidence, child cleanup and explicit recovery on uncertainty. |
| Remove one extension responsibility at a time | Record which signals moved to transport and which still require in-process tools, guards or hooks. No duplicated events. |

Select the simplest passing headless transport. If neither passes, identify the smallest missing mechanism and revise the decision before implementation. No permanent requirement for extension file channels; no removal of guards based on after-the-fact events.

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

Install Roundhouse first. `roundhouse tern install` installs the bundled plugin from its directory using Tern's supported commands; no repository-root manifest required. The plugin resolves a stable launcher, not an engine copied inside the plugin or a shell-specific PATH assumption. `tern status`, `tern doctor` and `tern uninstall` below the `roundhouse` command report versions, compatibility and ownership. Do not overwrite links or remove an unrelated install. Removing the plugin must not remove project data or strand active sessions.

`roundhouse update --check` is read-only. `roundhouse update` coordinates one verified release for CLI, daemon, internal packages, TUI, managed OMP assets and the installed managed Tern plugin only. Report installed vs running versions and any deferred work. Never update OMP, Tern, Kata or an independent global extension as a side effect.

Stage separately, verify authenticity and compatibility, then switch a stable launcher. Pin live work to its original assets until safe retirement. Defer incompatible changes until drained. Record progress across daemon restart and plugin replacement; these are not one atomic filesystem operation. Verify loaded plugin and daemon after activation, restore the prior compatible set on failure or report exact recovery when rollback is unsafe. Never roll state backward blindly. Tern plugin changes can reload other plugins; surface this before applying them. Prove packaging, platform support and rollback in isolation before choosing the installer format.

## Proposed AGENTS.md rules

Human-approved cutover text, not a change to the guarded file in this draft. Update the repository map, commands and verification guidance alongside the relevant moves.

- Every Roundhouse operation MUST have a CLI path. CLI-only operation MUST work without Tern or a loaded TUI. Keep Kata authoritative for issues.
- The daemon MUST own registration and supervision. Clients NEVER claim, restart or recover work independently. Preserve checkout exclusion and one owner per attempt.
- Core MUST own workflow decisions and validation. Hosts own processes; harnesses own agent protocols. Extensions MUST contain only behavior requiring execution inside the harness.
- Clients MUST share action availability and view semantics. Preserve native Tern enhancements. Keep Dashboard and Project independently launchable.
- Test standalone operation without Tern, common host lifecycle cases, concurrent clients and interrupted updates. NEVER exercise a live development project, user daemon or installed plugin in tests.
