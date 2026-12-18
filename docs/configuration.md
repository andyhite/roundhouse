# Configuration

Part of the [Roundhouse README](../README.md).

- [`.roundhouse/config.json`](#roundhousejson): every key, then the details of [`precheck`](#precheck), [`shared`](#shared), [`clone`](#clone), [`publish`](#publish), [`holdWhenLocked`](#holdwhenlocked), [`keepAwake`](#keepawake), [`ask`](#ask), [`mcpServers`](#mcpservers), [`source`](#source), [`tasks`](#tasks), [`board`](#board), [`route` and `checks`](#notes-on-route-and-checks)
- [User config](#user-config): settings every project inherits
- [Models](#models): which model each role runs on, and routing by issue
- [Budget](#budget): cost limits per issue and per run

## `.roundhouse/config.json`

Every key except `check` is optional. A key not in this table stops the loop at startup, naming the key and the file, so a typo such as `budjet` can't silently leave a limit unset. The loop reads this file, over the [user config](#user-config), when it starts, so restart the loop to apply changes. The User config column says whether the user config also takes the key (✓) or refuses it as project-only (no). Both files can also be changed with [`roundhouse config set`](cli.md#roundhouse-config) or from the block's [settings page](block.md#settings), which validate a change as the loop does before writing it.

| Key | User config | Default | Meaning |
|---|---|---|---|
| `check` | no | required | Command run with `sh -c` at the checkout root; exit 0 means pass. On Windows that `sh` is the one on PATH, else Git for Windows' own. Verify uses the version committed at HEAD; the loop and merge use the version committed on the `main` commit being checked, never your working copy. |
| `precheck` | no | none | Optional command, run like `check`, meant to be the check's fast part (types, lint, the tests that need no slow fixture). [Details](#precheck). |
| `worktrees` | ✓ | `.worktrees` | Where session worktrees go, relative to the repo root (a user config value too, for each project). A folder inside the repo is kept out of `git status`. |
| `shared` | no | `[]` | Paths in the main checkout, files or folders, globs allowed, that are symlinked into every worktree. [Details](#shared). |
| `clone` | ✓ | `true` | `true`: each new worktree (and the loop's `.main-check`) is made by `omp worktree add` as a copy-on-write clone of the main checkout, so ignored files such as `node_modules` and build folders come along. `false`: plain checkouts, with no ignored files carried. [Details](#clone). |
| `lock` | no | `null` | Executable guarding a resource only one session may use at a time, such as an app and its settings. It's called with `acquire`, `release`, `recover` or `holder`, with `ROUNDHOUSE_SESSION` set. A value with no path separator is a command on `PATH`; name a file in the repo by its path (`./scripts/lock`, `scripts/lock`). |
| `push` | ✓ | `true` | Push `main` to `main`'s upstream remote (`origin` without one) after publishing. `false` records the push as disabled, never as failed. |
| `integration` | no | `"issue"` | What a piece of work integrates as: `"issue"` (each issue lands by itself) or `"epic"` (an issue with issue children is an [epic](#epics): its issues integrate into its branch, which publishes once). The project's default; an [issue's choice](#publish) overrides it. |
| `publish` | no | `"merge"` | How `roundhouse merge` publishes: `"merge"` (the default) runs the full check and fast-forwards `main`, then pushes; `"merge-request"` opens a pull request and leaves `main` to CI. `"local"` and `"pr"` are retired and refused, as is the `publishMethod` key. [Details](#publish). |
| `autoMerge` | no | `false` | Whether a `"merge-request"` merges itself once approved and green. `false`: Roundhouse never asks GitHub to merge; the request waits for a person to approve and merge it. [Details](#publish). |
| `holdWhenLocked` | ✓ | `false` | `true` holds new sessions while the screen is locked (macOS and Linux), for repos whose sessions drive an app on screen (a locked screen blinds them, and each wasted session counts toward `limits.noProgress`). [Details](#holdwhenlocked). |
| `keepAwake` | ✓ | `"idle"` | What stays awake while the loop runs: `"off"` nothing; `"idle"` the machine doesn't sleep from idleness (the display may); `"display"` the display stays on too; `"system"` also no sleep on AC power and no disk sleep. `false` means `"off"`, `true` `"system"`; any other value stops the loop at startup, naming the key and the file. [Details](#keepawake). |
| `model` | ✓ | `null` | omp model selector. A string applies to generator and evaluator sessions; an object `{ "default", "generator", "evaluator", "judge", "judgeType", "generatorPreset", "evaluatorPreset" }` sets them per role. `judge` (default `@smol`) is the judge's selector; `judgeType` is `"llm"` (default: any model) or `"systemone"` (a SystemOne judge model such as `typesafe/jev-latest`). `generatorPreset` and `evaluatorPreset` name the omp model preset (`modelPresets`) that role's sessions start on (`null`: omp's default preset). See [Models](#models). |
| `budget` | ✓ | `null` | Cost limits in USD: `{ "issue": 20, "run": 100 }`. A running session that takes its issue past `issue` is told once to hand off. `roundhouse init` writes `{ "issue": 10, "run": 50 }` into a `.roundhouse/config.json` it creates; with no `budget` there is no limit. See [Budget](#budget). |
| `limits` | ✓ | `{ "noProgress": 3, "rounds": 3, "infra": 3 }` | `noProgress`: how many sessions in a row may leave an issue unchanged. `rounds`: how many evaluations in a row may send it back. An issue that reaches either limit is `blocked` with `work.attention` `needs-human`. `infra`: how many crashed sessions or Tern failures in a row drain the loop. |
| `notify` | ✓ | `null` | Command run with `sh -c` for every loop notification: alerts (a tool waiting for approval among them), issues needing you, the loop stopping, nothing ready. The loop sends no system notification of its own; the Roundhouse block toasts alerts and issues needing you, except an approval Tern itself announces for a session's live tab. The message is passed as `$1`, so quote it: `"curl -d \"$1\" ntfy.sh/<your-secret-topic>"`. An ntfy topic is public to anyone who knows its name, and the messages carry issue ids and titles: pick one nobody can guess. |
| `route` | ✓ | `null` | Pick each session's model from its issue with a hosted SystemOne judge (`model.judgeType` `"systemone"`, needed while a role is on `"auto"`): `{ "tiers": { "light": "…", "standard": "…", "heavy": "…" }, "roles": "auto" }`. `null` routes nothing. See [Notes on `route` and `checks`](#notes-on-route-and-checks) and [Models](#models). |
| `intake` | ✓ | `{ "defaultPriority": 2 }` | `defaultPriority` (an integer from 0 to 4, 0 highest): the priority intake gives an issue that has none when `model.judgeType` isn't `"systemone"`. Other keys, or a value outside 0–4, stop the loop at startup naming them. |
| `ask` | ✓ | `{ "timeoutSeconds": 600 }` | How long a session's question to you (omp's `ask`) waits for your answer, in whole seconds, before the session puts it on the issue (the issue is `blocked`, `work.attention` `needs-human`) and finishes. [Details](#ask). |
| `authors` | ✓ | `[]` | Kata actors, besides you (`kata whoami`) and roundhouse's own `generator`, `evaluator` and `roundhouse`, whose new issues intake admits: `["review-loop"]`. Anyone else's issue is `blocked` with `work.attention` `needs-human` at intake and never claimed. Anything but a list of non-blank strings stops the loop at startup. See [Trust](trust.md). |
| `checks` | ✓ | `{ "concurrent": 1, "scope": "repo", "timeout": 1200 }` | How many checks `roundhouse verify` runs at once (`concurrent`, a positive integer) and over what (`scope`): `"repo"` shares the slots among this repo's checks, `"machine"` among every repo on this machine whose `checks` says `machine`. `timeout` (seconds, default 1200) bounds one run of the check. See [Notes on `route` and `checks`](#notes-on-route-and-checks). |
| `board` | ✓ | `{ "columns": [one per status], "doneDays": 3 }` | The Board's columns (`{ "title", "statuses" }` each) and `doneDays` (0 to 30, 0 removes the Done column and the closed issues the Project block shows). [Details](#board). |
| `source` | no | `null` | The outside tracker whose tickets [`roundhouse sync`](cli.md#roundhouse-sync) mirrors into kata: `{ "command": "<sh>", "every": 300 }`. `null` turns it off. [Details](#source). |
| `tasks` | no | none | Commands a running loop runs on a schedule, headless at `main` or (`"worktree": true`) on a branch whose commits land through the check: `{ "<name>": { "every": 86400, "command": "<sh>" } }`. [Details](#tasks). |
| `mcpServers` | no | `null` | The only MCP servers generator and evaluator sessions, and their subagents, load: `["github", "docs"]`. `null` (or left out) loads every server omp discovers, as before. It limits MCP discovery, not what a session's shell can reach. Needs omp 19.4.3 or newer. [Details](#mcpservers). |

### `precheck`

With it set, a generator's `verify` tool runs the precheck (`roundhouse verify --pre`) instead of the check, and the generator hands off on a precheck pass; the full check still runs at merge.

Prechecks have a line of their own, one at a time per repo, never behind a full check. A precheck pass is never recorded, so it never lets `roundhouse verify` or `roundhouse merge` skip the full check.

Verify reads the version committed at HEAD. A blank or non-string value is a config error.

### `shared`

Globs are matched at each launch, so a match created after the loop started is linked into the next worktree. Relative on every platform (no `/x`, `\x`, `C:\x` or `C:/x`), without a `..` segment under either separator (`../x` and `..\x` alike): anything else is refused at startup.

A missing path is left for whoever creates it; until then its links dangle (on Windows, where a link's kind must be known, it is linked at the first launch after it exists).

On Windows a shared folder is a junction, which needs no rights. A shared file is a symlink where Windows allows one; without symlink rights (no Developer Mode, not an administrator) it is a copy: it goes one way, from the main checkout into the worktree, refreshed at each launch while the worktree's copy is unedited. Edits to it in a worktree don't reach the main checkout, and `doctor` notes each shared file that is a copy.

Sessions keep their evidence in their worktree's own `.evidence/` (kept out of git), never in the main checkout: it goes with the worktree once the issue lands, so it doesn't pile up, except what the issue's handoffs cite, which the loop first attaches to the issue as kata attachments (Docbank; [Evidence](loop.md#evidence)). Don't list `.evidence` here.

### `clone`

With `clone` on (the default), the loop makes each session's worktree, detached at `main`, and its `.main-check`, detached at the commit being checked, with `omp worktree add`. The clone's source is always the main checkout. omp leaves out `.git`, other worktrees and untracked `.env` files; the loop then removes the clone's copy of the main checkout's `.evidence/` and of the worktrees folder, and links the `shared` paths, replacing any copy the clone made of one main doesn't track.

omp clones copy-on-write where the disk supports it (APFS, btrfs, XFS reflinks and others) and otherwise falls back to a plain checkout; the feed then says so once for that worktree, and the session starts anyway, building from scratch. The loop and `doctor` need an omp with `omp worktree add`: without one the loop refuses to start and `doctor` fails, both naming it. With `"clone": false` neither needs it.

`caches` and `busy`, the keys that used to copy build folders into worktrees, are gone: a project file with either stops the loop at startup and fails `doctor`, naming the key, the file and `clone`.

### `publish`

How `roundhouse merge` publishes. `"merge"`: it runs the full check under the publish lock and fast-forwards `main`, then pushes.

`"merge-request"` (needs `push` true): it pushes the branch under a lease, opens a pull request into `main` (or reuses this repository's open one from that branch), titled and described from the kata issue whose `work.branch` it is; CI is the check, so it takes no publish lock and runs no local check, and local `main` is untouched. A request always merges with a merge commit (GitHub's rebase and squash give `main` new SHAs, so `main` would never contain the verified sha). With `autoMerge` true it turns on auto-merge pinned to the verified sha. With `autoMerge` false it never asks GitHub to merge: the request waits for a person to approve and merge it.

`"local"`, `"pr"` and `publishMethod` are retired. They are not rewritten: the loop stops at startup on them, `roundhouse merge` refuses them in `main`'s committed config, and `roundhouse config set` refuses them. The message names every retired key and value the file holds and says to use `"merge"` or `"merge-request"` (a merge request waits for a person unless `"autoMerge": true`). `roundhouse config` can't repair such a file: it validates the whole file, so with both `"publish": "pr"` and `publishMethod` each change is refused while the other remains. Edit `.roundhouse/config.json` by hand, fixing every retired value in one edit, commit it to `main`, then start the loop again (a running loop reads its config only at its start); or move the file aside, run `roundhouse init` to write a new one and copy back the settings you keep.

When the issue is a child of a [`source` mirror](sources.md), the new pull request is titled `<source.key>: <issue title>` and its description ends with `Source: <source.url>` (the key alone when the url is empty). The key in the title is how the tracker sees the work: it needs the tracker's own GitHub integration, since Roundhouse posts, transitions and comments nothing in the tracker. A reused pull request keeps its title, and a failed read of the mirror leaves the key out (the merge says so) without failing the publish.

The issue is then `approved`, in no slot, while the loop follows the pull request to merged, failed, conflicted, waiting for review or waiting for someone to merge it ([Pull requests](loop.md#pull-requests)). Only a merge closes the issue, never an approval.

With `"merge-request"` the loop also keeps local `main` fast-forwarded to the remote's `main` each round and before it makes a worktree, and its main check reads the CI status of the remote `main` head with `gh` instead of running the check ([Main follows the remote](loop.md#main-follows-the-remote-publish-merge-request)).

**Issue choices.** Kata metadata on an issue or an ancestor (nearest wins) overrides the project's defaults: `publication.integration`, `publication.publish`, `publication.autoMerge` (`true` or `false`), and on an epic `publication.branch`, as in `kata meta set <id> publication.publish merge-request`. A Project pane's inspector shows the plan they give each issue and edits them with its [Publication editor](block.md#the-inspector) (`roundhouse issue <id> publication`), which refuses a choice the loop couldn't plan before writing it. While `publication.save` is set (a save that stopped before it finished) its choices are the issue's, over the per-key ones: save again in the editor to finish it. It counts only as a whole decision: a JSON object with exactly `integration`, `publish`, `autoMerge` and `branch`, each null (inherit) or a value the engine takes. Anything else (a missing field, a wrong type, an unusable branch) plans nothing for the issue or the issues under it, never falling back to the per-key choices or the defaults, until a save in the editor replaces it. A choice the loop can't plan holds the issue for you before any claim: change the choice and reply; a fix in `.roundhouse/config.json` instead reaches a running loop only after it restarts, so commit it to `main`, stop and start the loop, then reply.

**Plans.** The choices are resolved once, before the issue's first claim, and kept in `<state dir>/plans/<id>.json` (`<state dir>` is the project's state dir, `$XDG_STATE_HOME/roundhouse/projects/<uuid>/`; `roundhouse state-dir` prints it) ([Files](files.md)). `roundhouse merge` publishes by that plan (making it from `main`'s committed config when missing), so changing defaults or choices later never redirects work already started. A plan that can't be made (an unknown value, a choice that conflicts with its epic's) holds the issue for a person before it is claimed (`blocked`, needs you); `roundhouse merge` refuses it and leaves `main` untouched. A human `roundhouse merge` reads kata to find the issue owning the branch, and is refused when kata is unreadable. A worktree task uses the project's defaults.

#### Epics

With integration `"epic"` (the project's default, or `publication.integration epic` on an issue), an issue with issue children (acceptance criteria and agent Tasks aside: they never make it a parent) is an epic. Its descendants integrate into the epic's branch and reach `main` only with the epic, once. The outermost such ancestor wins: an epic inside another is a group of the outer one's work.

| integration | publish | Effect |
| --- | --- | --- |
| `issue` | `merge` | Each verified issue lands on `main` by itself. |
| `issue` | `merge-request` | One merge request per issue. |
| `epic` | `merge` | Each issue is checked and integrated into the epic's branch; once every issue is closed, the assembled epic is checked and `main` fast-forwards to it. |
| `epic` | `merge-request` | The same integration; then one merge request from the epic's branch into `main` (auto-merge only with `autoMerge` true). |

- **Branch.** `publication.branch` on the epic, else `epic/<id>`, made at `main`'s tip when the epic or its first issue is planned, and kept in the epic's plan with the rest of its publication. A branch of that name roundhouse didn't make is someone else's: the plan is refused and the branch never touched. Roundhouse never force-pushes, resets or deletes a branch it didn't make.
- **No bypass.** An issue under an epic may not choose otherwise (`publication.integration issue`, another `publish`, `autoMerge` or `branch`): its plan is refused before it is claimed. An inner epic that already started a branch of its own can't be taken over by an outer one.
- **Integration.** Each issue's worktree starts on the epic's branch, and its session is told that target (`ROUNDHOUSE_TARGET`). Its `roundhouse merge` checks it, rebased onto the branch's current tip when a sibling landed meanwhile, and fast-forwards only the epic's branch: `main` is untouched and nothing is pushed. The record says `integrated`, with `main`'s ref at that moment.
- **Publication.** The epic itself is never built. Each round the loop reads its descendants live: an issue added since it started holds it back. Once every one is closed it publishes the branch with `roundhouse merge` (the epic `approved` meanwhile), which reads the membership again under its lock. The branch's tip must prove each integration record: a done issue's integrated work must be all in it, and work integrated by an issue that was moved out of the epic, or closed as not delivered, all out of it. In the tip means the recorded commit is an ancestor, or each of its commits has a patch-equivalent there (a rebased epic, work put back with cherry-pick). Work only partly in the tip holds, and so does what can't be proven either way: an unreadable record or one whose commits don't bound its work, a missing commit, a merge in its work (no patch to match), a failing git, or a done issue with no record whose branch is gone. Any of these stops the publication and holds the epic for you (`work.status_reason` `publication`), naming each problem and its key; the branch is kept as it is. Fix the branch or the issue and reply, or accept a problem as it is with `roundhouse reply <epic> --accept <key>`. A key stands for that kind of problem with that record at the branch's current tip: an acceptance covers nothing else, and once the tip moves or the finding changes the epic is held again with a new key. Nothing is deleted and no branch is moved. The epic closes only once `main` has its branch; a merge request's approval alone closes nothing, and one that conflicts, fails its checks or is closed unmerged holds the epic for you.

The generator's `precheck` is the same either way.

Needs `gh` signed in and `push` true; `doctor` and `init` report the GitHub setup it needs. Anything else stops the loop at startup. Read from `main`'s committed copy by merge.

### `holdWhenLocked`

The loop reads the lock state before each admission; while it's locked nothing launches (`roundhouse status` says `Held: screen locked`, the idle slots' reason is `screen locked`), and the next admission after you unlock launches again, at most a minute later.

Running sessions are left alone.

Held issues aren't launched, so they count toward no limit.

Screen-lock detection works on macOS (`ioreg`) and on Linux (`loginctl`, reading systemd-logind's `LockedHint` for the loop's login session, so it needs `loginctl` on PATH and a loop started from one: not a headless machine or an ssh session); it's unavailable on Windows. Where it's off or unavailable (`roundhouse doctor`'s `platform` area says which), a loop with `holdWhenLocked: true` refuses to start, naming the key and the file, and claims nothing.

### `keepAwake`

Each session's omp gets the level as `power.sleepPrevention` (in the run's `--config` overlay), on every OS, so its turns keep the machine awake that much. The default, `"idle"`, keeps the machine from idle sleep and lets the display sleep; set `"display"` or `"system"` for more.

The loop also holds an inhibitor of its own for as long as it runs, gone when the loop exits, however it exits:

- macOS: `caffeinate -i` (`idle`), `-di` (`display`) or `-dims` (`system`), waiting on the loop's pid.
- Linux: `systemd-inhibit` when it's on PATH. It can't keep a display on, so `display` and `system` both inhibit idle and sleep (`--what=idle:sleep`), and `idle` inhibits idle alone. Its held command polls the loop's pid each second, so it ends within about a second of a loop that is killed outright.
- Windows: none.

With a level other than `"off"` and no inhibitor tool, the feed says so once at startup and the loop runs; sessions still get their level. `"off"` starts no inhibitor and gives sessions `off`. `roundhouse doctor`'s `platform` area states the level in effect and the inhibitor it starts.

### `ask`

`0` skips the ask: straight to `blocked`, waiting on you.

Either way the question has one shape (the decision, 2 to 4 options with their consequences, the one recommended and why, a few lines of context), stored as `work.question` beside its comment, so the block offers one button per option.

The loop passes it to each session's omp as `ask.timeout` (the run's `--config` overlay, `<state dir>/runs/<run>.config.yml`) and as `ROUNDHOUSE_ASK_TIMEOUT`.

Other keys, or a value that isn't a whole number 0 or more, stop the loop at startup naming them. See [Questions](loop.md#questions).

### `mcpServers`

A loop session runs unattended with every MCP server your omp discovers: your own `mcp.json`, the project's `.mcp.json`, other tools' configs, plugins. `mcpServers` narrows that for this project's sessions, without touching your omp settings: each session's omp gets the list as `mcp.allowedServers` in its `--config` overlay and as `--only-mcp <names>`, so it starts only those servers, from whichever source defines them, and skips every other. Its subagents see at most what their session sees: a `task.agentMcp` entry in your settings can narrow a subagent further, never widen it. A name no source defines is skipped silently.

It limits MCP discovery only. A session still has its shell, with your credentials and network: a server left out can't be called as an MCP tool, but a command the session runs can reach what you can.

Both stay in the omp arguments Tern runs again after a restart, so a relaunched session keeps the limit. A loop with `mcpServers` set asks `omp --version` at startup and refuses to start, claiming nothing, when omp is older than 19.4.3 or its version can't be read: such an omp would load every server. An omp downgraded under a running loop refuses `--only-mcp` and exits rather than run unlimited.

Each name is one word of letters, digits, `.`, `_` and `-`, matched exactly. These stop the loop at startup, naming the key and the file, and `roundhouse config set` refuses them: an empty list (omp reads it as every server), anything but a list, a blank name or one with a space, comma or other character, the same name twice, and two names that differ only in case. It's project-only: the user config refuses it.

`roundhouse status` prints the limit in effect (`MCP servers: sessions load only …`, or `… every server omp discovers`), `--json` has it as `config.effective.mcpServers`, and `roundhouse doctor`'s `mcp` area states it. Like every key, a running loop keeps the value it started with.

### `board`

The Board's columns and how far back it and the Project block's issue lists look for closed issues. Both keys are optional; the block reads them with each refresh, the loop not at all.

- `columns`: a list of `{ "title": "<text>", "statuses": ["<status>", …] }` in display order. The statuses are `triage`, `ready`, `building`, `review`, `reviewing`, `rejected`, `approved` and `blocked`. A column holds the cards of all its statuses, ordered as one column's cards are (the loop's pick order, then priority, then oldest first). A status listed in no column is not on the board, and the board's head says how many open issues are hidden that way. Default: one column per status in the order above, titled `Triage`, `Ready` and so on.
- `doneDays`: a whole number from 0 to 30, default `3`. It sets how many days back the Done column (always the last) and the Project block's closed issues reach; `0` removes both.

A column without a title or with no statuses, an unknown status, a status in two columns, an empty `columns` list and a `doneDays` that isn't a whole number from 0 to 30 are refused (the loop at startup, `roundhouse config set`), naming `board.columns` or `board.doneDays`. For one column for building and reviewing, a Blocked column, and the last week's Done:

```json
{
  "board": {
    "columns": [
      { "title": "Todo", "statuses": ["triage", "ready"] },
      { "title": "In progress", "statuses": ["building", "review", "reviewing", "rejected", "approved"] },
      { "title": "Blocked", "statuses": ["blocked"] }
    ],
    "doneDays": 7
  }
}
```

### `source`

`command` (a non-blank string) runs with `sh -c` at the main checkout root and prints the tickets that are yours as one JSON array of `{ "key", "url", "title", "body" }`; its own CLI holds any tracker credential, roundhouse reads none. `every` is how often, in whole seconds (60 or more, default 300), a running loop syncs: at startup and then every `every` seconds. Any other key under `source`, a blank `command` or a bad `every` stops the loop at startup and is refused by `roundhouse config set`, naming the key and the file; `source` in the user config is refused as project-only. [Tracker sources](sources.md) gives the output contract, what a sync does and worked commands for GitHub Issues, Jira and Linear.

### `tasks`

An object of named tasks; a name is lowercase letters, digits and `-`. Each has:

- exactly one trigger: `every` (whole seconds, 60 or more) or `at` (`"HH:MM"`, 24-hour local time, once a day);
- exactly one action: `command` (a non-blank string, run with `sh -c`) or `issue` (an issue filed for an agent: `{ "title": "<text>", "body": "<text>", "priority": 0-4, "labels": ["<label>", …] }`; `title` is required, `body` defaults to none, `priority` to none, which intake fills as for any issue, and `labels` to none);
- optionally `if` (a non-blank command: exit 0 runs this occurrence, any other exit skips it, which is not a failure) and `timeout` (positive seconds, default 600: past it the command gets TERM, then KILL 10 s later, to its process group, as a check does). `timeout` and `worktree` are refused beside `issue`; its `if` is bound by the default 600 s;
- optionally, beside `command`, `worktree` (`true` or `false`, default `false`): `true` runs the command in a fresh worktree on a branch of its own, where it may commit; its commits are published as `roundhouse merge` publishes a session's branch ([Tasks](tasks.md#worktree-tasks-commit-on-a-branch)).

```json
{ "tasks": { "nightly-report": { "at": "03:00", "command": "scripts/report", "timeout": 120 } } }
```

Any other key, both triggers or neither, neither or both of `command` and `issue`, an `issue` without a `title` or with an unknown key or a bad `priority`, `labels` or `body`, `timeout` or `worktree` beside `issue`, a missing or blank `command`, a bad name, a bad `at` or `every`, a `worktree` that isn't `true` or `false`, and `tasks` in the user config stop the loop at startup and are refused by `roundhouse config set`, naming the key and the file. [Tasks](tasks.md) says when each runs, what a headless command may do, what a `worktree` task publishes, what an `issue` task files, and `roundhouse task run`.

### Notes on `route` and `checks`

With `model.judgeType` `"systemone"`, `model.judge` is any omp selector for a judge model, sent through omp's gateway (`omp auth-gateway stdio`, omp 18.18.8 or newer): `typesafe/jev-1.14.0`, `openrouter/typesafe/jev-1.14`, `@judge`, or a comma list to fall back through; `tiers` needs all three, each an omp selector (`:effort` allowed). `roles` (default `"auto"`) is a string for both roles or `{ "generator": …, "evaluator": … }` (a missing role is `"auto"`), each `"auto"` (the judge picks) or `"light"`, `"standard"` or `"heavy"`, which pins the role to that tier's selector: no judgment and no raise for send-backs.

`subagents` (optional) is a tier name: every subagent a routed session spawns (`task`, eval `agent()`) runs on that tier's selector, whatever tier the session itself runs on; left out, subagents resolve their models from omp's roles as before. A value that is no tier stops the loop at startup naming the key and file. With `model.judgeType` `"systemone"` the judge also answers the clash and question checks, in place of the `omp -p` judge. A route with a role on `auto` needs it; with both roles pinned it is optional, and no judge is asked for tiers. A SystemOne judge also answers [intake](loop.md#intake)'s questions, so the loop starts the gateway and checks the judge at startup even with both roles pinned, and with no route at all.

`timeout` (a positive number of seconds; default 1200, 20 minutes, with no way to switch it off) bounds one run of the check: one still running after it gets TERM, then KILL 10 s later (or as soon as the check's own process exits, so a process of its group that ignored TERM never outlives it), to its whole process group (on Windows, which has no process groups, `taskkill /T /F` ends it and every process it started), `roundhouse verify` exits 124, its slot goes to the next waiter and the failed run is recorded, so no pass stands for that commit and `roundhouse merge` stops. A project whose check takes longer than 1200 s raises `checks.timeout` (a value set here replaces the default, shorter or longer). It doesn't bound the wait for a slot, but sets its default: a `roundhouse verify` gives up after `max(1800, 1.5 × timeout)` seconds (1800 with the default, 3600 at 2400) and a `roundhouse merge` waiting for the publish lock after that plus `timeout` (3000 with the default, 6000 at 2400), so a slower check lengthens both. `ROUNDHOUSE_VERIFY_TIMEOUT`, `ROUNDHOUSE_MERGE_LOCK_TIMEOUT` and `verify --timeout` override them. Read from `main`'s committed copy, over the [user config](#user-config)'s `checks`; what's validated is that merged result, so a bad user value the project's replaces is no error. See [A fixed number of checks at a time](loop.md#a-fixed-number-of-checks-at-a-time).

### User config

Settings that belong to you rather than the repo go in `$XDG_CONFIG_HOME/roundhouse/config.json`, or `~/.config/roundhouse/config.json` when `XDG_CONFIG_HOME` isn't set (on Windows `%APPDATA%\roundhouse\config.json`, unless `XDG_CONFIG_HOME` is an absolute Windows path). Every project inherits it; without the file nothing changes.

- It takes `model`, `route`, `budget`, `limits`, `notify`, `push`, `authors`, `ask`, `intake`, `checks`, `board`, `holdWhenLocked`, `keepAwake`, `worktrees` and `clone`. `check`, `precheck`, `shared`, `lock`, `integration`, `publish`, `autoMerge`, `source`, `tasks` and `mcpServers`, which describe one repo's commands, paths and publishing, are project-only: in the user config they stop the loop at startup, naming the key and the file, and `roundhouse config set --user` refuses them.
- A project's `.roundhouse/config.json` wins key by key. `limits`, `budget`, `model`, `intake`, `ask`, `checks` and `board` (when both are objects) merge one level, the project's entries winning: a project that sets only `checks.scope` keeps the user's `checks.concurrent`, and one that sets only `board.doneDays` keeps the user's `board.columns`. `route` merges `tiers` and `roles` (when both are objects) entry by entry; the project's `subagents` replaces the user's. A config file that still has `route.judge` is refused: it moved to `model.judge` with `model.judgeType` `"systemone"`.
- A project's `null` is the built-in default for that key, whether or not the user config sets it: `"route": null` routes nothing in that project, `"checks": null` runs the built-in `checks`, `"limits": null` the built-in limits (`"precheck": null` is the same as leaving it out).
- The loop validates the merged result; each error names the file the bad value came from (`<project file> merged over <user file>` for a merged object).
- `roundhouse verify` and `roundhouse status` read `checks` from `main`'s committed (or the main checkout's) `.roundhouse/config.json` over the user config's `checks`, the same way.
- `roundhouse status --json` shows the effective config as `config.effective` and where each top-level key came from as `config.sources`: `user`, `project` (a key both files set, merged or not) or `default`. `roundhouse init` writes only project keys, and leaves out a `--worktrees` that only repeats the user config's.

## Models

The loop resolves each role's model in order; the first match wins.

| Role | Order |
|---|---|
| generator, evaluator | `--generator-model` / `--evaluator-model` > `--model` > pinned tier (`route.roles`) > routed tier > `model.generator` / `model.evaluator` > `model.default` or a `model` string > omp's `default` role |
| judge (clash and question checks) | `--judge-model` > `model.judge` > `@smol`; `model.judgeType` (`llm` or `systemone`) says how it is asked |

`model.generatorPreset` and `model.evaluatorPreset` (Settings: Models, Generator preset and Evaluator preset) name a saved omp model preset, a `modelPresets` entry in your omp config, that every session of that role starts on (`omp --preset <name>`). They need omp 19.6.1 or newer. A preset maps omp's roles for the session as omp itself does: the roles it sets replace `modelRoles`', a role it sets to `null` is unset, and every other role is inherited. Left out (or `null`), no `--preset` is passed, and omp starts the session on its own default preset (`modelPreset`) when that names one. roundhouse never changes your omp settings, and the judge's calls get no `--preset` (omp's default preset still applies to them).

A preset doesn't change which model the table above picks: the selector it picks (a flag, a tier, `model.generator` and so on) still goes to omp as `--model` beside `--preset`, and wins for the session's own model. With no selector, the session runs the preset's `default` role, and a role selector like `@slow` runs that role as the preset maps it. A route still picks the tier, `route.subagents` still pins every subagent, and a preset is kept on a routed role.

Before anything is claimed, the loop reads omp's config once (`omp config list --json`) and refuses to start, naming the preset and the file it came from, when omp has no preset of that name, is older than 19.6.1 or can't say. `--dry-run` refuses the same way and `doctor` reports it as a failure; neither makes a model call.

A session records what it ran at launch: `model` (the selector it was passed, `null` for omp's own default), `preset` (the configured preset it was started on, `null` for none), `modelRole` (the omp role it ran as: `default` when no selector was passed, `smol` for `@smol`; `null` for a concrete selector) and `resolved` (the `provider/model:effort` that role maps to under the session's preset, else omp's default preset, from `omp config list --json` in the session's worktree, so a project `.omp` layer counts; `null` when omp couldn't say). It is read once at launch, so the record keeps what ran even if the roles or presets change later; a fallback model omp switched to is recorded beside it (`fallback`). The block, `status` and `history` show `resolved`, or `@<role>` when it is `null`, then `(preset <name>)`; `model` in `status --json` and `log.jsonl` stays the selector requested.

The block's Start uses `.roundhouse/config.json`; the flags apply only to `roundhouse run`. At startup the loop sends one test prompt to each selected model and refuses to start if one fails; a role on a preset is probed on the model the preset maps its selector to. The error appears in the block.

With `route` set, each launch of a role no flag pins and `route.roles` leaves `auto` asks the judge one question about the issue (its role, title, body, labels, priority, how many evaluations sent it back, and for an evaluator `git diff --stat main...<branch>`): is it `light` (mechanical, the fix given, one file), `standard` (an ordinary feature or bug fix) or `heavy` (cause or design open, spans subsystems)? Each evaluation that sent the issue back raises the answer one tier, up to `heavy`, and so does each session of that role in a row that left the issue unchanged (the count `limits.noProgress` limits, cleared when it clears today), so a `light` issue whose generator got nowhere runs its next session on `standard` and the one after on `heavy`; the session runs that tier's selector.

Judgments go through one `omp auth-gateway stdio` child the loop keeps for its life, so omp resolves `model.judge` with `model.judgeType` `"systemone"` (any selector it serves a judge model for: `typesafe/…`, `openrouter/…`, `@judge`, a comma list) and holds the credentials; roundhouse never reads a key. That needs omp 18.18.8 or newer (omp before 19.2.0 also starts LSP for roundhouse's `omp -p` calls: slower, harmless): at startup the loop refuses to start, naming that version, when omp's gateway lists no judge models. It also sends the judge one tiny judgment and reads the gateway's model list first (a read, not a model call): a tier or role selector it doesn't list refuses the start, naming the selector, the role or tier that uses it and the file it came from, before any request is sent for it (a thinking suffix like `:low` is ignored; an `@` alias such as `@smol`, a comma list or a name with no provider can't be decided from the list and goes on to the request). It then probes every listed selector (and the roles' models) with a tiny request through the same gateway, and refuses to start if either fails; without `route`, each selector's probe is an `omp -p` of its own. One loop on the machine runs these startup checks at a time (a lock in `$XDG_STATE_HOME/roundhouse`, else `~/.local/state/roundhouse`, `%LOCALAPPDATA%\roundhouse` on Windows), so loops started together (Start all, Restart all) check in turn rather than all at once, and the checks' time limits start when it's that loop's turn.

A judgment that fails later (an error status, no answer within 30 s, an answer out of shape, a gateway that exited, which the loop starts again after a backoff of 1 s doubling to 60 s) launches that session on the standard tier (raised as a judged tier would be, shown with no probability), and the feed warns once until a judgment succeeds again. `status`, `history` and `log.jsonl` show a routed session's tier and the judge's probability (`tier heavy 0.99`); a pinned one shows its tier alone (`tier heavy`). `--dry-run` makes no model calls: with `model.judgeType` `"systemone"` it reads the gateway's model list (`GET /v1/models`, no model call) and shows each tier's selector as found, not found or not checked; with a `route` and `model.judgeType` `"llm"` it lists the tiers as not checked.

`route.subagents` names the tier every subagent runs on. The loop passes that tier's selector to each session's omp as `ROUNDHOUSE_SUBAGENT_MODEL` (only when `subagents` is set; no key, no variable), probes it at startup with the other selectors, and `omp/extensions/roundhouse.ts` returns it from omp's `before_subagent_spawn` hook with a note (`roundhouse route.subagents`) that omp's task UI shows as the routing reason. It applies to a session of either role, even one a flag pins to a model.

The clash check (would two generators edit the same files?) and the question check (is an agent's question one it may decide itself?) ask yes/no questions. With `model.judgeType` `"systemone"` they go to `model.judge` as one SystemOne request of `noul` questions, whose answers are each question's probability of yes; with `"llm"` the judge model answers them through `omp -p --output-schema`, which makes omp end the run with one JSON object that has every question's id and no other key, each a number from 0 to 1 (omp 19.5.1 or newer). `--judge-model` overrides `model.judge` either way. Either way roundhouse checks the answer itself, and a call that fails (an HTTP error or `omp` failure, omp's exit 4 for an answer that broke the schema, a timeout, an answer that isn't that object, misses a question or has a value outside 0 to 1) leaves the decision to plain rules, and the feed warns once until a call succeeds again; a bad answer is never asked again without the schema. An omp older than 19.5.1 has no `--output-schema`: the loop says so once and asks that omp for the same JSON object in free text for the rest of its run, with the same checks on what it prints.

To cap provider requests across every session of every loop, set `providers.maxInFlightRequests` in your omp config (not `.roundhouse/config.json`). It is a record of positive per-provider limits, for example `providers: { maxInFlightRequests: { anthropic: 4 } }`; a provider you leave out is unlimited. omp shares the cap across every local `omp` process on the machine, so sessions, subagents and the loop's judge calls all count against it, and a request over the cap queues and starts as capacity frees. That is separate from the loop's own hold: when a running session reports it is retrying because its provider is failing or rate-limiting it, the loop still holds launches on that selector until the session recovers. The cap makes rate-limit retries rarer; it doesn't replace the hold. It needs omp 19.2.0 or newer (`omp config get providers.maxInFlightRequests` shows what is set).

## Budget

`budget` limits are admission and drain controls, not a spending cap. Costs are omp's own figures for each session (subagents included), in USD; nothing calls a provider's billing. A project `roundhouse init` sets up starts with `{ "issue": 10, "run": 50 }` (its report and the block's Set up notes say so); a `.roundhouse/config.json` with no `budget` (and no user-config one) has no limit.

- **Issue.** Before launching a session on an issue, the loop adds up the cost of that issue's finished sessions (every generator and evaluator attempt). At `budget.issue` or over, the issue isn't launched again and is `blocked` with `work.attention` `needs-human`; its comment names `roundhouse reply <id> --budget <usd>`. A session already running is checked once a minute: when its cost so far plus its issue's finished sessions reach `budget.issue`, the loop tells it once, as a message its agent receives mid-turn, to commit, record its handoff and finish, and says so in the feed. It isn't killed: what it spends finishing counts too.
- **One issue's own limit.** `roundhouse reply <id> --budget <usd>` records a limit for that issue alone in `budgets.json` and replies as usual (text `Budget for this issue raised to $<usd>.` without `-m`). The issue is then measured against it, at admission and in the once-a-minute check, in place of `budget.issue`; `budget.run` is unaffected. `<usd>` must be more than its finished sessions already cost, else the reply is refused (exit 2) with that figure and nothing is posted. A running loop applies it on its next admission pass, with no restart; the entry goes when the issue closes. `roundhouse status` and `--dry-run` show it.
- **Run.** A run starts when the loop starts and ends when it exits; a new Start is a new one. Each time a session finishes, the loop adds up the sessions that finished in this run. At `budget.run` or over, the loop drains: it starts nothing new, and the running sessions finish and can spend past the limit. Nothing is ever killed for its cost.

`roundhouse status` (and `--json`'s `budget`) and the block show both totals:

- **completed**: finished sessions' cost, which is what the limits count.
- **active**: running and blocked sessions' cost so far. A session moves from active to completed once, when it finishes. A running session reports its own running cost (its omp extension keeps it in the session's state file, subagents included), so status and the block never re-read its transcripts; a session without one (an older loop's) is measured from its transcripts. A finished session is always measured from its transcripts when it is logged.
- **left**: the limit minus both, `at most` when some cost is unknown. A cost omp hasn't reported reads `unknown`, never `$0.00`; a limit you haven't set reads `no … limit configured` in `roundhouse status`, and the block leaves it out (no Issue limit row, only the spend on Run budget).

