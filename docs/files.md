# Project files and loop state

Part of the [Roundhouse README](../README.md).

- [What `init` links](#what-init-links): prompts, the evaluator guard; [the optional kata contract](#kata-contract-optional)
- [Project files](#project-files): `.roundhouse/config.json`, `.roundhouse/.gitignore`, `.roundhouse/state.json`, `project.json`
- [Identity and recovery](#identity-and-recovery): a moved or copied checkout, `git clean -fdx`, another user
- [Loop state](#loop-state): every file in the project's state dir (`$XDG_STATE_HOME/roundhouse/projects/<uuid>/`, `roundhouse state-dir`), and what to do with it after a crash
- [Upgrading](#upgrading): from `.roundhouse.json` and `.git/roundhouse`, interruption and rollback

## What `init` links

`init` links the following:

- **Prompts.** Every `omp/prompts/*.md` is linked as a user-level omp prompt, `~/.omp/agent/prompts/<name>.md` (under `$PI_CODING_AGENT_DIR/prompts/` instead when that variable is set to an absolute path, as omp reads it): `/roundhouse-next`, which every session starts with, and the [omp commands](cli.md#omp-commands) you run yourself. `init`'s output and `doctor`'s lines name the folder used. Each loop links them the same way at start, so a second machine or a teammate's clone that never ran `init` gets them too; the feed names each one it linked or relinked. Rerun `roundhouse init` in any project after an update that adds one (`doctor` names a missing link). A link that points nowhere, or at a file whose content differs from this tool's (an old checkout), is relinked (`relinked <link> → <file> (was <old target>)`) and `doctor` fails it until then; a link to a byte-identical copy is kept, and a plain file is never overwritten. A project that needs different roles can keep its own `.omp/commands/roundhouse-next.md`, which takes precedence; the same holds for each of the others.
- **Windows.** Where Windows refuses a symlink (no Developer Mode, not an administrator), each of these links is a copy of the tool's file that roundhouse records as its own (under `%LOCALAPPDATA%\roundhouse\copies\`, or an absolute Windows `$XDG_STATE_HOME`'s). `init` refreshes a copy of its own whose source changed, and a launch refreshes a worktree's; `doctor` accepts an up-to-date copy and fails a stale one with `run roundhouse init` as the step. A copy edited since is yours and is never overwritten. A folder (a `shared` one) is a junction, which needs no rights.
- **Background processes.** A session's omp runs interactively (its tab's program, never `omp -p`), and what it leaves running is omp's (19.4.10 and later) to decide, not roundhouse's: roundhouse stops nothing a session started. When the session ends, at its normal end, when its tab closes or on SIGTERM, omp stops the `&` jobs its bash tool started (`npm run dev &`, a file watcher), their children and `nohup`'d ones too. Two kinds are left running: a service the bash tool registered (its `name`), which omp's own background process keeps, and a process that detaches itself into a session of its own (a daemon's double fork and `setsid`). Stop those yourself. A non-interactive omp (`omp -p`, which the loop doesn't run) leaves every one of them running. The generator's `verify` tool isn't a bash job: a session interrupted mid-check aborts the call, which sends `roundhouse verify` SIGTERM, ending its check and freeing its slot.
- **Evaluator guard.** The generator and evaluator of an issue share a worktree, so nothing under `.omp` there may be the generator's. A kata extension link an earlier roundhouse made in a worktree is removed at its next launch (unless `main` tracks the path), and a worktree no longer gets one.
  - No evaluator is launched for a branch that changes a [guarded path](trust.md#guarded-paths) (`.omp`, `AGENTS.md`, `.roundhouse/config.json`, the context files, skills and MCP servers omp loads, in any case), or leaves untracked or ignored files under one. The issue is `blocked` with `work.attention` `needs-human`, its comment naming the files.
  - The generator's `handoff` is refused for the same files (one list, `GUARDED` in `src/publish/guarded.ts`), so it can restore them while it still can; the session prompt says so up front.
  - A change the work needs in one of them is proposed instead: the `handoff` tool's `proposal` (a patch to those files alone) is saved outside the branch, `roundhouse waiting` lists it and `roundhouse approve` applies it to main. A session's bash refuses a typed `roundhouse approve`.
  - In the block, a pending proposal is a Needs you item (under Proposals) shown beside the list with its files, branch, author and diff, and Approve (⌘↵, `roundhouse approve <id>`) and Reject (`--reject -m`, the reason typed in its field); a failed approve shows its message under it and keeps the item.

## Kata contract (optional)

`omp/extensions/kata.ts` adds kata's agent contract to the system prompt of your own omp sessions. Roundhouse doesn't install it; to use it, run this once from the Roundhouse checkout:

```sh
mkdir -p ~/.omp/agent/extensions
ln -s "$PWD/omp/extensions/kata.ts" ~/.omp/agent/extensions/kata.ts
```

It stands alone and adds the contract only in a folder with a `.kata.toml` above it; elsewhere it does nothing and says nothing. Roundhouse's own sessions (and ones Tern restores after a restart) have their own workflow instructions, so it skips them, and a prompt that already holds it is never given it twice. The contract is read once per project per omp process; when that read fails, the notice says why, once, and it isn't read again until omp restarts.

Earlier versions linked it into every project and worktree as `.omp/extensions/kata.js`: `roundhouse init` removes that link (a symlink to the tool's file, or the tool's own recorded copy) and leaves any other file at that path alone.

## Project files

A project keeps its settings in the repo and everything private in the user's state home:

| Path | What it is |
|---|---|
| `.roundhouse/config.json` | The project's [settings](configuration.md), committed. Verify, merge and the main check read the copy committed on `main`. |
| `.roundhouse/.gitignore` | Committed; holds `/state.json`, so the identity below is never committed. |
| `.roundhouse/state.json` | `{"id": "<uuid>"}`, ignored, in the main checkout only: this checkout's identity. A worktree's copy (`omp worktree add` clones ignored files) is never read; the identity is always the main checkout's. |
| `$XDG_STATE_HOME/roundhouse/projects/<uuid>/` | The project's state dir ([Loop state](#loop-state)); `~/.local/state/roundhouse` without `XDG_STATE_HOME`, `%LOCALAPPDATA%\roundhouse` on Windows. `roundhouse state-dir` prints it. Created `0700`. |
| `project.json` (in the state dir) | `{ id, checkout, at }`: the checkout that owns the state dir, which tells a moved checkout from a copy. |

The whole `.roundhouse/` tree is a [guarded path](trust.md#guarded-paths) (a session's branch can't change it; changes are proposed and approved), except the ignored `state.json`.

### Daemon files

`roundhouse daemon` keeps its files in `$XDG_STATE_HOME/roundhouse/daemon/` (`%LOCALAPPDATA%\roundhouse\daemon` on Windows). The daemon creates the folder `0700`; a client refuses one that is another user's or open to others.

| File | What it is |
|---|---|
| `daemon.lock` | Held by the running daemon for its whole life. Only the holder serves, and only the holder may remove a socket left behind by a daemon that died. |
| `daemon.json` | `{ pid, instance, release, protocol, endpoint, token, started }`, `0600`, published once the endpoint is ready and private, removed when the daemon stops. The token is the connection secret: never print or share it. |
| `daemon.sock` | The Unix socket, `0600`. On Windows the endpoint is a named pipe `\\.\pipe\roundhouse-<instance>`, named in `daemon.json`. |
| `daemon.log`, `daemon.log.1` | What the daemon did, redacted (no tokens, request contents or answers). Kept under 1 MiB: the full log becomes `daemon.log.1`, replacing the previous one. |

### The project registry

The projects you listed live in the state home, beside the daemon's folder, by checkout id: `roundhouse projects` and the daemon's `projects.*` methods read and write them. A registered project is one in this list; a known one is any with a state dir; the two differ, and removing a project from the list never deletes its state dir or history. Removal is refused while that state holds a running loop, a live, recovering or blocked session, a session record it can't read or a saved Run. A blocked session's outcome is unknown, so its refusal gives the steps `roundhouse status` shows to clear it; once its record is gone the project can be removed.

| File | What it is |
|---|---|
| `registry.json` | `{ version, revision, projects, intents, imports }`, `0600`. `projects`, in display order: `{ id, name, slots, host, added }` (`name`, `slots` and `host`, the local host preference `tern` or `headless`, are `null` until set). A project's location is not stored here: it is the checkout its `project.json` names. `intents`: `{ <id>: { run, host, source, confirmed, at } }`, explicit run intent kept apart from membership; one an import brought from the Tern list is `confirmed: false` and starts nothing. `imports`: each applied import's digest, source and the ids it added. Every write replaces the file whole and bumps `revision`; a `registry.json` that can't be read (torn, a literal `null`, not a version 1 registry) is refused, never written over; only a missing file is an empty registry. |
| `registry.lock` | Taken by each write, which rereads the file under it, so writers take turns. |
| `loops.json` | `{ version, loops, ops }`, `0600`: what the daemon's [loop supervision](cli.md#roundhouse-daemon) wants for each project, by id: `{ revision, run, mode, paused, host, slots, session, since, launch, restart, effects, stop, error, at }`; and `ops`, the newest 256 op receipts, oldest first: `{ op, key, result, at }` (`key`: the action it answers, its method, project, client and params). `launch` (`{ at, pid, id }`) is written before a loop is spawned and its pid after, until the loop holds its lock or ends: `pid` is the `bin/roundhouse` the daemon spawned (whose child is the loop), `id` the launch id it passed as `run --launch`, which the loop writes into `loop.lock/owner.json`; a `launch` with no `id` is an older daemon's. `stop` says why `run` is false (`drain`, `detach`, `stopped`, `failed`, with `error`). `effects` lists, oldest first, what actions still have to do to a loop (`{ kind, token, launch }`: `kind` `drain`, `detach`, `restart`, `pause` or `resume`; for the loop whose `loop.lock` holds `token`, or with `token` null the loop whose `loop.lock` names `launch.id`); one is removed once delivered or once that loop is gone. One whose `launch` has no `id` is never delivered (no loop can be shown to be its): it stays, reported in the loop's `error`, while a loop holds the lock, and goes with it. A file from before `effects` (with `pending`) is read as one. What the daemon observes is not stored. A `loops.json` that can't be read (torn, not a version 1 file, or any entry or receipt malformed) is refused, never written over, and refuses `projects.remove` until it is restored or moved aside; none at all means no loops. |
| `loops.lock` | Taken by each write of `loops.json`. |

## Identity and recovery

Every command that writes state finds the state dir from the main checkout's `.roundhouse/state.json`; `roundhouse init` makes it, and read-only commands (`status`, `doctor`, `tower`, `--dry-run`, `state-dir`) never make, move or repair anything: with no usable state they report it.

Several `roundhouse init` runs on one checkout at once (a script setting up fresh clones) take turns on `<git common dir>/roundhouse-setup.lock` while they read and set up the identity, so every one of them succeeds with the same id.

- **Moved checkout.** The folder moved (or was renamed) and `state.json` came with it: the record names a checkout that is gone, so the next command that writes state adopts the move and rewrites `project.json`. Nothing to do.
- **Copied checkout.** A copy of the folder carries the same id while the original still holds it. Every command refuses in the copy: run `roundhouse init --new` there for an identity of its own. The original and its state are untouched, and the copy starts with no history.
- **`git clean -fdx`, or a new clone at a reused path.** `state.json` is gone but a record still names this path. `doctor` and `init` list the candidate ids: `roundhouse init --reconnect <id>` takes the old state back; `roundhouse init --new` starts a fresh identity for a new clone.
- **Another user or state home.** An id with no state dir under this user's `$XDG_STATE_HOME` (another account's, another `XDG_STATE_HOME`, or it was deleted) is refused: run roundhouse with the state home that holds it, or `roundhouse init --new`.
- **Committed `state.json`.** Every clone would carry the identity: `git rm --cached .roundhouse/state.json`, commit, and keep `/state.json` in `.roundhouse/.gitignore`.
- **Symlinks and strangers.** `.roundhouse`, `state.json` or the state dir as a symlink (or not what it should be), or a malformed `state.json`, are refused: roundhouse never follows them. Replace them with a real directory and file, then `roundhouse init` (a lost or malformed `state.json` has `--reconnect <id>` and `--new` as above).

## Loop state

The loop's state lives in the project's state dir, `$XDG_STATE_HOME/roundhouse/projects/<uuid>/` (`roundhouse state-dir` prints it). After a crash, `roundhouse status` and `roundhouse doctor` say what needs you; nothing here needs deleting for a loop to start again except where noted.

| Path | What it is | After a crash |
|---|---|---|
| `loop.lock/` | The singleton lock: `owner.json` (pid, slots, session, host, run, code hash, and the daemon's launch id when it launched the loop) and, while the loop runs, `board.json` (what the block's queue shows). | A dead owner's lock is replaced by the next loop on its own. Delete the directory (and a `loop.lock.takeover/` beside it) by hand only when a start is refused as unreadable or stuck and `roundhouse status` shows no loop running. |
| `workers/<attempt>/` | A headless worker's attempt (`roundhouse run --host headless`): `spec.json`, `owner.json` (the owner's record), `owner.lock`, `journal.jsonl`, `lineage.json`, `omp<N>.stderr`, `owner.log`. `roundhouse worker list` and `worker show <attempt>` read them. | **Keep** while the attempt's run is open: a blocked attempt (`worker show` lists why) is cleared by hand after checking its processes, then by removing its `owner.lock`. |
| `runs/` | One record per session, `<run>.json`, with its `.omp.json`, `.state.json`, `.inbox.jsonl` (see [Environment](cli.md#environment)) with its `.inbox.jsonl.offset` and `.inbox.jsonl.answers` (the receipts `roundhouse answer` waits for), `.config.yml` (the `--config` overlay its omp gets: `ask.timeout`, compaction, `power.sleepPrevention`) and `.env` (the env its tab sets, read back when Tern restarts its omp without it). Finalizing a run removes them. | **Keep.** Startup recovery reads them to finalize or block what was running; clear a blocked run with the steps `status` shows, not by deleting. |
| `replied/` | One empty file per issue you replied to, that the loop applies to clear that issue's retry counters, then removes. | Safe to delete; a reply not yet applied then leaves the counters as they were. |
| `counters.json` | Retry counters: infrastructure failures, no-progress sessions and failed rounds per issue, and the issues escalated to `blocked`. | Safe to delete; every limit starts over, so an issue at its limit gets its sessions again. |
| `checks.json` | Main-check results by SHA, and the broken-main repair state. | Safe to delete; main is checked again. |
| `main-fail-<sha>.log` | The whole output of a failed main check; the repair issue holds only this path and the last 20 lines. | Safe to delete once `main` passes. |
| `times.jsonl` | One line per check `roundhouse verify` ran or reused: how long it waited and ran ([Check times](loop.md#check-times)). | Safe to delete; `roundhouse checks` and the block's Check time start over. |
| `source.json`, `sync.lock` | With a [`source`](configuration.md#source): the last sync's outcome, and the lock a loop's sync and `roundhouse sync` share. | Safe to delete when no sync is running. |
| `tasks/<name>.json`, `tasks/<name>.lock` | With [`tasks`](configuration.md#tasks): when a loop first saw the task and its last run (`started`, `ended`, `ok`, `skipped`, `code`, `reason`, the output's `tail`, for an `issue` task the `issue` it filed, and `failing` while its failure issue is owed a "passed again" comment), `running` (`pid`, `since`) while a run holds it, and the lock one run of it holds, the loop's or `roundhouse task run`'s. | Safe to delete when no task runs; a task without a record is first due one `every` (or its next `at`) after a loop next sees it. |
| `task-drafts.json` | Tasks `roundhouse config set` (or the settings' Add task) is building that lack a trigger or an action, by name, until the write that completes one commits it to `main`'s `.roundhouse/config.json`. | Safe to delete: the drafts are lost, nothing else. |
| `landings.json` | Each landed issue's check of the open issues tied to it (see [After a landing](loop.md#after-a-landing)): the tied issues, the model's answer and what was done to each, by issue and commit. | Safe to delete; a landing still pending then goes unchecked, and none checked already is checked again. |
| `stopped.json` | Written when the loop drains or detaches, so a supervisor can tell a stop you asked for from a crash. | Safe to delete. |
| `start-error.json` | Why the last start failed (`retryable` when only a model probe's timeout, connection error or provider 5xx failed it: the plugin starts it again); the next loop that runs removes it. | Safe to delete once you've read it. |
| `loop.stderr` | What the loop the daemon last launched printed on stderr, read when it exits to judge a failed start. Replaced by each launch. | Safe to delete. |
| `paused`, `slots` | `--pause` and `--slots N`, each naming the run it applies to; a later run ignores them. | Safe to delete. |
| `feed.jsonl` | The event feed the block shows. Past 1 MiB an append cuts it to its newest 256 KiB. | Safe to delete; the block's feed starts empty. |
| `log.jsonl` | One line per finished session, with its handoff, model, cost and omp session id (the `--session-id` the loop started it with, kept even when omp reported no cost), and one per [worktree task](tasks.md#worktree-tasks-commit-on-a-branch) landing (`role` `task`, `id` `task:<name>`, the landed commit as `handoff.commit`). | **Keep** while you use a `budget`: spend is counted from it. |
| `budgets.json` | Each issue's own cost limit from `roundhouse reply <id> --budget`, `{ "<id>": usd }`; the loop drops an issue's entry when it closes. | Safe to delete; those issues fall back to `budget.issue`. |
| `plans/<id>.json` | An issue's publication plan, kept once and used by `roundhouse merge`: `integration`, `publish`, `autoMerge`, `base` (the branch it lands on: `main`, or its epic's branch), `epic` (an epic's issue: the epic's id), `from` (where each choice came from: `project` or an issue id) and `at`. An epic's own plan also has `root`, `branch`, `epicBase` (where the branch was made) and `created`. The loop writes it just before the issue's first claim. | Safe to delete for an issue on `main`; the next `roundhouse merge` makes it again from `main`'s committed config and the issue's metadata, which may pick different choices than the first time. **Keep** an epic's: without it the loop no longer publishes that epic, and its branch reads as someone else's. |
| `scopes/<id>.json` | An active Run (`roundhouse run --issue <id>` or `--epic <id>`): `id` (the Run's), `kind` (`issue` or `epic`), `issue`, `models` (`generator`, `evaluator`: a selector each, or null for the project's), `plan` (the issue's publication plan, as `plans/<id>.json`), `workers` (an epic Run's) and `at`. Written once, before anything is claimed; its sessions carry its `id` as `scope`. An epic Run is first written with `starting` (`{ pid }`, the starting process) and rewritten without it once every issue under it is reserved: until then the loop admits, publishes and shows none of it, and it withdraws one whose starting process is gone. Each issue an epic Run holds has one too, `{ id, kind: "member", issue, of }` (`of`: the Run's parent), made as it joins and removed as it leaves or the Run ends: the same name an issue Run takes, so no issue is in two Runs. When the Run ends it moves to `scopes/ended/<run id>.json` with its last control state, `ended`, `outcome`, `spend` (its logged sessions) and `publication`; an end cut off after that record is finished by the next loop round without writing it again. | **Keep** an active one while its Run runs: without it the issue goes back to the loop's own scheduling. A member whose Run is gone is removed by the loop. Ended ones are history, safe to delete. |
| `scopes/<run id>.decided` | Who has a Run that was saved: `taken` (the loop's first claim under it) or `withdrawn` (a `run --issue` or `--epic` refused after saving it), whichever came first. A start that finds it taken reports the Run as started; a claim that finds it withdrawn backs out. Removed when the Run ends or its withdrawal is done; a withdrawal cut off part-way is finished by the next loop round. | **Keep** while its Run is active. |
| `scopes/<run id>.control.<n>` | A Run's controls (`roundhouse --run <run id>`), one file per revision `n`, made with link(2) so two controls of one revision can't both apply: `{ revision, paused, workers, stopping, at }`; the highest is the Run's state. Removed when the Run ends. | **Keep** while its Run is active: without them a paused or stopping Run runs again as it started. |
| `published/<sha>.json` | Each publication's push outcome, per commit; `already` when `roundhouse merge` found the commit on main with no record of its own; `requesting` (with `autoMerge`) written before a merge request's push, then `submitted` (with `pr`) for a pull request the loop still follows, rewritten `merged` or `returned` once it ends. Each publication keeps the newest 200 by mtime and every failed, pending, requesting or submitted one. | Safe to delete, except a `requesting` or `submitted` one: without a `submitted` one the loop can't follow that `approved` issue's pull request (it says so in the feed), and without a `requesting` one a rerun can't tell it already pushed. Otherwise `status` then shows that push as unknown. |
| `integrated/<sha>.json` | An epic's issue integrated into the epic's branch at that commit: push `integrated`, with `target`, `epic`, `issue`, `main` and `onto` (the epic's tip it landed on; absent when `roundhouse merge` found the commit already there). Kept apart from `published/`, so the epic's own publication at the same commit never replaces it; never pruned. | Don't delete or edit while the epic is unpublished: the epic proves each done issue's work is in its branch by these, so a missing or unreadable one holds it for you. |
| `accepted/<epic>.json` | The publication problems of an epic you accepted as they are with `roundhouse reply <epic> --accept <key>`: `decisions`, each the problem's `epic`, `branch`, `tip`, `kind`, `record`, `issue` and `key`, with `by`, `at` and your `reply`. A decision counts only for that problem at that tip. | **Keep** while the epic is unpublished: without it the problem holds the epic again. |
| `verify/results/<sha>.json` | Signed observed check outcomes shared by worktrees, the newest 200 by mtime; `verify/key` signs them. | Results are safe to delete (the check runs again); leave `key`. |
| `verify/lock.<k>`, `verify/holder.<k>.json`, `verify/wait-*.json` | The verification slots in repo scope (machine scope keeps them under `XDG_STATE_HOME`): slot `k`'s flock file, who holds it, and each waiting check's ticket (rewritten every 10 s while it waits, with how many merges started ahead of it: after 3, a session check goes before later merges). `verify/pre/` holds the same for the precheck's line. | Safe to delete when no `roundhouse verify` is running; a dead holder's lock is dropped by the kernel and a dead waiter's ticket skipped (so is one not rewritten for 60 s, whatever its reused pid), so nothing needs deleting. |
| `proposals/<id>.json` | A session's proposed change to `AGENTS.md`, `.roundhouse/config.json` or `.omp`, waiting for `roundhouse approve`. | **Keep** until you approve or reject it: deleting one drops that proposal. |
| `approvals.jsonl` | One line per `roundhouse approve` decision. | Safe to delete; it is a record only. |

If a loop stops partway through claiming an issue, it blocks that run instead of guessing what happened. To clear it, follow the steps the block shows when you select the run (`roundhouse status` and `roundhouse doctor` print them too).

## Upgrading

A project set up before `.roundhouse/` keeps its settings in `.roundhouse.json` and its state in `<git dir>/roundhouse` (`.git/roundhouse`). Commands that read the state refuse it with `run roundhouse upgrade` until it is moved:

1. Stop the project's loops (**Stop** in the block, or `roundhouse --stop`) and let its sessions finish: `roundhouse upgrade` refuses while a loop, a `roundhouse verify`, a `roundhouse merge` or a run that may still run is active, naming each.
2. Run `roundhouse upgrade` in the main checkout. It sets up the identity, moves the old store into the state dir (rewriting its own absolute path inside the moved files), removes the empty old dir, and moves `.roundhouse.json` to `.roundhouse/config.json` byte for byte. When `.roundhouse.json` is committed on `main` and `main` is checked out there with no local changes to it, it commits the move as `chore: move .roundhouse.json to .roundhouse/config.json`.
3. If it didn't commit (it printed why and the commands), run them: `git add -- .roundhouse.json .roundhouse/config.json .roundhouse/.gitignore`, then `git commit -m 'chore: move .roundhouse.json to .roundhouse/config.json' -- .roundhouse.json .roundhouse/config.json .roundhouse/.gitignore`. Never stage `.roundhouse/state.json`. Other clones and worktrees get the move when they merge `main`.
4. Start the loops again.

**Interruption and retry.** The move is restartable, one top-level entry at a time: an entry is renamed into the state dir when it isn't there yet (across file systems it is copied to `<name>.upgrade-partial` there, renamed into place, then the source removed); a stale `*.upgrade-partial` from an interrupted run is removed and redone; an entry the state dir already holds with identical content is dropped from the old store; one with different content is refused naming both paths, and nothing is overwritten (keep the one you want, remove or rename the other, rerun). The path rewrite and the config move repeat harmlessly. After any interruption, run `roundhouse upgrade` again.

**Rollback** (to use the older roundhouse again, with its loops stopped):

1. Move each entry of the state dir back into `<git dir>/roundhouse` (`mkdir -p .git/roundhouse && mv "$(roundhouse state-dir)"/* .git/roundhouse/ && rm .git/roundhouse/project.json`). Files that name the state dir by absolute path (run records, the feed) name the new path: delete the records of finished runs first, or rewrite the path with `sed`.
2. `git mv .roundhouse/config.json .roundhouse.json` (or move the file back if the upgrade didn't commit), and commit it on `main`.
3. Run the older roundhouse (`tern plugin install` of its version). The state dir and `.roundhouse/state.json` are no longer used; delete them when you are sure.
