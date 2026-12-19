// roundhouse plan (src/issues/plan.ts) in-process on test/support/repo-world.js: the exit codes (0 omp ran or a tab opened, 1 a refusal
// or a failure, 2 a bad invocation or no terminal without --tern), omp's command line in this terminal and in a tab, and each
// refusal's message. The terminal is the fixture's (f.tty; f.ran: what ran there); `tern new tab` is the world's override,
// answering a block id; the issues are the world's fake kata (fake-kata.json in the repo). What the agent does is the prompt's.
import { expect } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { main } from "../../../src/issues/plan.ts";
import { concurrent as test } from "../../support/loop-fixture.js";
import { answer, repoWorld, TOOL_DIR } from "../../support/repo-world.js";

const issue = (id, labels, status = "open") => ({ short_id: id, title: `PROJ-1: Issue ${id}`, status, labels, owner: null, priority: null, created_at: "2026-01-02T00:00:00Z", metadata: {}, comments: [] });
const USAGE = "usage: roundhouse plan <id> [--tern] [--checkout <uuid>]";

function fixture(...issues) {
	const w = repoWorld({ prefix: "plan-" });
	const r = w.identified(join(w.base, "repo"));
	writeFileSync(join(r.dir, "fake-kata.json"), JSON.stringify({ issues: Object.fromEntries(issues.map((i) => [i.short_id, i])) }));
	const f = {
		w, r, tern: () => answer(0, JSON.stringify({ block: 42 })), // what `tern new tab` answers
		tty: true, ran: [],
		cli: (...args) => w.main(main, ["plan", ...args], { cwd: r.dir, tty: f.tty, foreground: async (cmd, opts) => { f.ran.push({ cmd, ...opts }); return 0; } }),
		tabs: () => w.calls.filter((x) => x.cmd.slice(0, 3).join(" ") === "tern new tab").map((x) => x.cmd),
		writes: () => w.calls.filter((x) => x.cmd[0] === "kata" && /^(comment|label|claim|create|close|edit)/.test(x.cmd[1])),
	};
	w.override((cmd) => (cmd.slice(0, 3).join(" ") === "tern new tab" ? f.tern() : undefined));
	return f;
}

test("a mirror runs omp in this terminal, in the checkout, with every tool, on /roundhouse-plan <id>; no tern is asked", async () => {
	const f = fixture(issue("m1", ["source", "needs-human"]));
	const r = await f.cli("m1");
	expect([r.code, r.err, r.out]).toEqual([0, "", ""]);
	expect(f.ran.map(({ cmd, cwd }) => [cmd, cwd])).toEqual([[[join(f.w.bin, "omp"), "/roundhouse-plan m1"], f.r.dir]]); // no --tools: it files issues
	expect(f.ran[0].env.PATH).toBe(`${join(TOOL_DIR, "bin")}:${dirname(process.execPath)}:${f.w.env.PATH}`);
	expect(f.w.calls.some(({ cmd }) => cmd[0] === "tern")).toBe(false);
	expect(f.writes()).toEqual([]);
});

test("with --tern a mirror opens one omp tab in the checkout on /roundhouse-plan <id> and prints the block and the issue; with no terminal and no --tern it exits 2", async () => {
	const f = fixture(issue("m1", ["source", "needs-human"]));
	f.tty = false;
	const no = await f.cli("m1");
	expect([no.code, no.err.trim()]).toEqual([2, "roundhouse plan runs omp in this terminal, and there is none (stdin and stdout must be a terminal): run it in one, or pass --tern to open it in a Tern tab. Nothing was opened."]);
	expect(f.w.calls).toEqual([]);
	const r = await f.cli("--tern", "m1");
	expect([r.code, r.err]).toEqual([0, ""]);
	expect(JSON.parse(r.out)).toEqual({ block: 42, issue: "m1" });
	expect(f.tabs()).toHaveLength(1);
	const [tab] = f.tabs();
	expect(tab.slice(0, 8)).toEqual(["tern", "new", "tab", "--cwd", f.r.dir, "--json", "--", "env"]);
	expect(tab[8]).toBe(`PATH=${join(TOOL_DIR, "bin")}:${dirname(process.execPath)}:${f.w.env.PATH}`); // the agent's `roundhouse reply` is this tool's own
	expect(tab.slice(9)).toEqual(["omp", "/roundhouse-plan m1"]);
	expect(tab.some((a) => a.startsWith("ROUNDHOUSE_") || a.startsWith("KATA_"))).toBe(false); // not a loop session
	expect([f.ran, f.writes()]).toEqual([[], []]);
});

test("an unknown id, an issue without the source label and a closed mirror each exit 1 naming why, and open nothing", async () => {
	const f = fixture(issue("g1", ["needs-human"]), issue("m2", ["source"], "closed"));
	for (const [id, err] of [
		["x9", "kata doesn't know x9: nothing was opened."],
		["g1", "g1 isn't a tracker ticket's mirror (no source label): nothing was opened. Plan other work with /roundhouse-plan in omp."],
		["m2", "m2 is closed: nothing was opened."],
	]) {
		const r = await f.cli(id);
		expect([id, r.code, r.err.trim(), r.out]).toEqual([id, 1, err, ""]);
	}
	expect([f.tabs(), f.ran, f.writes()]).toEqual([[], [], []]);
});

test("no id, two ids or a flag exit 2 with the usage and run nothing", async () => {
	const f = fixture(issue("m1", ["source"]));
	for (const args of [[], ["m1", "m2"], ["--help"], ["--tern"], ["m1", "--checkout", "not-a-uuid"], ["m1", "--checkout"]]) {
		const r = await f.cli(...args);
		expect([args, r.code, r.err.trim(), r.out]).toEqual([args, 2, USAGE, ""]);
	}
	expect(f.w.calls).toEqual([]);
});

test("--checkout refuses a checkout that holds another project now, before kata is asked or omp opened; its own project's plan opens", async () => {
	const f = fixture(issue("m1", ["source"]));
	const own = JSON.parse(readFileSync(join(f.r.dir, ".roundhouse/state.json"), "utf8")).id, other = "33333333-3333-4333-8333-333333333333";
	const r = await f.cli("m1", "--checkout", other);
	expect([r.code, r.err.trim()]).toEqual([1, expect.stringMatching(new RegExp(` is project ${own} now, not ${other}: .* Nothing was opened\\.$`))]);
	expect([f.ran, f.tabs(), f.w.calls.some(({ cmd }) => cmd[0] === "kata")]).toEqual([[], [], false]);
	expect((await f.cli("--checkout", own, "m1")).code).toBe(0);
	expect(f.ran.map(({ cmd }) => cmd.at(-1))).toEqual(["/roundhouse-plan m1"]);
});

test("a kata that can't answer and a tern that can't open the tab each exit 1 with the cause", async () => {
	const down = fixture(issue("m1", ["source"]));
	writeFileSync(join(down.r.dir, "fail-kata"), "");
	let r = await down.cli("m1");
	expect(r.code).toBe(1);
	expect(r.err).toContain("can't reach the kata daemon");
	expect([down.tabs(), down.ran]).toEqual([[], []]);

	const noTern = fixture(issue("m1", ["source"]));
	noTern.tern = () => answer(1, "", "tern: no daemon answering");
	r = await noTern.cli("m1", "--tern");
	expect(r.code).toBe(1);
	expect(r.err).toContain("tern: no daemon answering");
	expect(r.out).toBe("");
});
