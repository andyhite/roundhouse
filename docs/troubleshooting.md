# Troubleshooting

Part of the [Roundhouse README](../README.md).

Start with `roundhouse doctor` in the project's checkout: it is read-only and prints failures first, each with one next step.

**The loop won't start.** The block shows the error. Run `roundhouse doctor`. The usual causes: a key `.roundhouse.json` or the user config doesn't accept (the loop names the key and file; fix it and Start again), Bun older than 1.4.3 or a tool missing from PATH, an uncommitted change in the checkout that has `main` checked out, or a model selector that fails its startup test prompt. A run left blocked by an interrupted claim shows its clearing steps in the block and in `roundhouse status`.

**Nothing launches.** Run `roundhouse --dry-run`: it lists what would launch and why every other open issue is skipped (for example `waiting for intake`, held back, `needs-human`). Also check that the loop isn't paused (`roundhouse --resume`), that a Tern window is open, that `main`'s check isn't failing, and that the slot count isn't already full (`roundhouse --slots N`).

**An issue is stuck in `needs-human`.** `roundhouse waiting` lists the issues waiting on you with their latest question. Answer in the block (Needs you) or run `roundhouse reply <id> -m "<answer>"` inside the project's repo; the issue goes back in the queue. Taking `needs-human` off any other way (`kata label rm`) also requeues it and resets its retry counts.

**`main`'s check fails.** The loop files a repair issue and holds other work until `main` passes. `roundhouse status` shows main's check; the full output is in `.git/roundhouse/main-fail-<sha>.log` (the issue holds only its path and last 20 lines). Fix `main` through the repair issue, or close the issue once it passes: the loop reruns the check and releases the queue.

**The block shows an Update fact.** The loop is running older code than the installed plugin. Stop the loop, then Start it again; running sessions keep going across that Stop and Start. Only `src/loop.js` and what it imports (`src/core.js`, `src/command.js`, `src/next.js`) need that restart: they stay as they were when the loop started. A running loop picks up the rest immediately, because it reads them from disk at each use: `bin/roundhouse verify` and `merge` (each check and publish), `omp/` (each session launched from then on) and `prompts/` (each session's prompt from then on). See [Updates](loop.md).

**No Tern window.** The loop launches nothing while no Tern window is open (its slots read `waiting for a Tern window`). Open a Tern window; launches resume by themselves.
