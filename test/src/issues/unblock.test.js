// roundhouse unblock (src/issues/unblock.ts) in-process on test/support/repo-world.js: the exit codes (0 a tab opened, 1 a failure or an
// issue that isn't waiting, 2 a bad invocation), the tab's command line and each refusal's message. `tern new tab` is the
// world's override, answering a block id; the issues are the world's fake kata (fake-kata.json in the repo). What the tab's
// agent does and that the loop is left alone are test/src/loop/loop-*.test.js's.
import { expect } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { main } from "../../../src/issues/unblock.ts";
import { concurrent as test } from "../../support/loop-fixture.js";
import { answer, repoWorld, TOOL_DIR } from "../../support/repo-world.js";

const asked = (id, body, at) => ({ short_id: id, title: `Issue ${id}`, status: "open", labels: [], owner: null, priority: 1, created_at: `2026-01-0${at}T00:00:00Z`, metadata: { "work.attention": "needs-human" }, comments: [{ author: "generator", body, created_at: `2026-01-0${at}T00:00:00Z` }] });
const fine = (id, at) => ({ ...asked(id, "", at), metadata: { "work.attention": "ok" } }); // not waiting on anyone
const USAGE = "usage: roundhouse unblock <id>… | --all";

function fixture(...issues) {
	const w = repoWorld({ prefix: "unblock-" });
	const r = w.repo(join(w.base, "repo"));
	writeFileSync(join(r.dir, "fake-kata.json"), JSON.stringify({ issues: Object.fromEntries(issues.map((i) => [i.short_id, i])) }));
	const f = {
		w, r, tern: () => answer(0, JSON.stringify({ block: 42 })), // what `tern new tab` answers
		cli: (...args) => w.main(main, ["unblock", ...args], { cwd: r.dir }),
		tabs: () => w.calls.filter((x) => x.cmd.slice(0, 3).join(" ") === "tern new tab").map((x) => x.cmd),
		writes: () => w.calls.filter((x) => x.cmd[0] === "kata" && /^(comment|label|claim)/.test(x.cmd[1])),
	};
	w.override((cmd) => (cmd.slice(0, 3).join(" ") === "tern new tab" ? f.tern() : undefined));
	return f;
}

test("a bad invocation exits 2 with the usage and opens nothing", async () => {
	const f = fixture(asked("h1", "which one?", 2));
	for (const args of [[], ["-x"], ["h1", "-x"], ["--all", "h1"], ["--all", "--all"], ["--help"]]) {
		const r = await f.cli(...args);
		expect([args, r.code, r.err.trim(), r.out]).toEqual([args, 2, USAGE, ""]);
	}
	expect(f.tabs()).toEqual([]);
	expect(f.w.calls).toEqual([]); // not even git or kata was asked
});

test("a named issue opens one omp tab in the checkout, read-only, on /roundhouse-unblock, and prints the block and the issue", async () => {
	const f = fixture(asked("h1", "which one?", 2));
	const r = await f.cli("h1");
	expect([r.code, r.err]).toEqual([0, ""]);
	expect(JSON.parse(r.out)).toEqual({ block: 42, issues: ["h1"] });
	const [tab] = f.tabs();
	expect(f.tabs()).toHaveLength(1);
	expect(tab.slice(0, 8)).toEqual(["tern", "new", "tab", "--cwd", f.r.dir, "--json", "--", "env"]);
	expect(tab[8]).toBe(`PATH=${join(TOOL_DIR, "bin")}:${f.w.env.PATH}`); // the tab's `roundhouse reply` is this tool's own
	expect(tab.slice(9)).toEqual(["omp", "--tools", "read,bash,glob,grep,find", "/roundhouse-unblock h1"]);
	expect(tab.some((a) => a.startsWith("ROUNDHOUSE_") || a.startsWith("KATA_"))).toBe(false); // not a loop session
	expect(f.writes()).toEqual([]);
});

test("the tab is opened in the repository's top folder even from a folder inside it", async () => {
	const f = fixture(asked("h1", "which one?", 2));
	const sub = join(f.r.dir, "src");
	mkdirSync(sub);
	const r = await f.w.main(main, ["unblock", "h1"], { cwd: sub });
	expect(r.code).toBe(0);
	expect(f.tabs()[0][4]).toBe(f.r.dir);
});

test("--all takes every issue waiting on your reply, oldest first, in one tab; one waiting only on its proposal and a tracker ticket's mirror are left out", async () => {
	const mirror = { ...asked("m1", "PROJ-1 was assigned to you: plan it.", 1), labels: ["source"], metadata: { "work.attention": "needs-human", "source.key": "PROJ-1" } };
	const f = fixture(asked("h2", "red or blue?\nBlue costs a day.", 3), asked("h1", "which one?", 2), fine("g1", 4), mirror);
	// p1 waits only on its proposal to AGENTS.md: it is approved, not replied to
	const proposals = join(f.r.common, "roundhouse/proposals");
	mkdirSync(proposals, { recursive: true });
	writeFileSync(join(proposals, "p1.json"), JSON.stringify({ id: "p1", files: ["AGENTS.md"], patch: "diff\n", branch: "p1-work", by: "generator", at: "2026-01-05T00:00:00Z" }));
	const r = await f.cli("--all");
	expect([r.code, r.err]).toEqual([0, ""]);
	expect(JSON.parse(r.out)).toEqual({ block: 42, issues: ["h1", "h2"] });
	expect(f.tabs()).toHaveLength(1);
	expect(f.tabs()[0].at(-1)).toBe("/roundhouse-unblock h1 h2");

	// named, it isn't waiting either
	const one = await f.cli("p1");
	expect([one.code, one.err.trim()]).toEqual([1, "p1 isn't waiting on your reply: no tab opened."]);
	expect(f.tabs()).toHaveLength(1);
});

test("an issue that isn't waiting on your reply, or nothing waiting at all, exits 1 naming it and opens no tab", async () => {
	const f = fixture(asked("h1", "which one?", 2), fine("g1", 3));
	let r = await f.cli("g1");
	expect([r.code, r.err.trim()]).toEqual([1, "g1 isn't waiting on your reply: no tab opened."]);
	r = await f.cli("h1", "g1", "x9");
	expect([r.code, r.err.trim()]).toEqual([1, "g1, x9 aren't waiting on your reply: no tab opened."]);

	const none = fixture(fine("g1", 3));
	r = await none.cli("--all");
	expect([r.code, r.err.trim()]).toEqual([1, "Nothing is waiting on your reply: no tab opened."]);
	for (const x of [f, none]) {
		expect(x.tabs()).toEqual([]);
		expect(x.writes()).toEqual([]);
	}
});

test("outside a repository, a kata that can't answer, and a tern that can't open the tab each exit 1 with the cause", async () => {
	const f = fixture(asked("h1", "which one?", 2));
	f.w.override((cmd) => (cmd.join(" ") === "git rev-parse --show-toplevel" ? answer(128, "", "fatal: not a git repository") : undefined));
	let r = await f.cli("h1");
	expect(r.code).toBe(1);
	expect(r.err).toContain("fatal: not a git repository");
	expect(r.err).toContain("Run roundhouse unblock inside the project's repository.");
	expect(f.tabs()).toEqual([]);

	const down = fixture(asked("h1", "which one?", 2));
	writeFileSync(join(down.r.dir, "fail-kata"), "");
	r = await down.cli("h1");
	expect(r.code).toBe(1);
	expect(r.err).toContain("roundhouse waiting: ");
	expect(r.err).toContain("can't reach the kata daemon");
	expect(down.tabs()).toEqual([]);

	const noTern = fixture(asked("h1", "which one?", 2));
	noTern.tern = () => answer(1, "", "tern: no daemon answering");
	r = await noTern.cli("h1");
	expect(r.code).toBe(1);
	expect(r.err).toContain("tern: no daemon answering");
	expect(r.out).toBe("");
});
