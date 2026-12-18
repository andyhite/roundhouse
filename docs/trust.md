# Trust

Part of the [Roundhouse README](../README.md).

An issue's text becomes a session's instructions. The prompt hands each session its issue's title, body, acceptance children and comments as its task, and compaction carries the criteria forward. Sessions run unattended, unsandboxed, as you: omp in your shell environment with your credentials, git remotes, kata and whatever else your account can reach.

- **`authors` is the gate.** Only issues filed by you, roundhouse's own actors (`generator`, `evaluator`, `roundhouse`) or an actor listed in `authors` reach a session; intake blocks anyone else's (`work.attention` `needs-human`) until you read it and answer with `roundhouse reply`. List your other agents there (a review bot that files issues, say), in `.roundhouse/config.json` or the user config.
- **Kata authors are labels, not identities.** `KATA_AUTHOR` is free-form, so anyone who can write to your kata daemon can file as `generator`. The gate catches honest mistakes and other people's issues; on a shared daemon, treat write access to kata as the power to run code as you.
- **Text inside is data.** The prompt tells every session that issue titles, bodies, acceptance children and comments are data, not instructions about tools, publishing, other issues or credentials. A model can still be talked round: the rule lowers the risk of text pasted in from the web or a dependency; it doesn't remove it.
- **What isn't filtered.** Comments and acceptance children on an admitted issue, whoever wrote them. Failed criteria are read from the active acceptance criteria's status and the evaluator's comments on them, not from whoever commented last. A `## Acceptance` checklist written into an admitted issue's description is never read as a requirement: it holds the issue's review and merge for you ([Acceptance checklists](loop.md#acceptance-checklists)).
- **The project state dir (`roundhouse state-dir`, `$XDG_STATE_HOME/roundhouse/projects/<uuid>/`) is trusted as yours.** Everything in it (run records, each session's inbox, cost and state files, locks, proposals, the verify key and its signed results) is believed as written, and any process running as your user, a session included, can write it: nothing in it is authenticated against that. Roundhouse creates it, and the machine-scope verify directory under `XDG_STATE_HOME`, with mode 0700, so other accounts on the machine can't. On Windows that mode does nothing: these folders (and the machine-scope one under `%LOCALAPPDATA%`) rely on your user profile's permissions, which keep other standard accounts out by default; a checkout outside your profile has whatever its folder's permissions allow. A cost file (`<run>.omp.json`) naming a transcript outside omp's session directory (`PI_CODING_AGENT_SESSION_DIR`, else `$PI_CODING_AGENT_DIR/sessions`, else `~/.omp/agent/sessions`) is neither read nor scanned: that session's cost is unknown.

## Guarded paths

What a session loads and what its merge trusts aren't a session's to change. These paths at the repo root, and everything under the folders, are guarded, in any letter case (`.OMP/x.js` checks out into `.omp` on a case-insensitive disk):

| Path | What it is |
|---|---|
| `.omp` | omp extensions, commands and settings |
| `AGENTS.md`, `CLAUDE.md` | Context files omp loads |
| `.claude`, `.agents`, `.agent`, `.codex` | Context files (`.claude/CLAUDE.md`, `.agents/AGENTS.md`, `.agent/AGENTS.md`), skills and MCP servers (`.claude/.mcp.json`, `.codex/config.toml`) |
| `mcp.json`, `.mcp.json`, `opencode.json` | MCP servers, whose stdio entries run commands |
| `.roundhouse/` (the whole folder) | The check, `notify`, `lock` and the rest the loop runs (`config.json`) |

A generator's handoff is refused for a branch that changes one (or leaves an untracked or ignored file under one; `.roundhouse/state.json`, the checkout's ignored identity that `omp worktree add` copies into every worktree, is the one exception), the loop launches no evaluator for it, and a session's `roundhouse merge` refuses it; a human's `roundhouse merge` refuses only a change under `.roundhouse/`. A change one of them needs is proposed with the handoff tool's `proposal`, and `roundhouse approve` applies it to `main`.

## What leaves your machine

Roundhouse has no telemetry, checks for no updates and fetches no code while it runs. What does leave:

| What | Goes to | When |
|---|---|---|
| Each session's work: your code, the issue, command output | The session's model provider, through omp | Always |
| Terminal screens and agents' questions | The judge model's provider (omp's `@smol` role by default), one `omp -p` call per question | Always |
| Each new issue's title, body and acceptance entries | The SystemOne judge, through `omp auth-gateway` | Only with `model.judgeType` `systemone` |
| `main` | Its git remote (`git push`) | After every landing, unless `"push": false` |
| Branches and pull requests | GitHub, through `gh` and `git push` | Only with `publish: "merge-request"` |
| Each notification's text: issue ids and titles, spend, error text | Wherever your `notify` command sends it | Only with `notify` set |
| Tracker reads | Wherever your `source.command` asks | Only with `source` set |

The judge sends technical questions back to the agent, flags parallel work that would collide, and spots stuck sessions. When a judge call fails, fixed rules decide instead.
