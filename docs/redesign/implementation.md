# Roundhouse redesign — implementation ticket plan

**Kata parent:** Operate loops from Dashboard and direct scoped work from Project. R1–R13 are stable planning IDs; see the parent in Kata for live state. The parent tracks delivery and is not a worker task. Use the existing loop; do not assume the proposed features already exist.

## How to use this plan

Each child owns one complete section below. Parent links group work; only explicit blocked-by edges order it. Preserve drafts without waiting for caret placement support tracked separately in `4m6a`. The owner-only launch work in `xmdm` is separate.

**Start with R1, R2 and R3 in parallel.** They address different risks: accurate state, reliable native mounts and safe publication. The Dashboard does not need to wait for Graph or parked workers. A dependency permits starting once its predecessors land; it does not require editing shared files concurrently.

| ID | Ticket | Blocked by |
| --- | --- | --- |
| R1 | Separate ticket state, execution and human attention | — |
| R2 | Mount independent Project blocks alongside Dashboard | — |
| R3 | Resolve publication policy and support team-reviewed merge requests | — |
| R4 | Build the Project browser, inspector, Queue and Needs you | R1, R2 |
| R5 | Build the single-page Dashboard and management menus | R4 |
| R6 | Split native settings by scope and wire project navigation | R5 |
| R7 | Add the hierarchical dependency graph and link editing | R4 |
| R8 | Open Dojo and send issue context safely | R4 |
| R9 | Integrate epic children and publish the epic once | R3 |
| R10 | Run one issue or epic independently of continuous scheduling | R1, R9 |
| R11 | Connect manual Runs, publication and capacity boosts to both blocks | R6, R10 |
| R12 | Prove parked worker lifecycle and enable it where supported | R2 |
| R13 | Complete cutover and verify the whole workflow in isolation | R7, R8, R11, R12 |

## Common contract

Both generator and evaluator MUST follow the [design fidelity contract](fidelity.md). Use the [capture index](references/README.md) for replay steps and the [approved execution decisions](#approved-execution-decisions) for behavior. Paths below are relative to the repository except linked design files. Braces in path lists indicate alternatives.

- Read [the approved handoff](README.md). Compare the relevant state in [Dashboard](dashboard.html) or [Project](project.html), including narrow and dark modes. The HTML is a design reference, not an app to embed, a data model, or a list of all existing capabilities. No hardcoded sample projects, fake actions or duplicate watchers in production.
- Deliver a working slice. Keep the current entry usable until the replacement covers its responsibilities. Add new actions only when their real consumers exist. Keep decision logic in Bun, use keyed `tern.kit` views for presentation and validate actions against current host state. Preserve the existing ambient sidebar, indicator and notifications.
- Use the checkout's current instructions and test paths. Cover domain decisions with deterministic in-process tests, UI behavior with Luau cases backed by real tower fixtures, and native mounting/layout with the isolated smoke harness. Include ordinary and narrow visual evidence for UI changes. Run required verification before handoff. Never test on live projects, claim real work as a fixture or reload the user's Tern. Include affected CLI/config/block documentation and use the guarded-file proposal process when necessary.

## R1 — Separate ticket state, execution and human attention

**Own:** `src/issues/`, loop transition writers, status/tower projections. Reference: handoff, Status, activity and attention.

- Preserve existing scheduling semantics and conditional writes. Project Backlog, To do, In progress, Blocked and Closed separately from activity and durable attention. Use Kata relationships and closure reasons first. Persist typed return reasons where necessary; clear stale reasons and preserve attempt history.
- Distinguish review failure, failed verification and conflicts through the subsequent claim. Report waiting vs working, approvals vs merges and stale ownership accurately. Carry full parent paths, safe last activity, elapsed time, check state and partial costs. Do not leak commands or fabricate missing data.
- **Prove:** a dependency alone and a live ask do not enter Needs you; a timed-out question and stuck/expired claims do. Cover retry → revise/fix, interrupted work, mixed closure reasons, legacy records and unknown costs. Cross-check CLI, tower and sidebar counts.

**Reference states (consumer context, not a request to build UI):** [project](references/project.png) · [inspector](references/inspector.png) · [history](references/history.png) · [needs](references/needs.png) · [question](references/question.png) · [queue](references/queue.png) · [dashboard](references/dashboard.png)

**Acceptance walkthrough**

Start at src/issues/status.ts and handoff.ts, src/loop/finalize.ts and waiting.ts, src/status/ and src/tower/. Use one derivation across consumers. Exercise test/src/loop/loop-waiting.test.js, test/src/tower/{issues,needs,sidebar}.test.js and the affected writer tests.

- With the same fixture, prove that a live ask and an open dependency add zero durable requests, timeout adds exactly one and an answer removes it once. Preserve needs-human and stuck independently of the stored status.
- Carry the structured reason through retry into the attempt, not into an unrelated future status. Map review → Awaiting revision/Revising, failed check → Awaiting fix/Fixing and conflict → Awaiting rebase/Rebasing. No parsing comment prose. An old record with no reason must not invent a cause.
- Exercise a failed conditional write, duplicate handoff, partial cost, unknown activity and a command containing a synthetic secret. Cross-check downstream projections for leaks and contradictory counts. Show nested ancestors in order and distinguish resolved from actually delivered work.

## R2 — Mount independent Project blocks alongside Dashboard

**Own:** manifest, window placement, host subscriptions and scoped UI mounts. Reference: Surfaces and navigation.

- Keep one package and the fullscreen Dashboard identity. Add Open Project Beside with checkout resolution and an explicit picker on ambiguity. Mount a working project issue list and selected issue from existing data, including with the loop stopped. Share models without sharing UI state.
- Key navigation, messages, pending actions, scroll, filters and drafts by block and project identity. Reject stale revisions and cross-project events. Restore after reload and release subscriptions on close. Keep package and SDK constraints intact.
- **Prove:** two simultaneous Project panes, including two against one checkout, remain independent through refresh, close/reopen and reload. Dashboard still opens fullscreen, session focus survives and the existing Tern sidebar is unchanged.

**Reference states:** [project](references/project.png) · [dojo](references/dojo.png) · [inspector-narrow](references/inspector-narrow.png) · [dashboard](references/dashboard.png)

**Acceptance walkthrough**

Start at plugin.toml, tern/window/{block,surfaces,main}.luau, tern/host/{dashboard,selection,reopen,watcher}.luau and test/tern/host/{service,watcher}.cases.luau. Stay within test/tern/tern-0.9.55.d.luau. The package ID and full-screen entry remain roundhouse and roundhouse.loops.

- Prove a split opens at the intended pane without replacing the conversation. Unknown checkout → actionable choice, ambiguous checkout → explicit picker. The stopped-loop case reads the selected project's issue data without starting anything.
- Open A and B against the same checkout, C against another. Type in A, filter B, close C during a refresh, then restore. Confirm A's draft and B's selection remain independent; C receives no more updates. An event with the wrong mount, project or obsolete revision performs no write and reports why.
- Compare the split frame and responsive transition only. R4 owns the full browser. Preserve ambient sidebar and indicator behavior, including with Dashboard closed. Check packaged startup and reload in the isolated smoke file.

## R3 — Resolve publication policy and support team-reviewed merge requests

**Own:** `src/config/`, `src/publish/`, CLI/config docs. Reference: Day-job scenario and policies.

- Separate integration scope from publication method. Deliver `issue` publication via `merge` and `merge-request`, including explicit auto-merge on/off. Update schema consumers and validation. No config migration. Reject unsupported legacy values without modifying user files.
- Resolve project defaults and ticket choices into a durable plan, fixed at execution start. Reserve the epic path for R9; refuse unsupported combinations rather than falling through to main. Preserve current forge support without promising a new provider.
- **Prove:** verify and push failures, approval vs merge waits, manual team review, retries after restart, remote refusal and duplicate suppression. No premature closure or occupied worker while waiting on external review.

**Reference states (consumer context, not a request to build UI):** [publication](references/publication.png) · [run-approval](references/run-approval.png) · [run-merge](references/run-merge.png)

**Acceptance walkthrough**

Start at src/config/{load,config}.js, src/publish/{merge,push,pulls,github,published}.js and the loop's publication callers. Use test/src/config/{config,load}.test.js, test/src/publish/{merge,push}.test.js, test/support/merge-harness.js and fake forge responses.

- Missing policy → issue + merge. Explicit legacy values fail before a claim or publish; assert file bytes remain unchanged. Update generated config, settings consumers, prompts where applicable, examples and test fixtures together. No migration utility, destructive cleanup or edits to installed projects. Do not silently redirect an existing in-progress publication.
- Persist base, branch, mode and auto-merge intent before effects. Change defaults mid-attempt and recover: original plan still wins. With auto-merge off, assert the forge never receives an enable/merge call. External approval alone never closes a ticket.
- Exercise the window after push but before request recording. Reconcile by verified repository, head and base; never adopt an unrelated request. Prove one request and one closure. Screens illustrate the lifecycle, not UI work for this ticket.

## R4 — Build the Project browser, inspector, Queue and Needs you

**Own:** Project UI, issue detail and collection models, host action bindings. Reference: Project block — approved, excluding Graph and new Run controls.

- Implement Tree/List/Board, View options with live preview, parent progress and priority, adaptive activity labels, search and nested navigation. Respect the approved alignment, truncation and no-ID rules. Keep one inspector with Issue, Comments and History. Handle stopped loops, long titles, empty results, keyboard selection, independent drafts and narrow Back/Escape restoration.
- Wire actual comments and threaded replies separately from unblocking. Reuse protected proposal review, exact digest confirmation, rejection reason and timed-out question options/custom answer. Preserve attachments, evidence and attempt details. Queue shows true ranks, next role, in-flight work and held-back explanations. Use the same selection for actionable requests from any entry point.
- **Prove:** sorting/search preserves queue ranks and ancestry; changing ticket, question or patch cannot misapply a draft. Exercise all decision paths, stale/refused writes, navigation across relationships, and a closed-but-not-delivered child. Keep board activity observational; no invented drag transitions.

**Reference states:** [project](references/project.png) · [dojo](references/dojo.png) · [view](references/view.png) · [list](references/list.png) · [two-lines](references/two-lines.png) · [inspector](references/inspector.png) · [inspector-narrow](references/inspector-narrow.png) · [comments](references/comments.png) · [history](references/history.png) · [queue](references/queue.png) · [queue-narrow](references/queue-narrow.png) · [held](references/held.png) · [needs](references/needs.png) · [proposal](references/proposal.png) · [confirm](references/confirm.png) · [reject](references/reject.png) · [question](references/question.png) · [unblock](references/unblock.png) · [needs-empty](references/needs-empty.png) · [board](references/board.png) · [board-inspect](references/board-inspect.png) · [board-narrow](references/board-narrow.png)

**Acceptance walkthrough**

Start with tern/ui/dashboard/{issues,issue-sheet,board,needs}.luau and src/tower/{issues,needs,tower-view}.js. Reuse the relevant test/tern/ui/dashboard/*.fixtures.js and test/src/tower/{issues,needs}.test.js. Keep the same issue key across all entry points.

- Show the stopped-loop browser, nested parent disclosure independent from selection, counts next to titles, priority flags/bars, adaptive icons, 300-character titles, accessible IDs, two-line top alignment, and a filter matching only a descendant. View must support cancel without mutating live preferences and Apply per block. Board is a layout, not a new destination.
- Open an unanswered question, type a draft and replace the question in the fixture. Refuse stale submission without losing the draft. Repeat with a changed patch digest. Plain comments and native threaded replies must leave holds intact. Verify a confirmed answer or reasoned rejection only affects its intended item.
- Demonstrate keyboard return through modal → inspector → collection with scroll and folds intact. Queue search keeps original ranks. Distinguish no work, no matches and all caught up. Do not expose nonfunctional Graph, Discuss or Run actions before their owning slices land.

## R5 — Build the single-page Dashboard and management menus

**Own:** Dashboard UI, overview model, session drill-through and management actions. Reference: Dashboard — approved.

- Replace cards and the internal rail with the sortable project table and independently expandable in-flight lists. Implement the final quiet phase, aligned breadcrumb titles, latest safe action, project paths, cost coverage and slot marks. No Dispatch, selected-project inspector, group labels or repeated worker IDs.
- Keep Needs you and Activity global. Route decisions to R4's exact project/issue; session clicks show session information and worker access only. Use anchored Manage and All loops menus, affected counts, confirmations and per-project results. Preserve setup, preview, sync, ordering, removal, recovery, update and restart flows. Keep existing settings reachable until R6.
- **Prove:** multiple workers at one stage, long hierarchies, sort/refresh/fold, no projects, stopped, paused, failed start, pending cancellation, stale snapshots, partial bulk failure, drain vs detach, keyboard dismissal and no clipping at narrow widths. Verify no side-list filtering on row interaction. R11 supplies actual extra workers and boost actions.

**Reference states:** [dashboard](references/dashboard.png) · [dashboard-narrow](references/dashboard-narrow.png) · [manage](references/manage.png) · [all-loops](references/all-loops.png) · [drain](references/drain.png) · [draining](references/draining.png) · [session](references/session.png) · [offline](references/offline.png) · [empty](references/empty.png) · [add-project](references/add-project.png) · [start-failed](references/start-failed.png)

**Acceptance walkthrough**

Start with tern/ui/dashboard/main.luau, tern/host/{dashboard,shell}.luau, src/tower/{overview,sessions,feed}.js and test/tern/ui/dashboard/{main,sessions,controls,feed,restore}.cases.luau.

- Recreate the seven-project density. Sort, refresh, rename and expand all: each disclosure follows its project. Inspect three levels of breadcrumbs, row icon/name alignment, quiet phase before the leaf, one bounded recent action and no left rule. Unknown spend is not zero. A stopped idle loop has no slot marks. R11 adds real manual and boosted rows; leave room without showing fake workers.
- Session → details → close must never display loop controls. Opening a request targets the right R4 inspector. Neither action changes the global lists' scope. Keep both accessible at narrow width. Verify multiple workers at one stage do not create new columns.
- Demand outside-click/Escape dismissal and focus return for anchored menus. Simulate a project disappearing during a bulk preview and one operation failing: do not widen targets or undo unrelated successes. Keep old settings reachable pending R6.

## R6 — Split native settings by scope and wire project navigation

**Own:** `src/config/settings.ts`, project registry, scoped preference views and navigation. Reference: Settings and navigation, [current behavior](../block.md#settings).

- Derive global Roundhouse settings from current user-eligible fields. Dashboard Project settings edits display name, checkout path and regular slots once. More settings opens the right Project preferences, including for similarly named projects. Project settings handles repository configuration, routing, tasks, notifications, trust and MCP restrictions. Use native controls and cogs. Preserve search, inherited values, reset, draft handling and restart guidance.
- Validate a replacement checkout before saving; refuse duplicates, invalid bindings and unsafe moves while work is active. Do not move files. Ensure changes affect subsequent starts, supervision, recovery and displayed identity. Do not allow hidden or unsupported settings to silently change values.
- **Prove:** compare actual scope keys to the schema, including negative cases, not a fixed count. Test cancel/save/reset, validation failures, stale edits, wrong-project navigation, slot shrink with work in flight and reload. R11 adds the epic-specific controls after R9 is usable.

**Reference states:** [global-settings](references/global-settings.png) · [project-quick](references/project-quick.png) · [project-settings](references/project-settings.png) · [settings-narrow](references/settings-narrow.png)

**Acceptance walkthrough**

Start with src/config/{config,load,settings}.js, src/projects/, tern/host/{projects,settings}.luau, test/src/config/ and test/tern/ui/dashboard/forms.cases.luau. Reconcile docs/block.md Settings with the new three entry points.

- Compare keys and accepted values with SCHEMA and USER_KEYS in both directions, not the browser's fixture. MCP restrictions, check command and tracker are not global; shared check limits are. Ensure a route cannot save half-configured. Preserve existing draft, reset, refusal, scheduled task and restart flows. No migration or accidental config reset.
- Test same display name/different checkout. More settings must land directly in the intended Project preferences and return safely. Resolve path aliases and reject duplicate, invalid, mismatched or actively owned targets without moving files. Reopen and verify identity, stored limit and supervision. Shrink under load without killing workers.
- Compare desktop navigation vs narrow picker, search by key and empty results. No invented settings. Show publication fields only with their underlying consumers; R11 completes the epic UI.

## R7 — Add the hierarchical dependency graph and link editing

**Own:** Project Graph, deterministic graph projection/layout, validated Kata edits. Reference: Dependency graph — final direction.

- Use native retained drawing and hit regions. Start at top level, pack independent nodes into the same canvas, inspect on click, drill on double-click/Open, and support breadcrumbs, Back, zoom, search and a readable narrow traversal. Use solid active/warning fills, muted closed cards and clearly identified external references.
- Solid arrows are direct; dashed arrows project real child relationships. Preserve concrete pairs, including simultaneous direct and indirect edges. Link from the selected card, allow cross-level targeting and confirm direction. Remove one direct edge or choose one grouped concrete pair in the single indirect confirmation. No synthetic parent gates.
- **Prove:** duplicates, cycles, self/ancestor errors, projected cycles, stale edges, cancellation and last-vs-not-last deletion. Show immediate effects in inspector and queue. Check a representative large graph, stable positions and keyboard access in native Tern.

**Reference states:** [graph](references/graph.png) · [graph-inspect](references/graph-inspect.png) · [graph-epic](references/graph-epic.png) · [graph-nested](references/graph-nested.png) · [graph-narrow](references/graph-narrow.png) · [graph-link](references/graph-link.png) · [graph-direct](references/graph-direct.png) · [graph-remove](references/graph-remove.png)

**Acceptance walkthrough**

Derive projection and edge ownership in src/tower/ with deterministic cases in test/src/tower/. Use the pinned PaneUI.canvas drawing and hit APIs in the Project mount. Preserve accessible alternate traversal and the inspector's existing navigation state.

- Feed a nested hierarchy with connected and independent work, a direct parent edge, two concrete child pairs projecting onto the same edge, an external blocker and a completed prerequisite. Preserve both direct and indirect semantics even if the projection cycles. Repeated identical inputs produce stable positions; avoid reshuffling unrelated nodes during progress updates.
- Click vs double-click vs Open must reach different intended states. Start Link, navigate a level, reverse direction, cancel, then confirm. Revalidate IDs and cycle safety immediately before native Kata link edits. Nothing writes on cancellation, self-link, duplicate, stale pair or ancestor mistake.
- Choose one grouped radio pair: one confirmation, one concrete removal. A remaining pair keeps the dashed line. Assert inspector and Queue refresh from actual relationships. Check keyboard traversal, readable fills and hit regions on both a small fixture and a larger generated graph.

## R8 — Open Dojo and send issue context safely

**Own:** workspace resolution, interactive agent selection and Discuss. Reference: Dojo and Agent interactions.

- Open or reuse a project workspace with an interactive OMP pane and adjacent Project block. Preserve existing user layouts and worker-session separation. Suggest the matching interactive agent, disambiguate multiple candidates and exclude managed workers. Provide Copy reference and an editable qualified context preview; only explicit Send submits via the supported API.
- **Prove:** same names in different checkouts, multiple windows, unrelated agents, disappearing or busy targets, unsendable drafts, double-submit prevention and no automatic send. Validate placement in an isolated Tern session; never message a real agent as a test.

**Reference states:** [dojo](references/dojo.png) · [discuss](references/discuss.png) · [inspector-narrow](references/inspector-narrow.png)

**Acceptance walkthrough**

Start with tern/window/{main,block,surfaces}.luau, tern/host/{selection,start}.luau, src/integrations/tern-view.ts, src/loop/sessions.ts, test/tern/window/palette-actions.cases.luau and the pinned agents API. The browser Discuss dialog demonstrates composition only.

- Resolve the interactive workspace by real checkout and window, not display name. Never repurpose a managed worker as Dojo. Reuse existing appropriate panes without altering unrelated layout. Demonstrate the absent, unique, ambiguous and same-name/wrong-repo cases.
- Show the exact destination, qualified issue reference, concise context and editable question. Revalidate identity on Send. A worker, vanished pane, blank message, wrong project or unsafe target cannot receive a message. Retain draft and show the error. Double click must submit at most once. Never type into a terminal or dump private history.
- Fake-agent evidence: zero submits on selection/open/cancel, one after explicit confirmation. Preserve Copy reference with no eligible agent. Verify opening alongside a disposable session without contacting a real agent.

## R9 — Integrate epic children and publish the epic once

**Own:** epic policy inheritance, target-aware worktrees, verification, publishing and reconciliation. Reference: Execution and publication.

- Deliver opt-in epic integration for continuous scheduling. Freeze branch identity, base and effective plan. Verify each child against its actual target and record integration separately from final publication. No child may bypass an active epic boundary. Finish the epic with one verified merge or one tracked merge request. No manual Run scheduler dependency.
- **Prove:** all four integration/publication combinations, sibling races, stale base, nested parents, failed verification, conflicting overrides, interruption after push, external approval and merge denial. Confirm one final publication and no main writes from a child. Use isolated git remotes and fake forge responses.

**Reference states (consumer context, not a request to build UI):** [publication](references/publication.png) · [run-issue](references/run-issue.png) · [run-approval](references/run-approval.png) · [run-merge](references/run-merge.png) · [run-history](references/run-history.png)

**Acceptance walkthrough**

Start with src/loop/{worktrees,admission,landings,runs}.js and src/publish/{verify,merge,push,pulls}.js. Exercise test/src/loop/landings.test.js, test/src/publish/{verify,merge}.test.js, disposable git refs and a fake forge.

- Freeze the outermost active target and policy before the first integration. Incompatible nested plans must fail before a conflicting claim. Pre-seed a colliding user branch and verify its SHA never changes. Never reset, force-push or delete user branches.
- Record the main ref after each child. Under epic integration only the epic target advances. Simulate two siblings verified against the same tip; the second must update and verify against the new tip. Verify the assembled epic before final publication. Per-issue mode still publishes each issue separately.
- Re-read live membership, closure outcomes and target immediately before publishing. A newly attached unfinished child prevents premature publication. If already-integrated work is detached, preserve it and stop unsafe publication for explicit reconciliation. Restart after a remote success but before recording: exactly one final publication, no false closure.

## R10 — Run one issue or epic independently of continuous scheduling

**Own:** repository owner, scope control, CLI, reconciliation and status. Reference: Loops versus Runs.

- Use one repository owner and one execution pipeline. Allow a bounded Run with continuous scheduling stopped or saturated. Reserve only eligible work inside scope; prevent double claims against other Runs and continuous scheduling. Follow through review, revision, verification and publication. No unrelated intake, tasks, repair or external dependency dispatch from a manual-only scope.
- Give each scope durable identity, independent worker limit, per-role model choices, pause/resume, resize, confirmed stop, history and restart recovery. Keep collision checks, budgets and locks shared. Release idle workers and resume on external resolution. A single child Run does not authorize publishing its entire epic.
- **Prove:** WEB-142 with two workers, a held child and external blocker, concurrent independent work, overlapping Runs, project loop restart and killed owner recovery. Check no unrelated claims, no lost partial work, no extra regular slots and no double publication.

**Reference states (consumer context, not a request to build UI):** [run-epic](references/run-epic.png) · [run-issue](references/run-issue.png) · [running](references/running.png) · [run-controls](references/run-controls.png) · [run-paused](references/run-paused.png) · [run-stop](references/run-stop.png) · [run-wait](references/run-wait.png) · [run-approval](references/run-approval.png) · [run-merge](references/run-merge.png) · [run-history](references/run-history.png)

**Acceptance walkthrough**

Start with src/loop/{loop,runs,admission,signals,counters,budget}.js, src/runtime/owner-lock.ts, src/cli/main.ts and src/status/. Exercise test/src/loop/{loop-admission,loop-restarts,loop-budget}.test.js and the real process fixture only for process boundaries.

- Use live descendants, not a launch snapshot. Add a nested child during the Run and show it is picked up. Remove another before claim and prove it is skipped. On removal mid-session, stop further dispatch and prevent out-of-scope publication; settle ownership without discarding work. Recheck current membership before each claim and final publication. Never chase another epic's blocker.
- Reject overlap as a whole with conflicting IDs. If live expansion encounters an existing claim, never steal or duplicate it. Test the race against continuous admission and a second Run. Enforce shared budgets, collisions and verify/publish limits even when the loop is off.
- Kill the owner mid-claim and recover exactly once. Pause one Run without pausing others. Stop drains current sessions, releases reservations safely, preserves completed changes and starts no further work. No partial epic publish.

## R11 — Connect manual Runs, publication and capacity boosts to both blocks

**Own:** admission preview, temporary capacity, Run actions, publication editing, Dashboard and Project integration. Reference: Capacity boost and Execution and publication.

- Make the normal inspector the only dispatch entry. Preview scope, readiness and external gates; allow independent model choices and epic worker count. Preserve selections through Edit publication. Show resolved inheritance without an Override badge, snapshot live plans and keep history after completion. Expose Run management independently of loop controls. Wire R9's actual settings and validate every host action.
- Use real admission order in a side-effect-free projection, including collisions among prospective workers. Revalidate before applying. Offer This batch by default and Keep slots explicitly. Temporary capacity follows individual issues, retires on completion or durable block and never refills from unrelated work. Keep both blocks and ambient worker data consistent.
- **Prove:** four queued but only three safe, no gain/no offer, partial retirement, stale preview, persistent growth, all regular slots full, stopped loop with zero or two manual workers, then running with both kinds. Check blue icons, no grouping, session detail and scoped stop in real fixtures.

**Reference states:** [run-epic](references/run-epic.png) · [run-issue](references/run-issue.png) · [publication](references/publication.png) · [running](references/running.png) · [run-controls](references/run-controls.png) · [run-paused](references/run-paused.png) · [run-stop](references/run-stop.png) · [run-wait](references/run-wait.png) · [run-approval](references/run-approval.png) · [run-merge](references/run-merge.png) · [run-history](references/run-history.png) · [capacity](references/capacity.png) · [queue-batch](references/queue-batch.png) · [dashboard-boost](references/dashboard-boost.png) · [dashboard-extra](references/dashboard-extra.png) · [mixed](references/mixed.png)

**Acceptance walkthrough**

Start at src/loop/admission.ts and the R10 scope controls. Carry bounded, revision-checked models through src/tower/ and the host to both native blocks. Prove behavior using test/src/loop/admission.test.js, test/src/tower/tower.test.js and paired Luau fixtures.

- Four ready jobs, two conflicting with each other → three safe starts. Preview performs no claim, mutation or allocation of real capacity. Make eligibility change before apply: refuse the stale offer, show revised work, require a new decision. Test no gain, one safe job, partial retirement, durable block and a persistent increase across restart.
- Show the same epic before and after dispatch. Edit publication from Run, return without losing worker/model choices. Live membership changes update progress. Wait for external work without holding workers. Show team approval then merge as distinct, preserve the completed result in History. Stop copy must explain draining; the prototype compresses that delay.
- Compare CLI, both blocks and ambient counts. Demonstrate regular 3/3 plus two manual workers, stopped plus two, then stopped alone. Keep the table flat under each project. No source group labels.

## R12 — Prove parked worker lifecycle and enable it where supported

**Own:** launch, discovery, reveal, waiting and recovery for managed workers. Reference: Parked workers in Agent interactions.

- First verify the supported SDK/CLI can launch or park without layout disruption, discover agents, signal live questions, reveal and re-park, observe exit and recover across restarts. Use an isolated Tern daemon and disposable sessions. A parked pane has no tab; absence from the tab list is not an exit.
- If reliable, implement the verified lifecycle and keep diagnostics available on failure. Otherwise retain visible tabs and document the specific SDK gap with evidence. This is an approved fallback, not a reason to block cutover. Never claim parking on fake-SDK evidence alone.
- **Prove:** live ask versus timeout, successful exit, worker failure, Tern restart, multiple windows and a preserved Dojo arrangement. This investigation can proceed without blocking either main UI slice.

**Reference states (consumer context, not a request to build UI):** [dashboard](references/dashboard.png) · [session](references/session.png) · [dojo](references/dojo.png) · [question](references/question.png)

**Acceptance walkthrough**

Start with src/loop/tabs.ts, src/integrations/{tern-view,session-guard}.js, src/loop/{sessions,signals,waiting}.js, tern/host/supervisor.luau and test/integration/tern-harness.js. Do not infer terminal lifecycle guarantees from the browser's parked mode.

- Record the actual Tern version, disposable launch method, results for each primitive and recovery evidence. A pane missing from the tab list is not an exit. Verify success, nonzero exit, diagnostics, prompt notification and reveal/re-park without disturbing a Dojo layout or switching the wrong window. Exercise restart in an isolated lifecycle probe outside the shared smoke process.
- Prove a live ask is reachable and does not duplicate a durable hold. Timeout becomes a saved decision. Recovery must re-adopt or safely settle once, never launch a duplicate worker.
- Only enable parking after all required capabilities pass. If any are missing, the approved deliverable is the reproducible SDK gap, tested visible-tab behavior and documented limitation. This resolves R12 without requiring an upstream fix or delaying cutover.

## R13 — Complete cutover and verify the whole workflow in isolation

**Own:** final integration, retirement of obsolete routes, existing feature parity, user docs and smoke coverage.

- Route palette commands, sidebar, overview, notifications, issue references and terminal lenses to the right block and selection. Remove superseded rail/tabs, duplicate editors, stale styles and obsolete tests once replacements are live. Preserve the existing ambient sidebar's design. Verify no orphan actions or project-state leakage across mounts.
- **Prove:** installed-package smoke and reload, both themes and widths, Dojo plus Dashboard, timed-out decision through requeue, protected edit change during confirmation, capacity boost and scoped epic through final publication. Use deterministic harnesses for decisions and the single isolated native smoke harness for rendering. Record remaining external SDK limitations honestly. Update [block documentation](../block.md), [setup](../setup.md), [CLI](../cli.md) and [configuration](../configuration.md) to match shipped behavior.

**Reference states:** [dashboard](references/dashboard.png) · [dashboard-narrow](references/dashboard-narrow.png) · [dojo](references/dojo.png) · [project](references/project.png) · [inspector-narrow](references/inspector-narrow.png) · [manage](references/manage.png) · [all-loops](references/all-loops.png) · [global-settings](references/global-settings.png) · [settings-narrow](references/settings-narrow.png) · [proposal](references/proposal.png) · [graph-epic](references/graph-epic.png) · [board](references/board.png) · [capacity](references/capacity.png) · [mixed](references/mixed.png) · [run-history](references/run-history.png)

**Acceptance walkthrough**

Start with a parity map against docs/block.md, plugin.toml, tern/window/, tern/host/ and test/tern/ui/dashboard/entry-points.cases.luau. Each existing palette action, sidebar/indicator route, notification, lens, worker diagnostic and project-management operation needs a destination or an explicit approved retirement.

- Test a refreshed project list, duplicate issue short IDs in different projects, stale navigation, two Project mounts and plugin reload. Prove focus, draft isolation and stable selection. No orphan actions, second watcher or old rail; keep user files intact.
- Combine formal native evidence with deterministic domain proofs. Exercise live epic membership, one final verified publication, stale guarded-patch refusal, timed-out requeue, boost retirement and manual workers with scheduling off. Preserve the visible-tab fallback when R12 found an SDK gap.
- Review all changed surfaces against references/README.md. Record any justified native differences and reconcile shipped controls, setup, config vocabulary, CLI behavior and test instructions. No redesign feature may rely on prototype data or dormant controls.

## Approved execution decisions

These decisions supersede earlier proposals and any simplified sample transition. Apply the relevant constraints to every ticket.

- **Config:** no migration or compatibility layer. Andy may remove and re-add projects himself. Never delete, reset or rewrite existing user data as part of the cutover. Reject unsupported old values with clear instructions. Default to issue integration and direct merge; a new merge request waits for team review unless auto-merge is explicitly enabled. No new forge required.
- **Integration:** freeze the outermost active epic target. Refuse incompatible nested targets. No force-pushing or discarding existing branches. A child Run cannot publish an entire epic.
- **Membership:** follow live descendants automatically, including additions and removals, not a dispatch-time snapshot. Check at admission and publication. Never claim external dependencies. Reconcile unsafe in-flight changes without dropping work or publishing outside scope.
- **Ownership:** reject overlapping reservations rather than queueing or stealing them. Share safety checks and spend limits. Stop a Run by draining active sessions, preserving completed work and taking no new work. Never publish an incomplete epic. The existing continuous-loop drain/detach choice remains separate.
- **Parking:** if Tern cannot reliably launch, signal, reveal and recover parked workers, retain visible tabs and document the demonstrated gap. R13 waits for that result, not an upstream fix.
