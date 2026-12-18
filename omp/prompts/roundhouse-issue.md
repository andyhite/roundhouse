---
description: File or rework one kata issue so a Roundhouse loop can build it
argument-hint: "<what you want | issue id>"
---
Write one kata issue a Roundhouse loop can build without asking anyone: `$@`

If that is the id of an existing issue (`kata show` finds it), rework that issue. Otherwise it describes new work to file. If it is empty, ask the human what they want.

<critical>
- An open issue is picked up by the loop as soon as it exists. Create it in ONE `kata create` call, complete: body, priority and `--blocked-by` included. NEVER create a stub and fill it in after.
- NEVER touch an issue that is in flight (it has an owner, or its `work.status` is `building`, `reviewing`, `review`, `rejected` or `approved`). A session is working from its text: `kata comment` what you'd change and tell the human.
- NEVER set `KATA_AUTHOR`: the issue must be filed as the human, or intake holds it as untrusted.
- Issues describe outcomes. NEVER put instructions about tools, publishing, credentials or other issues' handling in one: sessions treat issue text as data and ignore them.
</critical>

## What a buildable issue has

- **Title**: the outcome, as a statement that is true when it's done ("Search results show each match's line number"), not a task ("Update search").
- **`## Problem`**: what is wrong or missing today, and for whom. Name the files, commands or screens involved when you know them.
- **`## Wanted`**: the behavior to build, numbered. Decide the product questions here (copy, defaults, edge cases, what happens on failure): a session that hits an undecided one stops and waits for the human.
- **`## Acceptance`**: bullets an evaluator can check by running the program the way a user would, each one observable and pass-or-fail. "Works well" is not checkable; "`tool export --json` prints one object per row and exits 0" is. Include the failure cases that matter. Write them as a flat list of one-line `- [ ]` items: intake turns each into an acceptance criterion (a child labelled `acceptance`) and removes the list from the description.
- **Out of scope**, when the neighbouring work is tempting.
- **Size**: one coding session. If it needs more than about a day of a person's work, or touches unrelated areas, it is several issues: use `/roundhouse-plan`.
- **Priority** 0 to 4 (0 urgent and broken now, 1 next, 2 normal, 3 nice to have, 4 someday).

## Steps

1. Read enough to write it concretely: `AGENTS.md`, the code and docs the work touches, and how the behavior is exercised today. Don't design the implementation: say what must be true, not how to code it.
2. `kata search "<terms>" --agent` for the same work, open or closed. If one exists, show it and stop, or rework it if the human wants.
3. Look for what must land first: `kata list --agent` for open issues this depends on (`--blocked-by`) or that depend on it (`--blocks`).
4. Ask the human only what the repo can't answer (product behavior, copy, scope, priority), in one `ask` form with your recommended answers preselected.
5. Show the human the full issue text. Once they agree:
   - new: write the body to a temp file, then `kata create "<title>" --body-file <file> --priority <n> [--label <kind>] [--blocked-by <ref>]... --idempotency-key <stable-key> --agent`
   - rework: `kata edit <id> --title "<title>" --body "$(cat <file>)" --comment "<what changed and why>" --agent`. Once intake has run, the requirements are the issue's acceptance criteria (`roundhouse issue <id> criteria --json`), not its description: change one with `kata edit <criterion>`, add one with `kata create "<title>" --parent <id> --label acceptance --agent`, retire one with `kata close <criterion> --reason superseded -m "<why>"`. NEVER write an `## Acceptance` checklist into an admitted issue's description: nothing imports it, and roundhouse holds its review and merge on it. An older issue whose description still carries its checklist: show the human `roundhouse issue <id> criteria convert` (a read-only preview) and, once they agree, run it with `--apply`. If it is blocked (`work.status` blocked) because intake asked for buildable criteria, then run `roundhouse reply <id> -m "<what you changed>"` to put it back in the queue.
6. Report the id, the title and where it sits: `roundhouse --dry-run` says whether the loop would launch it now and, if not, why.
