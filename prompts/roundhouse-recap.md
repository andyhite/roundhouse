---
description: What the Roundhouse loop landed, what to try, and what waits on you
argument-hint: "[since, e.g. 12h or yesterday]"
---
Tell the human what this project's Roundhouse loop did{% if args[0] %} since $@{% else %} in the last 24 hours{% endif %}, so they can test it and decide what is next.

This is read-only: change no file, no issue and nothing about the loop.

## Gather

Run these in the project's checkout:

- `roundhouse history --json --limit 100`: finished sessions, newest first (`id`, `title`, `role`, `end`, `landed`, `handoff`, `publish`, `omp.cost`). Keep the ones that ended in the window.
- `git log --since=<window> --format='%h %s' main`: what reached `main`.
- `roundhouse status --json`: what runs now, main's check, pushes that failed, the budget.
- `roundhouse waiting`: issues waiting on the human's reply or approval.
- For each issue that landed: `kata show <id>` for its Acceptance, and the diff's user-facing files when the issue text doesn't say how to see the change.

## Report

Lead with the one thing most worth the human's attention. Then, in this order, leaving out a section with nothing in it:

1. **Landed**: one line per issue, in plain language: what a user can now do, and the exact command or screen to try it. Most valuable first. No session counts, no file lists.
2. **Needs you**: each issue from `roundhouse waiting`, with its question in one line. Point to `/roundhouse-unblock`.
3. **Didn't land**: issues sent back by an evaluator or stopped with a blocker, each with the reason in one line.
4. **Sent back**: from `roundhouse history --sent-back --json --limit 100`, keeping the sessions whose `end` is in the window. First the rate for the window, `<n> of <m> evaluations sent back (<p>%)`, counting `<m>` from the window's evaluator sessions in the `history --json` output above. Then at most 5 themes among the sessions' `message`s (a missing test, an unclear acceptance entry, a rule generators keep missing), most frequent first, each with its count, up to 3 issue ids, and one suggested change: to an issue template, a test or `AGENTS.md` wording. Suggest only; change nothing. Leave the section out when no evaluation was sent back.
5. **Broken**: main failing its check, or a push that failed, with the retry command `roundhouse status` gives.
6. **Running now** and **cost** for the window, one line each.

End with one next step: the first thing to try by hand. If the human finds problems while testing, `/roundhouse-issue` files them.
