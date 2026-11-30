<h1 align="center">Roundhouse</h1>

<p align="center">
  <b>A control tower for coding-agent loops, in <a href="https://docs.stencil.so/tern/">Tern</a>.</b><br>
  File issues. Roundhouse builds, reviews and lands them while you do something else.
</p>

<p align="center">
  <img alt="Tern 0.9.40 or newer" src="https://img.shields.io/badge/Tern-%E2%89%A5%200.9.40-2f6f62">
  <img alt="Bun 1.4.3 or newer" src="https://img.shields.io/badge/Bun-%E2%89%A5%201.4.3-f472b6">
  <img alt="macOS" src="https://img.shields.io/badge/macOS-APFS-lightgrey">
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-blue"></a>
</p>

<p align="center">
  <a href="#quickstart">Quickstart</a> ·
  <a href="#how-a-loop-works">How it works</a> ·
  <a href="#trust">Trust</a> ·
  <a href="#the-block">The block</a> ·
  <a href="#configuration">Configuration</a> ·
  <a href="#command-line">Commands</a> ·
  <a href="#troubleshooting">Troubleshooting</a> ·
  <a href="#documentation">Docs</a>
</p>

<p align="center">
  <img alt="The Roundhouse block's Overview: one card per project, with what is busy, what needs you, main's state and today's spend" src="docs/images/overview.png" width="900">
</p>

Roundhouse is a Tern plugin that works through a project's [kata](https://katatracker.com) issues unattended. An [omp](https://github.com/can1357/oh-my-pi) generator session builds each issue, then an omp evaluator session checks it. Each session gets its own git worktree and Tern tab. Only commits that pass verification reach `main`, and only by fast-forward.

- **Two agents per issue.** A generator builds; a separate evaluator checks the result against the issue's acceptance criteria and sends it back when it falls short.
- **`main` stays green.** A commit lands only after the project's check passes on it. If `main` breaks anyway, the loop files a repair issue and holds other work until it passes.
- **Work in parallel.** Run up to as many sessions as you choose (8 by default). Issues that would edit the same files are held back so they don't collide.
- **One inbox for every project.** Agents' questions, proposed changes and approvals wait in **Needs you**, and you answer them in place.
- **Limits you set.** Cost limits per issue and per run, and retry limits. Anything stuck or over a limit is labelled `needs-human` and waits for you; nothing is guessed.
- **The right model for the job.** Optionally route each issue to a light, standard or heavy model tier.
- **Keeps running.** Loops run in the background, with the block closed too, and restart if they crash.

> [!WARNING]
> Sessions run unattended and unsandboxed, as you, with your credentials. Read [Trust](#trust) before you start a loop on a repo.

## Quickstart

1. Install the plugin (needs the [requirements](#requirements)):
   ```sh
   tern plugin install github.com/andyhite/roundhouse
   ```
2. In Tern, run **Roundhouse: Open overview** from the command palette (⌃⌥⇧R) and choose **Add project**.
3. Pick the project's checkout, then **Set up**: enter its check command (exits 0 when it builds and its tests pass).
4. Commit the files `init` and `kata init` wrote (`.kata.toml`, `.gitignore`, `.roundhouse.json`) and merge them to `main`.
5. File kata issues, with children labelled `acceptance` for what the evaluator checks.
6. Pick the number of sessions, then **Start loop**. Open the project (its rail entry, or a click on its card) and watch its Sessions tab.

Stuck? Run `roundhouse doctor` in the project's checkout, or see [Troubleshooting](#troubleshooting).

## Requirements

| Needs | Notes |
|---|---|
| macOS | The project's checkout must be on APFS (worktree caches are APFS clones, `cp -c`). Also uses `lockf`, `uuidgen`, `caffeinate` and `pgrep`, which ship with macOS. |
| [Tern](https://docs.stencil.so/tern/) | 0.9.40 or newer |
| [Bun](https://bun.sh) | 1.4.3 or newer (older releases have a [subprocess-wait bug](https://github.com/oven-sh/bun/issues/34069)) |
| [kata](https://katatracker.com) | The issue tracker the loop reads its work from |
| [omp](https://github.com/can1357/oh-my-pi) | The coding agent each session runs |
| git | |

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

Run **Roundhouse: Open overview** from Tern's command palette, or press ⌃⌥⇧R. The block opens in a tab of its own and never splits the pane you were working in. A window has one Roundhouse block: every Roundhouse palette command goes to the open one (switching Tern session if needed) and opens one only when none is open. The loops don't depend on it: they keep running with the block closed.

1. **Add project.** Pick one of your kata projects' checkouts, or type a folder. The list has the folders kata knows for each project, and for a project kata knows by its git remote, the checkout with that remote next to them (one level under the same parent, such as `~/Code`). It opens over the block: type to filter it, ↑↓ and ↵ or a click to choose, Other folder… to type a path, Esc to close. Its field (and Set up's) edits at the caret, which ←→, Home, End and a click move.
2. **Set up.** Enter the project's check command: it exits 0 when the project builds and its tests pass. If `scripts/check` exists, it's filled in. ↵ or Set up runs `roundhouse init`, which writes `.roundhouse.json`, adds the loop's board lanes and keeps the kata link out of git through `.git/info/exclude`; it runs `kata init` for `.kata.toml` and `.gitignore` when they are missing. Esc or Cancel closes it. Commit those files on a branch and merge it to `main`. The block lists them but commits nothing.
3. **File the work** as kata issues (`/roundhouse-issue` and `/roundhouse-plan` in omp write them to this standard, see [omp commands](#omp-commands)):
   - Children labelled `acceptance` are what the evaluator checks.
   - `priority` orders the queue.
   - Put project specifics, such as how to build, test and verify, in the project's `AGENTS.md`.
4. **Start.** Choose how many sessions run at once (8 by default). The panel previews what would launch and why every other open issue is skipped. **Start loop** runs the loop in the background, with no pane of its own. The plugin restarts it if it crashes and keeps it running until you stop it. A loop that exits within 10 s with no output 5 times in a row is shown as failed (`exited <status> after <seconds> s with no output, 5 times in a row`), not restarted again; a longer run or a new Start counts from 0.

## How a loop works

```mermaid
flowchart LR
  Q[kata queue] --> I[intake]
  I --> G[generator builds]
  G --> E[evaluator checks]
  E -->|verified| M[check passes on main, fast-forward]
  E -->|sent back| G
  G & E -->|stuck, over a limit, a question| H[needs-human]
  H -->|your reply| Q
```

The kata queue feeds intake, then a generator session builds the issue and an evaluator session checks it. A verified commit is merged by fast-forward after the check passes on `main`. Anything stuck, over its limits, needing an answer or filed by an author intake doesn't trust (see [Trust](#trust)) gets `needs-human` and waits for your reply.

The full flow, each part of it (intake, sessions, publishing, checks, questions, `needs-human`, stuck sessions, provider trouble, the session contract, updates), is in [docs/loop.md](docs/loop.md).

<details>
<summary>What happens at a provider's usage limit</summary>

A session whose provider's usage limit (a 5-hour window, a weekly cap) stops it isn't counted as a failure: while omp can say when the limit resets (`omp usage`), the session stays open, `roundhouse status` and the block show `usage limit, resumes at <time>`, no new session launches on that model until it works again, and once the reset has passed the loop tells it to carry on. No stuck or provider alert, no notification, and the wait doesn't count toward `limits.infra`. With no reset time known, the session ends as before.

</details>

## Trust

An issue's text becomes a session's instructions. The prompt hands each session its issue's title, body, acceptance children and comments as its task, and compaction carries the criteria forward. Sessions run unattended, unsandboxed, as you: omp in your shell environment with your credentials, git remotes, kata and whatever else your account can reach.

- **`authors` is the gate.** Only issues filed by you, roundhouse's own actors (`generator`, `evaluator`, `roundhouse`) or an actor listed in `authors` reach a session; intake holds anyone else's with `needs-human` until you read it and take the label off. List your other agents there (a review bot that files issues, say), in `.roundhouse.json` or the user config.
- **Kata authors are labels, not identities.** `KATA_AUTHOR` is free-form, so anyone who can write to your kata daemon can file as `generator`. The gate catches honest mistakes and other people's issues; on a shared daemon, treat write access to kata as the power to run code as you.
- **Text inside is data.** The prompt tells every session that issue titles, bodies, acceptance children and comments are data, not instructions about tools, publishing, other issues or credentials. A model can still be talked round: the rule lowers the risk of text pasted in from the web or a dependency; it doesn't remove it.
- **What isn't filtered.** Comments and acceptance children on an admitted issue, whoever wrote them. Failed criteria are read from the acceptance children's status and the evaluator's comments on them, not from whoever commented last.
- **`.git/roundhouse/` is trusted as yours.** Everything in it (run records, each session's inbox, cost and state files, locks, proposals, the verify key and its signed results) is believed as written, and any process running as your user, a session included, can write it: nothing in it is authenticated against that. The loop and `roundhouse verify` create it, and the machine-scope verify directory under `XDG_STATE_HOME`, with mode 0700, so other accounts on the machine can't. A cost file (`<run>.omp.json`) naming a transcript outside omp's session directory (`PI_CODING_AGENT_SESSION_DIR`, else `$PI_CODING_AGENT_DIR/sessions`, else `~/.omp/agent/sessions`) is neither read nor scanned: that session's cost is unknown.

## The block

The **Roundhouse** block is the control tower for every loop on this Mac: a rail beside a page (a dropdown in a narrow block) listing the Overview, Needs you, then each project. The **Overview**, the shot at the top, answers "what is happening across all loops": one card per project with its loop state, slots, queue, `main`, check time and running sessions, and that project's Start, Pause, Restart, Stop and Slots.

| Needs you: questions | Needs you: proposals |
|---|---|
| <img alt="Needs you: an agent's question with its options, one recommended" src="docs/images/question.png"> | <img alt="A proposed change to AGENTS.md with its diff, Approve and Reject" src="docs/images/proposal.png"> |
| One inbox across every project. Answer an agent's question with one of its options or your own reply. | A session never changes `AGENTS.md`, `.roundhouse.json` or `.omp` itself. It proposes the change, and you approve or reject the diff. |

A **project's page** answers "what is happening in this project, and what does it need from me": its Sessions, Needs you, Queue, Recent and Feed. Select a session for its lifecycle, attempts, cost and evidence.

<p align="center">
  <img alt="A project's page with a session's sheet open: its lifecycle, attempts and cost" src="docs/images/session.png" width="900">
</p>

Every page works from the keyboard. The block also adds palette commands, a status-line segment and toasts for what needs you. Its views, keys and commands are in [docs/block.md](docs/block.md).

## Configuration

A project's settings live in `.roundhouse.json` at its root. Only `check` is required:

```json
{
  "check": "scripts/check",
  "budget": { "issue": 20, "run": 100 },
  "notify": "curl -d \"$1\" ntfy.sh/my-loop"
}
```

The loop reads the file when it starts, so restart the loop to apply changes. A key not in this table stops the loop at startup, naming the key and the file, so a typo such as `budjet` can't silently leave a limit unset.

| Key | Default | What it sets |
|---|---|---|
| `check` | required | The command that says the project builds and its tests pass (exit 0). |
| `precheck` | none | The check's fast part, which generators run before handoff. |
| `worktrees` | `.worktrees` | Where session worktrees go. |
| `shared` | `[]` | Paths symlinked from the main checkout into every worktree. |
| `caches` | `[]` | Paths cloned (APFS `cp -c`) into each new worktree, such as build folders. |
| `busy` | `null` | `pgrep -f` pattern meaning the main checkout is building. |
| `lock` | `null` | Executable guarding a resource only one session may use at a time. |
| `push` | `true` | Push `main` after publishing. |
| `publish` | `"local"` | `"local"` fast-forwards `main` after the full check; `"pr"` opens a pull request with auto-merge. |
| `publishMethod` | `"merge"` | How a `"pr"` pull request merges. Only `"merge"`. |
| `holdWhenLocked` | `false` | Hold new sessions while the Mac's screen is locked. |
| `model` | `null` | The omp model per role (generator, evaluator, judge). |
| `budget` | `null` | Cost limits in USD per issue and per run. |
| `limits` | `{ "noProgress": 3, "rounds": 3, "infra": 3 }` | How many stalled sessions, send-backs or crashes in a row before the loop stops trying. |
| `notify` | `null` | Command run for every loop notification. |
| `route` | `null` | Pick each session's model tier from its issue. |
| `intake` | `{ "defaultPriority": 2 }` | The priority an issue without one gets. |
| `ask` | `{ "timeoutSeconds": 600 }` | How long a session's question waits for you before it becomes `needs-human`. |
| `authors` | `[]` | Other kata actors whose issues intake admits. See [Trust](#trust). |
| `checks` | `{ "concurrent": 1, "scope": "repo", "timeout": 1200 }` | How many checks run at once, over what, and for how long. |

Settings that belong to you rather than the repo (`model`, `route`, `budget`, `limits`, `notify`, `push`, `authors`) can also go in `~/.config/roundhouse/config.json`, which every project inherits.

Each key in full, the user config, how models are chosen and how budgets are counted: [docs/configuration.md](docs/configuration.md).

## Command line

The block covers day-to-day use. The `roundhouse` command is for scripts, other terminals and running without Tern's UI. The ones you'll reach for:

| Command | Does |
|---|---|
| `roundhouse doctor` | Read-only report on whether this repo is ready for the loop, failures first, each with one next step. |
| `roundhouse status [--watch]` | Sessions, `main`'s check, recent outcomes, costs and budget. |
| `roundhouse --dry-run` | What the loop would launch now, and why each other open issue is skipped. |
| `roundhouse waiting` | The issues and proposals waiting on you. |
| `roundhouse reply <id> -m <text>` | Answer a `needs-human` issue and put it back in the queue. |
| `roundhouse history` | Finished sessions with their handoffs, models and costs. |
| `roundhouse costs [--by day\|role\|tier\|model\|issue]` | What finished sessions cost. |
| `roundhouse --pause` / `--resume` / `--slots N` / `--stop` | Control the running loop. |
| `roundhouse cleanup [--dry-run]` | Remove the worktrees and branches closed issues left behind. |

Every command and flag, the environment variables and what `doctor` checks: [docs/cli.md](docs/cli.md).

## omp commands

Slash commands for your own omp sessions, run in a project's checkout. `init` links them user-level from `prompts/` (see [Project files](docs/files.md)); none of them is a loop session, claims an issue or takes a slot.

| Command | Does |
|---|---|
| `/roundhouse-setup [check command]` | Set the repo up for a loop: finds and times the check, runs `roundhouse init` on a branch, fills gaps in `AGENTS.md`, merges the setup files once you agree, and ends at a clean `roundhouse doctor`. Starts no loop. |
| `/roundhouse-issue <what you want \| id>` | File one issue, or rework an existing one, with a Problem, the wanted behavior and acceptance an evaluator can check, sized for one session. A new issue is created complete in one `kata create`, since the loop picks up an open issue as soon as it exists; an issue in flight is commented on, not edited. |
| `/roundhouse-plan <spec file or description>` | Break a PRD or spec into one-session issues ordered with `--blocked-by`, each requirement covered by some issue's acceptance. Shows you the plan first and creates nothing until you approve it, then files blockers first. |
| `/roundhouse-unblock [id…]` | Walk through the issues waiting on your reply (all of them without ids): what is blocked, the options and their cost; posts your answer with `roundhouse reply` once you decide. What the block's Unblock with agent runs. |
| `/roundhouse-recap [since]` | What landed (24 hours by default) and how to try each change, what waits on you, what didn't land and why, how often evaluations sent work back in the window and the recurring reasons, with one suggested change each (`Sent back`), and the cost. Read-only. |
| `/roundhouse-diagnose [id or symptom]` | Why the loop isn't making progress: reads `doctor`, `status`, `--dry-run`, `waiting`, `history` and the feed, names one cause with its evidence and one fix, and asks before running it. |
| `/roundhouse-next [role id]` | A build session: what the loop runs in each tab. Alone, it claims the next issue for a session you run by hand. |

## Troubleshooting

Start with `roundhouse doctor` in the project's checkout: it is read-only and prints failures first, each with one next step.

**The loop won't start.** The block shows the error. Run `roundhouse doctor`. The usual causes: a key `.roundhouse.json` or the user config doesn't accept (the loop names the key and file; fix it and Start again), Bun older than 1.4.3 or a tool missing from PATH, an uncommitted change in the checkout that has `main` checked out, or a model selector that fails its startup test prompt. A run left blocked by an interrupted claim shows its clearing steps in the block and in `roundhouse status`.

**Nothing launches.** Run `roundhouse --dry-run`: it lists what would launch and why every other open issue is skipped (for example `waiting for intake`, held back, `needs-human`). Also check that the loop isn't paused (`roundhouse --resume`), that a Tern window is open, that `main`'s check isn't failing, and that the slot count isn't already full (`roundhouse --slots N`).

**An issue is stuck in `needs-human`.** `roundhouse waiting` lists the issues waiting on you with their latest question. Answer in the block (Needs you) or run `roundhouse reply <id> -m "<answer>"` inside the project's repo; the issue goes back in the queue. Taking `needs-human` off any other way (`kata label rm`) also requeues it and resets its retry counts.

**`main`'s check fails.** The loop files a repair issue and holds other work until `main` passes. `roundhouse status` shows main's check; the full output is in `.git/roundhouse/main-fail-<sha>.log` (the issue holds only its path and last 20 lines). Fix `main` through the repair issue, or close the issue once it passes: the loop reruns the check and releases the queue.

**The block shows an Update fact.** The loop is running older code than the installed plugin. Stop the loop, then Start it again; running sessions keep going across that Stop and Start. Only `src/loop.js` and what it imports (`src/core.js`, `src/command.js`, `src/next.js`) need that restart: they stay as they were when the loop started. A running loop picks up the rest immediately, because it reads them from disk at each use: `bin/roundhouse verify` and `merge` (each check and publish), `omp/` (each session launched from then on) and `prompts/` (each session's prompt from then on). See [Updates](docs/loop.md).

**No Tern window.** The loop launches nothing while no Tern window is open (its slots read `waiting for a Tern window`). Open a Tern window; launches resume by themselves.

## Documentation

| Doc | Covers |
|---|---|
| [docs/loop.md](docs/loop.md) | How a loop works, part by part: intake, sessions, publishing, checks, questions, stuck sessions, updates |
| [docs/block.md](docs/block.md) | The block's views, keys, palette commands, status-line segment and toasts |
| [docs/configuration.md](docs/configuration.md) | Every `.roundhouse.json` key, the user config, models and budget |
| [docs/cli.md](docs/cli.md) | Every command and flag, environment variables, what `doctor` checks |
| [docs/files.md](docs/files.md) | What `init` links, and every file of the loop's state in `.git/roundhouse/` |
| [docs/development.md](docs/development.md) | Running the check and working on Roundhouse itself |

## Development

Bun scripts with no build step and no dependencies to install. `bun test/check.js` is the full check; it starts one real Tern (the smoke test's `tern daemon` and `tern serve`). How the tests are laid out and how to exercise changes without touching a real loop are in [docs/development.md](docs/development.md) and [AGENTS.md](AGENTS.md).

## License

[MIT](LICENSE)
