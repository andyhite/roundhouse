# Standalone Roundhouse — implementation backlog

**Filed under `roundhouse#k1av`.** S01–S28 are stable planning IDs. Kata owns live status and dependencies. [Specification](README.md) · [Interface parity](parity.md)

**Parent:** Operate Roundhouse from the CLI, OpenTUI and native Tern against one supervised runtime. The parent tracks delivery, not implementation. Completion requires the same checkout, agents and decisions to survive client changes, and a standalone install that works without Tern.

## Activation

1. The [cutover baseline](README.md#cutover-baseline) records the merged XDG and OMP prerequisites. The workstream epics are `e887`, `ccrv`, `vfjh`, `vctz` and `80sv`, in section order. They track delivery; parent links do not gate workers.
2. S01 (`roundhouse#g665`) is the manual kickoff after redesign acceptance (`roundhouse#k7jz`, including `roundhouse#33ns`). Its closure releases S02–S06. S06 is a behavior-preserving workspace change, not approval of a transport, framework or installer.
3. Andy approved the [four decisions](README.md#approved-decisions) at `roundhouse#dwar`. S07 and S11 require both S06 and this manual gate. S07a (`roundhouse#j9wk`) adds a mandatory safety proof after S07, before S08. An unresolved safety gap keeps S07a open.

## Dependency table

| ID | Outcome | Blocked by |
| --- | --- | --- |
| S01 | Record guarded architecture rules and baseline | — |
| S02 | Decide OMP transport and hook ownership | S01 |
| S03 | Prove parked Tern lifecycle | S01 |
| S04 | Prove OpenTUI fidelity and terminal support | S01 |
| S05 | Decide distribution and safe upgrade strategy | S01 |
| S06 | Establish workspace and release identity | S01 |
| S07 | Isolate workflow and host lifecycle boundaries | S06 |
| S07a | Prove RPC-UI worker safety | S07 |
| S08 | Normalize OMP events and interaction identity | S02, S07, S07a |
| S09 | Preserve native Tern execution behind the host contract | S03, S08 |
| S10 | Run durable headless OMP sessions | S08 |
| S11 | Start one local daemon and connect clients | S06 |
| S12 | Make projects and local preferences daemon-owned | S11 |
| S13 | Supervise and reconcile project loops | S07, S12 |
| S14 | Publish consistent shared views and live updates | S13, S08 |
| S15 | Complete CLI project and loop controls | S13, S09, S10 |
| S16 | Expose agent interactions without a UI | S14, S09, S10 |
| S17 | Complete operational CLI parity and standalone setup | S15, S16 |
| S18 | Switch the Tern plugin to the shared service | S17 |
| S19 | Launch both OpenTUI views and restore navigation | S04, S14, S15 |
| S20 | Build the operating Dashboard | S19 |
| S21 | Build the Project issue browser and inspector | S19, S17 |
| S22 | Deliver Queue, Runs and decision workflows | S21 |
| S23 | Complete settings, agent interaction and cross-view links | S20, S22 |
| S24 | Package the standalone release and stable launcher | S05, S17, S19 |
| S25 | Install and manage the bundled Tern plugin | S24, S18 |
| S26 | Coordinate upgrades and recovery across components | S25 |
| S27 | Prove CLI-only and simultaneous client operation | S18, S23 |
| S28 | Rehearse migration, release and rollback | S26, S27 |

The investigations and workspace foundation can proceed together after S01. Use isolated copies for investigations so path moves cannot invalidate the results. Stage the new supervisor and clients in isolated environments until S18; never enable old and new supervision against one checkout. S24 proves packaging against the two entry points, not a public release. S28 is the release gate.

## Coordination with agent-managed plans

S01–S28 are separately tracked **Issues**, not agent-managed Tasks. Preserve their existing dependencies. The separate [plans initiative](README.md#agent-managed-implementation-plans) owns all plan features and migration. The following are coordination points, not new acceptance criteria, ticket dependencies or permission to enable Task creation.

| Standalone work | Coordinate before the corresponding plans work |
| --- | --- |
| S02, S07–S10 · transport and sessions | Note which OMP modes can register a native backend, restore a plan and identify delegates. Keep those capabilities optional, distinct from session resume. Coordinate moves of `omp/internal/` with the plans owner. Missing todo support alone does not disqualify a transport for standalone. |
| S11–S14 · service and models | Agree on stable Issue/attempt identity, role, revision checks and event ordering before connecting writes. Let persistent projections outlive attempts. Do not create a second event bus or require daemon delivery to preserve Kata history. |
| S15–S18 · CLI and Tern | Preserve command namespaces and the shared operations boundary. Reconcile the [proposed reads](parity.md#implementation-plan-visibility) before exposing plan data in either interface. |
| S19–S23, S27 · views and parity | Keep the Issue inspector extensible and aggregate only deliverables. If plans land first, reuse their projections and fixtures; otherwise the plans initiative adds both clients and parity tests later. |

**Before writing the first Task to a shared Kata project**, the plans initiative must resolve these conflicts across every active reader, including older loops and restored sessions:

1. **Dispatch and classification.** `src/issues/status.ts` currently excludes `acceptance` and `source` from pipeline status. `src/loop/intake.ts` scans open issues, not just the ready queue. Create Task identity and parentage together, with a reserved marker and validated metadata. Apply one classification rule before intake, status migration, automatic and manual claims, direct Runs, admission, worktree allocation and recovery. Reject inconsistent Task markers; a later label write, Someday alone or a UI filter leaves a dispatch race. Guard the marker against ordinary label edits. Do not enable writers while an incompatible scheduler can see these children.
2. **Hierarchy and publication.** `src/loop/scopes.ts` traverses non-acceptance descendants and can schedule a parent after its children. `src/publish/publication.ts` uses non-acceptance children to infer parenthood. Exclude Tasks and Criteria from membership, reservations, blocking, dependency checks, capacity, delivery counts and publication resolution. Test a standalone Issue acquiring its first Task during a live Run and inside an Epic. Neither its eligibility nor its publication policy may change.
3. **Handoff and Criteria.** `src/issues/handoff.ts` now filters snapshots to Criteria. Preserve that distinction and the shipped verification manifest; Task changes must not count as acceptance progress or satisfy coverage. If migrating to structured Markdown later, preserve existing Criterion identities, mixed-source history and stale-result rules across intake, compaction, handoff, landing checks, verification and evidence. No automatic conversion in standalone.
4. **Closure and recovery.** Kata refuses parent closure with open children. Define a recoverable settlement step for both roles before irreversible publication, including deferred merge requests and retry after a partial write. Resolve completed steps with evidence and superseded steps with a truthful reason. Surface unresolved work for reconciliation; never silently mark it done or let a Task become a second publication gate. Test interruption between child settlement, publication and Issue closure without replaying a merge.

The plans initiative can develop classification and persistence against current core operations before the daemon exists. Native todo writes depend on the safety checks above, not on completion of the TUI. Coordinate any rollout that spans S18 so the old plugin and new service never both write the same plan.

## Common contract

- Preserve existing behavior outside the named cutover. Update affected callers, fixtures, CLI help and docs in the same change. Keep strict TypeScript, runtime validation and the existing verification conventions. Do not introduce other harnesses, Herdr or an embedded terminal.
- Use in-process fakes and virtual clocks for decisions. Use disposable checkouts, isolated HOME/XDG, test sockets and fake tools for process tests. Real OMP evidence uses only an authorized disposable project and approved model access. Real Tern checks use the isolated harness, never the user's installed plugins or live daemon.
- For an investigation, deliver a reproducible case, versions, redacted evidence, pass/fail table and recommendation. Document missing prerequisites as blockers, not passes. Keep production code out of experiments. For a feature, include narrow regression evidence and failure cases below. Run the project's required checks at handoff.
- Protected instructions, config or prompts follow the existing human proposal process. No live checkout migration or user installation during implementation. A release step here means a rehearsal, not permission to publish.

## Decisions and foundations

### S01 — Record the architecture rules and cutover baseline

**Human-owned.** Keep the [architecture rules](../../AGENTS.md#standalone-architecture-rules) distinct from the current repository map. Capture the post-prerequisite command surface, version discovery, packaging assumptions, registry keys, supervision owner, extension guards and current release recovery procedure. Reconcile [parity](parity.md) with that baseline.

**Accept:** identify existing work to reuse or drop, including parking and extension changes. Identify current CLI consumers of `project`, `run`, `tower`, `supervise` and managed-agent commands. Name each intentional compatibility break and its migration. Record who applies future guarded map changes.

### S02 — Compare RPC-UI and ACP with the landed OMP extension

Follow the [transport experiments](README.md#evidence-required-before-transport-selection) with the same installed OMP build, prompts and isolated issue. Compare both with native interactive OMP. Include noninteractive model selection, managed environment restoration, native tools and a refused handoff.

**Accept:** provide a responsibility-by-mode table marking native, transport, in-process or missing. Choose a headless mode only with evidence for live requests, cancellation, completion and recovery. Demonstrate that observing a forbidden operation is not mistaken for blocking it. Missing guarantees block S08 until resolved.

### S03 — Prove parked Tern execution from outside a window

Reuse existing parking evidence where it still applies. Exercise a daemon-originated launch against the intended isolated Tern instance, reveal, steer, answer natively, read history, re-park, close the window, restart and observe exit. Distinguish a missing window, unavailable daemon and dead pane. Establish the actual supported version floor.

**Accept:** correlate each transition to one attempt and OMP session. Test a launch timeout after creation and restart between creation and handle persistence. Identify which calls require window cooperation. If native parking fails, specify the upstream blocker; a headless substitute does not pass.

### S04 — Evaluate OpenTUI with representative approved screens

Render the [reference states](../redesign/references/README.md) most likely to fail in terminal cells: expanded Dashboard with two rails, Project inspector, dependency graph, narrow board and a decision form. Exercise 80×24 and 140×42, resize, keyboard-only navigation, Unicode widths, paste, focus restoration and terminal cleanup on error.

**Accept:** provide real PTY captures, supported runtime/platform matrix and concrete narrow-layout rules. Show CLI-only use with native TUI bindings unavailable. Recommend the smallest viable OpenTUI binding; report any blocking fidelity gap before committing to it.

Findings for review: [OpenTUI fidelity and terminal support](opentui.md).

### S05 — Choose one install and update mechanism

Compare a versioned Bun distribution with a compiled launcher using actual lazy imports, OpenTUI native assets, OMP prompts and extensions, an installed Tern directory and a Windows launcher. Test resolution from a non-login shell. Specify release authenticity, version discovery, supported platforms and downgrade limitations.

**Accept:** a staged install, interrupted switch, recovery and plugin reload are demonstrated in disposable roots. Record whether a running OMP can lazily load assets from its pinned release. Reject designs that require Tern for CLI versioning, overwrite linked plugins or lose the only known-good release.

### S06 — Establish workspace boundaries without changing behavior

Introduce Bun workspaces and one version independent of `plugin.toml`. Move CLI dispatch into `apps/cli`; centralize path, prompt, extension and digest discovery using the landed prerequisite layout. Keep the current plugin deliverable until S25. Move other domains with their owning tickets, not as a whole-tree rewrite.

**Accept:** symlink and Windows launchers, `--version`, managed PATH, prompt discovery, tool-change detection and the installed-copy fixture still work. Extend strict typecheck and shipped-source rules to workspaces. Check forbidden imports without relying on filenames as behavior tests.

## Session ownership

### S07 — Extract host and harness contracts from the loop

Separate `loop`, `runs`, `tabs`, `finalize` and recovery decisions from concrete Tern calls. Keep existing execution working through an adapter. Persist attempt, host, launch token, harness session and release independently of manual Run identity. Define how already-saved records are adopted or safely refused.

**Accept:** a shared lifecycle suite covers timeout before/after creation, detached sessions, lost host, handle reuse, unknown launch, duplicate exit and interrupted finalization. No second claim, launch, cleanup or publication on ambiguity. Core imports neither Tern nor OMP.

### S07a — Prove RPC-UI worker safety

Resolve the [five S02 gaps](transport.md#missing-guarantees-block-s08) with an isolated process probe before S08. S10 owns the production headless host, not S11. Use a per-attempt stdio owner independent of the client, loop and daemon. Prove bounded exit after actual extension idle eligibility, including usage-limit recovery; `session_settled` alone is insufficient. Keep the inbox and its receipts authoritative.

**Accept:** kill each participant independently during a real command. Reconnect to surviving work once. On loss of OMP or the owner, prove cleanup of owned descendants without harming intentional services, or refuse replacement on uncertainty. No automatic turn replay, repeated effects, double accounting or false delivery acknowledgment after an offset-only crash. Report failed guarantees as blockers, not a completed investigation.

### S08 — Implement the OMP harness and normalized interaction contract

Move the landed managed extension, prompts, invocation, model probing, usage and transcript readers under the harness. Implement the selected transport and native mapping. Keep policy in core. Select one source per responsibility and request, including after reconnect.

**Accept:** replay recorded native and headless cases through one event contract. Restored history does not inflate cost. A question, permission, steer and Kata hold cannot satisfy each other. Preserve managed guard behavior and native tools. No dependency on the optional global Kata extension.

### S09 — Complete the Tern host with native visible tabs

Implement the [S03 visible-tab path](parking.md) in `host-tern`, including instance targeting, event recovery and matching by attempt plus harness identity. Preserve manually parked workers, but never require a window sweep or automate parking. Retain environment and release identity without an open Dashboard.

**Accept:** pass S07's suite and isolated native evidence for launch, peek, transcript, steer, answer, manual parking, window-assisted reveal, disconnect, restart without prompt replay and exit. Distinguish a missing window, unavailable daemon and dead pane. Never adopt a different attempt in the same directory.

### S10 — Keep headless workers alive independently of clients and loops

Implement the S07a-proven RPC-UI lifecycle with durable stdio ownership. Persist identity and exit evidence, bound diagnostic output, and isolate cancellation. Support the same generator/evaluator workflow without creating a terminal.

**Accept:** pass S07's suite with `tern` absent. Kill the client, loop and transport owner independently and demonstrate continued work or explicit recovery, never prompt replay. Confirm background child cleanup, retained intentional services and no orphan on failed launch.

## Service and CLI

### S11 — Provide a singleton daemon, protocol and shared client

Implement private local IPC, startup locking, version negotiation, bounded framing and validated requests. Add `daemon status`, `start`, `stop`, `restart`, `logs` and lazy startup. Keep read-only diagnosis available during failure.

**Accept:** concurrent first clients elect one owner. Reject incompatible writers, malformed input and unauthorized endpoints. Recover stale sockets without displacing a live daemon. Diagnostics redact sensitive content. Verify platform-specific socket or pipe behavior.

### S12 — Own the registry and import existing Tern preferences

Use the d549 resolver for identities. Implement membership, ordering, display name, relocation, slots and local host preference. Build a previewable, retry-safe Tern KV export/import, including old linked installs before replacement. Carry explicit intent separately from membership.

**Accept:** test linked worktrees, separate clones with identical names, moved and missing checkouts, copied UUIDs, repeated import and interrupted writes. Conflicts stay visible. Import starts nothing; removal cannot delete history or strand active work.

### S13 — Centralize supervision and reconcile live owners

Reuse the current supervision policy. Store desired state and revisions, serialize per-project actions and supervise isolated loop processes. Implement startup adoption, pause, drain, detach, restart and Runs-only semantics. Route callbacks without holding locks needed by workers.

**Accept:** exercise every [state transition](README.md#state-and-supervision) with a fake clock plus real crash/lock cases. A crash after recording intent does not duplicate processes. Two clients racing to start produce one owner. A failing checkout cannot prevent another from progressing. No silent host switch.

### S14 — Serve shared Dashboard and Project models

Extract tower, issue, queue, settings and decision projections into shared views. Add snapshot plus scoped subscriptions, operation receipts, stale-state handling and on-demand details. Refresh external Kata changes without requiring another client mutation. Expose structured reads for CLI and Tern bridge.

**Accept:** two subscribers see matching state and enabled actions. A gap, slow client, reconnect, missing checkout and daemon generation change each recover deterministically. Unrelated projects do not receive private transcripts. A stale view cannot authorize a mutation.

### S15 — Expose registry and loop operations from the CLI

Implement the [Dashboard operations](parity.md#1-dashboard), explicit project targeting, host precedence, foreground `run` behavior and per-project bulk outcomes. Honor existing flags and script contracts. Reserve singular `project` for TUI dispatch by migrating internal callers to unambiguous verbs in the same change.

**Accept:** run with and without Tern, including ambiguous names, unavailable preferred host, repeated request, paused restart, conflicting host, stale bulk targets and a Runs-only loop. Preserve dry-run, signal, exit and noninteractive confirmation semantics. Resolve non-TUI commands without loading OpenTUI.

### S16 — Make live sessions usable from the CLI

Expose agent listing, details, transcript/follow, steering, answering, explicit permission response and native reveal when available. Keep `answer`, `reply` and proposal approval distinct. Ask for specific permission options only when the harness supports them.

**Accept:** simultaneous native and CLI answers deliver at most once. Refuse old session generation, expired request, changed question, denied permission and unsupported action without sending text to a different destination. Reconnecting `--follow` does not duplicate output or prompts.

### S17 — Close the remaining CLI and setup gaps

Cover the Project, settings and session rows in [parity](parity.md). Route issue edits, Runs, capacity, decisions and configuration through shared operations. Preserve Kata as authority. Remove unconditional Tern probes from setup, doctor, launch and setup guidance. Provide foreground `plan` and `unblock` independently of Tern; preserve native Tern behavior.

**Accept:** in a fresh checkout with no Tern, UI dependencies or global Kata extension, complete setup, a Kata-driven loop, Run controls, question, handoff, verification and isolated publication. Check help, JSON, errors, no-TTY handling and offline diagnosis. Keep project setup and worktree trust rules intact.

### S18 — Cut Tern over to the daemon without losing native behavior

Move the plugin client to a versioned CLI bridge. Import S12 data after quiescing old supervision. Remove plugin restart timers and registry writes at cutover. Preserve native Dashboard, Project, sidebar, indicator, lenses, Dojo, Discuss and agent affordances. Add Dashboard-to-Project navigation where missing.

**Accept:** reload and reconnect without launching work or duplicating subscriptions. Start in Tern, control from CLI, then reveal the same native session. Verify multiple windows, offline mode, exact issue navigation and current Luau and isolated smoke cases. Document recovery before removing the old registry.

## Terminal interfaces

### S19 — Launch two lazy OpenTUI entry points

Implement `roundhouse dashboard` and `roundhouse project [name]` using lazy `@opentui/core` 0.9.19, unique checkout resolution, focus history, responsive layouts down to 80×24, key help, stale banners and terminal cleanup. Guard renderer creation as well as import. Apply [the reviewed constraints](README.md#approved-decisions) across S19–S23. Keep shell help and scripts noninteractive.

**Accept:** drive both entry points in a PTY. Open Project directly and through Dashboard, return with prior selection intact, and handle missing/ambiguous targets and non-TTY output. Quitting stops no work. No permanent sidebar or Dojo emulator.

### S20 — Deliver Dashboard operations and cross-project awareness

Reproduce the existing table, sorting, folds, session rows, slots versus Run workers, Needs you and Activity rails, footer, find, project setup, launch preview and bulk controls. Use S04's compact layout and shared action availability.

**Accept:** PTY evidence covers wide/narrow, empty, stale, failed, stopped, paused and mixed projects, partial costs, reorder, retry and changed bulk targets. Actions update another open client. No duplicate desktop notifier.

### S21 — Deliver the Project browser and issue inspector

Implement Tree, List, Board and Graph with grouping, search, view options, dependency editing and compact inspector navigation. Include issue details, comments, labels, history and publication editing through the same operations as Tern.

**Accept:** use shared fixtures for nested issues, blocked dependencies, closed children, graph cycles refused, stale publication edits and a disappearing selection. Preserve per-issue drafts. Compare real narrow and wide captures to the approved reference states.

### S22 — Operate Queue, Runs and Needs you in Project

Show launch eligibility, holds, active work, capacity recommendations, issue/epic Run setup and controls, questions, proposals and decisions. Reuse confirmation and revision requirements rather than reimplementing them in widgets.

**Accept:** prove a Run with scheduling off, a stale boost, a stale owner/revision, a changed hold, an outdated patch and an answered request. Preserve drafts on refusal and focus on return. Run workers do not consume regular slots.

### S23 — Complete both views and deep links

Add project/user settings, configured automation, model routing, restart notices, agent details, transcript, steer and request dialogs. Wire exact destinations from Dashboard activity, decisions and sessions. Suspend and restore for foreground planning. Apply the shared fixture matrix to both presentations.

**Accept:** every non-native row in parity sections 1–4 has a tested path. The separate plan visibility proposal is excluded. Resizing or reconnecting preserves local navigation without retargeting an action. An unavailable destination explains why. A direct Project invocation exits independently. Restore terminal state after a failed foreground interaction.

## Distribution and release gates

### S24 — Stage one versioned standalone installation

Implement immutable per-platform releases with bundled pinned Bun, signed manifest verification and a stable launcher. Pin managed prompts, extension, runtime and CLI to one version even across concurrent releases. Include both TUI entries and native libraries lazily. Separate installed and running versions. Keep development checkout use possible.

**Accept:** isolated installation from outside the checkout works with no Tern. CLI and daemon tolerate missing optional UI bindings. Managed processes find the pinned CLI, prompts and extension after a launcher switch. Test symlink, spaces in paths and supported Windows behavior.

### S25 — Manage the Tern package from Roundhouse

Move the manifest into `apps/tern`, update fixture roots, styles and entry paths, and resolve the stable CLI independently of the plugin directory. Implement `roundhouse tern install`, `status`, `doctor` and `uninstall`. Link the immutable plugin directory and record the managed target. Detect legacy copies and development links before replacement.

**Accept:** rehearse clean install, legacy export before replacement, repeated install, incompatible/absent Tern, linked install refusal and safe uninstall. Verify the plugin actually loaded. Never overwrite user-managed links, erase project history or strand a Tern worker. Exercise only an isolated Tern instance.

### S26 — Update the installed product as a unit

Implement read-only `update --check`, `version` and coordinated `update`. Verify signed metadata before staging. Coordinate daemon restart and relink only a matching managed plugin on switch and rollback. Surface Tern reload effects. Keep recovery progress outside the release being replaced.

**Accept:** interrupt every switch boundary, reject untrusted artifacts, handle stale clients, preserve active worker assets and recover a failed plugin reload. Demonstrate safe deferral where versions cannot coexist. Never install a previously absent integration or change unrelated tools.

### S27 — Prove simultaneous interfaces and standalone operation

Automate the [cross-client scenarios](parity.md#cross-client-acceptance-scenarios) with shared fixtures and add a CI lane with no Tern or TUI loaded. Keep native smoke coverage in the existing isolated Tern harness. Exercise two projects on different hosts under one daemon.

**Accept:** one user starts a native visible worker in Tern and a headless worker from CLI. Another client observes both, answers exactly once and closes. Restart the daemon and reconnect without duplicate claims, prompts, publication or history. Include a negative case for every unsupported capability and a no-Tern end-to-end path.

### S28 — Rehearse release, migration and rollback

From a populated post-prerequisite legacy install, export preferences, quiesce previous writers, stage the release, import, reconnect, verify a mixed-host workflow and rehearse rollback. Update installation, CLI, configuration, recovery, trust, development and user-facing Tern docs. Supply final guarded repository-map changes for human approval.

**Accept:** record versions, real terminal captures, PTY transcripts, platform results, test results and operator recovery steps without private data. Verify no old supervisor remains, project identities and history match, stopped projects stay stopped, developer links remain untouched and fresh standalone installation works. No public release or migration of the user's machine as part of this ticket.
