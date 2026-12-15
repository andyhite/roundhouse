---
description: Find why a Roundhouse loop isn't making progress, and the one fix
argument-hint: "[issue id or symptom]"
---
Find out why this project's Roundhouse loop isn't making progress{% if args[0] %} (the human says: $@){% endif %}, and name the fix.

<critical>
- Diagnose first, read-only. NEVER stop, pause, restart or start a loop, kill a session, delete a lock, a worktree or a branch, or edit an issue to make a symptom go away.
- A fix that changes anything (the repo, kata, the loop) is proposed with its exact command; run it only after the human agrees.
- Commit to one most likely cause, with the evidence for it. Not a list of possibilities.
</critical>

## Gather

Run these in the project's checkout, and read each before the next:

1. `roundhouse doctor`: setup and state, failures first, each with a manual next step. A failure here is usually the answer.
2. `roundhouse status`: is a loop running, paused or draining; active sessions and how long each has run; main's check; failed pushes; budget.
3. `roundhouse --dry-run`: what would launch now and why every other open issue is skipped (blocked by, waiting for intake, blocked: waiting on you, a limit reached, budget).
4. `roundhouse waiting`: what waits on the human.
5. `roundhouse history --limit 20`: how recent sessions ended. Look for one issue going round (sent back again and again), sessions that end unchanged, or exits that aren't 0.
6. The feed's tail, for what the loop itself said: `tail -n 50 "$(git rev-parse --git-common-dir)/roundhouse/feed.jsonl"`.

Then follow the evidence where it points: a long-running session's tab, `kata show <id>` and its last comments for an issue that keeps coming back, the check's output for a red main, the issue's worktree's `.evidence/<id>/` for what a session recorded (there until the issue lands, then only what its handoffs cite, as the issue's attachments: `kata docbank attachments ls <id>`; `roundhouse doctor` says whether kata has a Docbank).

## Common causes, most frequent first

- **Everything waits on the human**: `roundhouse waiting` lists every open issue (each `work.status` blocked, or `work.attention` needs-human or stuck). Fix: `/roundhouse-unblock`.
- **Main fails its check**: the loop holds new work until its repair issue lands. Say whether the repair is running, and what fails.
- **Nothing is ready**: every open issue is blocked by another, scheduled, or still waiting for intake. Name the issue at the head of the chain.
- **Checks queue**: sessions sit in `verify` behind each other. Give the check's recent run times; a `precheck` or `checks.concurrent` in `.roundhouse.json` is the lever.
- **One issue burns rounds**: sent back repeatedly or left unchanged. Its acceptance is usually ambiguous or wrong: quote it and say what to change (`/roundhouse-issue <id>`).
- **A limit or the budget drained the loop**: `status` says which.
- **The loop isn't running**, or failed at startup: `doctor` and the feed say why.

## Report

1. The cause, in one sentence.
2. The evidence: the output lines that show it.
3. The fix: one command or action, and what it changes. Ask before running it.
4. Anything else wrong that you saw, one line each, after the main answer.
