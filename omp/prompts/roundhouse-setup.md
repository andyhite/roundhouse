---
description: Set this repo up for a Roundhouse loop (kata, check, doctor)
argument-hint: "[check command]"
---
Set up the repository you are in so a Roundhouse loop can build its kata issues unattended.{% if args[0] %} The human gave this check command: `$@`.{% endif %}

<critical>
- NEVER start a loop (`roundhouse run`), claim an issue (`roundhouse next --claim`) or file issues here. Setup ends at a clean `roundhouse doctor`.
- NEVER overwrite `.kata.toml`, `.roundhouse/config.json` or `AGENTS.md`. `roundhouse init` keeps existing files; you add to `AGENTS.md`, never rewrite it.
- Work on a branch. Merge to `main` only after the human agrees to the exact files.
</critical>

## Steps

1. Check the ground: `git rev-parse --show-toplevel` (a git repo, with a `main` branch), and `roundhouse --version`, `kata whoami`, `omp --version` and `tern --version` all run. If `roundhouse` isn't on PATH, tell the human the fix and stop: `ln -s "$(tern plugin dir)/roundhouse/bin/roundhouse" ~/.local/bin/roundhouse`.
2. If `.roundhouse/config.json` already exists, this repo is set up: skip to step 7 and report what `roundhouse doctor` says.
3. Find the check: one command that exits 0 only when the project builds and its tests pass. Use the human's if given; otherwise read `AGENTS.md`, `scripts/check`, the package manifest and CI config. Run it once on a clean checkout and time it.
   - It fails on `main`: stop and show the failure. A loop on a red `main` builds nothing.
   - It needs something only one session can use at a time (a simulator, a fixed port, an app's settings): say so; `.roundhouse/config.json`'s `lock` is for that, and the human decides.
4. Ask the human to confirm the check command, with its measured run time, using the `ask` tool. If it took over about 3 minutes, offer a `precheck` in the same form: the check's fast part (types, lint, tests with no slow fixture), which generators run instead while the full check runs at merge.
5. On a new branch, run `roundhouse init --check '<command>'` (add `--project <name>` when the kata project isn't named after the folder). Then:
   - add `precheck` to `.roundhouse/config.json` if the human chose one
   - read `AGENTS.md`: every session relies on it for how to build, run, test one file, and verify a change the way a user would. Add what is missing, in the file's own style. If there is no `AGENTS.md`, write a short one with exactly those four things.
6. Show the human `git status` and the diff, and ask before committing and merging. Then commit `.kata.toml`, `.gitignore`, `.roundhouse/config.json` and `AGENTS.md`, and fast-forward `main` to the branch.
7. Run `roundhouse doctor`. Fix what you can from its `next` lines (they are manual steps: run only the ones that touch this repo's files) and rerun it. Report any finding you can't clear, with its `next` line.

## Finish

Say what was written and merged, the check command and its run time, and what `doctor` still reports. End with what the human does next: in Tern's Roundhouse block, **Add project** with this checkout, then file work with `/roundhouse-issue` or `/roundhouse-plan` and press **Start**.
