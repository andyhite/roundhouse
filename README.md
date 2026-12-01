<h1 align="center">Roundhouse</h1>

<p align="center">
  <b>A control tower for coding-agent loops, in <a href="https://docs.stencil.so/tern/">Tern</a>.</b><br>
  File issues. Roundhouse builds, reviews and lands them while you do something else.
</p>

<p align="center">
  <img alt="Tern 0.9.40 or newer" src="https://img.shields.io/badge/Tern-%E2%89%A5%200.9.40-2f6f62">
  <img alt="Bun 1.4.3 or newer" src="https://img.shields.io/badge/Bun-%E2%89%A5%201.4.3-f472b6">
  <img alt="macOS, Linux or Windows" src="https://img.shields.io/badge/platform-macOS%20%7C%20Linux%20%7C%20Windows-lightgrey">
  <a href="https://github.com/andyhite/roundhouse/actions/workflows/test.yml"><img alt="Tests" src="https://github.com/andyhite/roundhouse/actions/workflows/test.yml/badge.svg"></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-blue"></a>
</p>

<p align="center">
  <img alt="The Roundhouse block's Overview: one card per project, with what is busy, what needs you, main's state and today's spend" src="docs/images/overview.png" width="900">
</p>

Roundhouse works through a project's [kata](https://katatracker.com) issues unattended. For each issue, one [omp](https://github.com/can1357/oh-my-pi) session builds it and a second one checks it, each in its own git worktree and Tern tab.

- **`main` stays green.** A commit lands only after your check passes on it, and only by fast-forward.
- **Runs in parallel.** Up to 8 sessions at once by default; issues that would collide are held back.
- **One inbox.** Agents' questions and proposed changes from every project wait in **Needs you**.
- **Your tracker decides.** Tickets assigned to you in GitHub Issues, Jira or Linear come in as kata issues for you to plan: [Tracker sources](docs/sources.md).
- **Limits you set.** Cost limits per issue and per run. Anything stuck or over a limit waits for you.

> [!WARNING]
> Sessions run unattended and unsandboxed, as you, with your credentials. Read [Trust](#trust) first.

## Install

Needs macOS, Linux or Windows, [Tern](https://docs.stencil.so/tern/) 0.9.40+, [Bun](https://bun.sh) 1.4.3+, [kata](https://katatracker.com), [omp](https://github.com/can1357/oh-my-pi) with `omp worktree add`, and git (on Windows, Git for Windows, for `sh`). What each OS needs besides: [docs/setup.md](docs/setup.md#requirements).

```sh
tern plugin install github.com/andyhite/roundhouse
```

## Set up a project

1. In Tern, run **Roundhouse: Open overview** from the command palette (⌃⌥⇧R) and choose **Add project**.
2. Pick the project's checkout, then **Set up**: enter its check command (exits 0 when it builds and its tests pass).
3. Commit the files it wrote (`.kata.toml`, `.gitignore`, `.roundhouse.json`) and merge them to `main`.
4. File kata issues, with children labelled `acceptance` for what the evaluator checks.
5. Pick the number of sessions, then **Start loop**.

Each step in full: [docs/setup.md](docs/setup.md). Stuck? Run `roundhouse doctor` in the checkout, or see [docs/troubleshooting.md](docs/troubleshooting.md).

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

Anything labelled `needs-human` waits for your reply, then goes back in the queue. Each part of the flow: [docs/loop.md](docs/loop.md).

## The block

The **Roundhouse** block shows every loop on this machine: the Overview (above), the Needs you inbox, and a page per project. Loops keep running with it closed.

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

The full picture, including what is sent to model providers: [docs/trust.md](docs/trust.md).

## Configuration

A project's settings live in `.roundhouse.json` at its root. Only `check` is required:

```json
{
  "check": "scripts/check",
  "budget": { "issue": 20, "run": 100 },
  "notify": "curl -d \"$1\" ntfy.sh/my-loop"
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

Sessions get `roundhouse` on their PATH. For your own shells, symlink it (Windows: put its `bin` on PATH, see [setup.md](docs/setup.md#roundhouse-in-your-own-shells)):

```sh
ln -s "$(tern plugin dir)/roundhouse/bin/roundhouse" ~/.local/bin/roundhouse
```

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
| [troubleshooting.md](docs/troubleshooting.md) | A loop that won't start, launches nothing or is stuck |
| [files.md](docs/files.md) | What setup links, and the loop's state in `.git/roundhouse/` |
| [development.md](docs/development.md) | Working on Roundhouse itself |

## License

[MIT](LICENSE)
