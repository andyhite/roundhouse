# build-loop

Works through a project's kata issues unattended. Each issue gets a generator session that builds it and then an evaluator session that checks it, each in its own git worktree and Tern tab, running omp's `/build-loop-next`. Only verified commits reach `main`, by fast-forward. Extracted from Acme's `scripts/build-loop`.

Needs macOS, [bun](https://bun.sh), git, jq, kata, tern and omp. Clef (`~/Models/mlx-community/clef-flash-4bit`) is optional: when it's there, it sends technical questions back to the agent, flags parallel work that would collide, and spots stuck sessions.

## Install

```sh
ln -s ~/Code/build-loop/bin/build-loop ~/.local/bin/build-loop
```

## Set up a project

1. On a branch, run `build-loop init --check '<command>'`. The command passes (exit 0) when the project builds and its tests pass; without `--check`, `scripts/check` is used if it exists.
2. Commit what it wrote (`.kata.toml`, `.gitignore`, `.build-loop.json`) and merge it to `main`.
3. File the work as kata issues. Children labelled `acceptance` are what the evaluator checks; `priority` orders the queue.
4. In a Tern pane in the main checkout, run `build-loop`.

Every session starts with `/build-loop-next <role> <issue>`: the prompt in `prompts/build-loop-next.md`, which tells a fresh agent its role, the rules, and the handoff the loop reads when the session ends. `init` links it once as a user-level omp prompt (`~/.omp/agent/prompts/build-loop-next.md`), so it also works by hand in any repo. A project that needs different roles keeps its own `.omp/commands/build-loop-next.md`, which omp expands first. `init` also links `omp/kata.js` as a user-level omp extension (`~/.omp/agent/extensions/kata.js`) that adds kata's contract to every omp session; delete any older per-project copy in `.omp/extensions/kata.js`. Project specifics (how to build, test and verify) belong in `AGENTS.md`.

## Commands

| Command | What it does |
|---|---|
| `build-loop [--slots N]` | Runs the loop (default 2 sessions at once). Enter lists issues waiting on you; a number replies; `s` status; `q` drains, `q` again detaches. |
| `build-loop --stop` | Asks the running loop to drain from another terminal. |
| `build-loop init` | Binds kata, writes `.build-loop.json` and links `/build-loop-next` and the kata extension, where missing. Never overwrites; relinks a link that points nowhere. |
| `build-loop next [--claim]` | Prints the role and issue the next session takes; `--claim` claims it. |
| `build-loop merge <branch> --verified <sha>` | Runs the check from main's `.build-loop.json` (never the branch's) on exactly that commit and fast-forwards `main` to it. Never switches a checkout's branch: if `main` isn't checked out, only the ref moves. |

## `.build-loop.json`

| Key | Default | Meaning |
|---|---|---|
| `check` | required | Command run with `sh -c` in a worktree; exit 0 means pass. `merge` runs main's version before publishing; the loop runs it on every new `main` that `merge` didn't just verify. |
| `worktrees` | `.worktrees` | Where sessions' worktrees go, relative to the repo root. A folder inside the repo is kept out of `git status`. |
| `shared` | `[]` (`init`: `[".evidence"]`) | Paths in the main checkout, globs allowed, symlinked into every worktree. |
| `caches` | `[]` | Paths cloned (APFS `cp -c`) into a new worktree from an idle source, such as build folders. |
| `busy` | `null` | `pgrep -f` pattern meaning the main checkout is building, so its caches aren't copied mid-build. |
| `lock` | `null` | Executable guarding a resource one session at a time may use (an app and its settings, say). It takes `acquire`, `release`, `recover` and `holder`, with `BUILD_LOOP_SESSION` set. The loop recovers a lock a finished session still holds. |
| `push` | `true` | Whether `merge` pushes `main` after publishing. |

## State

The loop keeps its state in `.git/build-loop/`: run records (`runs/`), counters, main-check results, `verified.json` (the last SHA `merge` published and the check it passed) and `log.jsonl`, one line per finished session with its handoff and `omp` (the omp session id, its cost in USD including subagents, and its turns; `omp --resume <id>` reopens it). Sessions get `BUILD_LOOP_MANAGED=1`, `BUILD_LOOP_SESSION=<issue>-<work.run>` and `BUILD_LOOP_OMP` (where `omp/one-shot.js` writes the session's id).

## Tests

```sh
bun test
```
