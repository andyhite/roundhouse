# Standalone parity matrix

The “today” columns describe the [S01 baseline](README.md#cutover-baseline). Proposed commands are design targets, not installed features. Both OpenTUI views exist (S19: `roundhouse dashboard`, `roundhouse project [name]`, with navigation and stale banners). The Dashboard operates (S20: section 1's table, folds, sort, session rows, rails, footer, Find, actions menu, launch preview, Retry, reorder, add, remove, Set up and All loops, through the daemon; S23a: Project settings through `projects set --revision`, Sync now through `sync --checkout`, Update available with All loops → Restart outdated, and Reconnect); the Project view's issue browser and inspector (S21: layouts, search, View options, comments, labels, dependencies and publication), its Queue, Runs, capacity boost and Needs you answers (S22), and its answers to live agent questions, Unblock with agent and Plan with agent (S23d: `answer`, and `unblock`/`plan` in the foreground with the view suspended) run the Tern block's commands; both views' session details, transcript, steer, permission, reveal and next waiting agent (S23c: `i`, `w`) run `roundhouse agent` with `--checkout`; the Settings page (S23b: section 3 and section 2's Project settings page and Configured automation rows, `,` from either view) runs `roundhouse config` and `task run`, bound to the project with `--checkout` and, in the terminal page and the Tern block's alike, each write and removal bound to the reviewed value with `--rev`. Dashboard rows, Find results and Needs you open their exact Project destination, or as far as they can with why (S23e). Every non-native row of sections 1–4 has a [tested path](#tested-paths), and the Dashboard's shared fixture drives both views. Sources: [block.md](../block.md), [cli.md](../cli.md), [redesign](../redesign/README.md).

**Rule:** every operational action has a CLI path. Clients use the same daemon. Native layout and focus are [Tern extras](#native-only-tern-extras).

Commands omit the `roundhouse` prefix where clear. “None” in the proposed column means reuse today's operation, except where explicitly native-only. New spellings are proposals. Project names must resolve uniquely; paths and validated checkout IDs disambiguate. Preserve existing CLI flags and output contracts unless an explicit migration is documented.

## 1. Dashboard

| Tern action | CLI today | CLI proposed | TUI (`roundhouse dashboard`) |
|---|---|---|---|
| Read all projects (rows, slots, Ready, Main, Today, sessions, Needs you, Activity) | `roundhouse tower --watch` (internal, plugin-only); per project `status --json` | `roundhouse projects status --json [--watch]` documented over the daemon | Table with the same columns; sort by column; fold rows |
| List / add / remove / reorder | Internal setup helpers; list lives in Tern KV | `projects list`, `projects add <dir>`, `projects remove <name>`, `projects move <name> --before <other>` | Add project, reorder and Remove dialogs; removal keeps history |
| Display name, checkout path | None (plugin-owned) | `projects set <name> --display-name … \| --path …` | Project settings… dialog |
| Regular slots (persisted) | Running loop: `roundhouse --slots N`. Persisted count: plugin only | `projects set <name> --slots N` (saves; applies to a running loop) | Project settings stepper |
| Start loop (slots + launch preview) | `run --session <name> --slots N`; `--dry-run [--slots N] --json` | `start [--host headless\|tern] [--slots N]`; `projects set <name> --host …` saves a preference | Show effective host, slots and preview |
| Stop (Drain / Stop now) | `roundhouse --stop [--now]` | None | Stop… dialog |
| Restart | Block composes stop and start | `restart` preserves host, slots, pause and Run state | Restart… dialog |
| Pause / Resume | `roundhouse --pause`, `--resume` | None | Project menu |
| Retry after failed start | `run --session <name> --slots N` (reads `start-error.json`) | Failure state in `projects status --json` | Quick control **Retry** and the full error under the row |
| Set up and recover | `init [--check <cmd>] [--project <name>] [--worktrees <path>]`; `init --reconnect <uuid>` or `--new`; `state-dir`; `upgrade` | Reuse checkout validation; keep diagnostics read-only and migration explicit | Set up… dialog with files and recovery instructions |
| Sync now | `roundhouse sync [--json]` | None | Project menu (only with a `source`) |
| All loops: start / restart / stop active | Loop over projects | `start\|restart\|stop --all` with exact target preview and confirmation | All loops menu; show per-project results |
| Update available | Block compares running and installed code | `version`, `update --check`, `update`, `projects status --json` | Distinguish install from restarting outdated loops |
| Needs you / Activity | `roundhouse waiting`; `$(roundhouse state-dir)/feed.jsonl` | Aggregated across projects by the daemon | Right panel; Enter opens the exact destination in `project`: a request selected in its Needs you, an Activity row's issue (an approval's waiting request), a session's issue with its details; one no longer there opens as far as it can and says why |
| Stale / offline / Reconnect | None | Daemon connection state in the status stream | Banner, disabled controls, Reconnect |
| Quick find (project, sessions, queued, held) | `roundhouse next --queue` per project | None; the TUI filters the aggregate | Find picker; a result opens like its Dashboard row |
| Status line, toasts, sidebar, indicator | See native-only | Live updates through `projects status --json --watch` | Footer and in-app notices; no second OS notifier |

## 2. Project view (`roundhouse project [name]`)

| Tern action | CLI today | CLI proposed | TUI |
|---|---|---|---|
| Issue browser: Tree, List, Board, Graph; search; View options | `roundhouse issue <id> --json`; `next --queue`; `projects status <id> --json` (the Project scope's `issues`: tree, queue, Runs, boost, from the daemon); kata for lists | None: the Project scope's view is the list model | Four layouts; View options kept in client state |
| Queue: Up next, In flight, Held back | `roundhouse next --queue`; `status --json` | None | Queue destination |
| Capacity boost | `roundhouse --boost --batch\|--keep --expect … --plan …`; offer in `status --json` `boost` | None | Offer above the queue; confirm the exact plan |
| Inspector: Issue, Comments, History | `issue <id> --json`; `history --json`; `status --json` | None | Preserve Markdown descriptions, long content and keyboard navigation |
| Criteria and evidence | `issue <id> criteria --json`; `issue <id> findings --json`; evaluator-only `issue <id> finding` | Preserve existing commands, attempt checks, retry IDs and manifest validation | Show counts and expandable findings by round, commit, evaluator attempt and evidence, distinguishing stale results and earlier review history. No evaluator impersonation. |
| Comment / reply | `issue <id> comment -m <text> [--reply c:<handle>]` | None | Comment field; drafts per issue |
| Labels | `issue <id> label add\|rm`, `issue --labels` | None | Label chips |
| Dependencies (Graph Link) | `issue <id> blocked-by add\|rm` | None | Link flow on the Graph |
| Publication editor | `issue <id> publication --rev … [--integration] [--publish] [--auto-merge] [--branch]` | None | Edit beside the Publication summary |
| Run issue / epic | `run [--session <name> \| --host headless] --issue <id>` or `--epic <id> [--workers N]`; models via flags. A running loop takes it on its own host (another explicit host is refused); with no loop: `--session` or `--host`, else the saved host, else headless; a saved `tern` asks for `--session` (S17). `--owner` refuses a Run decided under another loop | None | Run dialog: scope, workers, models, Publication |
| Run controls | `roundhouse --run <id> --pause\|--resume\|--workers N\|--stop --confirm [--revision] [--owner]` | None | Manual Run dialog; Stop Run asks first |
| Decisions: answer a question, unblock | `reply <id> [-m] [--hold] [--accept] [--budget]`; `waiting` | None | Answer… dialog; send only against the shown `hold` |
| Decisions: proposals | `approve <id> --patch <sha256>`, `--reject -m`, `--show` | None | Approve… and Reject… name the patch digest |
| Live agent question | `roundhouse answer <run id> --ask <ask id> [--generation <g>] [--checkout <uuid>] -m` | None | **Answer waiting agent…**: Needs you's Agent question, sent only against the ask and generation shown (never while the generation is unknown); a replaced ask is refused and the sheet rebinds to the new one with an empty answer, the old draft kept apart and moved in only by **Use your earlier answer**, then Send (S23d) |
| Guided unblock / plan | `unblock <id>… \| --all`, `plan <id>`: interactive omp in the caller's terminal (exit 2 without one); `--tern` opens the Tern tab the block uses (S17) | None | Suspend the TUI for the foreground conversation (`--checkout <uuid>`); restore it afterward with its selection and drafts (S23d: `u`, `U`, `P` on Needs you) |
| Discuss / Dojo | None (Tern-only: sends through Tern's agents API) | None | Native-only |
| Project settings page | `roundhouse config view <dir> --json`; `config set\|unset --project` | None | Settings page: categories, filter, drafts, Reset |
| Configured automation: add, edit, run now, remove | `config set tasks.<name>.*`; `roundhouse task run <name> [--force]` | None | Existing Tasks settings section, not an Issue's implementation steps |
| Per-session details (host, cost, history) | `history --json`; `status --json`; `agent show <attempt> [--json] [--checkout <uuid>]` (S16; a finished attempt from the log, with its recorded handoff) | None | Details dialog (`i`): host, state, generation, cost, handoff, the issue's attempts, each action's command or why; reveal only on capable hosts |

## 3. Settings

| Tern action | CLI today | CLI proposed | TUI |
|---|---|---|---|
| Global settings (user config) | `roundhouse config [--user] [--json]`; `config view --json`; `config set\|unset --user <key> <value>` | None | Settings page reachable from the dashboard |
| Project settings | `config set\|unset --project`; one commit on `main` | None | Same page, project scope, **Back** to origin |
| Routing on/off | `config set --project route '{…}'`; `config set --project route null` | None | Four fields, **Turn on routing** and **Turn off routing** |
| Values: `--text` fields, Reset, validation | `config set --text`; `unset`; the loop's own refusal | None | Draft with Save and Revert; refusal shown in place |
| Loops read settings at start | Output says so when the loop runs; `status --json` `settingsChanged` and `projects status` "settings changed: restart to apply" (`settings.restart`) while a running loop started with other settings (S17) | None | Note under the title with Restart |
| Plugin-only toggles (sidebar, indicator) | Not CLI | None | Native-only |

## 4. Sessions and loop-adjacent actions

| Tern action | CLI today | CLI proposed | TUI |
|---|---|---|---|
| List sessions, state, cost | `status --json`; `history --json`; `costs --json` | None | Dashboard session list; Project History |
| Session handoff | `handoff <run-id> --json` with stdin outside managed OMP; native tool inside | Preserve shared validation and managed-shell refusal | Display the recorded result; never act as the agent |
| Live or historical session | Native OMP pane, session metadata | `agent list`, `agent transcript <attempt> [--follow]`, `agent question <attempt> --ask <id>`, `agent open <attempt>` on supported hosts | Read transcript; show a live question's words and choices as inert text; reveal native session where available |
| Steer, permit or deny | Native OMP interactions | `agent steer <attempt> -m <text>`; `agent permission <attempt> --request <id> --allow-once\|--deny` | Separate actions scoped to capability and exact request, never ordinary answers |
| Next waiting agent | Tern focus API | Filter `agent list` by waiting state | Jump to waiting session, distinct from Kata decisions |
| Check times, doctor, cleanup, evidence prune | `checks`, `doctor`, `cleanup`, `evidence prune` | None | Dashboard extras only if the backlog adds them |

## Tested paths

Each non-native row of sections 1–4 and the test that drives it in a terminal view. In-process tests are under `test/apps/tui/` (keys and decisions on the shared views); PTY tests are under `test/integration/` (`bin/roundhouse` in a real terminal against a daemon in the test). `test/support/dashboard-fixture.js` (running with a Run worker and a partial cost, paused, stopped, failed, stale, and empty or crowded) drives the Dashboard and, through `tui.test.js` "the fixture's every state in both views", the Project view of each state, wide and narrow.

| § | Row | In-process | PTY |
|---|---|---|---|
| 1 | Read all projects | `dashboard.test.js` "every state's row", "rows: sessions under their project", "sorting by a column" | `tui.test.js` "wide then narrow", "empty", "the fixture's every state in both views" |
| 1 | List / add / remove / reorder | `dashboard.test.js` "each control the menu offers sends its own op", "keys: Space folds, s sorts, [ ] reorder" | `tui.test.js` "an action in one client shows in another" (reorder) |
| 1 | Display name, checkout path; regular slots | `dashboard.test.js` "Project settings… opens on the registry's member", "a save runs projects set" | `tui.test.js` "Project settings, Sync now and Update on a real registry" |
| 1 | Start loop (preview) | `dashboard.test.js` "a start's preview runs in the project's checkout", "a preview whose slots, host…" | `tui.test.js` "a start's preview that answers late is dropped" |
| 1 | Stop, Restart, Pause / Resume | `dashboard.test.js` "each control the menu offers sends its own op", "keys: a opens the menu, Stop…" | `tui.test.js` "an action in one client shows in another" (pause); `tui-settings.test.js` (Restart from the note) |
| 1 | Retry after failed start | `dashboard.test.js` "a project's menu offers what its view enables" | `tui.test.js` "an action in one client shows in another" |
| 1 | Set up and recover | `dashboard.test.js` "Set up sends the project's id" | `tui.test.js` "Set up stays bound to its project" |
| 1 | Sync now; Update available | `dashboard.test.js` "Sync now: only in the menu of a project with a source", "Update available" | `tui.test.js` "Project settings, Sync now and Update on a real registry" |
| 1 | All loops | `dashboard.test.js` "All loops previews exactly the projects", "a 30-project preview at 80×24" | `tui.test.js` "All loops acts on exactly the previewed set", "All loops at 80×24 with 30 projects" |
| 1 | Needs you / Activity (exact destinations) | `dashboard.test.js` "what each row opens"; `state.test.js` "opening a Dashboard row's exact destination" | `tui-project.test.js` "Enter on a Dashboard Needs you row" |
| 1 | Stale / offline / Reconnect | `dashboard.test.js` "Reconnect: r on the Dashboard" | `tui.test.js` "banners say what may be stale", "Reconnect: with the daemon killed" |
| 1 | Quick find | `dashboard.test.js` "Find picks projects"; `state.test.js` "Find opens its result's destination" | — |
| 1 | Footer and notices | `dashboard.test.js` "the rails and footer" | `tui.test.js` "wide then narrow" (no desktop notifier) |
| 2 | Issue browser, search, View options | `browser.test.js`; `state.test.js` "View options edit a draft" | `tui-project.test.js` "wide: inspect…", "narrow: the inspector is a page" |
| 2 | Queue; capacity boost | `work.test.js` "the Queue lists the boost on offer"; `state.test.js` "a stale boost" | `tui-project.test.js` "Queue, Runs and Needs you" |
| 2 | Inspector: Issue, Comments, History; criteria and evidence | `inspector.test.js` "issue tab", "criteria open in place to findings by round", "comments", "history" | `tui-project.test.js` "the inspector scrolls by line" |
| 2 | Comment / reply; labels; dependencies; publication | `state.test.js` "a comment draft is kept per issue", "Reply targets the selected comment", "Graph: Link refuses a cycle", "the publication editor" | `tui-project.test.js` "wide: inspect, comment with a kept draft, label, a stale publication refused, a cycle refused" |
| 2 | Run issue / epic; Run controls | `state.test.js` "a Run with scheduling off", "a stale owner or revision"; `work.test.js` "R finds the Run's controls" | `tui-project.test.js` "Queue, Runs and Needs you", "with no loop running and a saved tern host" |
| 2 | Decisions: answer, proposals | `state.test.js` "a changed hold and an answered request", "an outdated patch" | `tui-project.test.js` "Queue, Runs and Needs you", "a Run start, a Run's control, a reply and an approval are refused" |
| 2 | Live agent question | `state.test.js` "a live agent question: Send carries the ask" | `tui-project.test.js` "a live agent question: an answer to the ask shown is sent once" |
| 2 | Guided unblock / plan | `state.test.js` "u, U and P hand the terminal" | `tui-project.test.js` "Unblock and Plan with agent hand the terminal to omp" (exit 1, Ctrl-C, can't start: terminal restored) |
| 2, 3 | Settings page (project and global), Tasks, routing, values, restart note | `settings.test.js` | `tui-settings.test.js` (all three); Tern block: `test/tern/` settings cases |
| 2, 4 | Session details, history, handoff | `agents.test.js` "i opens the details"; `inspector.test.js` "history" | `tui-agents.test.js` "details: host, generation and Reveal", "a finished attempt from the History tab" |
| 4 | List sessions, state, cost | `dashboard.test.js` "rows: sessions under their project" | `tui.test.js` "wide then narrow" |
| 4 | Live or historical session | `work.test.js` "a live question's own words and choices" | `tui-agents.test.js` "the transcript follows new lines" |
| 4 | Steer, permit or deny | `agents.test.js` "a steer is bound to the generation", "a permission is sent against the request" | `tui-agents.test.js` "a steer is refused while a question is open", "a long permission request at 80×24" |
| 4 | Next waiting agent | `agents.test.js` "the next waiting agent" | `tui-agents.test.js` "w opens the next waiting agent" |
| 4 | Check times, doctor, cleanup, evidence prune | — (CLI only: the backlog adds no Dashboard extra) | — |

Across the views: a resize or a daemon reconnect keeps each page's navigation and never retargets a dialog (`state.test.js` "Tab cycles the regions"; `tui.test.js` "Dashboard → Project → Back", "Reconnect"; `tui-project.test.js` "a comment dialog keeps its issue and draft from wide to narrow", "a daemon restart under an open dialog"); an unavailable destination says why (`state.test.js` "each unavailable destination opens as far as it can"); a direct `roundhouse project` exits on its own (`tui.test.js` "project NAME exits on its own", "project NAME opens it alone").

## Native-only Tern extras

The standalone client doesn't replicate these (Tern UI affordances):

- Dojo and Discuss: select a native conversation and send issue context. CLI users can retrieve the same issue context with `issue <id> --json`.
- Show tab, Next waiting agent focus, Open Project Beside, split panes, tabs.
- Sidebar, status-bar indicator, overview and window status integration.
- Command lenses (the table drawn for `next --queue` and `waiting`).
- Palette commands and Tern keybinds. The TUIs get their own keymap.
- Block reload and session restore, Tern session naming for new agents.

## Cross-client acceptance scenarios

1. **Pause everywhere.** Pause from the CLI. Within one refresh, the dashboard and Tern show **Paused** and offer **Resume**.
2. **Stale answer.** Replace a question while an Answer dialog is open. Refuse the old ask ID and retain the draft. Separately reject an outdated Kata hold on `reply --hold`.
3. **Failed start.** A bad model leaves `start-error.json`. All three clients show **Failed** with the same message; Retry works in each; the plugin doesn't retry by itself.
4. **One Run owner.** Start an epic Run from CLI, change workers in Tern and reject a TUI control carrying the old revision. Show one updated Run everywhere.
5. **Boost drift.** Take a boost from `project` after the queue changed. `--boost` refuses with `No slots added: <why>` and the TUI shows the new plan to confirm.
6. **Settings round trip.** `config set --project limits.rounds 3` in a shell shows in the TUI and in Tern without a reload. A TUI edit shows in `config --json`. Both leave one commit on `main`.
7. **Registry.** `projects add` from the CLI lists the project in the dashboard. A rename in the TUI changes what Tern calls it and moves no checkout.
8. **Daemon down.** Kill the daemon. Each client shows its stale state with controls disabled. Reconnect restores the same rows; no loop is stopped.
9. **Proposal digest.** Approve in the TUI with a stale digest. The command refuses and keeps the proposal, as `approve --patch` does.

## Implementation plan visibility

The proposed plan and Task reads below are deferred, not standalone acceptance requirements. Criteria and findings **are** shipped (section 2). Preserve `roundhouse plan <id>` for tracker planning and `roundhouse task run` for configured automation. Never route a Task to a command that starts work.

| Proposed CLI (prefix `roundhouse`) | Shared projection and Project interaction |
| --- | --- |
| `issue <id> plans --json` | Issue inspector: implementation and verification plans separately, with role, revision, current round, progress and outstanding work. Prior rounds remain inspectable. |
| `issue <id> tasks --role generator --json` | List stable Task IDs, status, owner, active delegates, progress, findings, evidence and unfinished work. Support evaluator filtering too. Distinguish last known owner from live presence. |

Serve persisted detail even without a connected harness or native todo support. Explicitly distinguish unavailable, stale, empty and unsupported live detail. The CLI, Tern and OpenTUI read the same projection. Keep edits agent-managed; any future operational UI action needs an equivalent authorized CLI path.

Dashboard may summarize current step or verification progress on the existing Issue/session row. Never add Task workers to slot counts, count Task children as deliverables, or equate a completion fraction with readiness to publish. Keep Queue, Board, Tree, Graph, dependency edges and Epic totals about deliverables. Link summaries to the specific Issue, role and round in Project.

**Future parity checks:** after a generator replacement, show the same Task IDs and outstanding work from CLI and Project. After rejection, keep the evaluator's findings separate from the generator's revisions. A checkbox toggle cannot turn a failed result into a pass; a disconnected delegate cannot appear active from persisted ownership alone.

## Notable gaps

- **Project registry:** the internal `project` helpers already discover, bind, validate relocation and set up checkouts. Membership, ordering, display names and saved slots still need shared `projects` operations.
- **`tower`:** the aggregate read is undocumented and plugin-bound. It needs a documented, daemon-served schema before clients depend on it.
- **Restart, Update available, All loops:** `restart`, `start|restart|stop --all` and `projects status --json` cover them; installing an update has no CLI form yet (S26). The Dashboard names the loops still running older code and restarts just those (All loops → Restart outdated).
- **Live session view:** `agent transcript <attempt> [--follow]` reads a session's output outside Tern, and both terminal views show it (S23c); attaching to the native session stays `agent open` on hosts that can reveal one.
- **Start without Tern:** `start`, `run` and `run --issue` reach the headless host with no Tern (S15, S17); `init` and `doctor` treat Tern as optional.
- **Agent-tab commands** (`unblock`, `plan`) run omp in the caller's terminal; `--tern` keeps the block's tab (S17).
- **Issue list for the Project pane:** `projects status <id> --json` serves the Project scope's issue tree, queue and Runs from the daemon; the TUI's layouts (S21) draw from it.
- **Daemon events:** Activity and toasts come from the plugin's watcher and Tern events; the daemon needs an event stream.
