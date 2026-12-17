# Roundhouse redesign — design handoff

**Design checkpoint: 2026-12-16.** Andy approved the Dashboard and Project designs. This is a design specification, not a description of shipped behavior.

## Resume here

Start with the [implementation tickets](implementation.md), [mandatory fidelity contract](fidelity.md) and [visual reference index](references/README.md). The following references supersede the earlier sketches:

1. [Dashboard](dashboard.html) — a single project table with expandable sessions and a global sidebar. **No Dispatch view.**
2. [Project](project.html) — the narrow-first Kata client and shared inspector, including manual Runs. Try Dojo and Expanded.
3. [Shared preferences](preferences.js) and [styles](preferences.css) — keep these next to both HTML files. Open the HTML locally without a server. All actions affect illustrative data only.
4. [Original sketches](sketches.html) — historical context, not implementation instructions. Where a sketch or an older proposal differs from this handoff, use the approved behavior below.

### Decision status

| Area | Status at handoff |
| --- | --- |
| Product model, Dojo, Dashboard vs Project vs sidebar | Agreed direction. Workspace creation and parked workers need feasibility work. |
| Tern-native visual language, Native Compact | Approved. No Editorial option. |
| Project issue browser, View dialog, ticket inspector, comments, decisions | Approved. |
| Queue, capacity boosts, Needs you | Approved. |
| Board, hierarchical Graph, editing dependencies | Approved, **Solid** graph cards. No appearance picker in the product. |
| Manual issue/epic Runs and publication | Approved **inside the ordinary inspector**. Last change: remove “Override” from the publication summary. |
| Global Dashboard | Approved: nested project table, global Needs you and Activity, anchored menus, three settings entry points. |
| Settings | Initial interaction design. Use native Tern preferences and the real config schema; the prototype is not a complete editor. |
| Delivery | Implementation package for the Roundhouse redesign epic. Kata tracks progress; this document does not imply production changes. |

The current references are in this directory, not the ignored `.evidence/` studies. The separate Runs workspace was rejected. See [the block as shipped](../block.md) for capabilities to retain during the transition.

## Why the redesign changed direction

Roundhouse recently moved to Tern's native UI kit. The migrated block looked broken and visually cluttered. Andy was willing to discard the entire block UI, but **the existing Roundhouse sidebar is good — leave its design alone**. The starting problem wasn't just CSS. The original design assumed Andy would spend a lot of time working inside a single full-screen Roundhouse application.

After roughly a month of daily use, he found that he actually:

- Maintains an interactive OMP conversation per project, sometimes several panes. This is where he discusses requirements, plans work, asks an agent to create or update Kata issues, checks the status of a batch, investigates repeated rejections, decides how to resolve blockers, and sometimes has the interactive agent do a targeted fix in a worktree.
- Uses the Tern sidebar, now especially the Roundhouse sidebar, for ambient awareness of in-flight work. Rarely opens a managed worker. The main exception is an OMP `ask` waiting for input.
- Opens the full-screen block to check loop health, start/stop/restart/pause loops, change slots, inspect tickets and outstanding requests, add projects or configure settings. He doesn't want to live in an administrative console.
- Wants a live view of the work while talking to OMP. He should see tickets appear, inspect an epic and its acceptance criteria, track what is done, and see work return to the queue without changing tabs.

This was corroborated by sampling human-entered OMP conversations in Roundhouse and Ballast: plan a feature, file several related issues, come back to ask which are complete, examine the last blocker, authorize an intervention, then check progress again. A group of eight remediation tickets with seven done and one blocked was a representative case. No need to mine those conversations again to justify the design.

**Kata describes the work. Dojo is where Andy directs it. Roundhouse executes it.** Autonomy can cover the entire ready backlog, one epic or a single issue. It does not have to mean surrendering the whole project.

## Surfaces and navigation

| Surface | Job | Form |
| --- | --- | --- |
| Tern's Roundhouse sidebar | What is in flight right now? | Existing ambient surface. Keep it, don't redesign it or duplicate it everywhere. |
| **Dashboard** | Operate the whole factory. | Global, full-screen block; comparison and loop controls first. |
| **Project** | Understand and direct one project's work. | Independent, splittable, narrow-first block beside OMP. A Kata client with Roundhouse awareness, useful even with the loop stopped. Also works expanded. |
| **Dojo** | Plan, investigate and decide. | A Tern workspace, not another Roundhouse page. One interactive OMP pane plus a Project block by default; more agent panes as desired. |
| Managed workers | Implement, review and publish. | Prefer parked panes if reliable. Surface on demand, especially for live input. |

### Dojo

“Mission Control” was Andy's informal name for his interactive project tab(s). **Dojo** is the chosen name, consistent with Kata/Roundhouse. Don't add karate jargon to every action or rename OMP. Proposed Tern session name: Dojo, with one tab per project. Keep interactive conversations distinct from project-specific worker sessions. A Dojo pane in the repo should not cause workers to launch into that session.

Proposed entry points, not yet implemented:

- **Roundhouse: Open Dashboard** — open/focus the global console in its own tab.
- **Roundhouse: Open Project Beside** — split next to the existing conversation; infer project from the focused pane's checkout where possible. Choose a project when ambiguous. Do not replace the conversation.
- **Roundhouse: Open Dojo…** — select a project, reuse its workspace or create an OMP conversation in its checkout beside its Project block. The user can split the OMP side further. Don't create duplicate conversations casually.
- **Discuss** in issue details — send context to an interactive agent in Dojo. Preserve Copy reference as a secondary action. See [agent interactions](#agent-interactions).

The [early workspace diagram](sketches.html#workspace) uses the old name. Placement, restoration, session and pane identity across windows, and matching the right agent still need a real Tern proof. Multiple Project blocks must be able to coexist with independent navigation, filters, selections, scroll positions and drafts. Avoid singleton state shared across blocks.

## Dashboard — approved

Use [the final interactive study](dashboard.html). One full-screen operations view, not an issue tracker. Tern's existing ambient sidebar is a separate surface and keeps its design. The right column **inside Dashboard** always covers all projects.

### Project table

- Header: running/total loops, regular occupancy, extra workers when present, today's spend with unknown/partial coverage indicated. All loops, Add project and a cog for Roundhouse settings. Begin the sortable table immediately below. No “Projects · N in flight” strip, slot legend, internal navigation rail or top-level tabs.
- One parent per project: name with muted checkout path below, loop state, slots, ready count, main health, today's spend and contextual actions. Keep unknown distinct from zero. A failure on main is not a stopped loop. Retain state through refresh and sorting by stable identity, not row position or mutable display name.
- A disclosure arrow expands only projects with work in flight. Expand/collapse all belongs in the Project column heading. Each expanded project has an indented **list**, not a second table. No left rule. Align the activity icon with the first letter of the project name. Keep timestamps and changing text from shifting titles.
- Each session reads: activity icon, quiet phase and elapsed time, fine separator, full parent path with small chevrons, primary ticket title, latest safe action at the right. Align title starts across rows. Example: Reviewing for 4m | Window restoration › Session layout › Preserve split positions. Preserve the full path in accessible detail; wrap or truncate without clipping controls. Use a bounded summary, not raw commands, prompts or secrets. The last approval supersedes the earlier semibold accent text: only the **icon** carries the worker color.
- Regular worker icons use the theme accent. Manual and temporary worker icons use the same blue/information tone as extra slots. Keep all workers at one depth: no separate manual Run row, group heading, repeated “Manual Run” tag or batch group. Expose origin on hover/focus and in session details. Selecting a session shows its work, latest activity, diagnostics and worker access, **never Loop controls**.
- Rejected: a separate Dispatch tab, a stacked second project list, horizontally combined execution-stage columns, and selected-project inspectors below or beside the table. They repeated projects, wasted space or obscured long titles. Don't put these back on narrow layouts.

### Slots and controls

- Compact marks only: occupied regular slots in success, free in neutral, extras in information blue. Give counts and origin in hover/focus and accessible text, not inline duplicates. Stopped without a Run: empty cell. Stopped with two manual workers: exactly two blue marks. Running with three regular slots and two manual workers: three regular marks plus two blue. Extras never inflate the regular denominator.
- Amber **+3 more?** is an offer, not occupied capacity. Use the [same admission preview as Queue](#capacity-boost). This batch adds blue marks that retire individually. Keep slots raises the regular limit. The marks themselves are not a second editor.
- Manage and All loops open anchored action lists, not centered management dialogs. No Up next in Manage. Keep quick Start/Resume/Retry/Cancel as applicable; include pause/resume, restart, stop, Open Project, active manual Run access and Project settings. All loops shows affected counts; confirm actual targets and distinguish drain from immediate detach. Preserve manual Runs. Show per-project errors and partial outcomes.
- Keep access to setup, preview, sync, project ordering/removal, update and restart, check diagnostics, history and recovery even where the sample omits them. The footer carries freshness and update availability. Offline/stale snapshots remain readable but cannot issue unsafe actions. Handle no projects, failed or canceled starts, paused, draining and reconnecting. At narrow widths reflow the global lists below the table and preserve access to controls and titles.

### Global Needs you and Activity

Needs you leads with the decision, then project and request type, warning icon, age and global count. Oldest first. Only durable requests. Open the corresponding intervention in the shared inspector. Activity is a separate newest-first timeline with event-specific icons, project, event, detail and age. Keep consistent insets, breathing room, aligned icons and timestamps. Neither list filters or changes scope when the user expands a project, sorts, or opens a session. Allow each to scroll. No project details in this sidebar.

### Settings and navigation

1. **Dashboard cog → Roundhouse settings.** Global defaults only. Use the `user` subset of `SCHEMA` in `src/config/config.js` and `USER_KEYS` in `src/config/load.js`. At review, all 32 keys matched the sample form. Derive from the live schema; don't pin the count or copy the sample snapshot. No invented Hide spend toggle. MCP server restrictions are project-only.
2. **Manage → Project settings.** Dashboard-owned display name, checkout path and regular slots. This is the one regular slot editor. A path change points at a checkout; it must not move files or silently retarget an active owner. Validate identity, collisions and setup. Keep explicit capacity boosts separate. **More settings** opens the correct Project block directly in settings.
3. **Project cog → Project settings.** Full project configuration, searchable by plain label, key, hint and value. Native Tern preference rows, switches, pickers and validated inputs. Categories at the left when wide, selector when narrow. Preserve inheritance/reset, drafts, validation, guarded writes, restart notices, routing as a coherent change and scheduled task operations from [current Settings](../block.md#settings). Both settings icons are cogs. Only expose settings with real consumers. The planned integration, publish vocabulary and auto-merge controls must ship with actual publishing behavior.

Use the prototype's sample selector, Advance, Reset, Narrow and theme controls for review only. Browser links and in-memory saves demonstrate navigation and presentation, not actual Tern placement, config writes or cross-window synchronization.

## Visual language — Native Compact

The design should feel built into Tern. Use Tern theme tokens, native typography and controls, consistent iconography, keyboard navigation, visible focus and adequate contrast in both light and dark/custom themes. No separate brand palette. The HTML uses illustrative light/dark substitutes; **do not copy its hardcoded CSS colors into the plugin**. Existing shared styles use `--fg`, `--accent`, `--sf-c-accent`, `--sf-c-muted`, `--sf-c-success`, `--sf-c-warning`, `--sf-c-error`, `--sf-c-info`.

- Combine **Native's** system typography, comfortable controls and restrained styling with **Technical's** density, consistent columns and scanning efficiency. Editorial (serifs, warm palette, long summaries) was explicitly disliked. Do not restore three styles or ship a theme picker for them.
- Density comes from alignment, spacing and removing redundant information, not tiny text. Monospace only where helpful: ticket references in details, branches, numerical/technical data. Prefer a few subtle surfaces, hierarchy and whitespace to borders around everything. Avoid generic dashboard tiles, glowing gradients, raucous badges, uppercase tracked labels and decorative left accent stripes. The user specifically called the graph's colored edge an AI-looking treatment.
- Use color for meaning. Accent for active/selected; warning for human intervention; muted for inactive, closed or dependency waits; red/error for real failures. Don't signal an emergency for routine review/retry/verification failures the engine is handling. Always include useful text or symbols, not color alone.
- Keep ordinary lists compact, about 34px rows and 13px text in the approved reference. Two-character indentation (about 14px per level), faint tree guides. Truncate gracefully. One-line rows align **all** columns to center; two-line rows align **all** columns to the top. Andy dislikes middle-aligned side columns beside wrapped titles. Dialogs use grouped headings and space; **no horizontal lines between individual View fields**.
- Don't repeat information in permanent chrome. No visible ticket IDs in lists/cards; preserve every possible pixel for the title. Use details, hover/focus and accessible names for full ID/title/priority/status. Labels like P0/P1 are not a row presentation option.

## Project block — approved

Design primarily for a 350–500px pane beside OMP. Adapt to **available block/list width**, not screen size. Expanded mode is the same block. Header: project, compact loop state and occupancy, and a settings cog. A stopped loop doesn't disable issue browsing or manual dispatch. Activating loop status reveals capacity, idle reasons, quick controls and a route to the Dashboard's project settings for regular slot changes. Do not duplicate the editor. Keep loop information subordinate to tickets.

Three primary destinations: **Issues**, **Queue**, **Needs you**. No separate Sessions, Activity, Board, Graph, Runs, or issue-detail destinations in this block. Issue activity/history belongs to that ticket. The sidebar handles ambient worker monitoring. Collection selection opens the same inspector everywhere. Narrow: replace list with detail; Back/Escape restores the original position. Wide: split alongside collection. Board/Graph use the full pane until selection. Preserve per-instance filter/sort, folds, selected ticket, scroll, inspector section and drafts across live refreshes; never post against a stale question or changed patch.

### Issues and View

- Default Tree, grouped by Epic, Compact, one-line truncated titles, Urgent only, Adaptive, closed issues collapsed. Single-line and two-line modes both ellipsize. Hover includes full title, qualified ID, priority and status; search includes IDs. Prioritize reading the issue over its identifier. Standard product affordances for search, keyboard movement and selection (including `/`, arrows, Enter and Escape).
- Any nested issue parent is an “epic” in this conversation. Distinguish actual executable descendants from acceptance records, imported source wrappers, etc. Use a fold chevron separate from title selection. Muted **closed/total pill immediately beside the parent title**, not at the far right. No progress bar on ordinary parent rows. Parents have their own priority. Closed descendants collapse behind an expandable row. Preserve ancestors when filtering. Counts should not imply that all closed items shipped.
- **View** button with settings icon opens a modal, not a tiny layout dropdown. Four illustrated radio tiles: **Tree / List / Board / Graph**. Organization group (Group by, Sort by, Closed issues); Issue rows group (Density, Titles, Priority, Status). Segmented binary controls, short selectors, live narrow preview, Cancel and Apply. Hide or disable irrelevant controls. Remember per Project block. Don't add horizontal field separators.
- Group by Epic, Ticket status, Priority, Activity, Attention, or None for a flat list. Status grouping in Tree retains hierarchy under each group. Board columns follow grouping. Project order, Priority and Title in the prototype; preserve important existing sort/filter capabilities where appropriate. Closed: Collapsed, Show, Hide. Density: Compact, Comfortable. Titles: One line, Two lines. Priority: **Urgent only** (flag, default), relative **Bars**, Hidden. Never restore the rejected P0/P1 text option. Status: **Adaptive**, Icons only, Icon and text.
- Adaptive: below roughly 450px of actual list width, use distinctive icons and keep text for interventions such as Question, Proposal and Needs you. Above that, show icons and activity text. Implementation/code, review/eye, fixing/wrench, waiting or conflict-specific symbols, dependency/lock, warning, question, proposal, done. Avoid one ambiguous symbol for every waiting state. The prototype's exact threshold is a tested design value, not a platform requirement.

### One issue inspector

- Single click an issue **or parent** to inspect. Keep title, reference, hierarchy context, priority, actual ticket status and current activity visible when switching **Issue / Comments / History**. Muted counts for Comments and History. `Discuss` beside the Run action. Ordinary parent detail shows its children and progress; the ordinary issue and epic are the locus of work, not the Run.
- **Issue**: lead with actionable decision if any; no empty panel otherwise. Description, individual acceptance criteria with Passed/Needs work/Not yet reviewed, children and links to blockers/dependents, publication and relevant actions. Preserve important capabilities such as attachments, labels, evidence and opening an agent. Long descriptions must remain readable; support safe rendered Markdown where Tern allows it. Never execute untrusted issue text.
- **Comments**: readable conversation, author, timestamp, add comment, reply to a specific comment with quoted context, draft retention across navigation, Cmd+Enter. Kata already supports `kata comment --reply <comment-ref>`; don't invent a parallel thread store. Plain Comment and Reply **do not release holds**. Reply and unblock, answering a timed-out question and proposal approval/rejection are distinct deliberate operations.
- **History**: newest attempts first, most recent expanded. Show role/activity, outcome, elapsed, cost, totals, model/effort, reason returned, handoff message, acceptance evidence, check results, commit/branch and access to the worker where available. Preserve diagnostics and unknown/partial data. Include manual execution records after controls disappear. The prototype simulates a subset of this detail.
- One inspector regardless of origin: Issues, Queue, Needs you, Board, Graph, or a manually dispatched vs continuously scheduled issue. Avoid duplicate blocked-ticket UIs. Keep navigation back to the originating collection and position.

### Queue

The Queue describes scheduling, **not** a user-sorted backlog. Fixed collapsible groups. Up next first, then In flight, then Held back. Display actual rank and what the worker will do (Implement, Review, Revise, Fix). Search retains original queue positions. In flight shows elapsed and activity, not every cost/model/tool statistic. Held back explains why in the row, with related issues in the inspector. Distinguish explicit `blocked-by` from temporary collision avoidance (e.g. shares files with an active task). Clicking any row opens the normal inspector. No drag-to-reorder. Reprioritize or change dependencies in Kata instead. Don't infer launchability just from status or rank.

#### Capacity boost

- A contextual CTA above Queue **only when additional slots would actually allow more work to start now**. If all three slots are busy and four issues are queued but only three can run concurrently, offer **Add 3 slots…**, not four. Preview current → proposed capacity, which issues and roles will launch, which still wait and why, plus cost/guardrails. Include equivalent opportunity in Dashboard.
- Compute by projecting the real admission pass in scheduler order, including collisions **between proposed picks**, existing workers and reservations, available slots, gates, budgets, provider/usage limits, screen lock, pause/drain, health, etc. No claims or side effects in preview. Revalidate on apply; stale eligibility must not silently expand scope or spend. Avoid a prompt if no gain. Not a request for permanent autoscaling.
- **This batch** (default): one temporary lane per selected issue. It follows the issue through implementation, review, fixes, retries, verification and merge. Retire individually on finish or durable block; never refill with unrelated work. Not a timer. Show normal and temporary slots separately and where capacity returns.
- **Keep slots**: raise the normal project slot count across restarts, allowing later unrelated work. Existing Slots controls already remember capacity changes. Decreasing capacity should not kill active work. A batch might reuse scoped Run machinery, but the UI must not require creating or navigating a Run object.

### Needs you

Decision-first, oldest first, search and filter by request kind. Show what is required, short context, project/epic/ticket title, age, urgent mark. Include blocked runs, restricted-file proposals and durable questions. No passive dependencies, automated retries or ordinary transient `ask`s. Selection opens the common inspector. After a resolution advance to the next applicable item, update counts and queue, preserve drafts. Empty state: **Nothing needs you**. Search/filter-empty is distinct and offers reset.

- A blocked run explains why the agent stopped or a retry/round/budget limit was reached. Review attempts or Discuss before replying. Explicit Reply and unblock returns the item to its appropriate stage, not always a fresh implementation.
- A restricted edit shows the actual files and full stored diff (sample includes `AGENTS.md` and `.roundhouse.json`). Keep branch/author, digest/revision binding, truncation warning and ability to inspect the full proposal. Approve confirms the exact whole patch; reject confirms with required explanation. A changed proposal invalidates prior confirmation. Preserve existing protected-path rules, trust boundaries, stale-event handling and fail-closed behavior. The agent cannot bypass this UI by editing guarded files itself.
- A timed-out `ask` shows the saved decision, context, options, consequences, recommendation and why, plus Something else/freeform. Answer and unblock records the decision for the next worker. Keep question identity bound to drafts. **Not** an attempt to send input to an agent that already exited.

### Board

Approved. Conventional equal-width lanes with counts, independent scrolling, keyboard navigation and compact title-first cards. Default columns Backlog, To do, In progress, Blocked, Closed. Card includes parent context, activity/hold, optional priority, elapsed or queue position as useful. No visible issue IDs. Let the Board use the full width until selection opens the shared inspector. In a narrow Dojo pane, stack collapsible groups vertically with compact two-line rows rather than forcing a wide board into a small viewport.

Alternate groupings: Epic (particularly useful with Jira epics), Priority, Activity, Attention. If drag is implemented, only valid semantic changes: priority, reparenting, allowed manual ticket transitions. Never assign agent activity by dragging, fake approval, or bypass scheduler/ownership rules. The reference implements navigation, not production drag mutations.

### Dependency graph — final direction

Graph is a presentation of Issues, not a separate app. Native interactive drawing looks feasible. Earlier versions with an epic/issue dropdown, separate Independent rail, three line styles, “Outside” labels, or a global Links manager were superseded.

- Start with **only top-level issues and parents**. At each level show its immediate children; collapse deeper relationships onto the branches currently displayed. An unconnected ticket belongs **on the same canvas**: pack into available space around connected components. Avoid a giant row, separate sidebar or force layout that moves every refresh. Use stable, legible directed layers. Live changes shouldn't destroy selection. Search, zoom and reset are useful. No separate scope picker.
- Single click any card, including an epic, opens its ordinary inspector. Double-click a parent or use **Open** to replace the level with its children. Support repeated nesting, breadcrumb/context, Back and Escape. Clicking an external reference can inspect it in place; offer navigation to its containing level and back. Open/run actions must not accidentally claim an outside task.
- An arrow points **prerequisite → dependent**. **Solid = direct** concrete relationship between the displayed tickets. **Dashed = indirect** through a child/descendant (one or both endpoints projected). Externality never changes line style. Never draw parent containment itself as a dependency. A child dependency doesn't block an entire epic by implication. Aggregate multiple child links between the same visible branches, but preserve the concrete endpoints. Direct and indirect relationships can coexist. Separate child paths can project to a cycle without a ticket-level cycle; layout must tolerate that and not change the data.
- **External** reference cards have a muted gray dashed outline and identify the containing parent. In narrow Dojo use the hierarchy directly, stacked nodes with explicit **Blocks** and **Blocked by** relationships and indirect annotations. Not “After”. No central-issue dropdown, tiny scaled graph, or mandatory sideways pan.
- **Solid won over Outline.** Active cards have a full theme-accent fill with contrasting text; human-action cards a full warning fill. Active + attention on an aggregate parent should still communicate both. Show stage-specific icons and text. Completed cards use the muted border color as a **filled** background with readable dim text; neither transparent/invisible nor visually dominant. Neutral waits. No colored accent stripe or thick outline as the normal activity treatment. A selection/focus outline is a separate affordance. No product switch between visual variants.
- To add a dependency: select a card, use **Link on that card** (in narrow mode, inspector shortcut), then choose the other card. Preserve the first endpoint through drill-down/back so cross-epic links work. Confirmation shows both ticket cards and a **Blocks / Blocked by** direction selector, plus a sentence saying which must finish first. Reject self-links, duplicates, cycles and parent-to-own-descendant mistakes. No global Add link mode that makes you reselect the starting card, no global Links button/modal. Escape/cancel is safe.
- Click a direct edge for **one** confirmation. Click an indirect edge to see the underlying real tickets. With multiple relationships, each source → target pair is one selectable visual group, with one radio and directional label. Same card styling as the graph. Horizontal on wide, stack pairs on narrow. The selection modal **is** the confirmation; no second dialog or badly aligned Remove links. Disable confirmation until one is selected. Removing one relationship preserves the dashed edge while others remain. Only change the selected concrete Kata link, never synthesize or remove a parent-level gate. Kata supports `edit --blocks`, `--blocked-by`, `--remove-blocks`, `--remove-blocked-by` and `--parent` separately.
- Future ideas, **not prerequisites for approval**: longest chain, upstream/downstream tracing, disconnected work, planning maximum dependency parallelism and effects of removing blockers. Dependency width is not actual safe execution capacity. Native performance, layout and zoom on very large graphs need testing.

## Execution and publication

### Loops versus Runs

A **Loop** continuously picks eligible work across a project until stopped. A **Run** delegates one issue or the work inside a selected parent, then ends. Same execution pipeline, quality gates, role routing, retry/rejection rules, worktrees, verification, publishing, session oversight, budget protections, history and inspector. The differences are scope, independent capacity and controls. Normal loop scheduling remains available; neither model supersedes the other.

**The most important correction in this design session:** a Run is an **action**, not a destination. A separate full-page Run workspace was tried and rejected because Andy couldn't tell how he got there or why viewing an epic would differ based on its scheduler. Do not revive it. The latest approval explicitly covers the integrated flow.

1. Select an issue or parent in normal Project Issues. The title opens the inspector, the chevron folds. Eligible work shows **Run issue…** or **Run epic…** beside Discuss. Do not duplicate dispatch on every ordinary row. Previously explored play icons in scattered places aren't required.
2. Small modal: show scope, counts and eligibility, external blockers, worker count for epic only (default one), optional independently selected **Implementation model** and **Review model** (project routing by default), concise publication summary with Edit, explicit start/cancel. Editing publication returns to the dialog preserving choices. Single issue has no worker stepper. Blocked/owned/unavailable work must not launch by bypassing normal safety.
3. Start closes the modal and leaves you **exactly where you were**. Same ticket and tree update. A small manual-run summary/progress and **Run** menu appear while applicable. Pause/resume, adjust parallel workers, stop with confirmation. Parent row can show the active Run. When finished remove controls, keep history. Make active manual work visible in Dashboard and ambient worker surfaces without building another full workspace.
4. A Run starts even if no continuous loop is running, or all regular slots are occupied. It consumes **zero regular project slots** and does not turn on the project loop. An epic gets its own concurrency and obeys child dependencies. Never dispatch unrelated tasks or automatically follow external blockers. Continue independent work, release idle capacity, and resume when ready. Track publication without holding an agent slot. A single child Run under epic integration lands only that child, not siblings or the whole epic.
5. Reserve work against concurrent loop and overlapping Runs. No double-claim, no adopting another active session as a second execution. Revalidate before start. Preserve settings across retries/restarts and recover after Tern restarts or Project closes. Plan model overrides per Run, not per project; not a config change. The underlying architecture is still open; see below.

### Day-job scenario and policies

Andy needs to work through Jira tickets **one at a time**. A Jira ticket becomes an epic in Kata, broken down with OMP into executable children. He wants to keep the general backlog stopped, run this epic, work in isolation and offer **one ordinary merge request per Jira ticket** for team review. Do not infer that he asked to build a new Jira connector or edit Jira automatically. The prototype uses `WEB-142 · Account recovery`, a fictional ticket, to exercise this.

Publication policy belongs to the work, **independent of manual vs continuous execution**. Specify project defaults and allow ticket/epic overrides. Opt in to epic integration even for the continuous loop. Show the effective plan and branch in the normal inspector's Publication section, with Edit even if not dispatching. Show useful inheritance or frozen state. **Do not show the redundant word “Override”**; this was the last requested refinement. Model/worker selections are Run-only. Freeze resolved publication targets for started work. An active epic integration boundary cannot be bypassed by silently redirecting one child to main.

| Proposed integration | Proposed publish | Effect |
| --- | --- | --- |
| `issue` | `merge` | Each verified issue lands directly; personal-project default. |
| `issue` | `merge-request` | One merge request per issue. |
| `epic` | `merge` | Children integrate on a shared epic branch; merge that branch to main as a unit. |
| `epic` | `merge-request` | Children integrate on a shared branch; one merge request for the complete epic. |

Use exactly **`issue`**, not `individual`; **`epic`**. Rename current `publish: "local"` → `"merge"`, `"pr"` → `"merge-request"` in the eventual design/config. Andy knows this requires a config update. Do not change the real config yet. Provider-neutral language does not itself add backend support for other forges. Separate opening a merge request from **auto-merge**, especially for team review. Proposed work example: `{"integration":"epic","publish":"merge-request","autoMerge":false}` with branch `feature/WEB-142-account-recovery`. `autoMerge` and branch metadata schema are proposed; the prototype's JS field names are not a persisted API. No config migration. Fail clearly on unsupported values; Andy handles any project or config regeneration. Never remove or reset existing user data.

A child can be resolved against its intended integration branch while the epic is still in progress. Show integrated children separately from the epic's publication status. Awaiting approval ≠ Awaiting merge. Close the epic only once final publication is confirmed. Establish explicit rules for branch creation/base, updating, nested epic inheritance, conflicts, checks against the right target, approval and rejections, remote reconciliation, branch cleanup, and preserving partial work on stop. These implementation details haven't been settled by the visuals.

## Status, activity and attention

Keep three independent concepts. Don't make a new queue column for every agent stage or assume a ticket is actively running just because of saved metadata.

| Concept | User-facing meaning |
| --- | --- |
| Ticket status | **Backlog / To do / In progress / Blocked / Closed**. Closed replaces Done as the umbrella, because not every closure delivered work. |
| Activity | What is happening now, including waiting sub-states of In progress. Use Implementing instead of Generating and Reviewing instead of Evaluating. |
| Attention | A durable human decision/intervention, not a replacement status. Needs you is a filtered collection, not all Blocked tickets. |

Activity vocabulary: Implementing; Awaiting review → Reviewing; Awaiting revision → Revising; Awaiting verification → Verifying; Awaiting fix → Fixing; Awaiting rebase → Rebasing; Awaiting approval; Awaiting merge → Merging. **Not** “Awaiting PR merge”. Review found a requirements/implementation problem → revision. Failed automated check → fix. Merge conflict → rebase. “Changes requested” is a review event/history outcome, not another top-level status. A waiting state need not have a live worker. Verification may also run during implementation. Internal generator/evaluator role names can stay. Preserve the reason that caused a working attempt.

Use Kata's native data first. The proposed optional **`work.status_reason`** is a typed, status-specific reason **only for information not already present**, not free text (`status_note`) or a second copy of Kata state. Example reason sets: internal `rejected` → `review`, `verification`, `conflict`; `blocked` → `question`, `retry_limit`, `budget`, `stuck`, `approval`. Validate against status, replace/clear on transition, retain history. Derive dependency blockers from open Kata relationships. Use Kata's actual closure reasons `done`, `wontfix`, `duplicate`, `superseded`, `audit-no-change`. Communicate Done, Won't fix, Duplicate, Superseded, No change needed. Count all **resolved** children for progress without claiming they all shipped. Keep freeform context/messages separate. Exact internal reason enumeration and migration are engineering choices still to settle.

Current repo distinction: `work.status` values `triage`, `ready`, `building`, `review`, `reviewing`, `rejected`, `approved`, `blocked`; `work.status_before` supports returning from a hold; `work.attention` (`ok`, `needs-human`, `stuck`) and `work.attention_msg` are separate. Kata can exclude a `ready` issue with an open predecessor. `stuck` is a blocker reported by an agent without a structured question. Expired claims can require human attention even if the underlying status hasn't changed. Don't hide those during normalization. Claimed/released work and guarded files have existing conditional-write and trust rules. Consult `src/issues/status.js`, `src/issues/handoff.js`, `src/issues/questions.js`, `src/issues/reply.js`, `src/loop/waiting.js` and `docs/loop.md`.

## Agent interactions

**Transient interaction vs durable hold:** a live OMP `ask` stays In progress. It is Tern's attention mechanism, **not** a Roundhouse Needs you item. A worker interaction or approval while live should be reachable via Tern/sidebar without double-counting. If the ask times out, write the structured question to the issue, block it, mark human attention, end the worker and offer the saved question in Roundhouse. The current `ask.timeoutSeconds` default is 600; zero skips the live wait. Some of this already exists. Preserve the decision even if the worker is gone. Dependency waits, slot waits, provider waits and routine automatic retries don't themselves require human attention. See `docs/configuration.md` and `omp/extensions/one-shot.js`.

**Discuss vs Run:** Discuss is a conversation with the user's interactive agent; Run authorizes autonomous execution. A candidate Discuss flow uses a short editable dialog, suggested adjacent same-project Dojo agent, explicit selector when several are available, qualified ticket reference, title, status, concise reason and the user's question. Prefer retrieving current authoritative details from Kata over dumping an entire thread. Proposed support for multiple selected issues, with Copy reference as fallback. Never accidentally send to a Roundhouse worker. Confirm the destination and allow editing before **Send**. Tern's `cx.agents:ask` queues/submits a prompt; it is **not** an unsent draft. No keystroke injection. Inserting without sending is a separate unverified capability. [Original concept](sketches.html#discuss) uses the old workspace name.

**Parked workers:** desired outcome, not proven architecture. Andy almost never switches into workers unless a live interaction needs him. Avoid visible tab proliferation. Ideally launch parked, continue to report activity and notify, let the user reveal any worker on demand, return it to the background without disturbing Dojo, clean up on success and retain failure diagnostics. Check creation without tab flash, agent discovery and prompt delivery while parked, reveal and re-park, named session placement, multiple windows, process exit reporting, owner recovery and Tern restart. `src/loop/tabs.js` currently starts tabs/sessions, enumerates tab blocks and waits for exits. A parked pane has no tab; don't confuse it with a dead worker. Pinned window API supports `park`, `unpark` and listing parked panes. The installed CLI's `new` help did not prove a parked terminal launch flag. Treat this as a separate investigation rather than blocking the visual design.

## Engineering notes

### Existing versus proposed

- Current `plugin.toml` declares the **one** `roundhouse.loops` block with `fullscreen = true`, UI entry `dashboard`. The existing block has an internal rail, Overview tiles/project cards, tabs, sheets, a dock and global actions. It is not the approved new design. Keep existing functionality available, not necessarily that layout. The Project block is a new non-fullscreen surface. Dashboard can retain the fullscreen role. Avoid another plugin package just for Project.
- `tern/host/main.luau`, `tern/host/dashboard.luau` and related host modules provide models/actions; `tern/window/main.luau`, `tern/window/block.luau`, `tern/window/surfaces.luau` own mounting and window behavior. `tern/ui/dashboard/` has current `main.luau`, `dashboard.css`, `issues.luau`, `issue-sheet.luau`, `board.luau`, `needs.luau`, `sessions.luau`, `session-sheet.luau`, `feed.luau`, `forms.luau`. `tern/ui/shared/rows.css`, `tern/ui/sidebar/` and `tern/ui/indicator/` serve existing ambient surfaces. Scope CSS to each mount so dashboard work cannot break the sidebar.
- Keep Lua thin. `src/tower/tower.js`, `src/tower/tower-view.js` and related `src/tower/` modules supply data. Reuse the watch/model path, bounded messages, keyed rendering, revision checks, pending/busy handling and host validation rather than new independent pollers. Design per-instance subscriptions and focus/drafts when more than one Project block is open. Check existing module-loading constraints and manifest limits (including 256 KiB notes, startup budget, CSS/entry/module limits) before deciding what to share.
- Current picker, lifecycle and safety: `src/loop/loop.js`, `admission.js` (`makeFill`), `next.js`, `dry-run.js`, `runs.js`, `tabs.js`, `worktrees.js`, `intake.js`, `main-check.js`, `landings.js`. Publishing: `src/publish/merge.js`, `verify.js`, `pulls.js`, `approve.js`. See `docs/cli.md`, `docs/loop.md`, `docs/configuration.md`, `docs/trust.md`, `docs/files.md`, `docs/sources.md` and `docs/development.md`. Do not change prompts, guarded config or policy just to make a mock work.
- There is **one loop owner per repo** with lock/token/recovery/control semantics. Don't spawn competing full loops. Proposed implementation: one coordinator per repository with continuous scheduling enabled or disabled plus bounded issue/epic scopes, all feeding one existing execution engine. It's a proposal, not a requirement to build another daemon. A scope needs unique identity, durable ownership, independent pause/stop/limits and restart semantics. Don't let stopping one kill another. Shared budgets, admission checks, collision detection, verify and publish locks still matter. Clarify how unrelated intake, after-landing edits, repair work and scheduled tasks behave when only scoped work is authorized.
- `roundhouse next --queue` and `--dry-run --slots N` are useful starting points. Ready is not necessarily safe to launch. Existing Slots updates are persistent; temporary capacity and manual Runs require new lifecycle support. Existing `publish: local/pr`, PR tracking, merge train, verification cache and records depend on current assumptions about `main`; don't accidentally merge separate epic branches together. Reuse existing model routing and role overrides; don't bypass presets/budgets. Test unsupported legacy configurations without rewriting them.

### Tern capabilities checked during exploration

The pinned SDK snapshot in this checkout was `test/tern/tern-0.9.55.d.luau` (some earlier references say `test/luau/`; the test tree moved during this conversation, so verify paths in the current checkout). `docs/block.md` describes the minimum Tern version. Recheck before implementation.

| Capability | Reference in the pinned snapshot | Caveat |
| --- | --- | --- |
| Pointer/double-click, overlays, anchored menus, split panes, drag/drop | Near lines 36, 85–104 | Use native focus and escape behavior. Don't infer safe task mutation from DnD support. |
| `PaneUI.canvas` | 124–134 | Retained rectangles, paths, text, transforms, clipping, theme inks, hit and hover IDs. Layout, zoom and routing still need design/verification. |
| Agents | 1216–1232, 2474 | `list`, `get`, `start`, `ask`; native OMP TSP submission, sendability, queue/errors. Verify real interactive target identity. |
| Pane placement, parked deck and plugin blocks | Near 2308, 2347–2351, 2485 | Park keeps program alive. Unpark places next to focus. Not proof of worker lifecycle compatibility. |
| Tern kit | 2616–2653 | Native fields, tabs, breadcrumbs, pickers, charts, tooltips, selects, toggles, slider and sortable/selectable tables. Existing keyed `kit.view` and CSS container queries are relevant. |

### Prototype and verification boundaries

Both prototypes share local preference assets. Their illustrative projects, CSS palette, OMP text, graph drawing, simulation buttons and model choices are not production contracts. Reload resets the samples. Browser checks do not prove locking, admission, persistence, branch isolation, agent delivery or native rendering. Never ship the simulation toolbar, hardcode Ballast, or preselect WEB-142 in production.

Try these paths before drawing conclusions:

1. Select **WEB-142 · Account recovery**. Use **Run epic…** beside Discuss, set two workers and optional models. Edit publication then return. Confirm to see the same tree and inspector update with the regular loop still 3/3. Advance the sample through external template approval, team approval, merge and History. Reload to retry. Select an eligible leaf for Run issue. Use the Run menu to pause/resume, change workers and stop.
2. **Issues → View**: try Tree/List/Board/Graph and presentation settings. Narrow mode via Dojo. Select *Restore windows after a crash* to see comments and history, or use Needs you for the question and proposal. The approved graph appears via View, not a global graph or style toggle.
3. In Graph, inspect and open **Window restoration → Session layout**. Follow an external reference, Back, select a card and Link, choose the other endpoint and flip direction. The dashed link from Session layout to the unsaved-documents issue represents multiple selectable pairs. The plain project sketches predate this refinement.
4. **Queue**: check ranks, collisions and boost choice; **Needs you**: try the three sample holds and observe requeueing. Run these from a fresh reload if other sample decisions have changed eligibility.
5. In Dashboard, expand Ballast, accept **+3 more?** and advance through retirement. Start Atlas while its two manual workers run. Compare Culora with no workers. Open a session, use Manage and All loops, and check that the right column remains global. Try the cog and **Manage → Project settings → More settings**.

Design studies were exercised in a parked Tern browser in light and dark, regular and narrow modes. Recent checks included model selections surviving edits, manual dispatch while slots were full, pause/resume/stop, simulated dependencies, merge approval and retained history, both edge directions, indirect pair selection/removal, duplicate/cycle refusal and Board regression. These were **browser prototype checks only**, not production tests. There is no production migration or deployment to verify yet.

### Working safely in this repo

- Read the currently applicable repo and user instructions on resume. Bun scripts, no dependency install or build needed for these HTML files. Use Tern's own browser block for browser work (`tern browser --help`), a parked block owned by `$TERN_PANE`, wait until loading finishes and close only blocks you opened. No Chrome relay. If unavailable, follow the active instructions about asking for a Tern pane. Use illustrative data and don't operate live sessions for a design exercise.
- Never run the real loop, claim real issues or initialize the real Kata project to test. Never install, link, reload or remove plugins in Andy's Tern. When implementation is authorized, use the in-process loop fixtures, isolated temp repos, fake Tern SDK and designated isolated real Tern smoke test per repo instructions. At handoff the test paths included `test/tern/run.js`, `test/integration/tern-plugin-smoke.test.js`, `test/support/loop-fixture.js`, `test/check.js`. Check scripts/filters before running; some auto-loaded examples used older paths. Real plugin verification is a later step, not needed just to view a prototype.
- Production changes should reach callers, tests, fixtures and matching CLI/config docs. Guarded files such as `AGENTS.md`, `.roundhouse.json` and `.omp/` need the human proposal/approval process where required. Don't commit, file Kata tickets, change real settings or touch running loops based solely on this handoff.

## Approved implementation boundaries

The [execution decisions](implementation.md#approved-execution-decisions) govern implementation. A manual epic follows live descendants, not a frozen ticket list. Its outer publication target remains fixed. Refuse overlap, share budget and safety checks, drain on stop and never publish partial work. Keep visible tabs if the parked lifecycle cannot be proven. The owner, not a worker, may regenerate old configs.

The most reliable test of any proposed addition: **Can Andy immediately tell how to get here, what work it applies to and what happens when he acts?** A separate Run screen failed that test. Keep familiar actions on the thing being operated on.
