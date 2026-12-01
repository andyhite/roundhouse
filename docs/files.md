# Project files and loop state

Part of the [Roundhouse README](../README.md).

- [What `init` links](#what-init-links): prompts, the kata contract, the evaluator guard, board lanes
- [Loop state](#loop-state): every file in `.git/roundhouse/`, and what to do with it after a crash

## What `init` links

`init` links the following, and keeps the omp links out of git with `.git/info/exclude`:

- **Prompts.** Every `prompts/*.md` is linked as a user-level omp prompt, `~/.omp/agent/prompts/<name>.md` (under `$PI_CODING_AGENT_DIR/prompts/` instead when that variable is set to an absolute path, as omp reads it): `/roundhouse-next`, which every session starts with, and the [omp commands](cli.md#omp-commands) you run yourself. `init`'s output and `doctor`'s lines name the folder used. Rerun `roundhouse init` in any project after an update that adds one (`doctor` names a missing link). A link that points nowhere, or at a file whose content differs from this tool's (an old checkout), is relinked (`relinked <link> → <file> (was <old target>)`) and `doctor` fails it until then; a link to a byte-identical copy is kept, and a plain file is never overwritten. A project that needs different roles can keep its own `.omp/commands/roundhouse-next.md`, which takes precedence; the same holds for each of the others.
- **kata contract.** `omp/kata.js` is linked as the project's `.omp/extensions/kata.js` and into every worktree. Don't also install it user-level, or the contract is added twice. It reads the contract once per omp process; when that read fails, each prompt's notice says why, and it isn't read again until omp restarts.
- **Windows.** Where Windows refuses a symlink (no Developer Mode, not an administrator), each of these links is a copy of the tool's file that roundhouse records as its own (under `%LOCALAPPDATA%\roundhouse\copies\`, or an absolute Windows `$XDG_STATE_HOME`'s). `init` refreshes a copy of its own whose source changed, and a launch refreshes a worktree's; `doctor` accepts an up-to-date copy and fails a stale one with `run roundhouse init` as the step. A copy edited since is yours and is never overwritten. A folder (a `shared` one) is a junction, which needs no rights.
- **Background processes.** A process a session starts in the background with its bash tool (`npm run dev &`, a file watcher) ends when the session does: every session's omp gets `bash.reapBackground` on, and ends such `&` jobs and their children at the session's normal end, without holding up its exit. A `nohup`'d process is left running, and the generator's `verify` tool isn't affected (it isn't a bash job).
- **Evaluator guard.** The generator and evaluator of an issue share a worktree, so a worktree's kata link is relinked to the tool's file if it isn't already (a copy main tracks stays; roundhouse's own copy, on Windows, is put back if it was edited).
  - No evaluator is launched for a branch that changes `.omp`, `AGENTS.md` or `.roundhouse.json`, or leaves untracked or ignored files under `.omp`. The issue gets `needs-human`, its comment naming the files.
  - The generator's `handoff` is refused for the same files (one list, `GUARDED` in `src/core.js`), so it can restore them while it still can; the session prompt says so up front.
  - A change the work needs in one of them is proposed instead: the `handoff` tool's `proposal` (a patch to those files alone) is saved outside the branch, `roundhouse waiting` lists it and `roundhouse approve` applies it to main. A session's bash refuses a typed `roundhouse approve`.
  - In the block, a pending proposal is a Needs you item (under Proposals) shown beside the list with its files, branch, author and diff, and Approve (⌘↵, `roundhouse approve <id>`) and Reject (`--reject -m`, the reason typed in its field); a failed approve shows its message under it and keeps the item.
- **Board lanes.** `init` adds tern-kata board lanes for `needs-human`, `generating`, `evaluating`, `needs-review` and `needs-work` to tern-kata's `lanes.toml` (`~/Library/Application Support/tern-kata/` on macOS, `$XDG_CONFIG_HOME/tern-kata/` when that is an absolute path, else `~/.config/tern-kata/`, on Linux, `%APPDATA%\tern-kata\` on Windows), leaving existing mappings alone. It edits the file under a lock (`lanes.toml.lock` beside it), so inits run at once keep each other's entries. A closed issue leaves its lane: once its session is finalized, `needs-review` and `needs-work` come off.

## Loop state

The loop's state lives in `.git/roundhouse/`. After a crash, `roundhouse status` and `roundhouse doctor` say what needs you; nothing here needs deleting for a loop to start again except where noted.

| Path | What it is | After a crash |
|---|---|---|
| `loop.lock/` | The singleton lock: `owner.json` (pid, slots, session, run, code hash) and, while the loop runs, `board.json` (what the block's queue shows). | A dead owner's lock is replaced by the next loop on its own. Delete the directory (and a `loop.lock.takeover/` beside it) by hand only when a start is refused as unreadable or stuck and `roundhouse status` shows no loop running. |
| `runs/` | One record per session, `<run>.json`, with its `.omp.json`, `.state.json`, `.inbox.jsonl` (see [Environment](cli.md#environment)), `.config.yml` (the `--config` overlay its omp gets: `ask.timeout`, compaction, `bash.reapBackground`) and `.env` (the env its tab sets, read back when Tern restarts its omp without it). Finalizing a run removes them. | **Keep.** Startup recovery reads them to finalize or block what was running; clear a blocked run with the steps `status` shows, not by deleting. |
| `replied/` | One empty file per issue you replied to, that the loop applies to clear that issue's retry counters, then removes. | Safe to delete; a reply not yet applied then leaves the counters as they were. |
| `counters.json` | Retry counters: infrastructure failures, no-progress sessions and failed rounds per issue, and the issues escalated to `needs-human`. | Safe to delete; every limit starts over, so an issue at its limit gets its sessions again. |
| `checks.json` | Main-check results by SHA, and the broken-main repair state. | Safe to delete; main is checked again. |
| `main-fail-<sha>.log` | The whole output of a failed main check; the repair issue holds only this path and the last 20 lines. | Safe to delete once `main` passes. |
| `times.jsonl` | One line per check `roundhouse verify` ran or reused: how long it waited and ran ([Check times](loop.md#check-times)). | Safe to delete; `roundhouse checks` and the block's Check time start over. |
| `source.json`, `sync.lock` | With a [`source`](configuration.md#source): the last sync's outcome, and the lock a loop's sync and `roundhouse sync` share. | Safe to delete when no sync is running. |
| `landings.json` | Each landed issue's check of the open issues tied to it (see [After a landing](loop.md#after-a-landing)): the tied issues, the model's answer and what was done to each, by issue and commit. | Safe to delete; a landing still pending then goes unchecked, and none checked already is checked again. |
| `stopped.json` | Written when the loop drains or detaches, so a supervisor can tell a stop you asked for from a crash. | Safe to delete. |
| `start-error.json` | Why the last start failed; the next loop that runs removes it. | Safe to delete once you've read it. |
| `paused`, `slots` | `--pause` and `--slots N`, each naming the run it applies to; a later run ignores them. | Safe to delete. |
| `feed.jsonl` | The event feed the block shows. Past 1 MiB an append cuts it to its newest 256 KiB. | Safe to delete; the block's feed starts empty. |
| `log.jsonl` | One line per finished session, with its handoff, model, cost and omp session id. | **Keep** while you use a `budget`: spend is counted from it. |
| `budgets.json` | Each issue's own cost limit from `roundhouse reply <id> --budget`, `{ "<id>": usd }`; the loop drops an issue's entry when it closes. | Safe to delete; those issues fall back to `budget.issue`. |
| `published/<sha>.json` | Each publication's push outcome, per commit; `already` when `roundhouse merge` found the commit on main with no record of its own; `submitted` (with `pr`) for a pull request the loop still follows, rewritten `merged` or `returned` once it ends. Each publication keeps the newest 200 by mtime and every failed, pending or submitted one. | Safe to delete, except a `submitted` one: without it the loop can't follow that `merging` issue's pull request (it says so in the feed). Otherwise `status` then shows that push as unknown. |
| `verify/results/<sha>.json` | Signed observed check outcomes shared by worktrees, the newest 200 by mtime; `verify/key` signs them. | Results are safe to delete (the check runs again); leave `key`. |
| `verify/lock.<k>`, `verify/holder.<k>.json`, `verify/wait-*.json` | The verification slots in repo scope (machine scope keeps them under `XDG_STATE_HOME`): slot `k`'s flock file, who holds it, and each waiting check's ticket (rewritten every 10 s while it waits, with how many merges started ahead of it: after 3, a session check goes before later merges). `verify/pre/` holds the same for the precheck's line. | Safe to delete when no `roundhouse verify` is running; a dead holder's lock is dropped by the kernel and a dead waiter's ticket skipped (so is one not rewritten for 60 s, whatever its reused pid), so nothing needs deleting. |
| `proposals/<id>.json` | A session's proposed change to `AGENTS.md`, `.roundhouse.json` or `.omp`, waiting for `roundhouse approve`. | **Keep** until you approve or reject it: deleting one drops that proposal. |
| `approvals.jsonl` | One line per `roundhouse approve` decision. | Safe to delete; it is a record only. |

If a loop stops partway through claiming an issue, it blocks that run instead of guessing what happened. To clear it, follow the steps the block shows when you select the run (`roundhouse status` and `roundhouse doctor` print them too).
