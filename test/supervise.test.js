// roundhouse supervise (src/supervise.js) in-process on test/repo-world.js: a loop that keeps exiting within seconds with
// no output is restarted four times on the doubling delay, then answered `failed` with the text status --json shows.
import { expect } from "bun:test";
import { join } from "node:path";
import { main } from "../src/supervise.js";
import { repoWorld } from "./repo-world.js";
import { concurrent as test } from "./loop-fixture.js";

test("the fifth fast silent exit in a row is failed and saved as the start error; a Start or a 60 s run begins the count again", async () => {
	const w = repoWorld({ prefix: "roundhouse-supervise-" });
	const dir = w.repo(join(w.base, "alpha")).dir;
	const NOW = 1_800_000_000_000;
	const ask = async (p) => {
		const r = await w.main(main, ["supervise", "--projects", JSON.stringify([{ dir, slots: 2, own: false, since: NOW - 5_000, ...p }])], { now: () => NOW });
		expect(r.code).toBe(0);
		return JSON.parse(r.out).projects[0];
	};
	const exit = (ms, more = {}) => ({ status: 1, ms, stderr: "", timedOut: false, ...more });

	// what the plugin does between rounds: the answer's quick and delay are what its next launch keeps
	let quick = 0, backoff = 0;
	const delays = [];
	for (let i = 0; i < 4; i++) {
		const a = await ask({ exit: exit(200), backoff, quick });
		expect(a).toMatchObject({ act: "start", quick: i + 1, args: expect.any(Array) });
		({ quick } = a);
		backoff = a.delay;
		delays.push(a.delay);
	}
	expect(delays).toEqual([1_000, 2_000, 4_000, 8_000]);
	const failed = await ask({ exit: exit(200, { status: 137 }), backoff, quick });
	expect(failed).toEqual({ dir, act: "failed", error: "exited 137 after 0.2 s with no output, 5 times in a row" });
	expect(JSON.parse(await Bun.file(join(dir, ".git/roundhouse/start-error.json")).text())).toEqual({ at: NOW, error: failed.error });

	// a healthy run between them (or the Start that clears the plugin's count) starts it again, from a launch after the saved error
	const later = { since: NOW + 1_000 };
	expect(await ask({ ...later, exit: exit(60_000), backoff, quick })).toMatchObject({ act: "start", delay: 1_000 });
	expect((await ask({ ...later, exit: exit(60_000), backoff, quick })).quick).toBeUndefined();
	expect(await ask({ ...later, exit: exit(200), backoff: 0, quick: 0 })).toMatchObject({ act: "start", delay: 1_000, quick: 1 });
});
