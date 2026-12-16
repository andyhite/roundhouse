// How long the suite's waits run before they call something broken, scaled by the machine's load. Its own file so
// test/support/fake-loop-kata.js (which test/support/loop-fixture.js imports, and which runs as a child of every fixture) can use it
// without loading the fixture. test/support/loop-fixture.js re-exports these for the tests.
import { availableParallelism, loadavg } from "node:os";

// slack(): this machine's CPU share, the 1-minute load per core, at least 1. A latency contract (the Tern block's
// 5 s update bound) stretches by it alone: no process keeps a wall-clock bound on 1/k of a core.
// ponytail: load average lags a sudden burst by up to a minute, and misses contention it doesn't count.
export const slack = () => Math.max(1, loadavg()[0] / availableParallelism());
// Harness deadlines (how long a test waits before calling something broken) aren't contracts: other sessions'
// agents, builds and Terns share the machine and slowed waits that take 2-3 s quiet past 20 s at a load
// average of 15 on 18 cores (roundhouse#v4da), which slack() can't see. Each gets 3x what it names, times
// slack() when it starts.
export const patient = (ms) => ms * 3 * slack();
// A test's own timeout only catches a hang, after its patient waits: 4x what it names, times slack() as the file
// loads, so a concurrent test gets 2 min by default on an idle machine. Unscaled, a loaded machine's patient waits
// outlast it: a test still making progress hit the backstop before any wait could fail (roundhouse#0gtr).
// Tests naming none get the check's --timeout (60 s), not bun's 5 s.
export const backstop = (ms) => ms * 4 * slack();
