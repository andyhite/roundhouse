// Helpers the loop's decision tests (test/src/loop/loop-*.test.js) share, on test/support/loop-harness.js and test/support/loop-fixture.js.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "bun:test";
import { resolveModels } from "../../src/config/models.ts";
import { cli, status } from "./loop-harness.js";
import { setKata, until as poll } from "./loop-fixture.js";

// The Tern block's toasts for this loop's repo: `roundhouse tower`'s notices, each of which tern/host/main.luau toasts once.
export const toasts = async (fx) => JSON.parse((await cli(fx, ["tower", "--project", fx.repo])).out).notices.map((n) => `${n.level} ${n.text}`);
// The startup probe ran each selector once and every one of `selectors` among them: a refused selector shows by being
// probed, not by the whole list's spelling. The judge's default selector is read from resolveModels, not spelled here.
export const JUDGE = resolveModels({}).judge;
export const probedOnce = (fx, selectors) => {
	const probed = fx.lines("probe.log");
	expect(probed).toEqual(expect.arrayContaining(selectors));
	expect(new Set(probed).size).toBe(probed.length);
};

// status --json polled until pred holds, the loop's clock moving between reads as a spawned loop's time would.
export const until = async (fx, what, pred) => {
	let s;
	await poll(what, async () => pred(s = await status(fx)), 20_000, { step: async () => { for (let i = 0; i < 20; i++) await fx.step(); }, why: () => `: ${JSON.stringify(s)}${fx.dump()}` });
	return s;
};
// feed.jsonl's entries: what a loop feeds the Tern block (and prints, for a headless loop, in place of stdout).
export const feed = (fx) => { const f = join(fx.repo, ".git/roundhouse/feed.jsonl"); return existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []; };
// An issue that comes to wait on you while the loop runs (change: a setKata edit), after the waiting check's first list,
// which only learns what already waits. Returns the rounds mark from just after it came.
export const arrives = async (fx, change) => { await fx.rounds("waiting", 1, 0); setKata(fx, change); return fx.mark(); };
