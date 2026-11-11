#!/usr/bin/env bun
// The project's check (.roundhouse.json): `bun test --no-orphans --timeout 60000` plus any arguments. It takes no
// lock of its own: every check of this repo queues through `roundhouse verify` (sessions, `roundhouse merge` and the
// loop's main check run it that way), so there is one queue. Tests that name no timeout get 60 s: bun's 5 s is a
// harness deadline too tight for a busy machine (see patient() in test/loop-fixture.js).
const p = Bun.spawn([process.execPath, "test", "--no-orphans", "--timeout", "60000", ...process.argv.slice(2)], { stdio: ["inherit", "inherit", "inherit"] });
// A Ctrl-C or kill of this process reaches bun test too.
for (const s of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(s, () => p.kill(s));
process.exit(await p.exited);
