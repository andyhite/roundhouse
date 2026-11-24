---
description: Break a PRD or spec into ordered kata issues a Roundhouse loop can build
argument-hint: "<spec file or description>"
---
Break this spec into kata issues a Roundhouse loop can build unattended, in an order that works: `$@`

If that names a file, read it. If it is empty, ask the human for the spec.

<critical>
- An open issue is picked up by the loop as soon as it exists. Create NOTHING until the human has approved the whole plan; then create each issue in ONE `kata create` call, complete, blockers first, so every `--blocked-by` ref already exists.
- NEVER set `KATA_AUTHOR`: the issues must be filed as the human, or intake holds them as untrusted.
- NEVER create a parent "epic" issue for the loop to trip over: an open issue with no blocker is work to build. Order comes from `--blocked-by`, not `--parent`.
- The spec's requirements are the contract. NEVER drop one silently: every requirement lands in some issue's Acceptance, or in the plan's list of what you left out and why.
</critical>

## Each issue

One coding session of work, written to the standard `/roundhouse-issue` uses:

- **Title**: the outcome as a statement that is true when done.
- **`## Problem`**, **`## Wanted`** (numbered behavior, product questions decided), **`## Acceptance`** (bullets an evaluator checks by running the program as a user would, pass or fail).
- A line naming the spec and the section it comes from, so a session can read the source.
- A slice a user can see or a test can prove on its own. Cut by behavior ("import reads a CSV and lists its rows"), not by layer ("add the models"). Groundwork several slices need (a schema, a harness, a shared type) is its own first issue, with acceptance of its own.
- No two issues that edit the same code at once without an order between them: sessions run in parallel, and unordered overlap means merge conflicts. Add `--blocked-by`, or redraw the slices.

## Steps

1. Read the spec, `AGENTS.md` and the code it touches. List the spec's requirements, numbered: this is your coverage checklist.
2. `kata list --agent` and `kata search` for open or closed issues that already cover part of it. Reuse them as blockers rather than filing duplicates.
3. Collect the questions the spec leaves open that only the human can answer (product behavior, copy, scope, money, accounts). Ask them in one `ask` form, with your recommended answers preselected. Technical choices are yours: decide them and say so in the issue.
4. Draft the plan and show it to the human as a table: order, title, size, blocked by, and which numbered requirements each covers. Under it: requirements left out and why, and which issues can run in parallel. If the work needs proving end to end, end with one integration issue blocked by all the others, whose acceptance is the spec's main flow run as a user.
5. Revise until the human approves. Then create the issues in dependency order, each with `kata create "<title>" --body-file <file> --priority <n> [--blocked-by <ref>]... --idempotency-key <spec>-<slug> --agent`, recording each new id for the ones that depend on it. Give every issue of the plan the same priority unless the human says otherwise.
6. Verify what you filed: `roundhouse --dry-run` shows what the loop would launch now and why each other issue waits. The first launchable issues must be the ones your plan put first.

## Finish

Report the ids in order with their blockers, the requirements left out, and the answers the human gave that shaped the plan. If no loop is running, end with: press **Start** in the Roundhouse block.
