# Command line

Part of the [Roundhouse README](../README.md).

- [Commands](#commands): every `roundhouse` form, then each command's details
- [Environment](#environment): the variables the tool sets and reads
- [What `doctor` checks](#what-doctor-checks)
- [omp commands](#omp-commands): the slash commands for your own omp sessions

## Commands

The block covers day-to-day use. These commands are for scripts, other terminals and running without Tern's UI.

| Command | Does |
|---|---|
| `roundhouse status [--json \| --watch [--interval SECONDS]]` | Read-only report: active and pending sessions, main's check, publications whose push failed or never finished (with the retry command), recent outcomes with their push outcome and costs, the [budget](configuration.md#budget) of the running run and of each issue listed, plus what a running loop shows now. [Details](#roundhouse-status). |
| `roundhouse history [--sent-back] [--limit N] [--json]` | Finished sessions, newest first, with their handoffs, push outcomes (`publish`), models and costs. [Details](#roundhouse-history). |
| `roundhouse checks [--json]` | Read-only: how long this project's checks take, from the record `roundhouse verify` keeps (`.git/roundhouse/times.jsonl`, see [Check times](loop.md#check-times)). [Details](#roundhouse-checks). |
| `roundhouse costs [--since <N>d \| <YYYY-MM-DD>] [--by day\|role\|tier\|model\|issue] [--json \| --csv]` | Read-only: what finished sessions cost, from `.git/roundhouse/log.jsonl` alone. [Details](#roundhouse-costs). |
| `roundhouse doctor [--json]` | Read-only report on whether this repo is ready for the loop and what needs you, failures first, each with one manual next step. Exits 1 when something needs fixing. See [What `doctor` checks](#what-doctor-checks). |
| `roundhouse cleanup [--dry-run] [--remote] [--json]` | Remove what closed issues and [worktree tasks](tasks.md#worktree-tasks-commit-on-a-branch) left behind that `doctor` lists as safe (the same findings): worktrees whose folder is gone or whose HEAD is in `main` with nothing uncommitted, then local branches that are in `main`. [Details](#roundhouse-cleanup). |
| `roundhouse evidence prune --older-than <N>d [--run] [--json]` | Remove the evidence the loop kept as kata attachments from issues closed more than `N` days ago: each file is unlinked and its Docbank document moved to Docbank's trash. Without `--run` it only lists what it would remove. [Details](#roundhouse-evidence-prune). |
| `roundhouse waiting` | JSON list of the issues waiting on you (open issues whose `work.attention` is `needs-human` or `stuck`, whatever their status), each with its latest question, and of the issues with a proposed change to approve. [Details](#roundhouse-waiting). |
| `roundhouse reply <id> [--budget <usd>] [--hold <hold>] [--accept <key>]… [-m <text>]` | Reply to an issue waiting on you (`work.attention` `needs-human` or `stuck`; reads stdin without `-m`; on a terminal, without `-m` it prints its usage; refused for an issue that isn't waiting). `--hold <hold>` (the block passes the `hold` `roundhouse waiting` listed for the question the reply was typed on) refuses it (exit 2, nothing posted) when the issue holds another question now: the same words asked again, or the question, its escalation or `work.attention_msg` edited in place. With or without it, a question that replaced or edited the one answered while the reply went out stays waiting: the reply is posted, nothing is answered (exit 1); kata refuses the release itself if the issue was written to after the reply posted, but a comment edited after that last read is not caught (an edited comment moves no issue revision). A `blocked` issue goes back to the status it was blocked from (`work.status_before`) with `work.attention` `ok`; the output ends `back to <status>`. Any other waiting issue keeps its status and gets `work.attention` `ok`. `--budget <usd>` also sets that issue's own cost limit (see [Budget](configuration.md#budget)) and needs no `-m`. `--accept <key>` (repeatable, no `-m` needed), on an [epic](configuration.md#epics) held because it can't publish safely (`work.status_reason` `publication`), accepts those problems as they are. Each problem the hold names has its own key, bound to the epic, its branch's tip, that kind of problem and its record: every key must be one the epic has now, at its current tip, or the whole reply is refused (exit 2) and nothing is posted or accepted. The reply is posted first and only then are its problems recorded (`accepted/` in [Files](files.md)), so a reply that fails to post accepts nothing; run it again and it records them without posting twice. An acceptance no longer holds that problem at that tip; once the tip moves or the finding changes, the epic is held again with a new key. Refused in a loop's session and on an issue that isn't an epic (exit 2). Run it inside the project's repo: outside it, nothing is posted. On a tracker ticket's mirror (label `source`) it posts the reply and sets `work.attention` `ok`, nothing else: the mirror stays open and is never queued, and `--budget` is refused (exit 2). On a child asked by `roundhouse sync` whether to keep building it once its ticket left your filter, the reply `Drop it` closes it as wontfix instead of queuing it ([Tracker sources](sources.md#what-a-sync-does)). |
| `roundhouse answer <run id> --ask <ask id> [-m <text>]` | Answer a running session's live omp question (the agent's `ask` tool; reads stdin without `-m`): what the block's Send on an agent's question and its Answer waiting agent… command run. Run it inside the project's repo. It reads the session's reported state and sends only while that state is `waiting_input` on that very `ask` id (the state file's `ask.id`), then hands the answer to the session's omp through its inbox, valid for 10 s, and waits for omp's receipt: omp delivers it as a queued message only if, at that moment, the question is still open and unchanged, no tool approval is pending and nothing already answered it. An approval, a dialog, an ended session or a question that changed is refused with exit 1, saying why and that nothing was sent; no receipt within about 12 s exits 1 too, and the answer is never delivered later. It never interrupts the agent or approves anything, and posts nothing to kata (an issue's reply is `roundhouse reply`). Exit 0 prints `Answered <issue>'s agent.`; 2 for a usage error. |
| `roundhouse unblock <id>… \| --all` | Open an omp tab running `/roundhouse-unblock` on those waiting issues (`--all`: every one waiting on your reply, oldest first); its agent walks you through them and posts your answers. [Details](#roundhouse-unblock). |
| `roundhouse plan <id>` | Open an omp tab running `/roundhouse-plan <id>` on a tracker ticket's mirror; its agent plans the ticket with you and files the issues under the mirror. [Details](#roundhouse-plan). |
| `roundhouse issue <id> --json` | Read-only, run in a project's repo: one issue as the block's [issue sheet](block.md#issues) and the Project pane's [inspector](block.md#the-inspector) draw it, as JSON: `id`, `title`, `status` (`work.status`), `attention` (`{ state, message }` while `work.attention` isn't `ok`, else `null`), `owner`, `priority`, `labels`, `created`, `updated`, `closed` (`{ at, reason }` once closed, else `null`), `branch` (`work.branch` or `null`), `parent` (`{ id, title }` or `null`), `children` (`[{ id, title, status }]`, `status` `closed` for a closed one), `criteria` (its children labelled `acceptance`: `[{ id, title, state, label }]`, `state` one of `passed`, `closed`, `needs-work`, `not-reviewed`), `blockedBy` and `blocks` (`[{ id, title, open }]`), `attachments` (`[{ id, name, size }]` from `kata docbank attachments ls`, in kata's order; `[]` where kata has no Docbank, and a failure of that read fails the whole read), `body`, `comments` (`[{ id, ref, author, at, body, reply }]`, oldest first; `ref` is the comment's `c:<handle>`, `reply` the comment it answers, `{ id, ref, kind, author, body }`, or `null`) and `history` (from the loop's `log.jsonl` and running sessions' records: `{ attempts, ran, cost, unknownCost }`, attempts newest first, each with its `label`, `outcome`, `ran`, `cost` and `model` (`null` when not recorded, never 0), `cause`, `message`, `blocker`, `commit`, `evidence`, `criteria`, `worktree`, `run` and `notes`; `null` where those records can't be found). A failed kata read, or an id kata doesn't know in this project, exits 1 with one line on stderr and nothing on stdout. |
| `roundhouse issue <id> comment -m <text> [--reply c:<handle>]` | Post the text as a kata comment on the issue, from the sheet's or the inspector's comment field; with `--reply`, as a reply to that comment of the issue (kata's own threading), refused with exit 1 and nothing posted when the issue no longer has it. It is yours, whatever `KATA_AUTHOR` and `KATA_TEAMMATE` say where it runs, never a loop role's. Only `kata comment` runs: a comment never changes the issue's status or releases a hold. Exit 2 on an empty text. |
| `roundhouse issue <id> label add\|rm <label>` | Attach or detach a label, as the sheet's label chips do. `acceptance` and `source` (set by planning and the tracker sync) are refused with exit 2 and nothing changed. `roundhouse issue --labels` prints the project's label names as a JSON array, what Add label offers. |
| `roundhouse sync [--json]` | Mirror the tickets `.roundhouse.json`'s [`source`](configuration.md#source) command lists into kata, one read-only issue labelled `source` per ticket, and withdraw the mirrors whose ticket left. Exit 0 on success, 1 on a failed pass, 2 with no `source` configured. [Details](#roundhouse-sync). |
| `roundhouse task run <name> [--force]` | Run one of `.roundhouse.json`'s [`tasks`](configuration.md#tasks) now, by the loop's rules (headless at `main`, or a `worktree` task's commits published as `roundhouse merge` publishes), with or without a running loop; `--force` skips its `if`. Exit 0 on a pass or skip, 1 on a failure, 2 for an unknown task. [Details](#roundhouse-task). |
| `roundhouse approve <id> [--now] [--patch <sha256>]` | Apply the change a session proposed to `AGENTS.md`, `.roundhouse.json` or `.omp` (its handoff's `proposal`, kept in `.git/roundhouse/proposals/`) to main as one commit naming the issue, once the issue's branch is in main (or, the branch deleted, the issue is closed); `--now` applies it before. [Details](#roundhouse-approve). |
| `roundhouse approve <id> --reject -m <why> [--patch <sha256>]` | Drop the proposal and comment the reason on the issue. |
| `roundhouse approve <id> --show` | Print the stored patch whole, changing nothing. |
| `roundhouse config [--user] [--json]` | Every setting, one row per leaf (`limits.rounds`, `route.tiers.light`): with `--json`, its schema (type, enum or range: `min`/`max` inclusive, or `exclusiveMin` where the value must be above it, exactly what the loop accepts; default, a label, a doc line, whether the user config takes it; an enum's `optionLabels` name its values), the user value, the project value, the effective value and its source (`user`, `project` or `default`). In a repo it reads the main checkout's `.roundhouse.json` over the user config, as `status --json` does; `--user` reads the user config alone, anywhere. [Details](#roundhouse-config). |
| `roundhouse config set [--user \| --project] [--text] [--new] <key> <value>` / `unset [--user \| --project] <key>` | Change one setting in the [user config](configuration.md#user-config) or in `main`'s committed `.roundhouse.json`, validated first as the loop validates them at startup; a project-only key (`check`, `tasks.<name>.at`) may leave out `--project`. [Details](#roundhouse-config). |
| `roundhouse config view [--json] [--names JSON] [<dir>...]` | The block's [settings page](block.md#settings) as JSON: the user config and each dir's project (with no dir, the current repo's, when it is set up), pages, sections and rows. [Details](#roundhouse-config). |
| `roundhouse --pause` / `--resume` | Pause or resume the running loop. |
| `roundhouse --slots N` | Change the running loop's slot count without a restart. More slots launch work at once; fewer stop nothing: running sessions finish and nothing new starts, hand-offs included, until it is under N. A new `run` uses its own `--slots`. |
| `roundhouse --run <run id> --pause \| --resume \| --workers N \| --stop --confirm [--revision N] [--owner <loop run> \| none]` | Control one Run, loop running or not: pause it, resume it, change an epic Run's worker count or stop it. [Details](#controlling-a-run-roundhouse---run). |
| `roundhouse --stop [--now]` | Drain the running loop, or with `--now` exit at once and leave sessions running. Either one stops a main check in progress. |
| `roundhouse --version` | Print this copy's version (`plugin.toml`'s, as `doctor` reports it). An unknown command is named on stderr with the usage, exit 2. |
| `roundhouse help` / `--help` / `-h` | Print the commands in three groups (everyday, less often, used by the plugin and sessions), each with its flags, and this copy's version. Exit 0. Bare `roundhouse` starts nothing: it points at the Roundhouse block in Tern and lists the everyday group, exit 2. |
| `roundhouse --dry-run [--slots N] [--json]` | What the loop would launch now with N slots (default: the running loop's own count, else 2), and why each other open issue is skipped. [Details](#roundhouse---dry-run). |
| `roundhouse init [--check <cmd>] [--project <name>] [--worktrees <path>]` | Set up the current repo (what the block's Set up runs). [Details](#roundhouse-init). |
| `roundhouse run --session <name> [--slots N] [--model <selector>] [--generator-model <selector>] [--evaluator-model <selector>] [--judge-model <selector>]` | Run a loop headless, for CI or another supervisor, with N slots (2 without `--slots`). Sessions open in Tern session `<name>`; events go to `.git/roundhouse/feed.jsonl`. The model flags beat `.roundhouse.json`'s `model` (see [Models](configuration.md#models)): `--model` sets both roles, `--generator-model` and `--evaluator-model` one each, `--judge-model` the judge. The command-line parser accepts them with any other form too, where they do nothing: only `run` uses them. |
| `roundhouse run --session <name> --issue <id> [--model <selector>] [--generator-model <selector>] [--evaluator-model <selector>]` | Run one issue to the end (generator, evaluator, publication by its plan) as a Run, outside the loop's own scheduling and in none of its slots. [Details](#roundhouse-run---issue). |
| `roundhouse run --session <name> --epic <id> [--workers N] [--model <selector>] [--generator-model <selector>] [--evaluator-model <selector>]` | Run the issues under parent `<id>` the same way, up to N sessions at once (1 without `--workers`), following what is under it live. [Details](#roundhouse-run---epic). |
| `roundhouse run --session <name> --runs` | Start the loop with its scheduling off for the saved Runs alone, as after a stop, a detach or a crash left them without a loop; exit 1 with `No Run is saved` when there is none. [Details](#controlling-a-run-roundhouse---run). |
| `roundhouse next [--exclude <id>]... [--released <id>]... [--only <id>]... [--claim [--role <role>] [--run <token>] \| --queue]` | The role and issue the next session would take, optionally claiming it. [Details](#roundhouse-next). |
| `roundhouse merge <branch> --verified <sha>` | The evaluator's publish step. Prints `PUSHED: <sha>`, `UNPUSHED: <sha>` with the error and the retry (`roundhouse push`), or that `push` is `false`; for an epic's issue, `Integrated <branch> at <sha> into <epic branch> …`. [Details](#roundhouse-merge). |
| `roundhouse push` | Pushes `main` again when `roundhouse merge`'s push failed or never finished: it looks for publication records (`published/<sha>.json`) whose push is `failed` or `pending` (never `submitted`), and with none prints `Nothing to push` and exits 0. [Details](#roundhouse-push). |
| `roundhouse verify [--fresh] [--main] [--pre] [--for <label>] [--timeout <seconds>]` | Reuse a clean commit's recorded check pass, or run the committed check once, holding a verification slot (see `checks`) for just that run. [Details](#roundhouse-verify). |

### `roundhouse run --issue`

A Run is one issue delegated to the repo's one loop. With a loop running, the Run is handed to it (it wakes and launches it in none of its slots, even when they are all taken) and the command exits 0; a draining loop refuses it. With none running, the command becomes that loop with its continuous scheduling off: no intake, scheduled tasks, source sync, main check or repair issue, follow-ups after a landing or publication of epics no Run delegated, and pull requests are followed only for its Runs. It exits once no Run is left, or drains on `--stop` like any loop; a stop leaves the Run saved, and the next loop to start runs it.

The issue must be one the loop itself would pick now (open, ready, unowned, not waiting on you, not an epic: run one with `--epic`) and held by no run record and no other Run, an epic Run included; otherwise nothing is saved or claimed and the command exits 1 with `No Run started: <why>`. The Run is saved in `.git/roundhouse/scopes/<id>.json` with its models and frozen publication plan before anything is claimed, and stays until its issue is closed or it is stopped (`scopes/ended/<run id>.json` keeps it, with its outcome, spend and publication state). Its sessions go through the same checks as the loop's: file collisions, budgets and limits, the guarded files, a failing main, the verify and publish locks. The model flags are the Run's alone (a role without one runs on the project's model or route) and are probed before a new loop claims anything. Each session's line in `log.jsonl` carries the Run's id as `scope`; `status --json` lists the active Runs as `runs` (an epic Run's with `workers` and `members`, the issues it holds) and says `continuous: false` for a loop that runs only Runs.

### `roundhouse run --epic`

An epic Run is a Run of every issue under a parent (its children, theirs, and so on; acceptance entries are their evaluators'), handed to the running loop or started as a loop with its scheduling off exactly as `--issue` is. It runs up to `--workers` sessions at once (1 by default), in none of the loop's slots, under the same budgets, limits, collision checks and locks. The parent must be open, unowned, not waiting on you and have issues under it.

- **Scope, live.** What is under the parent is read again each round, not taken once: an issue added under it joins the Run, one moved away before it is claimed is skipped, and one moved away while a session of the Run holds it finishes that session and gets no further role in the Run (its work stays on its branch). Each issue's place under the parent is read again just before its claim.
- **What runs.** Only what kata lists as ready: an issue blocked by another (inside the parent or outside it) waits, and the outside issue is never taken; an issue waiting on you waits for your reply. A parent of other issues runs only once every issue under it is closed; the Run's own parent, acceptance entries and tracker mirrors never run. A worker with nothing ready is released, and the Run picks up again once a blocker closes. No worker is held while publication waits.
- **Reservations.** Starting reserves every issue under the parent at once: if any is in another Run (an issue Run, or an epic Run of a parent around or inside it), nothing is reserved and the command exits 1 with `No Run started: <id> overlaps other Runs, so none of its issues was taken: <issue> (<its Run>), …`. An issue the loop's own scheduling already holds is never taken from it: its session finishes, and the Run takes its next role. An issue added later that another Run holds is left to that Run.
- **Publication.** Each issue publishes by its own plan, but only inside its Run: `roundhouse merge` from a Run's evaluator reads the Run and the issue's place under the Run's parent from kata before it waits for the publish lock, under the lock before the check, again just before `main` or the epic's branch moves (for each merge a train lands) and just before a merge request's push, whatever the issue integrates into. An issue no longer under that parent, no longer reserved by the Run, a Run that has ended or can't be read, or kata that can't be read publishes nothing: the branch stays as it is and the refusal says how to reconcile it (move the issue back under the parent and merge again, or merge the branch by hand from your own shell, outside the Run). Under epic integration the parent's branch publishes once (one verified merge, or one merge request), only after every issue under it, read at that moment, is closed and its integrated work proven on the branch; work that can't be (detached, not delivered, unprovable) holds the epic for you, as the loop's own epic publication does. The Run ends when its parent closes; a parent that publishes nothing of its own (issue integration, or a parent inside another epic) ends its Run once every issue under it is closed.

### Controlling a Run (`roundhouse --run`)

Each Run has its own controls, apart from the loop's (`--pause`, `--slots`, `--stop` never touch a Run's own state, and a Run's never touch the loop or another Run). The Run is named by its id (`status --json` `runs[].id`), never by its issue.

| Control | Does |
| --- | --- |
| `--pause` | The Run starts no session or hand-off; its running sessions finish and are finalized. An epic Run still follows what is under its parent. No publication of its epic (or of an epic root among the issues it reserved) starts while it is paused, scheduling on or off, across a loop restart too; one already under way, or a pull request already submitted, is followed to its end. A loop with its scheduling off keeps running while a paused Run is saved. |
| `--resume` | It admits work again, up to its workers; an epic whose issues closed meanwhile publishes once. |
| `--workers N` | An epic Run's worker count (an issue Run is refused: it runs one session at a time). More start work at once; fewer stop nothing: running sessions finish and nothing new starts until it is under N. |
| `--stop --confirm` | Without `--confirm` it is refused (exit 2) with what a stop does. The Run starts no further session or hand-off and no publication of its epic (one already under way is waited for) and, once none of its sessions is running or being finalized, ends with outcome `stopped` (or `closed`, when its issue closed meanwhile) and gives back every issue it reserved. Finished work stays: closed issues stay closed, work in review keeps its branch, and an epic's branch keeps what was integrated, unpublished: before the Run ends, its epic root is held for you (blocked, needs you), so continuous scheduling doesn't publish it once the Run is gone. `roundhouse reply <epic>` hands it to the loop, which publishes it once every issue under it is closed (a new Run of it needs that reply too). A blocked session of it (waiting on you) keeps its claim and record. |

Every control is checked before it is saved: the Run must be active (`No active Run <id>`; one that is still starting, stopping or has ended is refused, naming its outcome), `--revision N` must be the Run's revision now (each control is a new revision, `runs[].revision`, 0 before any; two controls decided on the same revision apply one), and `--owner` must name the loop running now (`status --json` `run`, or `none` with no loop). A refused control changes nothing and exits 1 with `Run <id> not changed: <why>`; one that changes nothing (`--pause` of a paused Run) exits 0 saying so. A saved control reaches a running loop at once (SIGUSR2) and is said once in its feed. With no loop running it is saved for the next loop that runs the Run, except that a stop of a Run with no session left ends it at once, under the loop's lock so no loop claims under it meanwhile.

A loop's stop, drain or detach never ends a Run: the feed names the Runs left saved, and the next loop runs them, a continuous one beside its own work or `run --session <name> --runs` for the saved Runs alone, which takes no other work, intake, task or main check and exits once no Run is left. A Run's write cut off part-way (a refused start's withdrawal, or an end whose history was written) is finished once and quietly by the next loop round, leaving a newer Run of the same issue its own files.

The contract the Tern block builds on (`status --json`, read with or without a loop):

- `run`: the running loop's run, what `--owner` takes; null with no loop.
- `runs[]`: each active Run: `id`, `kind` (`issue`, `epic`), `issue`, `models` (`generator`, `evaluator`: a selector or null for the project's), `plan` (its frozen publication plan), `at`, `revision`, `paused`, `stopping`, an epic Run's `workers` and `members`, `owner` (the running loop's run, null with no loop), `spend` (`{ usd, unknown, sessions }` of its logged sessions; `usd` null when every cost is unknown) and `sessions` (`{ id, role, state }` while a loop runs, else null).
- `endedRuns[]`: up to 20 ended Runs, newest first, kept after completion: the Run as it ended (its models, workers and last control state), `ended`, `outcome` (`{ status: closed | done | stopped | gone, reason }`), `spend` and `publication` (`{ state: published | not published | per issue, target }`: `per issue` for a parent that publishes nothing of its own, each issue by its own plan).

### `roundhouse status`

`--watch` redraws every `--interval` seconds (2 by default, at least 0.5) until Ctrl-C; it can't be combined with `--json`, and `--interval` needs `--watch`.

Each running session's line names its omp session (`omp <id> (<cost>)`) from the moment it launches: the loop gives every session's omp a fresh id (`--session-id`) and saves it on the run record before omp starts, so the id shows before omp reports anything, and `history` and `log.jsonl` keep it whether or not omp ever did. Its cost counts only what omp reports under that id: a cost file naming another session counts for nothing, and the cost is unknown.

With [`source`](configuration.md#source) configured it prints one `Source:` line about the last sync pass, the loop's or a hand-run `roundhouse sync`'s: `Source: synced 2m ago, 3 tickets` (open mirrors), `Source: failing since 14:02: <error>` (since the first of the failed passes in a row) or `Source: not synced yet`. `--json` has it as `source: { at, ok, error, mirrors, since }` (`at` and `since` in epoch milliseconds: when the last pass ended, when the failures began, `null` while it succeeds; `mirrors` the open mirrors after the last pass that succeeded; all `null` before the first pass), `null` without a configured source; `roundhouse tower`'s answer carries the same object for each project.

It prints one `MCP servers:` line, the [`mcpServers`](configuration.md#mcpservers) limit the next loop start reads: `MCP servers: sessions load only github, docs (this limits MCP discovery, not what a session's shell can reach)`, or `MCP servers: sessions load every server omp discovers (mcpServers not set)`. `--json` has it as `config.effective.mcpServers` (absent when not set).

With [`tasks`](configuration.md#tasks) configured it prints one `Tasks:` line per task: its trigger, its last run (`passed 2h ago`, `skipped 5m ago (its if exited 1)`, `failed 1m ago: <reason>` or `never run`) and when it is next due (`next 03:00`, a date when not today, or `now`). `--json` has them as `tasks: [{ name, every, at, last, next }]`: `last` the last run's record (`started`, `ended`, `ok`, `skipped`, `code`, `reason`, `tail`; times in epoch milliseconds), `null` before the first, and `next` in epoch milliseconds; `[]` without tasks.

### `roundhouse history`

`--sent-back` lists only evaluator sessions whose outcome is `sent back` (at most `--limit`, 10 by default), each with its issue, title, date, model and the evaluator's handoff message; its first line is the rate over every evaluator session in the log: `<n> of <m> evaluations sent back (<p>%)`, or `no evaluations`.

With `--json`: `sentBack`, `evaluations`, `rate` (`null` with no evaluations) and `sessions`.

### `roundhouse checks`

Per kind (the full check pooled, then precheck, session check, main check, merge check): the runs, their average and median run time, the average wait in line and the pass rate over the last 7 days, the last 20 runs and the 20 runs before them, how the last 20's median compares with the 20 before's, and `slower` when it is at least 1.25 times it (each window with at least 5 runs).

Reused passes, interrupted checks and waits that gave up are counted but have no run time.

A kind with no run shows `no runs`, never 0.

### `roundhouse costs`

One row per group (`--by`: `day` by default, in local dates; `role`; `tier`, with a tier-less session as `unrouted`; `model`, the resolved model, else `@<role>`; `issue`, which adds the title and whether it landed and sorts by cost, highest first) with its sessions, cost in USD, average per session and how many sessions' cost is unknown, then a `total` row.

A session whose cost omp never reported adds to the unknown column and nothing to the cost (never `$0`); the average is over the sessions whose cost is known.

`--since` is the last N days (`7d` by default) or a date, local midnight on.

`--json` prints `{since, by, rows, total}` and `--csv` a header and the same columns (both stay machine-readable when no session falls in the window); an unknown `--by`, a bad `--since` or `--json` with `--csv` prints the usage and exits 2.

With no log or no session in the window the text form says so and exits 0.

### `roundhouse cleanup`

Remote branches that are in `main` are deleted only with `--remote`; without it they are listed as skipped, with that hint.

It never touches a stash, a folder git doesn't know, or anything `doctor` marks not safe or unknown: those are listed as left alone, with `doctor`'s reason (a branch checked out in a worktree that is left alone stays too). It doesn't attach the evidence a landed issue's handoffs cite ([Evidence](loop.md#evidence)) before it removes a worktree, as the loop does: a worktree the loop kept because that upload failed loses its `.evidence/` here, so attach what you need first (`kata docbank attachments add <id> <file>...`).

One line per action with its outcome; a failed action doesn't stop the rest, and the exit is 1 when any failed, else 0.

`--dry-run` prints what would be done and changes nothing; `--json` prints one object (`ok`, `dryRun`, `actions`, `skipped`, `leftAlone`).

Refuses in a loop's session (`ROUNDHOUSE_MANAGED=1`), exit 1, changing nothing.

### `roundhouse evidence prune`

Run in the project's repo. Acts on the closed issues that closed longer ago than `--older-than` (a number and `d` for days, also `h` or `w`), and on the attachment ids the loop recorded on each in its meta key `evidence.attachments` ([Evidence](loop.md#evidence)) and nothing else: a file a person attached stays, and an open issue is never touched. For each recorded id it moves the file's Docbank document to Docbank's trash (`docbank document remove`), unlinks the attachment from the issue (`kata docbank attachments rm`), and drops the id from the issue's record (the key is unset once it is empty). The trash comes first because the attachment is what names the document.

Without `--run` it changes nothing: it lists the issues, the files and their total size. `--json` prints the same as data (`ok`, `run`, `olderThan`, `cutoff`, `issues` with each issue's `files` and their `outcome`, `files`, `bytes`, `failed`, `reclaim`).

It stops at Docbank's trash, which is recoverable (`docbank trash list`, `docbank document restore`). The output names the commands that reclaim the space for good, `docbank trash empty`, `docbank vault gc --run` and `docbank storage repack`; roundhouse never runs them.

A failure on one file is reported and the rest carry on; the exit is 1 when any failed, else 0 (a failed read of the closed issues also exits 1, changing nothing). A file that failed keeps its id in the record, so running it again finishes what the first run left. Exit 2 for a usage error. Refuses in a loop's session (`ROUNDHOUSE_MANAGED=1`), exit 1, changing nothing.

### `roundhouse waiting`

JSON list of the issues waiting on you, each with kata's `uid` (what tells one issue in two clones of its project from an equal id in another), its latest question (`question`; a loop escalation after it as `reason`), `hold` (which hold a reply answers, 16 hex digits: a new question, the same words asked again, or the question, its escalation or `work.attention_msg` edited in place, is another; your own replies never change it; `roundhouse reply --hold` checks it) and, when the session left it in the fixed shape, `ask` (`decision`, `options` of `{answer, consequence}`, `recommended`, `why`, `context`; else `null`), and of the issues with a proposed change to `AGENTS.md`, `.roundhouse.json` or `.omp` to approve, each with a `proposal`: `files`, `diff` (the patch's first 1500 lines or 64 KiB, cut at a line), `branch`, `by`, `at`, `commit` (the handoff's), `digest` (the whole patch's sha256, `null` when the stored file holds no patch text), `path` (the stored file), `bytes` and `lines` (the whole patch's), `truncated` (`diff` is not all of it) and `stats` (`path`, `from`, `status` of `modified`, `added`, `deleted` or `renamed`, `binary`, `adds`, `dels` for every file of the patch, cut or not). A tracker ticket's mirror (labelled `source`) carries `source`, its ticket key. In a Tern terminal the plugin draws it as a table whose rows open each issue in the block ([Command lenses](block.md#command-lenses)).

### `roundhouse unblock`

Open an interactive omp tab, in the Tern session shown and the project's checkout, running `/roundhouse-unblock` on those waiting issues (`--all`: every one waiting on your reply, oldest first, but tracker tickets' mirrors, which `roundhouse plan` plans): its agent walks you through them one at a time, explains what's blocked, the options and what each costs, answers your questions, and once you decide posts your answer with `roundhouse reply`. The tab's agent has only read tools; the tab is not a loop session (no claim, no slot). Prints `{"block","issues"}`. The block's Unblock with agent runs it.

### `roundhouse plan`

Open an interactive omp tab, in the Tern session shown and the project's checkout, running `/roundhouse-plan <id>` on a tracker ticket's mirror (an open issue labelled `source`, see [Tracker sources](sources.md#planning-a-mirror)): its agent plans the ticket with you and, once you approve, files the issues with the mirror as their parent, then takes the mirror out of your inbox with `roundhouse reply`. The agent has every tool, since it files issues; the tab is not a loop session (no claim, no slot, no `ROUNDHOUSE_*` env), and this tool's `bin` is first on its `PATH`. Prints `{"block","issue"}` and exits 0. An id kata doesn't know, an issue without the `source` label and a closed mirror each exit 1 with the reason and open no tab; no id, or more than one, prints the usage and exits 2. The block's Plan with agent runs it.

### `roundhouse sync`

One reconcile of kata's mirrors with the tickets the [`source`](configuration.md#source) command prints, as [Tracker sources](sources.md) describes: it creates a mirror (`work.attention` `needs-human`, a comment to plan it) for each new ticket, rewrites a changed one, reopens one whose ticket is back, and closes or holds one whose ticket left. A second pass over the same list writes nothing to kata.

The command runs first, with `sh -c` at the main checkout root and a 60 s deadline. A failure of it (a non-zero exit, the deadline, output that isn't one JSON array of tickets, a repeated key) prints why and exits 1 with nothing in kata changed; it is never read as an empty list. A kata failure later stops the pass, exit 1; the writes before it stand and the next pass carries on from them.

It prints one line per change and a closing count; `--json` prints `{ created, updated, closed, reopened, held, unchanged }`, each a list of issue ids. Without `source` it says so and exits 2. It writes to kata as actor `roundhouse` and never to the tracker.

A running loop runs the same reconcile itself, at startup and every `source.every` seconds ([Source sync](loop.md#source-sync)). The two never reconcile at once: they share a lock in `.git/roundhouse`, and a `roundhouse sync` run while a loop's pass holds it says so and waits for it to end. Each pass, the loop's or this command's, records its outcome for `roundhouse status`. `roundhouse --dry-run` runs no source command: it says whether a source is configured and when it last synced (`source` in `--json`).

### `roundhouse task`

`roundhouse task run <name>` runs one task now, from the main checkout's `.roundhouse.json`, whether or not a loop runs, by the same rules as a scheduled run ([Tasks](tasks.md)): its `if` first (`--force` skips it), then its command, headless in the task's own worktree at `main`'s sha, or for a `worktree` task on its own branch, whose commits it publishes as `roundhouse merge` does (the check, then `main` fast-forwarded and pushed; a pull request under `publish` `"merge-request"`). It prints the output, then `task <name> passed` (with `: landed <sha> on main` or `: submitted pull request #<n> (<url>)` when a `worktree` task published) or `task <name>: skipped (<why>)` and exits 0, or `task <name> failed: <reason>` on stderr and exits 1. For an `issue` task it files the issue as `roundhouse` and prints `filed <id>`, or skips naming the open issue that task already filed. A name the config doesn't have, or bad arguments, exit 2. While another run of the task holds its lock (the loop's, or another `roundhouse task run`), it runs nothing and exits 1. The run is recorded as a scheduled one is, so the task is next due counting from it.

### `roundhouse approve`

It first reads the paths the patch itself touches (both sides of a rename) and refuses (exit 1, `--now` too) naming any outside `AGENTS.md`, `.roundhouse.json` and `.omp`, changing nothing and keeping the proposal; the commit message (`chore: apply the approved change to <paths>`, with the trailer `Refs: <project>#<id>` for the proposal's issue, the project being `.kata.toml`'s) and summary list those paths.

`--patch <sha256>` names the patch you reviewed (the `digest` `roundhouse waiting` lists; the block passes it with Approve and Reject). If the stored patch has changed since (the session proposed again), the command refuses, changing nothing and keeping the proposal, so only what was shown is ever applied or dropped. `--show` prints the stored patch whole, as the block's cut preview points to. A proposal file that holds no patch text can't be approved or shown, only rejected, which clears it.

A patch that no longer applies changes nothing and names the file and hunk.

Main's checkout is fast-forwarded; nothing is pushed (the next `roundhouse merge` pushes main).

Each decision is appended to `.git/roundhouse/approvals.jsonl`.

Refuses in a loop's session (`ROUNDHOUSE_MANAGED=1`).

### `roundhouse config`

Keys are dotted to reach a leaf (`limits.rounds`, `route.tiers.light`) or name a whole key (`route`). The value is JSON: quote strings (`'"merge"'`); a value that isn't JSON is taken as text for a text or choice key (`model.judge x`), and so is any bare value for a text-only key (`check true` is the command `true`). With `--text` it is what a settings field holds instead, read by the key's type: a list comma-separated (`.env, .envrc`), a number as typed, a blank value `null` where the key takes one (a blank optional task leaf removes it), anything else as typed. `--new` refuses a key that is set already (for `tasks.<name>`, a task or draft of that name). A project-only key needs no `--project`.

Before writing, the changed file is merged with the other and validated exactly as the loop does at startup; a refusal (an unknown key such as `budjet`, a project-only key with `--user`: `check`, `precheck`, `shared`, `lock`, `integration`, `publish`, `autoMerge`, `source`, `tasks` or `mcpServers`; `limits.rounds -1`, `publish "pr"` (retired: use `"merge-request"`), `source.every 30`) prints the loop's own message, naming the key and file, changes nothing and exits 1. `--user` takes every other key ([which](configuration.md#user-config)), `ask`, `intake`, `checks`, `holdWhenLocked`, `keepAwake`, `worktrees` and `clone` among them.

A `route.*` leaf is taken only when the result is still a complete route (all three tiers, in either file): on a config with no route, `route.tiers.light x` is refused, ending `set route in one step: roundhouse config set --project route '{"tiers":{"light":"<selector>","standard":"<selector>","heavy":"<selector>"}}'`. `source.command` and `source.every` are leaves like any other: `set --project --text source.command 'cat tickets.json'`.

Each task in `.roundhouse.json` ([tasks](tasks.md)) is ten leaf rows in `roundhouse config`: `tasks.<name>.every`, `.at`, `.if`, `.command`, `.worktree`, `.timeout`, `.issue.title`, `.issue.body`, `.issue.priority` and `.issue.labels`, with their schema as the other settings have. `--json` also gives each task's `line` (its last run and next due, as `roundhouse status` says them), whether a run of it is going now (`running`) and whether it is a `draft`. A task is built a leaf at a time: `set tasks.new.at 09:00` on a task `main` lacks keeps it as a draft in this clone's `.git/roundhouse/task-drafts.json` (the output names what it still needs, in the loop's words), and the write that gives it both a trigger and an action, `set tasks.new.command true`, commits it to `main` and drops the draft. Anything else wrong with it (two triggers, two actions, a bad name, `at 25:00`) is refused with the loop's message, and a write to a task `main` holds must leave it valid. `unset tasks.<name>` removes a whole task, or its draft.

`--user` writes the user config through a temp file and a rename, creating its folder. `--project` changes `.roundhouse.json` as one commit on `main` (`roundhouse config: set <key>`), built on `main`'s tree, so no other checkout changes: `main`'s checkout is fast-forwarded, and one with local changes to `.roundhouse.json` is refused. Nothing is pushed (the next `roundhouse merge` pushes main).

`unset --project` removes the key, back to the user value or the default; `set --project <key> null` sets the built-in default for that project, whatever the user config says (`route null`: no routing).

Changes apply at the next loop start; the output says so when this repo's loop is running. Writes refuse in a loop's session (`ROUNDHOUSE_MANAGED=1`).

`roundhouse config view <dir>...` prints what the block's [settings page](block.md#settings) draws: a Global page for the user config, then one per dir (a dir whose config can't be read, or that isn't set up, a disabled page saying why), each setting a row with its control, value, whether that file sets it and the value it falls back to. With no dir it shows the current repo's project when that is set up. It always prints JSON; `--json` is taken and changes nothing. `--names` is the block's display names (`{ "<project dir>": "<name>" }`, as `tower`'s): a dir with one has its page titled by it and its Name row holding it.

### `roundhouse --dry-run`

Counts pending replies as cleared and a paused running loop as launching nothing; with no loop running, counts leftover run records as the next loop's startup recovery will leave them.

An issue in `review` whose branch `main` already has, published by `roundhouse merge`, is skipped: the loop settles it without an evaluator.

So is one whose branch head `roundhouse merge` submitted as a pull request: the loop sets it `approved`.

An `approved` issue is skipped with its pull request's number, link and when it was submitted.

With `model.judgeType` `systemone` and a route it also starts the route's omp gateway to read its model list (no model call, no chat request) and shows each tier's selector as found, not found or not checked (the list can't decide it, or the gateway couldn't start); `--json` adds them as `tiers`.

With `model.generatorPreset` or `model.evaluatorPreset` set, each launch names its role's preset (`--json`: `preset` on its `launch` entry), after one read of omp's config (`omp config list --json`, no model call).

Changes nothing.

Refuses the way the loop does, with an error and no launch list, when `.roundhouse.json` isn't committed on `main`, there is no `main` branch, or a configured preset can't be started on (omp has no preset of that name, is older than 19.6.1, or its config can't be read) (`--json`: `{ "error": … }`, exit 1).

`--dry-run --help` prints the usage and exits 0. Beside `--stop`, `--pause` or `--resume` it runs nothing and exits 2 with `--dry-run takes no --stop, --pause or --resume: it changes nothing.` and the usage.

### `roundhouse init`

A `.roundhouse.json` it creates holds the check, `"budget": { "issue": 10, "run": 50 }` and, in a repo with no git remote, `"push": false`; its report says each (`budget: $10 per issue, $50 per run (change it in .roundhouse.json or the block's settings)`, `push: off (this repo has no remote)`), and the block's Set up notes show those lines. When your user config has a `budget` key, no `budget` is written (the project's would win over yours) and the report says `budget: from your user config`. An existing `.roundhouse.json` is never changed.

A `lock` with no path separator is a command looked up on `PATH`, as the loop runs it; any other is a path from the repo root. Its next steps warn when that command isn't on `PATH` or that file doesn't exist yet.

Without `.kata.toml` it binds the kata project `--project` names, else the folder's name in lower case (`kata init --project <name>`). In kata one name is one project, and the loop's queue is that project's ready list, so before binding it asks kata about the name: when kata has a project of that name that other checkouts use and this repo isn't one of them, it writes nothing and exits 1 with `kata already has a project named <name>, used by <its checkouts>. Sharing a name shares one issue queue. Run again with --project <another name>.` A checkout `.kata.toml` already binds keeps that project (a `--project` naming another is refused). When `.kata.toml` names a project this machine's kata doesn't have (a fresh clone of someone else's repo), it exits 1 with `.kata.toml names the kata project <name>, which this machine's kata doesn't have. Create it: kata projects create <name>, then Set up again.`; `doctor` says the same.

A refusal (not a git repo, kata not on PATH, an invalid `.roundhouse.json` (`<file> isn't valid JSON: <message>.`), an unreadable `.kata.toml`, a blank or invalid check, a kata project name in use, a missing kata project) exits 1 and ends with what this run left on disk: `Nothing changed.` or `Left on disk: …`.

For a `publish: "merge-request"` project it also lists the GitHub setup problems `doctor` reports as next steps.

It also warns, as a step, when the repo has no `main` branch (the loop's trunk is the branch named `main`; its output matches `doctor`'s): with commits, to rename the trunk (`git branch -m <current branch> main`, then make `main` the default branch on the remote), never to create a second one; with none, that the repo has no commits yet and needs a first commit on `main`. It still writes its files and exits as before.

### `roundhouse next`

Issues intake hasn't marked yet (`triage`) are skipped. A claim takes a `ready` or `rejected` issue for a generator (`building`) and a `review` issue for an evaluator (`reviewing`), as one conditional `work.status` write: a claimer that loses the race writes nothing and takes the next issue. `approved` and `blocked` issues are never picked, nor is an issue waiting on you (`work.attention` `stuck` or `needs-human`, whatever its status) until `roundhouse reply` answers it; `--queue` and `--dry-run` give its reason as `waiting on you`.

`--exclude` skips an issue (repeatable: the ones other sessions already work); `--released` picks as if that issue's claim were already given back (repeatable: what `--dry-run` does for a dead loop's claims); `--only` asks about that issue alone (repeatable: the first pick among them, as an epic Run asks among its issues).

`--queue` prints every pick in that order instead, as JSON (`ready`: role, id, title, priority; `notReady`: the open issues not picked yet, with why), claiming nothing: what the loop writes into its status for the dashboard's Ready count; the Project block's Queue numbers its picks the same way. In a Tern terminal, `roundhouse next --queue` alone is drawn as a table whose rows open each issue in the block ([Command lenses](block.md#command-lenses)).

`--role` and `--run` shape a claim, so they need `--claim`; with `--queue` they, or `--claim`, are a usage error (exit 2).

In a loop's session (`ROUNDHOUSE_MANAGED=1`) `--claim` claims nothing: it says why on stderr and exits 1, since the session already holds its issue. The loop's own claims are unaffected.

### `roundhouse merge`

In a loop's session it publishes only for an `approved` issue: the evaluator hands off a pass first, then runs `roundhouse merge`.

It publishes by the issue's kept plan ([Plans](configuration.md#publish)), making it from `main`'s committed config when missing. A human run reads `kata list` to find the issue that owns the branch and is refused when kata is unreadable. A plan it can't make, or a retired `publish` value (`"local"`, `"pr"`) or `publishMethod` in `main`'s committed config, is refused with `main` untouched.

The push never prompts for credentials (`GIT_TERMINAL_PROMPT=0`) and is stopped after `ROUNDHOUSE_PUSH_TIMEOUT` seconds (120 by default) while the publish lock is held: it is then recorded `failed` (`UNPUSHED`, main stays published) and the lock is released.

A `<sha>` main already contains prints `Already published` and exits 0 without a check; `status` shows it on main, already published, with no push warning.

A merge waiting for the publish lock names its holder; a finished merge empties the lock file, so it is never named.

Merges waiting for the lock land as a train: the next holder stacks them after its own branch (rebasing any that `main` or the stack moved past), runs one full check on the stack and fast-forwards `main` to it, so N waiting branches cost one check; if it fails, each is checked alone and lands or is refused on its own.

A rebased branch is moved to the commit that landed (`Published <branch> at <sha> (rebased from <old sha>; …)`); one that doesn't rebase cleanly is refused.

A branch that changes `.roundhouse.json` (in any case) is refused (it sets the gate, `notify` and `lock` the loop runs): a human merges that. In a loop's session (`ROUNDHOUSE_MANAGED=1`) a branch that changes any [guarded path](trust.md#guarded-paths) is refused the same way, naming it.

For an issue inside an [epic](configuration.md#epics) the target is the epic's branch, not `main`: the check runs as for `main` (main's committed check), the epic's branch fast-forwards (the issue rebased onto its tip when a sibling landed meanwhile; such a merge waits for the lock alone, in no train of `main`'s), nothing is pushed, and it prints `Integrated <branch> at <sha> into <epic branch>, epic <id>'s branch; main untouched at <main>.` A `<sha>` the epic's branch already has prints `Already integrated`. An issue no longer under the epic its plan integrates into (read from kata under the lock before the check, and again just before the epic's branch moves) is refused with the epic's branch untouched: its work would reach `main` outside that epic. The epic's own branch, run by the loop once every issue under it is closed, publishes to `main` by the epic's plan, also waiting for the lock alone, in no other merge's train; it reads the epic's issues under the lock before the check and again after it, just before `main` moves (for a merge request: before reading the remote and again just before the push), and refuses while one is open, while integrated work was moved out of the epic or closed as not delivered, while nothing was integrated, or while kata can't be read. An epic's branch that `main` moved past is rebased onto `main` and checked there.

With `publish` `"merge-request"` in the issue's plan it keeps those refusals but takes no lock and runs no check: it reads the branch's head on the remote (a head this repository lacks, such as a reviewer's fix-up, is refused: exit 1, nothing opened, the remote keeps it), lists every open pull request from that branch, whatever its base (a push changes each one's head), and, when the plan's `autoMerge` is false, refuses if any of this repository's among them has auto-merge on or doesn't show its auto-merge state in `gh`'s output, including one into another base (exit 1, nothing pushed; roundhouse never turns someone's auto-merge off: it names `gh pr merge <n> --disable-auto`, or closing the request so a new one opens), pushes the branch under a lease on that head (bounded like the main push; a commit pushed in between fails the push), opens or reuses this repository's own request from the branch into the plan's base (a rerun after a failure between the push and the record reuses it; a fork's branch of the same name, or a request into another base, is never adopted), turns on auto-merge with a merge commit (`gh pr merge --auto --merge --match-head-commit <sha>`) only when the plan's `autoMerge` is true (otherwise the request waits for a person to approve and merge it), then reads the request back (`gh pr view`) and reports success only if it is still this repository's, open (or merged, with `autoMerge` true), from the branch into the base, at the verified sha and, with `autoMerge` false, with auto-merge off (anything else: exit 1, nothing recorded as submitted), records `push: "requesting"` before it pushes and `push: "submitted"` with `pr: { number, url, head }` after, in `.git/roundhouse/published/<sha>.json`, comments it on the kata issue and prints `SUBMITTED: <sha> as pull request #N (<url>) …`, exit 0: submitted, not published, and local `main` is untouched.

When `gh pr list` or turning on auto-merge fails, it names the plan's policy (and the issue whose choice set it) and diagnoses that policy itself with the reads `doctor` makes (`gh auth status`, `gh repo view`, two `gh api` reads): `gh` missing or signed out, merge commits disallowed and, with the plan's `autoMerge` true, the repo's auto-merge setting off, each with the GitHub-side fix, which needs no loop restart. The plan is kept, so a config change no longer moves it; and `doctor` checks only the project's defaults, not an issue's choice.

It never approves a pull request.

A failed push or `gh` step exits 1.

The loop then follows the pull request (the issue stays `approved`) and rewrites the record's `push` to `merged` or `returned` once it ends.

### `roundhouse push`

Otherwise it pushes `main` to its upstream remote (`origin` without one) once, the way merge's push runs: no credential prompt (`GIT_TERMINAL_PROMPT=0`), stopped after `ROUNDHOUSE_PUSH_TIMEOUT` seconds (120 by default). On success it rewrites every such record for that remote whose commit the pushed `main` contains as `pushed` and prints `PUSHED: <sha>` (the tip); on failure it prints `UNPUSHED: <sha>` with the reason, leaves the records and exits 1.

With `"push": false` it says pushing is disabled and exits 0, changing nothing.

Refuses in a loop's session (`ROUNDHOUSE_MANAGED=1`).

This is the retry that `status`, `merge` and the records name.

### `roundhouse verify`

It takes no other command.

`--fresh` forces a run; `--main` runs the check committed on `main` (as `roundhouse merge` does); `--pre` runs HEAD's committed `precheck` instead, in the precheck's own line, never reused or recorded (with no `precheck` it is a plain verify).

Exits with the check's status, 2 when given a command or a bad argument, 75 when waiting timed out, 1 when git or the committed check can't be read, or 124 when the check outlived `checks.timeout` (1200 s unless `checks.timeout` in `.roundhouse.json` says otherwise); when it ran nothing, its last line ends `nothing ran`.

`--for` names it to the others (default: the session's issue).

### `tower`, `supervise` and `project`

These print JSON for the plugin and aren't meant to be run by hand.

`tower [--watch] [--agents JSON] [--asked JSON] [--seen JSON] [--names JSON] [--interactive JSON] [--project DIR]... [--keep DIR]... [--wanted DIR]... [--outage WHY] | --forget DIR...` is read-only but for its snapshot:

- `--outage WHY` is why the plugin's whole refresh failed, shown as the block's error.
- `--names` is `{ "<project dir>": "<name>" }`, the display names the block keeps for its listed projects. A project shown under one has it for its `name` everywhere the answer names it (section, rows, status-line segment, toasts); a blank name, one for a dir that isn't listed, or JSON that isn't an object is ignored, and the kept snapshot always holds the folder's name. It is display only: no kata project, path or session name changes.
- `--seen` is the previous answer's `seen`: the answer's `toast` is what's new since (one toast, at its most severe notice's level); without it the first answer only learns.
- `--interactive` is `{ "<pane>": { "cwd": "<folder>", "managed": false } }`, the window's agents: the answer's `dojo` lists, per listed project, the ones Open Dojo and Discuss may use (in its checkout, not in its worktrees folder, not a loop's worker, not exited).
- A dir flag without its DIR, or an unknown argument, prints the usage and exits 2; `--agents`, `--asked`, `--interactive` or `--seen` JSON that isn't an object is ignored.
- `--watch` keeps running: it prints an answer at once, then another whenever a listed project's `.git/roundhouse/` changes or a line of new inputs (`{ "at": N, "args": [the flags above] }`) arrives on stdin, until stdin ends, each answer's `seen` carried to the next.
- Each set-up project's section carries `issues`, whether its loop runs or not: every open issue and those closed in the last `board.doneDays` days (3 by default), as a tree in display order (a child right after its parent, with its `depth`), each with its `work.status`, attention, owner, priority, labels, parent, child counts, open blockers, last update, close time and reason, and an open one's place in `roundhouse next --queue`'s picks (`queue`) or its not-ready reason (`why`). No body or comment is included. A failed kata read leaves `issues` null and says why in `issuesError`.

The plugin runs one `--watch`, so the block follows a loop within a second of its state changing, with no process started per refresh.

## Environment

| Variable | Set by | Read by | Meaning |
|---|---|---|---|
| `ROUNDHOUSE_MANAGED` | the loop (`1`) in each session's command | `omp/extensions/one-shot.js`, `roundhouse merge`, `roundhouse push`, `roundhouse approve`, `roundhouse config` | The session is the loop's. The omp extension holds it to the session prompt's rules; `merge` then publishes only as the evaluator whose run record (`ROUNDHOUSE_SESSION`, in `.git/roundhouse/runs/`) is for the issue `kata list` shows with `work.status` `approved` and that branch as `work.branch`; `approve`, `push` and `config set`/`unset` refuse. |
| `KATA_AUTHOR` | the loop: the session's role (`generator` or `evaluator`) | kata, `omp/extensions/one-shot.js`, `omp/extensions/verify.js`, `roundhouse merge` | The author kata records for the session's writes, and which role's rules apply. The loop loads `omp/extensions/verify.js` into every session; the extension opts the evaluator out itself when this is `evaluator`. `roundhouse reply` and the loop's own writes clear it. |
| `ROUNDHOUSE_SESSION` | the loop: `<issue>-<run uuid>` | `roundhouse verify` (the label it queues under), the project's `lock` command, the plugin | Names the session. A session's own shell must keep it when it runs `lock`. |
| `ROUNDHOUSE_ISSUE` | the loop | `omp/extensions/one-shot.js` | The issue the session works. |
| `ROUNDHOUSE_TARGET` | the loop | the session prompt | The branch the issue's work lands on: `main`, or for an issue inside an [epic](configuration.md#epics) the epic's branch, where its worktree starts. |
| `ROUNDHOUSE_OMP` | the loop: `.git/roundhouse/runs/<run>.omp.json` | written by `omp/extensions/one-shot.js`, read by the loop | `{id, file}` of the session's omp transcript, so the loop logs its cost. It counts only when `id` is the session id the loop started that omp with (`--session-id`, on the run record); a run record from before that takes the file's `id`. |
| `ROUNDHOUSE_STATE` | the loop: `.git/roundhouse/runs/<run>.state.json` | written by `omp/extensions/one-shot.js`, read by the loop, status and the block | What the session reports as it runs: its state, running cost and retries, and `ask` (`{ id, since }`) while its agent's ask tool runs, which `roundhouse answer` matches. Once its omp has read them, `context` (`{ window, used, free, reserve, categories: [{ id, label, tokens }] }`) and `subagents` (`{ running, finished, jobs: [{ id, name, state, since, completion? }] }`: its running subagents, `completion` only when omp estimates one), each `null` when omp can't say; never a prompt or tool data. `roundhouse status --json` carries the file as each session's `reported`. |
| `ROUNDHOUSE_INBOX` | the loop: `.git/roundhouse/runs/<run>.inbox.jsonl` | written by the loop, read by `omp/extensions/one-shot.js` | Lines the loop tells the session (for instance to stop and hand off), delivered once each. |
| `ROUNDHOUSE_ASK_TIMEOUT` | the loop, from `ask.timeoutSeconds` | the session prompt | Seconds the session's `ask` waits for you; `0` skips the ask. |
| `ROUNDHOUSE_SUBAGENT_MODEL` | the loop, when `route.subagents` is set | `omp/extensions/one-shot.js` | The selector every subagent of the session runs on. |
| `ROUNDHOUSE_VERIFY_TIMEOUT` | you | `roundhouse verify`, `roundhouse merge` | Seconds to wait for a verification slot (default `max(1800, 1.5 × checks.timeout)`: 1800 with the default `checks.timeout`); `verify --timeout` overrides it. |
| `ROUNDHOUSE_MERGE_LOCK_TIMEOUT`, `ROUNDHOUSE_PUSH_TIMEOUT` | you | `roundhouse merge`, `roundhouse push` | Seconds to wait for the publish lock (default that verification wait plus `checks.timeout`: 3000 with the default `checks.timeout`; merge only) and to let the push run (120). |
| `ROUNDHOUSE_NOW` | tests | `roundhouse tower`, `roundhouse status` | A fixed clock in epoch milliseconds that the block's ages are drawn against. |
| `TERN_PLUGIN_DATA` | Tern: the plugin's data directory | `roundhouse tower` | Where the tower keeps each repo's last clean status read (`tower.json`). Without it nothing is kept between refreshes. |
| `ROUNDHOUSE_TIME_SCALE`, `ROUNDHOUSE_DEADLINE_SCALE`, `ROUNDHOUSE_ROUNDS`, `ROUNDHOUSE_TEST_PARALLEL` | tests | the loop, the plugin, `roundhouse tower`, `test/check.js` | Test harness knobs: see [Development](development.md). |
| `XDG_CONFIG_HOME` | you | the loop, `roundhouse doctor` | Where [user config](configuration.md#user-config) lives: `$XDG_CONFIG_HOME/roundhouse/config.json`. It must be an absolute path (on Windows an absolute Windows path, `C:\…` or `\\server\…`): otherwise it is ignored and `~/.config` is used, `%APPDATA%` on Windows. |
| `XDG_STATE_HOME` | you | `roundhouse verify`, the loop | Where machine-scope state lives (verification slots, the loop's startup lock): `$XDG_STATE_HOME/roundhouse/`, else `~/.local/state/roundhouse/`; on Windows `%LOCALAPPDATA%\roundhouse\` unless it is an absolute Windows path. |
| `PI_CODING_AGENT_SESSION_DIR`, `PI_CODING_AGENT_DIR` | you (omp's own) | the loop, `roundhouse status`, `roundhouse init`, `roundhouse doctor` | omp's session directory (the first, else the second's `sessions/`, else `~/.omp/agent/sessions/`): the only place a session's cost is read from. `PI_CODING_AGENT_DIR` (when an absolute path, else `~/.omp/agent`) is also omp's user-level folder: `init` links the prompts into its `prompts/` and `doctor` checks them there. |

## What `doctor` checks

`doctor` also checks the repo: it fails when there is no `main` branch. With commits, its next step is `Rename the trunk: git branch -m <current branch> main, then make main the default branch on the remote.` (`<trunk>` on a detached HEAD): the loop publishes to `main`, and a second trunk beside `master` would push a branch the team never sees. With no commits, it says `this repo has no commits yet: the loop builds from main.` with the next step `Make a first commit on main.`, and prints no line saying the repo is on a branch.

It reports: tools on PATH, a Bun older than 1.4.3 and a Tern older than 0.9.55 (`tern --version`, which reaches no daemon; a `tern` that names no version is unknown); the OS-dependent features (area `platform`), one finding each, `on` with the tool found, `off` with the tool it didn't find, or `unavailable` where nothing implements it on this OS: locks (required: `lockf`, else `flock`, named; with neither it fails naming both; on Windows a byte-range lock held by `powershell`, which Windows ships, named with its path), keep-awake (`caffeinate` on macOS, `systemd-inhibit` on Linux, unavailable on Windows; the finding also states the `keepAwake` level in effect and the inhibitor the loop starts for it) and screen-lock detection (`ioreg` on macOS; on Linux `loginctl`, when the loop has a login session; unavailable on Windows; `holdWhenLocked` needs it), where an optional feature that is off or unavailable is a note (`·`; `"status": "note"` in `--json`), never a failure; an uncommitted change in the checkout that has main checked out (it blocks every merge; the files are named), `.roundhouse.json` validity, main's committed check against your working copy, each role's model selector, the file it comes from and the model and effort omp's `modelRoles` resolve it to under the role's preset (`model.generatorPreset`, `model.evaluatorPreset`, else omp's default preset `modelPreset`; the role name when omp can't say), a failure when a configured preset can't be started on (no such preset in omp, omp older than 19.6.1, or omp's config unreadable), the judge (its selector, `model.judgeType` and the file each comes from), with a `route` the three tier selectors and each role's `auto` or pinned tier, each sourced to the user or project file, the kata binding,

the prompt and kata links (or the project's prompt override), main's push remote (without any user, password or token in its URL, `scheme://` or scp-style `user:token@host:path`), the lock file, the [tracker source](sources.md) in one line (a note when `source` isn't configured; configured, its command and the last sync's result, the loop's or a hand-run `roundhouse sync`'s, read from its record and never run; a failing last sync is a failure), whether kata has a Docbank (area `docbank`: ok when it does, so a landed issue's cited evidence is kept as its attachments ([Evidence](loop.md#evidence)); a note when it doesn't, so that evidence goes with the worktree; unknown when it can't be told, as when the project has no issue yet to ask about), the loop, run records (a blocked run with the steps that clear it) and corrupt state. For a `publish: "merge-request"` project it also reports, each failure with what to change: `gh` missing from PATH or not signed in (`gh auth login`), the GitHub repo not allowing merge commits (an error: rebase and squash aren't allowed, so no pull request could merge), the repo's auto-merge setting disabled (checked only when `autoMerge` is true), and whether `main`'s rulesets or branch protection require approvals (a note that pull requests will wait for a person; unknown when it can't read them). It also reports the CI status of `main` on GitHub (area `main CI`): passing or still running is ok, failing is a failure naming the failed checks, and no check run or status at all is unknown, with the workflow trigger to add (`on: push`), because the loop treats such a `main` as unchecked, never as red. It also lists what closed issues left behind, each as unknown with the command that would deal with it (never a failure, and it deletes nothing): the worktree of a closed issue under the `worktrees` folder (safe to remove when its HEAD is in main and nothing is uncommitted, else with the command that shows what main lacks), a folder there that git doesn't list as a worktree, the local branches and the publish remote's `roundhouse/*` remote-tracking branches (as of the last fetch) of closed issues, matched by `work.branch` or `roundhouse/<id>`, each safe to delete or holding commits main lacks, and a stash a session left for one. The safe ones' next steps also name `roundhouse cleanup`, which removes them all. What it can't know is reported as unknown: credentials and push access, the Tern plugin's installed copy. It changes nothing and never runs the check, the lock, the source command or tern's daemon, and never fetches or pushes; its only outside calls are `tern --version`, `kata projects show`, `kata list --status closed`, `kata list --status all --limit 1` and a `kata docbank attachments link` of a path that doesn't exist (which attaches nothing: kata's answer says whether it has a Docbank), the read-only `omp config list --json` (model roles and presets), which sends no prompt, `omp worktree --help` (with `clone` on, to see that omp has `worktree add`), and for a `"merge-request"` project `gh auth status`, `gh repo view`, two `gh api` reads and one `gh api graphql` query for `main`'s CI status.

Two of those are failures, as the loop's startup is: `holdWhenLocked` true (in either config) while screen-lock detection isn't on fails in the loop's own words, `holdWhenLocked is true in <file>, but screen-lock detection is <state>: <why>.`, with the next step `Set holdWhenLocked to false in <file>.`; and the lock, which, like the loop, it looks up on `PATH` when its value has no path separator (a fail when it isn't there) and otherwise reads as a file from the repo root (a fail when it is missing or not executable).

`doctor`'s GitHub checks follow the project's defaults only: an issue whose own `publication.*` choice asks for a merge request (or auto-merge) in a `"merge"` project gets that diagnosis from `roundhouse merge` when its publish fails. A project that never publishes a merge request (`push` false included) needs no `gh`.

Its `mcp` area states the [`mcpServers`](configuration.md#mcpservers) limit: a note when it isn't set (sessions load every MCP server omp discovers), ok with the names when it is, saying it needs omp 19.4.3 or newer and limits MCP discovery, not what a session's shell can reach. A bad value is a `config` failure in the loop's words. `doctor` doesn't ask omp's version; the loop's start refuses an older omp, and that refusal is the `loop` area's `its last start failed` line.

## omp commands

Slash commands for your own omp sessions, run in a project's checkout. `init` links them user-level from `omp/prompts/` (see [Project files](files.md)); none of them is a loop session, claims an issue or takes a slot.

| Command | Does |
|---|---|
| `/roundhouse-setup [check command]` | Set the repo up for a loop: finds and times the check, runs `roundhouse init` on a branch, fills gaps in `AGENTS.md`, merges the setup files once you agree, and ends at a clean `roundhouse doctor`. Starts no loop. The first Set up or `roundhouse init` on a machine links it, so it is there from your second project on. |
| `/roundhouse-issue <what you want \| id>` | File one issue, or rework an existing one, with a Problem, the wanted behavior and acceptance an evaluator can check, sized for one session. A new issue is created complete in one `kata create`, since the loop picks up an open issue as soon as it exists; an issue in flight is commented on, not edited. |
| `/roundhouse-plan <spec file, description or mirror id>` | Break a PRD or spec into one-session issues ordered with `--blocked-by`, each requirement covered by some issue's acceptance. Shows you the plan first and creates nothing until you approve it, then files blockers first. Given a tracker ticket's mirror (an open issue labelled `source`), it plans that ticket and files the issues under it: see [Planning a mirror](sources.md#planning-a-mirror). What `roundhouse plan` runs. |
| `/roundhouse-unblock [id…]` | Walk through the issues waiting on your reply (all of them without ids): what is blocked, the options and their cost; posts your answer with `roundhouse reply` once you decide. What the block's Unblock with agent runs. |
| `/roundhouse-recap [since]` | What landed (24 hours by default) and how to try each change, what waits on you, what didn't land and why, how often evaluations sent work back in the window and the recurring reasons, with one suggested change each (`Sent back`), and the cost. Read-only. |
| `/roundhouse-diagnose [id or symptom]` | Why the loop isn't making progress: reads `doctor`, `status`, `--dry-run`, `waiting`, `history` and the feed, names one cause with its evidence and one fix, and asks before running it. |
| `/roundhouse-next [role id]` | A build session: what the loop runs in each tab. Alone, it claims the next issue for a session you run by hand. |
