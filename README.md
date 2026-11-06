# build-loop

Works through a project's kata issues unattended. Each issue gets a generator session that builds it and then an evaluator session that checks it, each in its own git worktree and Tern tab, running omp's `/build-loop-next`. Only verified commits reach `main`, by fast-forward. Extracted from Acme's `scripts/build-loop`.

Needs macOS, [bun](https://bun.sh), git, jq, kata, tern and omp. The loop asks a small judge model (omp's `pi/smol` unless you pick another, one `omp -p` call per question) to send technical questions back to the agent, flag parallel work that would collide, and spot stuck sessions; terminal screens and agent questions go to that model's provider. When a call fails, plain rules decide.

## Install

```sh
ln -s ~/Code/build-loop/bin/build-loop ~/.local/bin/build-loop
tern plugin link ~/Code/build-loop/tern   # once: the Build loops block in Tern's palette
```

## Set up a project

1. On a branch, run `build-loop init --check '<command>'`. The command passes (exit 0) when the project builds and its tests pass; without `--check`, `scripts/check` is used if it exists.
2. Commit what it wrote (`.kata.toml`, `.gitignore`, `.build-loop.json`) and merge it to `main`.
3. File the work as kata issues. Children labelled `acceptance` are what the evaluator checks; `priority` orders the queue.
4. In a Tern pane in the main checkout, run `build-loop`.

Every session starts with `/build-loop-next <role> <issue>`: the prompt in `prompts/build-loop-next.md`, an omp Handlebars template that gives a fresh agent only its role's instructions, the rules, and the handoff the loop reads when the session ends. Run by hand with no arguments, it claims the next issue itself (`build-loop next --claim`), shows both roles' instructions, and has the agent release the claim when it finishes. `init` links it once as a user-level omp prompt (`~/.omp/agent/prompts/build-loop-next.md`), so it also works by hand in any repo. A project that needs different roles keeps its own `.omp/commands/build-loop-next.md`, which omp expands first. kata's contract reaches omp sessions only in build-loop projects: `init` links `omp/kata.js` as the project's `.omp/extensions/kata.js`, and the loop links it into every worktree; both links are kept out of git via `.git/info/exclude`. Don't install it user-level (`~/.omp/agent/extensions/kata.js`): with both, the contract is added twice. A project that tracks its own copy keeps it; `init` asks you to `git rm` it and rerun. Project specifics (how to build, test and verify) belong in `AGENTS.md`.

`init` also seeds tern-kata's board lanes on this Mac: `needs-human`, `generating`, `evaluating`, `needs-review`, `needs-work`, in that order. They live in `~/Library/Application Support/tern-kata/lanes.toml`, under the Kata project's UID. Existing local mappings and shared project lanes are left unchanged. The board uses the first matching label, so active evaluation appears before queued review. Reopen the Board page (`b` away and back) to reload a changed mapping; agents do not need restarting.

## Commands

| Command | What it does |
|---|---|
| `build-loop [--slots N] [--model <selector>] [--generator-model <selector>] [--evaluator-model <selector>] [--judge-model <selector>]` | Runs the loop (default 8 sessions at once). The model flags pick omp models (see [Models](#models)): `--model` for newly launched generator and evaluator sessions, e.g. `--model openai-codex/gpt-6-astra`; the role flags for one role each; `--judge-model` for the small judge calls. Restart the loop to change them; running sessions keep theirs. In a terminal, a board pinned at the bottom shows what's happening now: main's check, one row per running session with its elapsed time, idle slots, issues waiting on another session, blocked runs and how many issues wait on you. Finished sessions, questions and errors scroll above it. Piped output has no board and logs every transition instead. Enter lists issues waiting on you; a number replies; `s` shows details, including how to clear a blocked run; `q` drains, `q` again detaches. |
| `build-loop --stop` | Asks the running loop to drain from another terminal. |
| `build-loop --stop --now` | Makes the running loop exit at once, as a second q does: running sessions keep running and the next loop picks them up. If a claim is being recorded (or startup recovery is running), it exits as soon as that is done instead of partway through. Sent as SIGUSR1. |
| `build-loop --pause` | Pauses the running loop from another terminal: it starts no new sessions, no hand-offs (the evaluator after a generator) and no repair session; running sessions keep running and are finalized, and main checks go on. The board and `status` say paused. The pause is `.git/build-loop/paused`, naming the loop's run: it survives a self-restart, and a loop started after the paused one stops starts unpaused (and removes the file). |
| `build-loop --resume` | Resumes a paused loop: it admits work again within a second. |
| `build-loop --dry-run [--slots N]` | Read-only preview: runs the loop's admission against kata and the saved state and lists what would launch now with N slots (saved active sessions take theirs), then why each other open issue is skipped: owned, working label, needs-human, acceptance, not ready (blocked by, someday, scheduled), main-check gate, no-progress/round/budget limits, no free slot. Claims nothing, writes nothing to kata or `.git/build-loop`, works outside Tern and makes no model calls, so clash detection isn't shown. |
| `build-loop status [--json \| --watch [--interval SECONDS]]` | Reads saved active/pending runs, current main-check state, and the five most recent outcomes, including session IDs, the model each session ran with and available costs. While a loop runs, it also reports what that loop's board shows: `--json` adds `slots`, `pane`, `draining`, `paused`, `idle`, `waits`, `checking`, `waitingOnYou` and each active run's `alert` (see State), all null unless the loop is running. Works outside Tern without starting or changing the loop. `--watch` clears the screen and redraws that report every `--interval` seconds (default 2) until Ctrl-C, still read-only; it refuses `--json` (exit 2): poll `status --json` instead. |
| `build-loop history [--limit N] [--json]` | Reads finished sessions, newest first (default 10), with the model each ran with (`omp default` when none was picked). JSON includes the recorded handoffs, evidence and `model`. |
| `build-loop tower [DIR...]` | Read-only JSON for Tern's Build loops block, which runs it every 2 s with the working directory of every pane on its host. Each repo a DIR sits in (worktrees count once) that has a running loop, saved active sessions or unreadable state gets a section, by folder name: busy of its slots, draining, sessions needing you, issues waiting on you, main's check (passing, failing with its repair issue, or the SHA being checked), then rows for its sessions (those the loop alerted on first: role, issue, title, elapsed time, cost so far), each idle slot with the loop's reason, sessions waiting on another issue, and blocked or recovery runs, then the repo's `build-loop waiting` list (issue, title, question, its author and how long ago). A repo whose `status --json` or `waiting` fails, or that lists unreadable files, shows that error or file in its section. The block's title sums busy and total slots over running loops, the sessions they alerted on and the issues waiting on you, e.g. `Build loops · 2/11 busy · 1 needs you · 2 waiting on you`. Under the sections, a dock lists the latest 8 finished sessions across those repos, newest first: when it ended, project, issue, role, outcome (closed, needs-human, sent back, blocked, to review, failed, tab closed), acceptance criteria closed of total, the commit when it reached main, and cost. In the block, a click or ↑/↓ selects a row; ↵ or a double-click on a running session shows its Tern tab, switching Tern sessions if needed; `e` opens the issue's `.evidence/<id>/` in the repo's main checkout (or says it doesn't exist); `o` copies `omp --resume <session id>`. Selecting an issue waiting on you opens a reply field instead: type the reply and Send (or ⌘↵) runs `build-loop reply` for it, so it's posted as yours and the issue goes back in the queue; a reply that fails shows the error and stays in the field to send again (Esc closes the field). While the block is open, a session reaching main or an issue getting `needs-human` raises one toast naming the project and issue; reopening the block or later polls don't repeat it. |
| `build-loop waiting` | Prints, as JSON, the open `needs-human` issues waiting on you, oldest first (the loop pane's numbering): `[{ id, title, why, question }]`, `why` being `work.attention_msg` and `question` the newest comment that isn't yours (`{ author, at, body }`, or `null`). "Yours" is `kata whoami` with this terminal's `KATA_AUTHOR`/`KATA_TEAMMATE` ignored. Read-only; works with or without a loop. |
| `build-loop reply <id> [-m <text>]` | Replies to an issue waiting on you from any terminal, with the pane's rules: posts the reply (`-m`, else stdin) as your comment, then removes `needs-human`. When your comment is already the newest (an earlier reply went out but the label stayed) it posts nothing and only removes the label; the output says which happened. The issue goes back in the queue: its retry counters are cleared by the loop (a request in `.git/build-loop/replied/`, applied before the loop next admits it), and a running loop is woken (SIGUSR2) to launch it now; otherwise the next loop applies it at startup. If removing the label fails it exits 1: run it again. Refuses an issue without `needs-human` (exit 1) and an empty reply (exit 2). |
| `build-loop init` | Binds kata, writes `.build-loop.json`, links the prompt and extension, and seeds missing tern-kata board lanes. Preserves existing files and custom/shared boards; relinks broken links. A rerun with `--check`, `--project` or `--worktrees` that differ from the existing files exits 1 naming them and changes nothing. |
| `build-loop next [--claim]` | Prints the role and issue the next session takes; `--claim` claims it. `--role` takes only `generator` or `evaluator` (anything else exits 2). |
| `build-loop merge <branch> --verified <sha>` | Pins `main` and runs its committed check (never the branch's) on exactly that candidate. Refuses if `main` changes during verification; otherwise fast-forwards it. Never switches a checkout's branch: if `main` isn't checked out, only the ref moves. |

## `.build-loop.json`

| Key | Default | Meaning |
|---|---|---|
| `check` | required | Command run with `sh -c` in a worktree; exit 0 means pass. `merge` pins main's committed version before publishing. The loop reads the command from each exact `main` commit it checks, not from the human's working copy. |
| `worktrees` | `.worktrees` | Where sessions' worktrees go, relative to the repo root. A folder inside the repo is kept out of `git status`. |
| `shared` | `[]` (`init`: `[".evidence"]`) | Paths in the main checkout, globs allowed, symlinked into every worktree. A link's parent folders are created in the worktree when git doesn't track them. |
| `caches` | `[]` | Paths cloned (APFS `cp -c`) into a new worktree from an idle source, such as build folders. |
| `busy` | `null` | `pgrep -f` pattern meaning the main checkout is building, so its caches aren't copied mid-build. |
| `lock` | `null` | Executable guarding a resource one session at a time may use (an app and its settings, say). It takes `acquire`, `release`, `recover` and `holder`, with `BUILD_LOOP_SESSION` set. The loop recovers a lock a finished session still holds. |
| `push` | `true` | Whether `merge` pushes `main` after publishing. |
| `model` | `null` | omp model selector(s) (`omp --model`). A string applies to generator and evaluator sessions; an object `{ "default", "generator", "evaluator", "judge" }` (each a selector or `null`, all optional, no other keys) sets them per role, `default` covering generator and evaluator. Any other shape stops the loop at startup. Read at loop start: restart to change. See [Models](#models). |
| `budget` | `null` | Cost limits in USD from the session costs in `log.jsonl` (a session whose cost is unknown adds nothing): `{ "issue": 20, "run": 100 }`, both optional, each a positive number or `null`. An issue whose logged sessions reach `issue` isn't launched again: it gets `needs-human` with a comment stating its spend. Once the sessions this run logged reach `run` (a self-restart is the same run), the loop drains and notifies. Absent or `null`: no limit. Read at loop start: restart to change. |
| `limits` | `{ "noProgress": 3, "rounds": 3, "infra": 3 }` | When the loop stops retrying: `noProgress` sessions of one role in a row that leave an issue where it was (HEAD, acceptance, state, labels), or `rounds` evaluations in a row that send it back for work, and the issue isn't launched again: it gets `needs-human`. `infra` infrastructure failures in a row (crashed sessions, broken tabs or tern) drain the loop and notify. Each key is optional and a positive integer; a missing key keeps its default. Unknown keys or other values stop the loop (and `--dry-run`) at startup. Read at loop start: restart to change. |
| `notify` | `null` | Command run with `sh -c` in the repo root for every notification the loop sends (alerts, waiting on you, draining, stopping), alongside the macOS notification. The message is passed as `$1`, never spliced into the command, so quote it: `"curl -d \"$1\" ntfy.sh/my-loop"`. Its output is discarded; the first failure (non-zero exit or launch error) prints one line and later ones are silent; it never stops the loop. Read at loop start: restart to change. |

## Models

Each role's model, first match wins:

| Role | Order |
|---|---|
| generator, evaluator | `--generator-model` / `--evaluator-model` > `--model` > config `model.generator` / `model.evaluator` > config `model.default` or `model` string > omp's own default |
| judge | `--judge-model` > config `model.judge` > `pi/smol` |

`--model` and the config default/string never change the judge: every small-model call (question routing, collision checks, stuck-session checks) uses the judge model.

At every start (restarts included) the loop sends one short `omp -p` to each distinct selector the three roles resolve to (omp's own default is not probed) and exits 1 before claiming anything if one fails, naming the selector, its roles and omp's error.

## State

The loop keeps its state in `.git/build-loop/`: run records (`runs/`), counters, main-check results, `verified.json` (the last SHA `merge` published and the check it passed) and `log.jsonl`, one line per finished session with its handoff, `landed` (its closed issue's branch was proven in main), `model` (the selector it launched with; `null` for omp's default) and `omp` (the omp session id, its cost in USD including subagents, and its turns; `omp --resume <id>` reopens it). Sessions get `BUILD_LOOP_MANAGED=1`, `BUILD_LOOP_SESSION=<issue>-<work.run>` and `BUILD_LOOP_OMP` (where `omp/one-shot.js` writes the session's id).

`status` and `history` are read-only and also work before `init`. A stopped loop can still have live detached sessions: “active” describes saved run state, not a fresh process check. `status --json` returns `running`, `pid`, `slots`, `pane`, `draining`, `paused`, `idle`, `waits`, `checking`, `waitingOnYou`, `main`, `active`, `pending`, `unreadable` and `recent`; `history --json` returns an array. Damaged state and history entries are named with exit 1 while intact diagnostics remain visible; history warnings go to stderr. An unreadable lock gives `running: null`, not a false “stopped”. Session metadata (`*.omp.json`) is separate from run records and does not prevent restart.

The running loop saves its `--slots` and Tern pane (`TERN_PANE`) in `loop.lock/owner.json`, and what its pinned board shows in `loop.lock/board.json`, rewritten within a second of a change. `status --json` returns them only while `running` is true; otherwise each of these fields is null, never a stopped loop's leftovers:

| Field | Value |
| --- | --- |
| `slots` | The loop's `--slots`. |
| `pane` | The Tern pane the loop runs in (a number when `TERN_PANE` is one). |
| `draining` | `true` once the loop drains (q, Ctrl-C, SIGTERM, `--stop`, `budget.run`, infra limit). |
| `paused` | `true` while `build-loop --pause` holds the loop (until `--resume`). |
| `idle` | `{ slots, reason }` when free slots sit idle and the loop isn't draining: how many, and `"paused"` while paused, `"nothing is ready"` once admission found nothing, else `null`. `null` when every slot is busy or the loop drains. |
| `waits` | Sessions held back because they'd clash with work in flight: `[{ id, with, why }]`. |
| `checking` | The main SHA whose check is running, else `null`. |
| `waitingOnYou` | Open `needs-human` issues: `[{ id, title, why }]`, `why` being `work.attention_msg`. |
| `active[].alert` | `"approval"` when the loop alerted that the run's session wants approval, `"stuck"` when it looks stuck, else `null`. |

The loop saves a claim intent before changing kata. A restart with an unfinished claim blocks that run for inspection: the claiming subprocess may have survived the old loop. Follow the alert's recovery steps: stop/detach the loop, verify the session and claim command have ended, confirm the issue's owner and `work.run` still match, release only that claim, remove its named record, then restart. A newer or ambiguous claim must not be released. Startup recovery completes before new sessions are admitted.

The loop runs its own code from the checkout it was started from, and `merge` fast-forwards that checkout. Every 5 seconds the loop compares its own files (`bin/`, `src/`, `libexec/`, `omp/`, `prompts/`) with what it started on. When they change, it stops admitting and starting main checks, waits until no claim is being admitted, no session is finalizing, no reply is being typed and no main check is running, then exits and `bin/build-loop` starts it again with the same arguments. Running sessions keep running; startup recovery picks them up. A draining loop (q, SIGTERM, `--stop`) exits as it would anyway. If the restarted loop fails within 10 seconds of starting, `bin/build-loop` shows its error and stops instead of trying again; running sessions are left alone. Changes to `bin/build-loop` itself take effect the next time you start the loop.

Short control commands have a 60-second deadline. A timeout kills their local process group and reports an unknown outcome; non-idempotent timed-out mutations are not blindly retried. Project checks and cache copies have no such deadline. The loop-owned `.main-check` worktree is refreshed to the target commit before each check (ignored caches remain), and a check cannot be recorded as passing if it changes HEAD or leaves tracked/untracked changes. A drain (q, Ctrl-C, SIGTERM, SIGHUP, `--stop`) kills a running main check's process group instead of waiting for it; nothing is recorded for that SHA, so the next loop runs the check again. After any drain, one q or Ctrl-C detaches.

Uncommitted session work is stashed with a run-specific label and durable intent, so an interrupted finalization can find the stash and still notify you. Its worktree and branch stay available while the stash needs attention.

## Tests

```sh
bun test
```
