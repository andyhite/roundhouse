<h1 align="center">Roundhouse</h1>

<p align="center">
  <b>A control tower for coding-agent loops, in <a href="https://docs.stencil.so/tern/">Tern</a>.</b><br>
  File issues. Roundhouse builds, reviews and lands them while you do something else.
</p>

<p align="center">
  <img alt="Tern 0.9.55 or newer" src="https://img.shields.io/badge/Tern-%E2%89%A5%200.9.55-2f6f62">
  <img alt="Bun 1.4.3 or newer" src="https://img.shields.io/badge/Bun-%E2%89%A5%201.4.3-f472b6">
  <img alt="macOS or Linux; Windows experimental" src="https://img.shields.io/badge/platform-macOS%20%7C%20Linux-lightgrey">
  <a href="https://github.com/andyhite/roundhouse/actions/workflows/test.yml"><img alt="Tests" src="https://github.com/andyhite/roundhouse/actions/workflows/test.yml/badge.svg"></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-blue"></a>
</p>

<p align="center">
  <img alt="The Roundhouse block's Overview: one card per project, with what is busy, what needs you, main's state and today's spend" src="docs/images/overview.png" width="900">
</p>

Roundhouse works through a project's issues unattended. The issues live in [kata](https://katatracker.com), a local issue tracker. For each one, an [omp](https://github.com/can1357/oh-my-pi) coding-agent session (the generator) builds it and a second one (the evaluator) checks it against the issue's acceptance criteria, each in its own git worktree and Tern tab.

- **`main` stays green.** A commit lands only after your check passes on it, and only by fast-forward. `main` is then pushed to its remote (`"push": false` keeps it local).
- **Runs in parallel.** Up to 2 sessions at once by default (more with the Start panel's slot count); issues that would collide are held back.
- **One inbox.** Agents' questions and proposed changes from every project wait in **Needs you**.
- **Your tracker decides.** Tickets assigned to you in GitHub Issues, Jira or Linear come in as kata issues for you to plan: [Tracker sources](docs/sources.md).
- **Limits you set.** Cost limits per issue and per run. Anything stuck or over a limit waits for you.

> [!WARNING]
> Sessions run unattended and unsandboxed, as you, with your credentials. Read [Trust](#trust) first.

## Install

You need:

- **macOS or Linux.** Windows is experimental: no loop has run end to end there yet ([what works](docs/cross-platform.md)).
- **[Tern](https://stencil.so/tern) 0.9.55+**, in every Tern that shows the block: the window you open it in and, on a remote host, that host too. Tern is in closed beta: request access there. The block asks for no capability, so there is nothing to grant in Preferences › Plugins.
- **[Bun](https://bun.sh) 1.4.3+** and git.
- **[kata](https://katatracker.com)**, the issue tracker the loop reads its work from.
- **[omp](https://github.com/can1357/oh-my-pi)**, the coding agent each session runs, signed in to a model provider: run `omp login`, then check that `omp -p 'Reply with OK.'` answers.

What each OS needs besides: [docs/setup.md](docs/setup.md#requirements).

```sh
tern plugin install github.com/andyhite/roundhouse

# the roundhouse command, for your own shells (~/.local/bin must be on your PATH)
mkdir -p ~/.local/bin && ln -sf "$(tern plugin dir)/roundhouse/bin/roundhouse" ~/.local/bin/roundhouse

# optional: the Roundhouse sidebar, beside the side tabs (Roundhouse: Toggle sidebar), and a status bar indicator that
# opens a quick overview (Roundhouse: Toggle status bar indicator)
tern plugin install github.com/andyhite/roundhouse/sidebar
```

To update, run `tern plugin install --force github.com/andyhite/roundhouse`, then press **Restart** on the block's Update notice and reload the plugin (or restart Tern) so an open block runs the new version. Removing it: [docs/setup.md](docs/setup.md#uninstall).

If an open block says `This Roundhouse host runs a different version`, or shows a blank pane or an offline state, see [Troubleshooting](docs/troubleshooting.md#the-block-is-blank-says-offline-or-names-a-version).

## Set up a project

The project's trunk must be a branch named `main`, and a loop works on a whole repository, not a subfolder of one.

1. In Tern, run **Roundhouse: Open overview** from the command palette (⌃⌥⇧R, Ctrl+Alt+Shift+R) and choose **Add project**.
2. Pick the project's checkout, then **Set up**: enter its check command (exits 0 when it builds and its tests pass).
3. Commit the files it wrote (`.kata.toml`, `.gitignore`, `.roundhouse.json`) and merge them to `main`. Do this before you start: sessions build from `main`, and nothing can land without those files on it.
4. File kata issues, each complete in one `kata create`, with an `## Acceptance` list of what the evaluator checks. `/roundhouse-issue` in omp writes one for you.
5. Pick the number of sessions, then **Start loop**.

> [!IMPORTANT]
> Set up starts a project with a spend limit (`"budget": { "issue": 10, "run": 50 }`, in USD) and, in a repo with no git remote, `"push": false`; with a remote, every landing is pushed to `main`'s remote. A loop runs 2 sessions at once unless you pick more, and keeps the machine from idle sleep only (`keepAwake: "idle"`). Change any of them in `.roundhouse.json` or the block's settings. While a loop runs, keep the checkout that has `main` checked out free of uncommitted changes, or verified work can't land.

Each step in full: [docs/setup.md](docs/setup.md). Stuck? Run `roundhouse doctor` in the checkout, or see [docs/troubleshooting.md](docs/troubleshooting.md).

## How a loop works

```mermaid
flowchart LR
  Q[kata queue] --> I[intake]
  I --> G[generator builds]
  G --> E[evaluator checks]
  E -->|verified| M[check passes on main, fast-forward]
  E -->|sent back| G
  G & E -->|stuck, over a limit, a question| H[blocked]
  H -->|your reply| Q
```

An issue that is `blocked` waits for your `roundhouse reply`, then goes back in the queue. Each part of the flow: [docs/loop.md](docs/loop.md).

## The block

The **Roundhouse** block shows every loop on this machine: the Overview (above), the Needs you inbox, and a page per project. Loops keep running with it closed. The optional sidebar keeps what runs and what needs you in view from any tab: [The sidebar](docs/block.md#the-sidebar).

| Answer an agent's question | Approve a proposed change |
|---|---|
| <img alt="Needs you: an agent's question with its options, one recommended" src="docs/images/question.png"> | <img alt="A proposed change to AGENTS.md with its diff, Approve and Reject" src="docs/images/proposal.png"> |

<p align="center">
  <img alt="A project's page with a session's sheet open: its lifecycle, attempts and cost" src="docs/images/session.png" width="900">
</p>

Its views, keys and palette commands: [docs/block.md](docs/block.md).

## Trust

- An issue's text becomes a session's instructions, and that session can reach whatever your account can.
- Only issues filed by you, Roundhouse's own sessions or an actor you list in `authors` reach a session. Anyone else's waits for you to read it.
- Kata authors are labels, not identities: treat write access to your kata daemon as the power to run code as you.

The full picture, including what leaves your machine: [docs/trust.md](docs/trust.md). Found a way round one of these gates? Report it privately: [SECURITY.md](SECURITY.md).

## Configuration

A project's settings live in `.roundhouse.json` at its root. Only `check` is required; Set up also writes a starting budget:

```json
{
  "check": "scripts/check",
  "budget": { "issue": 10, "run": 50 },
  "notify": "curl -d \"$1\" ntfy.sh/<your-secret-topic>"
}
```

Every key, per-role models, model routing and budgets: [docs/configuration.md](docs/configuration.md).

## Commands

The block covers day-to-day use. The `roundhouse` command is there for terminals and scripts:

| Command | Does |
|---|---|
| `roundhouse doctor` | Is this repo ready for the loop? Failures first, each with a next step. |
| `roundhouse status` | Sessions, `main`'s check, recent outcomes and costs. |
| `roundhouse --dry-run` | What would launch now, and why each other issue is skipped. |
| `roundhouse waiting` | What is waiting on you. |
| `roundhouse reply <id> -m <text>` | Answer an issue and put it back in the queue. |

On Windows, put the tool's `bin` on PATH instead of the symlink in [Install](#install): [setup.md](docs/setup.md#roundhouse-in-your-own-shells).

Setup also adds slash commands to your own omp sessions, among them `/roundhouse-issue` and `/roundhouse-plan` to file work the loop can build, and `/roundhouse-diagnose` for a loop that isn't making progress. Every command: [docs/cli.md](docs/cli.md).

## Documentation

| Doc | Covers |
|---|---|
| [setup.md](docs/setup.md) | Setting up a project, step by step |
| [loop.md](docs/loop.md) | How a loop works, part by part |
| [block.md](docs/block.md) | The block's views, keys and palette commands |
| [configuration.md](docs/configuration.md) | Every `.roundhouse.json` key, models and budget |
| [cli.md](docs/cli.md) | Every command, the omp commands, environment variables |
| [trust.md](docs/trust.md) | What sessions can reach, and what gates them |
| [sources.md](docs/sources.md) | Mirroring an outside tracker's tickets into kata with `roundhouse sync` |
| [tasks.md](docs/tasks.md) | Commands the loop runs on a schedule, headless at `main` |
| [troubleshooting.md](docs/troubleshooting.md) | A loop that won't start, launches nothing or is stuck |
| [files.md](docs/files.md) | What setup links, and the loop's state in `.git/roundhouse/` |
| [development.md](docs/development.md) | Working on Roundhouse itself |

## License

[MIT](LICENSE)
