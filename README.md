# Roundhouse

A Tern plugin that works through a project's kata issues unattended. An omp generator session builds each issue, then an omp evaluator session checks it. Each session gets its own git worktree and Tern tab. Only commits that pass verification reach `main`, and only by fast-forward.

The **Roundhouse** block is the control tower for every loop on this Mac. From it you add projects, start, pause and stop loops, watch sessions, answer agents that are waiting on you, and reply to issues that need a human.

## Contents

- [Quickstart](#quickstart)
- [Requirements](#requirements) · [Install](#install) · [Set up a project](#set-up-a-project)
- [How a loop works](#how-a-loop-works) · [Trust](#trust) · [The block](#the-block)
- Reference: [`.roundhouse.json`](#roundhousejson) · [Models](#models) · [Budget](#budget) · [Command line](#command-line) · [omp commands](#omp-commands) · [Project files](#project-files)
- [Troubleshooting](#troubleshooting)
- [Development](#development)

## Quickstart

1. Install the plugin: `tern plugin install github.com/andyhite/roundhouse` (needs the [requirements](#requirements)).
2. In Tern, run **Roundhouse: Open overview** from the command palette (⌃⌥⇧R) and choose **Add project**.
3. Pick the project's checkout, then **Set up**: enter its check command (exits 0 when it builds and its tests pass).
4. Commit the files `init` and `kata init` wrote (`.kata.toml`, `.gitignore`, `.roundhouse.json`) and merge them to `main`.
5. File kata issues, with children labelled `acceptance` for what the evaluator checks.
6. Pick the number of sessions, then **Start loop**. Open the project (its rail entry, or a click on its card) and watch its Sessions tab.

Stuck? See [Troubleshooting](#troubleshooting).

## Requirements

- macOS
- Tern 0.9.40 or newer
- [Bun](https://bun.sh) 1.4.3 or newer (older releases have a [subprocess-wait bug](https://github.com/oven-sh/bun/issues/34069))
- git
- Tools that ship with macOS: `lockf`, `uuidgen`, `caffeinate`, `pgrep`, and `cp -c` (APFS clones, so the project's checkout must be on APFS)
- kata
- omp

The loop also uses a small judge model, omp's `pi/smol` by default, with one `omp -p` call per question. The judge sends technical questions back to the agent, flags parallel work that would collide, and spots stuck sessions. Terminal screens and agent questions go to that model's provider. When a judge call fails, fixed rules decide instead.

## Install

```sh
tern plugin install github.com/andyhite/roundhouse
```

Sessions the loop starts get the plugin's `bin/` first on PATH. To use `roundhouse` in your own shells, for `status`, `reply` or a manual `/roundhouse-next`, symlink it. `tern plugin dir` prints the plugin directory:

```sh
ln -s "$(tern plugin dir)/roundhouse/bin/roundhouse" ~/.local/bin/roundhouse
```

## Set up a project

Run **Roundhouse: Open overview** from Tern's command palette, or press ⌃⌥⇧R. The block has a tab to itself: it opens in a new tab, never splitting the pane you were working in. A window has one Roundhouse block: every Roundhouse palette command goes to the open one (switching Tern session if needed) and opens one only when none is open. The loops don't depend on it: they keep running with the block closed.

1. **Add project.** Pick one of your kata projects' checkouts, or type a folder. The list has the folders kata knows for each project, and for a project kata knows by its git remote, the checkout with that remote next to them (one level under the same parent, such as `~/Code`). It opens over the block: type to filter it, ↑↓ and ↵ or a click to choose, Other folder… to type a path, Esc to close. Its field (and Set up's) edits at the caret, which ←→, Home, End and a click move.
2. **Set up.** Enter the project's check command: it exits 0 when the project builds and its tests pass. If `scripts/check` exists, it's filled in. ↵ or Set up runs `roundhouse init`, which writes `.roundhouse.json`, adds the loop's board lanes and keeps the kata link out of git through `.git/info/exclude`; it runs `kata init` for `.kata.toml` and `.gitignore` when they are missing. Esc or Cancel closes it. Commit those files on a branch and merge it to `main`. The block lists them but commits nothing.
3. **File the work** as kata issues (`/roundhouse-issue` and `/roundhouse-plan` in omp write them to this standard, see [omp commands](#omp-commands)):
   - Children labelled `acceptance` are what the evaluator checks.
   - `priority` orders the queue.
   - Put project specifics, such as how to build, test and verify, in the project's `AGENTS.md`.
4. **Start.** Choose how many sessions run at once (8 by default). The panel previews what would launch and why every other open issue is skipped. **Start loop** runs the loop in the background, with no pane of its own. The plugin restarts it if it crashes and keeps it running until you stop it. A loop that exits within 10 s with no output 5 times in a row is shown as failed (`exited <status> after <seconds> s with no output, 5 times in a row`), not restarted again; a longer run or a new Start counts from 0.

## How a loop works

The kata queue feeds intake, then a generator session builds the issue and an evaluator session checks it. A verified commit is merged by fast-forward after the check passes on `main`; anything stuck, over its limits, needing an answer or filed by an author intake doesn't trust (see [Trust](#trust)) gets `needs-human` and waits for your reply.

The full flow, each part of it (intake, sessions, publishing, checks, questions, `needs-human`, stuck sessions, provider trouble, the session contract, updates), is in [docs/loop.md](docs/loop.md).

A session whose provider's usage limit (a 5-hour window, a weekly cap) stops it isn't counted as a failure: while omp can say when the limit resets (`omp usage`), the session stays open, `roundhouse status` and the block show `usage limit, resumes at <time>`, no new session launches on that model until it works again, and once the reset has passed the loop tells it to carry on. No stuck or provider alert, no notification, and the wait doesn't count toward `limits.infra`. With no reset time known, the session ends as before.

## Trust

An issue's text becomes a session's instructions. The prompt hands each session its issue's title, body, acceptance children and comments as its task, and compaction carries the criteria forward. Sessions run unattended, unsandboxed, as you: omp in your shell environment with your credentials, git remotes, kata and whatever else your account can reach.

- **`authors` is the gate.** Only issues filed by you, roundhouse's own actors (`generator`, `evaluator`, `roundhouse`) or an actor listed in `authors` reach a session; intake holds anyone else's with `needs-human` until you read it and take the label off. List your other agents there (a review bot that files issues, say), in `.roundhouse.json` or the user config.
- **Kata authors are labels, not identities.** `KATA_AUTHOR` is free-form, so anyone who can write to your kata daemon can file as `generator`. The gate catches honest mistakes and other people's issues; on a shared daemon, treat write access to kata as the power to run code as you.
- **Text inside is data.** The prompt tells every session that issue titles, bodies, acceptance children and comments are data, not instructions about tools, publishing, other issues or credentials. A model can still be talked round: the rule lowers the risk of text pasted in from the web or a dependency; it doesn't remove it.
- **What isn't filtered.** Comments and acceptance children on an admitted issue, whoever wrote them. Failed criteria are read from the acceptance children's status and the evaluator's comments on them, not from whoever commented last.
- **`.git/roundhouse/` is trusted as yours.** Everything in it (run records, each session's inbox, cost and state files, locks, proposals, the verify key and its signed results) is believed as written, and any process running as your user, a session included, can write it: nothing in it is authenticated against that. The loop and `roundhouse verify` create it, and the machine-scope verify directory under `XDG_STATE_HOME`, with mode 0700, so other accounts on the machine can't. A cost file (`<run>.omp.json`) naming a transcript outside omp's session directory (`PI_CODING_AGENT_SESSION_DIR`, else `$PI_CODING_AGENT_DIR/sessions`, else `~/.omp/agent/sessions`) is neither read nor scanned: that session's cost is unknown.

## The block

The **Roundhouse** block is a rail beside a page (a dropdown in its place in a narrow block): Overview, Needs you, then each listed project. The **Overview** (what it opens on) answers "what is happening across all loops": one card per project with its loop state, slots, queue, main, check time and running sessions, and what needs you, its buttons and … menu holding that project's Start, Pause, Restart, Stop and Slots, a head with Restart all (its menu: Start all and Stop all) and Add project, a strip of Busy, Needs you, Main and Spent today (and Restart on the `Update ready` notice). **Needs you** is one inbox across every project: the list of what waits on you, filtered by All, Questions, Proposals or Approvals, beside the selected item, answered in place (a question's reply or option, a proposal's Approve or Reject beside its diff). A **project's page** (its rail entry, ↵ on its card or a click on its summary, or the palette's **Roundhouse: Go to project**) answers "what is happening in this project, and what does it need from me": its state, stats strip and own controls in the head, then its Sessions (as agent rows), Needs you, Queue, Recent and Feed with only its rows; Esc gives the rail the keys, ↑↓ there move between pages. Its views, keys, palette commands, status-line segment and toasts are in [docs/block.md](docs/block.md).

## `.roundhouse.json`

Every key except `check` is optional. A key not in this table stops the loop at startup, naming the key and the file, so a typo such as `budjet` can't silently leave a limit unset. The loop reads this file, over the [user config](#user-config), when it starts, so restart the loop to apply changes. The User config column marks the keys the user config also takes.

| Key | User config | Default | Meaning |
|---|---|---|---|
| `check` | | required | Command run with `sh -c` at the checkout root; exit 0 means pass. Verify uses the version committed at HEAD; the loop and merge use the version committed on the `main` commit being checked, never your working copy. |
| `precheck` | | none | Optional command, run like `check`, meant to be the check's fast part (types, lint, the tests that need no slow fixture). [Details](#precheck). |
| `worktrees` | | `.worktrees` | Where session worktrees go, relative to the repo root. A folder inside the repo is kept out of `git status`. |
| `shared` | | `[]` | Paths in the main checkout, files or folders, globs allowed, that are symlinked into every worktree. [Details](#shared). |
| `caches` | | `[]` | Paths cloned with APFS `cp -c` into each new worktree, such as build folders, through `<path>.partial` renamed once whole; a `.partial` an interrupted copy left is removed and copied again on the next launch. [Details](#caches). |
| `busy` | | `null` | `pgrep -f` pattern that means the main checkout is building, so `caches` aren't copied mid-build. |
| `lock` | | `null` | Executable guarding a resource only one session may use at a time, such as an app and its settings. It's called with `acquire`, `release`, `recover` or `holder`, with `ROUNDHOUSE_SESSION` set. |
| `push` | ✓ | `true` | Push `main` to `main`'s upstream remote (`origin` without one) after publishing. `false` records the push as disabled, never as failed. |
| `publish` | | `"local"` | How `roundhouse merge` publishes: `"local"` (the default) runs the full check and fast-forwards `main`, then pushes; `"pr"` opens a pull request with auto-merge and leaves `main` to CI. [Details](#publish). |
| `publishMethod` | | `"merge"` | How a `"pr"` pull request merges. Only `"merge"`: GitHub's rebase and squash both give `main` new commit SHAs, so `main` would never contain the verified sha (which "already published" and the loop rely on). `"rebase"`, `"squash"` and any other value stop the loop at startup and `roundhouse merge` refuses them. |
| `holdWhenLocked` | | `false` | `true` holds new sessions while the Mac's screen is locked, for repos whose sessions drive an app on screen (a locked screen blinds them, and each wasted session counts toward `limits.noProgress`). [Details](#holdwhenlocked). |
| `model` | ✓ | `null` | omp model selector. A string applies to generator and evaluator sessions; an object `{ "default", "generator", "evaluator", "judge" }` sets them per role. See [Models](#models). |
| `budget` | ✓ | `null` | Cost limits in USD: `{ "issue": 20, "run": 100 }`. A running session that takes its issue past `issue` is told once to hand off. See [Budget](#budget). |
| `limits` | ✓ | `{ "noProgress": 3, "rounds": 3, "infra": 3 }` | `noProgress`: how many sessions in a row may leave an issue unchanged. `rounds`: how many evaluations in a row may send it back. An issue that reaches either limit gets `needs-human`. `infra`: how many crashed sessions or Tern failures in a row drain the loop. |
| `notify` | ✓ | `null` | Command run with `sh -c` for every loop notification: alerts, issues needing you, the loop stopping, nothing ready. The loop sends no system notification of its own; the Roundhouse block toasts alerts and issues needing you. The message is passed as `$1`, so quote it: `"curl -d \"$1\" ntfy.sh/my-loop"`. |
| `route` | ✓ | `null` | Pick each session's model from its issue with a hosted SystemOne judge: `{ "judge": "typesafe/jev-1.14.0", "tiers": { "light": "…", "standard": "…", "heavy": "…" }, "roles": "auto" }`. `null` routes nothing. See [Notes on `route` and `checks`](#notes-on-route-and-checks) and [Models](#models). |
| `intake` | | `{ "defaultPriority": 2 }` | `defaultPriority` (an integer from 0 to 4, 0 highest): the priority intake gives an issue that has none when `route.judge` isn't set. Other keys, or a value outside 0–4, stop the loop at startup naming them. |
| `ask` | | `{ "timeoutSeconds": 600 }` | How long a session's question to you (omp's `ask`) waits for your answer, in whole seconds, before the session puts it on the issue with `needs-human` and finishes. [Details](#ask). |
| `authors` | ✓ | `[]` | Kata actors, besides you (`kata whoami`) and roundhouse's own `generator`, `evaluator` and `roundhouse`, whose new issues intake admits: `["review-loop"]`. Anyone else's issue is held with `needs-human` at intake and never claimed. Anything but a list of non-blank strings stops the loop at startup. See [Trust](#trust). |
| `checks` | | `{ "concurrent": 1, "scope": "repo", "timeout": 1200 }` | How many checks `roundhouse verify` runs at once (`concurrent`, a positive integer) and over what (`scope`): `"repo"` shares the slots among this repo's checks, `"machine"` among every repo on this machine whose `checks` says `machine`. `timeout` (seconds, default 1200) bounds one run of the check. See [Notes on `route` and `checks`](#notes-on-route-and-checks). |

### `precheck`

With it set, a generator's `verify` tool runs the precheck (`roundhouse verify --pre`) instead of the check, and the generator hands off on a precheck pass; the full check still runs at merge.

Prechecks have a line of their own, one at a time per repo, never behind a full check. A precheck pass is never recorded, so it never lets `roundhouse verify` or `roundhouse merge` skip the full check.

Verify reads the version committed at HEAD. A blank or non-string value is a config error.

### `shared`

Globs are matched at each launch, so a match created after the loop started is linked into the next worktree. Relative, without a `..` segment (refused at startup).

A missing path is left for whoever creates it; until then its links dangle.

Sessions keep their evidence in their worktree's own `.evidence/` (kept out of git), never in the main checkout: it goes with the worktree once the issue lands, so it doesn't pile up. Don't list `.evidence` here.

### `caches`

Relative, without a `..` segment.

The source is the loop's main-check folder once it exists and isn't running; the main checkout is used only when `busy` is set and nothing matching it runs, so the first worktrees, before a main check has run, build from scratch unless `busy` is set.

### `publish`

How `roundhouse merge` publishes. `"local"`: it runs the full check under the publish lock and fast-forwards `main`, then pushes.

`"pr"`: it pushes the branch, opens a pull request into `main` (or reuses the branch's open one), titled and described from the kata issue whose `work.branch` it is, and turns on auto-merge with a merge commit pinned to the verified sha; CI is the check, so it takes no publish lock and runs no local check, and local `main` is untouched.

The issue then waits labelled `merging`, in no slot, while the loop follows the pull request to merged, failed, conflicted or waiting for approval (Pull requests in [docs/loop.md](docs/loop.md)).

With `"pr"` the loop also keeps local `main` fast-forwarded to the remote's `main` each round and before it makes a worktree, and its main check reads the CI status of the remote `main` head with `gh` instead of running the check (Main follows the remote in [docs/loop.md](docs/loop.md)).

The generator's `precheck` is the same either way.

Needs `gh` signed in and `push` true; `doctor` and `init` report the GitHub setup it needs. Anything else stops the loop at startup. Read from `main`'s committed copy by merge.

### `holdWhenLocked`

The loop reads the lock state before each admission; while it's locked nothing launches (`roundhouse status` says `Held: screen locked`, the idle slots' reason is `screen locked`), and the next admission after you unlock launches again, at most a minute later.

Running sessions are left alone.

Held issues aren't launched, so they count toward no limit.

### `ask`

`0` skips the ask: straight to `needs-human`.

Either way the question has one shape (the decision, 2 to 4 options with their consequences, the one recommended and why, a few lines of context), stored as `work.question` beside its comment, so the block offers one button per option.

The loop passes it to each session's omp as `ask.timeout` (the run's `--config` overlay, `.git/roundhouse/runs/<run>.config.yml`) and as `ROUNDHOUSE_ASK_TIMEOUT`.

Other keys, or a value that isn't a whole number 0 or more, stop the loop at startup naming them. See [Questions](docs/loop.md).

### Notes on `route` and `checks`

`judge` is any omp selector for a judge model, sent through omp's gateway (`omp auth-gateway stdio`, omp 18.18.8 or newer): `typesafe/jev-1.14.0`, `openrouter/typesafe/jev-1.14`, `@judge`, or a comma list to fall back through; `tiers` needs all three, each an omp selector (`:effort` allowed). `roles` (default `"auto"`) is a string for both roles or `{ "generator": …, "evaluator": … }` (a missing role is `"auto"`), each `"auto"` (the judge picks) or `"light"`, `"standard"` or `"heavy"`, which pins the role to that tier's selector: no judgment and no raise for send-backs.

`subagents` (optional) is a tier name: every subagent a routed session spawns (`task`, eval `agent()`) runs on that tier's selector, whatever tier the session itself runs on; left out, subagents resolve their models from omp's roles as before. A value that is no tier stops the loop at startup naming the key and file. When `judge` is set it also answers the clash and question checks, in place of `pi/smol`. With both roles pinned, `judge` may be left out: no judge is asked for tiers, and those checks stay on `pi/smol`. A set `judge` also answers [intake](docs/loop.md)'s questions, so the loop starts the gateway and checks the judge at startup even with both roles pinned.

`timeout` (a positive number of seconds; default 1200, 20 minutes, with no way to switch it off) bounds one run of the check: one still running after it gets TERM, then KILL 10 s later, to its whole process group, `roundhouse verify` exits 124, its slot goes to the next waiter and the failed run is recorded, so no pass stands for that commit and `roundhouse merge` stops. A project whose check takes longer than 1200 s raises `checks.timeout` (a value set here replaces the default, shorter or longer). It doesn't bound the wait for a slot (`--timeout`). Read from `main`'s committed copy. See [A fixed number of checks at a time](#how-a-loop-works).

### User config

Settings that belong to you rather than the repo go in `$XDG_CONFIG_HOME/roundhouse/config.json`, or `~/.config/roundhouse/config.json` when `XDG_CONFIG_HOME` isn't set. Every project inherits it; without the file nothing changes.

- It takes `model`, `route`, `budget`, `limits`, `notify`, `push` and `authors`. Any other key, such as `check`, `worktrees`, `shared`, `caches`, `busy`, `lock`, `publish`, `publishMethod`, `intake`, `ask` or `checks`, which describe one repo, stops the loop at startup, naming the key and the file.
- A project's `.roundhouse.json` wins key by key. `limits`, `budget` and `model` (when both are objects) merge one level, the project's entries winning. `route` merges `tiers` and `roles` (when both are objects) entry by entry; the project's `judge` and `subagents` replace the user's.
- A project's `null` turns a user setting off, back to the default above: `"route": null` routes nothing in that project.
- The loop validates the merged result; each error names the file the bad value came from (`<project file> merged over <user file>` for a merged object).
- `roundhouse status --json` shows the effective config as `config.effective` and where each top-level key came from as `config.sources`: `user`, `project` (a key both files set, merged or not) or `default`. `roundhouse init` writes only project keys.

## Models

The loop resolves each role's model in order; the first match wins.

| Role | Order |
|---|---|
| generator, evaluator | `--generator-model` / `--evaluator-model` > `--model` > pinned tier (`route.roles`) > routed tier > `model.generator` / `model.evaluator` > `model.default` or a `model` string > omp's `default` role |
| judge (clash and question checks) | `route.judge` when it is set; otherwise `--judge-model` > `model.judge` > `pi/smol` |

A session records what it ran at launch: `model` (the selector it was passed, `null` for omp's own default), `modelRole` (the omp role it ran as: `default` when no selector was passed, `smol` for `pi/smol`; `null` for a concrete selector) and `resolved` (the `provider/model:effort` that `omp config get modelRoles --json` gave for that role in the session's worktree, so a project `.omp` layer counts; `null` when omp couldn't say). It is read once at launch, so the record keeps what ran even if the roles change later. The block, `status` and `history` show `resolved`, or `@<role>` when it is `null`; `model` in `status --json` and `log.jsonl` stays the selector requested.

The block's Start uses `.roundhouse.json`; the flags apply only to `roundhouse run`. At startup the loop sends one test prompt to each selected model and refuses to start if one fails. The error appears in the block.

With `route` set, each launch of a role no flag pins and `route.roles` leaves `auto` asks the judge one question about the issue (its role, title, body, labels, priority, how many evaluations sent it back, and for an evaluator `git diff --stat main...<branch>`): is it `light` (mechanical, the fix given, one file), `standard` (an ordinary feature or bug fix) or `heavy` (cause or design open, spans subsystems)? Each evaluation that sent the issue back raises the answer one tier, up to `heavy`, and so does each session of that role in a row that left the issue unchanged (the count `limits.noProgress` limits, cleared when it clears today), so a `light` issue whose generator got nowhere runs its next session on `standard` and the one after on `heavy`; the session runs that tier's selector.

Judgments go through one `omp auth-gateway stdio` child the loop keeps for its life, so omp resolves `route.judge` (any selector it serves a judge model for: `typesafe/…`, `openrouter/…`, `@judge`, a comma list) and holds the credentials; roundhouse never reads a key. That needs omp 18.18.8 or newer (omp before 19.2.0 also starts LSP for roundhouse's `omp -p` calls: slower, harmless): at startup the loop refuses to start, naming that version, when omp's gateway lists no judge models. It also sends the judge one tiny judgment and reads the gateway's model list first (a read, not a model call): a tier or role selector it doesn't list refuses the start, naming the selector, the role or tier that uses it and the file it came from, before any request is sent for it (a thinking suffix like `:low` is ignored; a role like `pi/smol`, an `@` alias, a comma list or a name with no provider can't be decided from the list and goes on to the request). It then probes every listed selector (and the roles' models) with a tiny request through the same gateway, and refuses to start if either fails; without `route`, each selector's probe is an `omp -p` of its own. One loop on the machine runs these startup checks at a time (a lock in `$XDG_STATE_HOME/roundhouse`, else `~/.local/state/roundhouse`), so loops started together (Start all, Restart all) check in turn rather than all at once, and the checks' time limits start when it's that loop's turn.

A judgment that fails later (an error status, no answer within 30 s, an answer out of shape, a gateway that exited, which the loop starts again after a backoff of 1 s doubling to 60 s) launches that session on the role's model from the order above without the tier, and the feed warns once until a judgment succeeds again. `status`, `history` and `log.jsonl` show a routed session's tier and the judge's probability (`tier heavy 0.99`); a pinned one shows its tier alone (`tier heavy`). `--dry-run` makes no model calls: with `route.judge` it reads the gateway's model list (`GET /v1/models`, no model call) and shows each tier's selector as found, not found or not checked; with a `route` but no `route.judge` it lists the tiers as not checked.

`route.subagents` names the tier every subagent runs on. The loop passes that tier's selector to each session's omp as `ROUNDHOUSE_SUBAGENT_MODEL` (only when `subagents` is set; no key, no variable), probes it at startup with the other selectors, and `omp/one-shot.js` returns it from omp's `before_subagent_spawn` hook with a note (`roundhouse route.subagents`) that omp's task UI shows as the routing reason. It applies to a session of either role, even one a flag pins to a model.

The clash check (would two generators edit the same files?) and the question check (is an agent's `needs-human` question one it may decide itself?) ask yes/no questions. With `route.judge` set they go to that judge as one SystemOne request of `noul` questions, whose answers are each question's probability of yes, and `--judge-model` and `model.judge` are not used; without it the judge model above answers them through `omp -p`. Either way a call that fails (an HTTP error or `omp` failure, a timeout, an answer missing a question or outside 0 to 1) leaves the decision to plain rules, and the feed warns once until a call succeeds again.

To cap provider requests across every session of every loop, set `providers.maxInFlightRequests` in your omp config (not `.roundhouse.json`). It is a record of positive per-provider limits, for example `providers: { maxInFlightRequests: { anthropic: 4 } }`; a provider you leave out is unlimited. omp shares the cap across every local `omp` process on the machine, so sessions, subagents and the loop's judge calls all count against it, and a request over the cap queues and starts as capacity frees. That is separate from the loop's own hold: when a running session reports it is retrying because its provider is failing or rate-limiting it, the loop still holds launches on that selector until the session recovers. The cap makes rate-limit retries rarer; it doesn't replace the hold. It needs omp 19.2.0 or newer (`omp config get providers.maxInFlightRequests` shows what is set).

## Budget

`budget` limits are admission and drain controls, not a spending cap. Costs are omp's own figures for each session (subagents included), in USD; nothing calls a provider's billing.

- **Issue.** Before launching a session on an issue, the loop adds up the cost of that issue's finished sessions (every generator and evaluator attempt). At `budget.issue` or over, the issue isn't launched again and gets `needs-human`; its comment names `roundhouse reply <id> --budget <usd>`. A session already running is checked once a minute: when its cost so far plus its issue's finished sessions reach `budget.issue`, the loop tells it once, as a message its agent receives mid-turn, to commit, record its handoff and finish, and says so in the feed. It isn't killed: what it spends finishing counts too.
- **One issue's own limit.** `roundhouse reply <id> --budget <usd>` records a limit for that issue alone in `budgets.json` and replies as usual (text `Budget for this issue raised to $<usd>.` without `-m`). The issue is then measured against it, at admission and in the once-a-minute check, in place of `budget.issue`; `budget.run` is unaffected. `<usd>` must be more than its finished sessions already cost, else the reply is refused (exit 2) with that figure and nothing is posted. A running loop applies it on its next admission pass, with no restart; the entry goes when the issue closes. `roundhouse status` and `--dry-run` show it.
- **Run.** A run starts when the loop starts and ends when it exits; a new Start is a new one. Each time a session finishes, the loop adds up the sessions that finished in this run. At `budget.run` or over, the loop drains: it starts nothing new, and the running sessions finish and can spend past the limit. Nothing is ever killed for its cost.

`roundhouse status` (and `--json`'s `budget`) and the block show both totals:

- **completed**: finished sessions' cost, which is what the limits count.
- **active**: running and blocked sessions' cost so far. A session moves from active to completed once, when it finishes. A running session reports its own running cost (its omp extension keeps it in the session's state file, subagents included), so status and the block never re-read its transcripts; a session without one (an older loop's) is measured from its transcripts. A finished session is always measured from its transcripts when it is logged.
- **left**: the limit minus both, `at most` when some cost is unknown. A cost omp hasn't reported reads `unknown`, never `$0.00`; a limit you haven't set reads `no … limit configured` in `roundhouse status`, and the block leaves it out (no Issue limit row, only the spend on Run budget).

## Command line

The block covers day-to-day use. These commands are for scripts, other terminals and running without Tern's UI.

| Command | Does |
|---|---|
| `roundhouse status [--json \| --watch [--interval SECONDS]]` | Read-only report: active and pending sessions, main's check, publications whose push failed or never finished (with the retry command), recent outcomes with their push outcome and costs, the [budget](#budget) of the running run and of each issue listed, plus what a running loop shows now. [Details](#roundhouse-status). |
| `roundhouse history [--sent-back] [--limit N] [--json]` | Finished sessions, newest first, with their handoffs, push outcomes (`publish`), models and costs. [Details](#roundhouse-history). |
| `roundhouse checks [--json]` | Read-only: how long this project's checks take, from the record `roundhouse verify` keeps (`.git/roundhouse/times.jsonl`, see [Check times](docs/loop.md)). [Details](#roundhouse-checks). |
| `roundhouse costs [--since <N>d \| <YYYY-MM-DD>] [--by day\|role\|tier\|model\|issue] [--json \| --csv]` | Read-only: what finished sessions cost, from `.git/roundhouse/log.jsonl` alone. [Details](#roundhouse-costs). |
| `roundhouse doctor [--json]` | Read-only report on whether this repo is ready for the loop and what needs you, failures first, each with one manual next step. Exits 1 when something needs fixing. See [What `doctor` checks](#what-doctor-checks). |
| `roundhouse cleanup [--dry-run] [--remote] [--json]` | Remove what closed issues left behind that `doctor` lists as safe (the same findings): worktrees whose folder is gone or whose HEAD is in `main` with nothing uncommitted, then local branches that are in `main`. [Details](#roundhouse-cleanup). |
| `roundhouse waiting` | JSON list of the issues waiting on you, each with its latest question, and of the issues with a proposed change to approve. [Details](#roundhouse-waiting). |
| `roundhouse reply <id> [--budget <usd>] [-m <text>]` | Reply to a `needs-human` issue (reads stdin without `-m`; on a terminal, without `-m` it prints its usage) and put it back in the queue. `--budget <usd>` also sets that issue's own cost limit (see [Budget](#budget)) and needs no `-m`. Run it inside the project's repo: outside it, nothing is posted. |
| `roundhouse unblock <id>… \| --all` | Open an omp tab running `/roundhouse-unblock` on those `needs-human` issues (`--all`: every one waiting on your reply, oldest first); its agent walks you through them and posts your answers. [Details](#roundhouse-unblock). |
| `roundhouse approve <id> [--now]` | Apply the change a session proposed to `AGENTS.md`, `.roundhouse.json` or `.omp` (its handoff's `proposal`, kept in `.git/roundhouse/proposals/`) to main as one commit naming the issue, once the issue's branch is in main (or, the branch deleted, the issue is closed); `--now` applies it before. [Details](#roundhouse-approve). |
| `roundhouse approve <id> --reject -m <why>` | Drop the proposal and comment the reason on the issue. |
| `roundhouse --pause` / `--resume` | Pause or resume the running loop. |
| `roundhouse --slots N` | Change the running loop's slot count without a restart. More slots launch work at once; fewer stop nothing: running sessions finish and nothing new starts, hand-offs included, until it is under N. A new `run` uses its own `--slots`. |
| `roundhouse --stop [--now]` | Drain the running loop, or with `--now` exit at once and leave sessions running. Either one stops a main check in progress. |
| `roundhouse --version` | Print this copy's version (`plugin.toml`'s, as `doctor` reports it). An unknown command is named on stderr with the usage, exit 2. |
| `roundhouse --dry-run [--slots N] [--json]` | What the loop would launch now with N slots (default: the running loop's own count, else 8), and why each other open issue is skipped. [Details](#roundhouse---dry-run). |
| `roundhouse init [--check <cmd>] [--project <name>] [--worktrees <path>]` | Set up the current repo (what the block's Set up runs). [Details](#roundhouse-init). |
| `roundhouse run --session <name> [--slots N] [--model <selector>] [--generator-model <selector>] [--evaluator-model <selector>] [--judge-model <selector>]` | Run a loop headless, for CI or another supervisor. Sessions open in Tern session `<name>`; events go to `.git/roundhouse/feed.jsonl`. The model flags beat `.roundhouse.json`'s `model` (see [Models](#models)): `--model` sets both roles, `--generator-model` and `--evaluator-model` one each, `--judge-model` the judge. The command-line parser accepts them with any other form too, where they do nothing: only `run` uses them. |
| `roundhouse next [--exclude <id>]... [--released <id>]... [--only <id>] [--claim [--role <role>] [--run <token>] \| --queue]` | The role and issue the next session would take, optionally claiming it. [Details](#roundhouse-next). |
| `roundhouse merge <branch> --verified <sha>` | The evaluator's publish step. Prints `PUSHED: <sha>`, `UNPUSHED: <sha>` with the error and the retry (`roundhouse push`), or that `push` is `false`. [Details](#roundhouse-merge). |
| `roundhouse push` | Pushes `main` again when `roundhouse merge`'s push failed or never finished: it looks for publication records (`published/<sha>.json`) whose push is `failed` or `pending` (never `submitted`), and with none prints `Nothing to push` and exits 0. [Details](#roundhouse-push). |
| `roundhouse verify [--fresh] [--main] [--pre] [--for <label>] [--timeout <seconds>]` | Reuse a clean commit's recorded check pass, or run the committed check once, holding a verification slot (see `checks`) for just that run. [Details](#roundhouse-verify). |

### `roundhouse status`

`--watch` redraws every `--interval` seconds (2 by default, at least 0.5) until Ctrl-C; it can't be combined with `--json`, and `--interval` needs `--watch`.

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

It never touches a stash, a folder git doesn't know, or anything `doctor` marks not safe or unknown: those are listed as left alone, with `doctor`'s reason (a branch checked out in a worktree that is left alone stays too).

One line per action with its outcome; a failed action doesn't stop the rest, and the exit is 1 when any failed, else 0.

`--dry-run` prints what would be done and changes nothing; `--json` prints one object (`ok`, `dryRun`, `actions`, `skipped`, `leftAlone`).

Refuses in a loop's session (`ROUNDHOUSE_MANAGED=1`), exit 1, changing nothing.

### `roundhouse waiting`

JSON list of the issues waiting on you, each with its latest question (`question`; a loop escalation after it as `reason`) and, when the session left it in the fixed shape, `ask` (`decision`, `options` of `{answer, consequence}`, `recommended`, `why`, `context`; else `null`), and of the issues with a proposed change to `AGENTS.md`, `.roundhouse.json` or `.omp` to approve, each with a `proposal` (`files`, `diff`, `branch`, `by`, `at`).

### `roundhouse unblock`

Open an interactive omp tab, in the Tern session shown and the project's checkout, running `/roundhouse-unblock` on those `needs-human` issues (`--all`: every one waiting on your reply, oldest first): its agent walks you through them one at a time, explains what's blocked, the options and what each costs, answers your questions, and once you decide posts your answer with `roundhouse reply`. The tab's agent has only read tools; the tab is not a loop session (no claim, no slot). Prints `{"block","issues"}`. The block's Unblock with agent runs it.

### `roundhouse approve`

It first reads the paths the patch itself touches (both sides of a rename) and refuses (exit 1, `--now` too) naming any outside `AGENTS.md`, `.roundhouse.json` and `.omp`, changing nothing and keeping the proposal; the commit message and summary list those paths.

A patch that no longer applies changes nothing and names the file and hunk.

Main's checkout is fast-forwarded; nothing is pushed (the next `roundhouse merge` pushes main).

Each decision is appended to `.git/roundhouse/approvals.jsonl`.

Refuses in a loop's session (`ROUNDHOUSE_MANAGED=1`).

### `roundhouse --dry-run`

Counts pending replies as cleared and a paused running loop as launching nothing; with no loop running, counts leftover run records as the next loop's startup recovery will leave them.

An issue for review whose branch `main` already has, published by `roundhouse merge`, is skipped: the loop settles it without an evaluator.

So is one whose branch head `roundhouse merge` submitted as a pull request: the loop puts it in `merging`.

A `merging` issue is skipped with its pull request's number, link and when it was submitted.

With `route.judge` set it also starts the route's omp gateway to read its model list (no model call, no chat request) and shows each tier's selector as found, not found or not checked (the list can't decide it, or the gateway couldn't start); `--json` adds them as `tiers`.

Changes nothing.

### `roundhouse init`

A refusal (not a git repo, kata not on PATH, an unreadable `.kata.toml`, a blank or invalid check) exits 1 and ends with what this run left on disk: `Nothing changed.` or `Left on disk: …`.

For a `publish: "pr"` project it also lists the GitHub setup problems `doctor` reports as next steps.

### `roundhouse next`

Issues intake hasn't marked yet are skipped.

`--exclude` skips an issue (repeatable: the ones other sessions already work); `--released` picks as if that issue's claim were already given back (repeatable: what `--dry-run` does for a dead loop's claims); `--only` asks about that one issue.

`--queue` prints every pick in that order instead, as JSON (`ready`: role, id, title, priority; `notReady`: the open issues not picked yet, with why), claiming nothing: what the loop writes into its status for the Queue tab.

`--role` and `--run` shape a claim, so they need `--claim`; with `--queue` they, or `--claim`, are a usage error (exit 2).

### `roundhouse merge`

The push never prompts for credentials (`GIT_TERMINAL_PROMPT=0`) and is stopped after `ROUNDHOUSE_PUSH_TIMEOUT` seconds (120 by default) while the publish lock is held: it is then recorded `failed` (`UNPUSHED`, main stays published) and the lock is released.

A `<sha>` main already contains prints `Already published` and exits 0 without a check; `status` shows it on main, already published, with no push warning.

A merge waiting for the publish lock names its holder; a finished merge empties the lock file, so it is never named.

Merges waiting for the lock land as a train: the next holder stacks them after its own branch (rebasing any that `main` or the stack moved past), runs one full check on the stack and fast-forwards `main` to it, so N waiting branches cost one check; if it fails, each is checked alone and lands or is refused on its own.

A rebased branch is moved to the commit that landed (`Published <branch> at <sha> (rebased from <old sha>; …)`); one that doesn't rebase cleanly is refused.

A branch that changes `.roundhouse.json` is refused (it sets the gate, `notify` and `lock` the loop runs): a human merges that.

With `publish: "pr"` in `main`'s config it keeps those refusals but takes no lock and runs no check: it reads the branch's head on the remote (a head this repository lacks, such as a reviewer's fix-up, is refused: exit 1, nothing opened, the remote keeps it), pushes the branch under a lease on that head (bounded like the main push; a commit pushed in between fails the push), opens or reuses the branch's pull request into `main`, turns on auto-merge with a merge commit (`gh pr merge --auto --merge --match-head-commit <sha>`), records `push: "submitted"` with `pr: { number, url, head }` in `.git/roundhouse/published/<sha>.json`, comments it on the kata issue and prints `SUBMITTED: <sha> as pull request #N (<url>) …`, exit 0: submitted, not published, and local `main` is untouched.

It never approves a pull request.

A failed push or `gh` step exits 1.

The loop then follows the pull request (`merging`) and rewrites the record's `push` to `merged` or `returned` once it ends.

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

`tower [--watch] [--agents JSON] [--asked JSON] [--seen JSON] [--project DIR]... [--keep DIR]... [--wanted DIR]... [--outage WHY] | --forget DIR...` is read-only but for its snapshot:

- `--outage WHY` is why the plugin's whole refresh failed, shown as the block's error.
- `--seen` is the previous answer's `seen`: the answer's `toast` is what's new since (one toast, at its most severe notice's level); without it the first answer only learns.
- A dir flag without its DIR, or an unknown argument, prints the usage and exits 2; `--agents`, `--asked` or `--seen` JSON that isn't an object is ignored.
- `--watch` keeps running: it prints an answer at once, then another whenever a listed project's `.git/roundhouse/` changes or a line of new inputs (`{ "at": N, "args": [the flags above] }`) arrives on stdin, until stdin ends, each answer's `seen` carried to the next.

The plugin runs one `--watch`, so the block follows a loop within a second of its state changing, with no process started per refresh.

## omp commands

Slash commands for your own omp sessions, run in a project's checkout. `init` links them user-level from `prompts/` (see [Project files](#project-files)); none of them is a loop session, claims an issue or takes a slot.

| Command | Does |
|---|---|
| `/roundhouse-setup [check command]` | Set the repo up for a loop: finds and times the check, runs `roundhouse init` on a branch, fills gaps in `AGENTS.md`, merges the setup files once you agree, and ends at a clean `roundhouse doctor`. Starts no loop. |
| `/roundhouse-issue <what you want \| id>` | File one issue, or rework an existing one, with a Problem, the wanted behavior and acceptance an evaluator can check, sized for one session. A new issue is created complete in one `kata create`, since the loop picks up an open issue as soon as it exists; an issue in flight is commented on, not edited. |
| `/roundhouse-plan <spec file or description>` | Break a PRD or spec into one-session issues ordered with `--blocked-by`, each requirement covered by some issue's acceptance. Shows you the plan first and creates nothing until you approve it, then files blockers first. |
| `/roundhouse-unblock [id…]` | Walk through the issues waiting on your reply (all of them without ids): what is blocked, the options and their cost; posts your answer with `roundhouse reply` once you decide. What the block's Unblock with agent runs. |
| `/roundhouse-recap [since]` | What landed (24 hours by default) and how to try each change, what waits on you, what didn't land and why, how often evaluations sent work back in the window and the recurring reasons, with one suggested change each (`Sent back`), and the cost. Read-only. |
| `/roundhouse-diagnose [id or symptom]` | Why the loop isn't making progress: reads `doctor`, `status`, `--dry-run`, `waiting`, `history` and the feed, names one cause with its evidence and one fix, and asks before running it. |
| `/roundhouse-next [role id]` | A build session: what the loop runs in each tab. Alone, it claims the next issue for a session you run by hand. |

## Environment

| Variable | Set by | Read by | Meaning |
|---|---|---|---|
| `ROUNDHOUSE_MANAGED` | the loop (`1`) in each session's command | `omp/one-shot.js`, `roundhouse merge`, `roundhouse push`, `roundhouse approve` | The session is the loop's. The omp extension holds it to the session prompt's rules; `merge` then publishes only as the evaluator whose run record (`ROUNDHOUSE_SESSION`, in `.git/roundhouse/runs/`) is for the issue `kata list` shows as evaluating with that branch as `work.branch`; `approve` and `push` refuse. |
| `KATA_AUTHOR` | the loop: the session's role (`generator` or `evaluator`) | kata, `omp/one-shot.js`, `omp/verify.js`, `roundhouse merge` | The author kata records for the session's writes, and which role's rules apply. The loop loads `omp/verify.js` into every session; the extension opts the evaluator out itself when this is `evaluator`. `roundhouse reply` and the loop's own writes clear it. |
| `ROUNDHOUSE_SESSION` | the loop: `<issue>-<run uuid>` | `roundhouse verify` (the label it queues under), the project's `lock` command, the plugin | Names the session. A session's own shell must keep it when it runs `lock`. |
| `ROUNDHOUSE_ISSUE` | the loop | `omp/one-shot.js` | The issue the session works. |
| `ROUNDHOUSE_OMP` | the loop: `.git/roundhouse/runs/<run>.omp.json` | written by `omp/one-shot.js`, read by the loop | `{id, file}` of the session's omp transcript, so the loop logs its id and cost. |
| `ROUNDHOUSE_STATE` | the loop: `.git/roundhouse/runs/<run>.state.json` | written by `omp/one-shot.js`, read by the loop, status and the block | What the session reports as it runs: its state, running cost and retries. |
| `ROUNDHOUSE_INBOX` | the loop: `.git/roundhouse/runs/<run>.inbox.jsonl` | written by the loop, read by `omp/one-shot.js` | Lines the loop tells the session (for instance to stop and hand off), delivered once each. |
| `ROUNDHOUSE_ASK_TIMEOUT` | the loop, from `ask.timeoutSeconds` | the session prompt | Seconds the session's `ask` waits for you; `0` skips the ask. |
| `ROUNDHOUSE_SUBAGENT_MODEL` | the loop, when `route.subagents` is set | `omp/one-shot.js` | The selector every subagent of the session runs on. |
| `ROUNDHOUSE_VERIFY_TIMEOUT` | you | `roundhouse verify`, `roundhouse merge` | Seconds to wait for a verification slot (1800 by default); `verify --timeout` overrides it. |
| `ROUNDHOUSE_MERGE_LOCK_TIMEOUT`, `ROUNDHOUSE_PUSH_TIMEOUT` | you | `roundhouse merge`, `roundhouse push` | Seconds to wait for the publish lock (3600, merge only) and to let the push run (120). |
| `ROUNDHOUSE_NOW` | tests | `roundhouse tower` | A fixed clock in epoch milliseconds that the block's ages are drawn against. |
| `TERN_PLUGIN_DATA` | Tern: the plugin's data directory | `roundhouse tower` | Where the tower keeps each repo's last clean status read (`tower.json`). Without it nothing is kept between refreshes. |
| `ROUNDHOUSE_TIME_SCALE`, `ROUNDHOUSE_DEADLINE_SCALE`, `ROUNDHOUSE_ROUNDS`, `ROUNDHOUSE_TEST_PARALLEL` | tests | the loop, the plugin, `roundhouse tower`, `test/check.js` | Test harness knobs: see [Development](#development). |
| `XDG_CONFIG_HOME` | you | the loop, `roundhouse doctor` | Where [user config](#user-config) lives: `$XDG_CONFIG_HOME/roundhouse/config.json`. It must be an absolute path: a relative one is ignored and `~/.config` is used. |
| `XDG_STATE_HOME` | you | `roundhouse verify` | Where machine-scope verification slots live: `$XDG_STATE_HOME/roundhouse/verify/`, else `~/.local/state/roundhouse/verify/`. |
| `PI_CODING_AGENT_SESSION_DIR`, `PI_CODING_AGENT_DIR` | you (omp's own) | the loop, `roundhouse status` | omp's session directory (the first, else the second's `sessions/`, else `~/.omp/agent/sessions/`): the only place a session's cost is read from. |

### What `doctor` checks

It reports: tools on PATH (`lockf` among them) and a Bun older than 1.4.3, an uncommitted change in the checkout that has main checked out (it blocks every merge; the files are named), `.roundhouse.json` validity, main's committed check against your working copy, each role's model selector, the file it comes from and the model and effort omp's `modelRoles` resolve it to (the role name when omp can't say), with a `route` the judge, the three tier selectors and each role's `auto` or pinned tier, each sourced to the user or project file (no `pi/smol` judge line when `route.judge` is set), the kata binding,

the prompt and kata links (or the project's prompt override), main's push remote (without any user, password or token in its URL, `scheme://` or scp-style `user:token@host:path`), the lock file, the loop, run records (a blocked run with the steps that clear it) and corrupt state. For a `publish: "pr"` project it also reports, each failure with what to change: `gh` missing from PATH or not signed in (`gh auth login`), the GitHub repo not allowing merge commits (an error: rebase and squash aren't allowed, so no pull request could merge), auto-merge disabled, and whether `main`'s rulesets or branch protection require approvals (a note that pull requests will wait for a person; unknown when it can't read them). It also reports the CI status of `main` on GitHub (area `main CI`): passing or still running is a note, failing is a failure naming the failed checks, and no check run or status at all is unknown, with the workflow trigger to add (`on: push`), because the loop treats such a `main` as unchecked, never as red. It also lists what closed issues left behind, each as unknown with the command that would deal with it (never a failure, and it deletes nothing): the worktree of a closed issue under the `worktrees` folder (safe to remove when its HEAD is in main and nothing is uncommitted, else with the command that shows what main lacks), a folder there that git doesn't list as a worktree, the local branches and the publish remote's `roundhouse/*` remote-tracking branches (as of the last fetch) of closed issues, matched by `work.branch` or `roundhouse/<id>`, each safe to delete or holding commits main lacks, and a stash a session left for one. The safe ones' next steps also name `roundhouse cleanup`, which removes them all. What it can't know is reported as unknown: credentials and push access, the Tern plugin's installed copy. It changes nothing and never runs the check, the lock or tern, and never fetches or pushes; its only outside calls are `kata projects show`, `kata list --status closed`, the read-only `omp config get modelRoles --json`, which sends no prompt, and for a `"pr"` project `gh auth status`, `gh repo view`, two `gh api` reads and one `gh api graphql` query for `main`'s CI status.

## Project files

`init` links the following, and keeps the omp links out of git with `.git/info/exclude`:

- **Prompts.** Every `prompts/*.md` is linked as a user-level omp prompt, `~/.omp/agent/prompts/<name>.md`: `/roundhouse-next`, which every session starts with, and the [omp commands](#omp-commands) you run yourself. Rerun `roundhouse init` in any project after an update that adds one (`doctor` names a missing link). A link that points nowhere, or at a file whose content differs from this tool's (an old checkout), is relinked (`relinked <link> → <file> (was <old target>)`) and `doctor` fails it until then; a link to a byte-identical copy is kept, and a plain file is never overwritten. A project that needs different roles can keep its own `.omp/commands/roundhouse-next.md`, which takes precedence; the same holds for each of the others.
- **kata contract.** `omp/kata.js` is linked as the project's `.omp/extensions/kata.js` and into every worktree. Don't also install it user-level, or the contract is added twice. It reads the contract once per omp process; when that read fails, each prompt's notice says why, and it isn't read again until omp restarts.
- **Background processes.** A process a session starts in the background with its bash tool (`npm run dev &`, a file watcher) ends when the session does: every session's omp gets `bash.reapBackground` on, and ends such `&` jobs and their children at the session's normal end, without holding up its exit. A `nohup`'d process is left running, and the generator's `verify` tool isn't affected (it isn't a bash job).
- **Evaluator guard.** The generator and evaluator of an issue share a worktree, so a worktree's kata link is relinked to the tool's file if it isn't already (a copy main tracks stays).
  - No evaluator is launched for a branch that changes `.omp`, `AGENTS.md` or `.roundhouse.json`, or leaves untracked or ignored files under `.omp`. The issue gets `needs-human`, its comment naming the files.
  - The generator's `handoff` is refused for the same files (one list, `GUARDED` in `src/core.js`), so it can restore them while it still can; the session prompt says so up front.
  - A change the work needs in one of them is proposed instead: the `handoff` tool's `proposal` (a patch to those files alone) is saved outside the branch, `roundhouse waiting` lists it and `roundhouse approve` applies it to main. A session's bash refuses a typed `roundhouse approve`.
  - In the block, a pending proposal is a Needs you item (under Proposals) shown beside the list with its files, branch, author and diff, and Approve (⌘↵, `roundhouse approve <id>`) and Reject (`--reject -m`, the reason typed in its field); a failed approve shows its message under it and keeps the item.
- **Board lanes.** `init` adds tern-kata board lanes for `needs-human`, `generating`, `evaluating`, `needs-review` and `needs-work` to `~/Library/Application Support/tern-kata/lanes.toml`, leaving existing mappings alone. It edits the file under a lock (`lanes.toml.lock` beside it), so inits run at once keep each other's entries. A closed issue leaves its lane: once its session is finalized, `needs-review` and `needs-work` come off.

The loop's state lives in `.git/roundhouse/`. After a crash, `roundhouse status` and `roundhouse doctor` say what needs you; nothing here needs deleting for a loop to start again except where noted.

| Path | What it is | After a crash |
|---|---|---|
| `loop.lock/` | The singleton lock: `owner.json` (pid, slots, session, run, code hash) and, while the loop runs, `board.json` (what the block's queue shows). | A dead owner's lock is replaced by the next loop on its own. Delete the directory (and a `loop.lock.takeover/` beside it) by hand only when a start is refused as unreadable or stuck and `roundhouse status` shows no loop running. |
| `runs/` | One record per session, `<run>.json`, with its `.omp.json`, `.state.json`, `.inbox.jsonl` (see [Environment](#environment)), `.config.yml` (the `--config` overlay its omp gets: `ask.timeout`, compaction, `bash.reapBackground`) and `.env` (the env its tab sets, read back when Tern restarts its omp without it). Finalizing a run removes them. | **Keep.** Startup recovery reads them to finalize or block what was running; clear a blocked run with the steps `status` shows, not by deleting. |
| `replied/` | One empty file per issue you replied to, that the loop applies to clear that issue's retry counters, then removes. | Safe to delete; a reply not yet applied then leaves the counters as they were. |
| `counters.json` | Retry counters: infrastructure failures, no-progress sessions and failed rounds per issue, and the issues escalated to `needs-human`. | Safe to delete; every limit starts over, so an issue at its limit gets its sessions again. |
| `checks.json` | Main-check results by SHA, and the broken-main repair state. | Safe to delete; main is checked again. |
| `landings.json` | Each landed issue's check of the open issues tied to it (see [After a landing](docs/loop.md)): the tied issues, the model's answer and what was done to each, by issue and commit. | Safe to delete; a landing still pending then goes unchecked, and none checked already is checked again. |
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

## Troubleshooting

Start with `roundhouse doctor` in the project's checkout: it is read-only and prints failures first, each with one next step.

**The loop won't start.** The block shows the error. Run `roundhouse doctor`. The usual causes: a key `.roundhouse.json` or the user config doesn't accept (the loop names the key and file; fix it and Start again), Bun older than 1.4.3 or a tool missing from PATH, an uncommitted change in the checkout that has `main` checked out, or a model selector that fails its startup test prompt. A run left blocked by an interrupted claim shows its clearing steps in the block and in `roundhouse status`.

**Nothing launches.** Run `roundhouse --dry-run`: it lists what would launch and why every other open issue is skipped (for example `waiting for intake`, held back, `needs-human`). Also check that the loop isn't paused (`roundhouse --resume`), that a Tern window is open, that `main`'s check isn't failing, and that the slot count isn't already full (`roundhouse --slots N`).

**An issue is stuck in `needs-human`.** `roundhouse waiting` lists the issues waiting on you with their latest question. Answer in the block (Needs you) or run `roundhouse reply <id> -m "<answer>"` inside the project's repo; the issue goes back in the queue. Taking `needs-human` off any other way (`kata label rm`) also requeues it and resets its retry counts.

**`main`'s check fails.** The loop files a repair issue and holds other work until `main` passes. `roundhouse status` shows main's check; the full output is in `.git/roundhouse/main-fail-<sha>.log` (the issue holds only its path and last 20 lines). Fix `main` through the repair issue, or close the issue once it passes: the loop reruns the check and releases the queue.

**The block shows an Update fact.** The loop is running older code than the installed plugin. Stop the loop, then Start it again; running sessions keep going across that Stop and Start. Only `src/loop.js` and what it imports (`src/core.js`, `src/command.js`, `src/next.js`) need that restart: they stay as they were when the loop started. A running loop picks up the rest immediately, because it reads them from disk at each use: `bin/roundhouse verify` and `merge` (each check and publish), `omp/` (each session launched from then on) and `prompts/` (each session's prompt from then on). See [Updates](docs/loop.md).

**No Tern window.** The loop launches nothing while no Tern window is open (its slots read `waiting for a Tern window`). Open a Tern window; launches resume by themselves.

## Development

The full check starts one real Tern (the smoke test's `tern daemon` and `tern serve`); the precheck starts none. Running the check and the smoke test, how the tests are laid out and how to exercise changes without touching a real loop are in [docs/development.md](docs/development.md) and [AGENTS.md](AGENTS.md).
