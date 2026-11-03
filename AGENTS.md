# build-loop

Bun scripts plus two POSIX sh scripts. No build step, no dependencies to install.

- `bin/build-loop`: entry; dispatches to `src/` (loop, init, status/history) and `libexec/` (next, merge).
- `src/loop.js`: the loop (needs a Tern pane). `src/core.js`: pure-ish logic the tests cover directly.
- `prompts/build-loop-next.md`: the session prompt. `omp/`: omp extensions (kata contract, one-shot).

## Check

`bun test` (the `check` in `.build-loop.json`, about a minute). It must pass before handoff and is what
`build-loop merge` reruns.

## Verifying behaviour

This repo is built by the loop it contains. NEVER run the real loop, `build-loop next --claim` or
`init` against this repo's kata project to try a change: that claims real issues and touches the
running loop's state in `.git/build-loop/` (`status` and `history` are read-only and fine).
Only `build-loop merge <branch> --verified <sha>` (the evaluator's publish step) runs for real.

Exercise changes the way `test/cli.test.js` does: a temp git repo, a temp `HOME`, and fake `kata`,
`tern` and `omp` on `PATH` (see its fixture), driving `bin/build-loop` from your worktree. Keep the
transcript or output of that run in `.evidence/<id>/`. Shell scripts in `libexec/` are covered the
same way by `test/next-issue.test.js` and `test/merge.test.js`.

## Conventions

- Keep the README's command and `.build-loop.json` tables in step with behaviour changes.
- Comments explain why; the file header comments describe each file's contract.
