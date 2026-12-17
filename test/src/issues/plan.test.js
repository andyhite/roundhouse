// roundhouse plan (src/issues/plan.ts) in-process on test/support/repo-world.js: the exit codes (0 a tab opened, 1 a refusal or a failure,
// 2 a bad invocation), the tab's command line and each refusal's message. `tern new tab` is the world's override, answering
// a block id; the issues are the world's fake kata (fake-kata.json in the repo). What the tab's agent does is the prompt's.
import { expect } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { main } from "../../../src/issues/plan.ts";
import { concurrent as test } from "../../support/loop-fixture.js";
import { answer, repoWorld, TOOL_DIR } from "../../support/repo-world.js";

const issue = (id, labels, status = "open") => ({ short_id: id, title: `PROJ-1: Issue ${id}`, status, labels, owner: null, priority: null, created_at: "2026-01-02T00:00:00Z", metadata: {}, comments: [] });

function fixture(...issues) {
	const w = repoWorld({ prefix: "plan-" });
	const r = w.repo(join(w.base, "repo"));
	writeFileSync(join(r.dir, "fake-kata.json"), JSON.stringify({ issues: Object.fromEntries(issues.map((i) => [i.short_id, i])) }));
	const f = {
		w, r, tern: () => answer(0, JSON.stringify({ block: 42 })), // what `tern new tab` answers
		cli: (...args) => w.main(main, ["plan", ...args], { cwd: r.dir }),
		tabs: () => w.calls.filter((x) => x.cmd.slice(0, 3).join(" ") === "tern new tab").map((x) => x.cmd),
		writes: () => w.calls.filter((x) => x.cmd[0] === "kata" && /^(comment|label|claim|create|close|edit)/.test(x.cmd[1])),
	};
	w.override((cmd) => (cmd.slice(0, 3).join(" ") === "tern new tab" ? f.tern() : undefined));
	return f;
}

test("a mirror opens one omp tab in the checkout, with every tool, on /roundhouse-plan <id>, and prints the block and the issue", async () => {
	const f = fixture(issue("m1", ["source", "needs-human"]));
	const r = await f.cli("m1");
	expect([r.code, r.err]).toEqual([0, ""]);
	expect(JSON.parse(r.out)).toEqual({ block: 42, issue: "m1" });
	expect(f.tabs()).toHaveLength(1);
	const [tab] = f.tabs();
	expect(tab.slice(0, 8)).toEqual(["tern", "new", "tab", "--cwd", f.r.dir, "--json", "--", "env"]);
	expect(tab[8]).toBe(`PATH=${join(TOOL_DIR, "bin")}:${f.w.env.PATH}`); // the agent's `roundhouse reply` is this tool's own
	expect(tab.slice(9)).toEqual(["omp", "/roundhouse-plan m1"]); // no --tools: it files issues
	expect(tab.some((a) => a.startsWith("ROUNDHOUSE_") || a.startsWith("KATA_"))).toBe(false); // not a loop session
	expect(f.writes()).toEqual([]);
});

test("an unknown id, an issue without the source label and a closed mirror each exit 1 naming why, and open no tab", async () => {
	const f = fixture(issue("g1", ["needs-human"]), issue("m2", ["source"], "closed"));
	for (const [id, err] of [
		["x9", "kata doesn't know x9: no tab opened."],
		["g1", "g1 isn't a tracker ticket's mirror (no source label): no tab opened. Plan other work with /roundhouse-plan in omp."],
		["m2", "m2 is closed: no tab opened."],
	]) {
		const r = await f.cli(id);
		expect([id, r.code, r.err.trim(), r.out]).toEqual([id, 1, err, ""]);
	}
	expect(f.tabs()).toEqual([]);
	expect(f.writes()).toEqual([]);
});

test("no id, two ids or a flag exit 2 with the usage and run nothing", async () => {
	const f = fixture(issue("m1", ["source"]));
	for (const args of [[], ["m1", "m2"], ["--help"]]) {
		const r = await f.cli(...args);
		expect([args, r.code, r.err.trim(), r.out]).toEqual([args, 2, "usage: roundhouse plan <id>", ""]);
	}
	expect(f.w.calls).toEqual([]);
});

test("a kata that can't answer and a tern that can't open the tab each exit 1 with the cause", async () => {
	const down = fixture(issue("m1", ["source"]));
	writeFileSync(join(down.r.dir, "fail-kata"), "");
	let r = await down.cli("m1");
	expect(r.code).toBe(1);
	expect(r.err).toContain("can't reach the kata daemon");
	expect(down.tabs()).toEqual([]);

	const noTern = fixture(issue("m1", ["source"]));
	noTern.tern = () => answer(1, "", "tern: no daemon answering");
	r = await noTern.cli("m1");
	expect(r.code).toBe(1);
	expect(r.err).toContain("tern: no daemon answering");
	expect(r.out).toBe("");
});
