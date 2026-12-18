// src/tower/dojo.ts: which interactive agents a project's Dojo and Discuss may use, by real checkout, never a worker.
import { expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { aliasesOf } from "../../../src/tower/collect.ts";
import { dojoOf } from "../../../src/tower/dojo.ts";

const repo = (dir, extra = {}) => ({ dir, dirs: [dir], listed: true, ...extra });
const kite = repo("/r/kite", { dirs: ["/r/kite", "/private/r/kite", "/r/kite/.worktrees/k2"] });
const kite2 = repo("/r/kite-2");
const other = repo("/o/kite"); // the same folder name, another checkout
const none = new Set();

test("an agent belongs to the project whose checkout holds its folder, by path and any spelling of it, never by name; shown is its folder with ~ for home", () => {
	const view = dojoOf([kite, kite2, other], {
		1: { cwd: "/r/kite", managed: false },
		2: { cwd: "/private/r/kite/src", managed: false },
		3: { cwd: "/r/kite-2", managed: false },
		4: { cwd: "/o/kite/deep", managed: false },
		5: { cwd: "/elsewhere", managed: false },
	}, { 1: "idle", 2: "working", 3: "idle", 4: "waiting_input", 5: "idle" }, none, "/r");
	expect(view).toEqual({
		"/r/kite": [{ pane: 1, cwd: "/r/kite", shown: "~/kite", state: "idle" }, { pane: 2, cwd: "/private/r/kite/src", shown: "/private/r/kite/src", state: "working" }],
		"/r/kite-2": [{ pane: 3, cwd: "/r/kite-2", shown: "~/kite-2", state: "idle" }],
		"/o/kite": [{ pane: 4, cwd: "/o/kite/deep", shown: "/o/kite/deep", state: "waiting_input" }],
	});
});

test("a worker is never one: flagged managed, unknown, run by a loop session, in the worktrees folder, exited or stateless", () => {
	const view = dojoOf([kite], {
		1: { cwd: "/r/kite", managed: true },
		2: { cwd: "/r/kite" },
		3: { cwd: "/r/kite", managed: false },
		4: { cwd: "/r/kite/.worktrees/k2/src", managed: false },
		5: { cwd: "/r/kite", managed: false },
		6: { cwd: "/r/kite", managed: false },
		7: { cwd: "/r/kite", managed: false },
	}, { 1: "idle", 2: "idle", 3: "idle", 4: "idle", 5: "exited", 7: "idle" }, new Set(["3"]));
	expect(view).toEqual({ "/r/kite": [{ pane: 7, cwd: "/r/kite", shown: "/r/kite", state: "idle" }] });
});

test("the deepest checkout wins; one at the same depth in two listed projects is in both; an unlisted project gets none", () => {
	const inner = repo("/r/kite/vendor/lib");
	const fork = repo("/r/kite/.worktrees/k2", { worktrees: "/r/kite/.worktrees/k2/.wt" });
	const gone = repo("/r/gone", { listed: false });
	const view = dojoOf([kite, inner, fork, gone], {
		1: { cwd: "/r/kite/vendor/lib/x", managed: false },
		2: { cwd: "/r/kite/.worktrees/k2/src", managed: false },
		3: { cwd: "/r/gone", managed: false },
	}, { 1: "idle", 2: "idle", 3: "idle" }, none);
	// pane 2 is in kite's worktrees folder (a worker's place there) but the fork's own checkout
	expect(view).toEqual({ "/r/kite": [], "/r/kite/vendor/lib": [{ pane: 1, cwd: "/r/kite/vendor/lib/x", shown: "/r/kite/vendor/lib/x", state: "idle" }], "/r/kite/.worktrees/k2": [{ pane: 2, cwd: "/r/kite/.worktrees/k2/src", shown: "/r/kite/.worktrees/k2/src", state: "idle" }] });
});

test("no window input lists every listed project with none", () => {
	expect(dojoOf([kite, kite2], undefined, undefined, none)).toEqual({ "/r/kite": [], "/r/kite-2": [] });
});

test("an agent's verified spellings go with it; none, or a torn list, leaves only its cwd", () => {
	const view = dojoOf([kite], {
		1: { cwd: "/r/kite", managed: false, aliases: ["/private/r/kite"] },
		2: { cwd: "/r/kite/src", managed: false, aliases: [] },
		3: { cwd: "/r/kite/lib", managed: false, aliases: "/private/r/kite/lib" },
	}, { 1: "idle", 2: "idle", 3: "idle" }, none);
	expect(view["/r/kite"]).toEqual([
		{ pane: 1, cwd: "/r/kite", shown: "/r/kite", state: "idle", aliases: ["/private/r/kite"] },
		{ pane: 2, cwd: "/r/kite/src", shown: "/r/kite/src", state: "idle" },
		{ pane: 3, cwd: "/r/kite/lib", shown: "/r/kite/lib", state: "idle" },
	]);
});

test("aliasesOf: only spellings the filesystem resolves to the same folder; an unrelated /private/… or unknown path has none", () => {
	const d = mkdtempSync(join(tmpdir(), "rh-alias-"));
	try {
		const real = realpathSync(d);
		if (real.startsWith("/private/")) { // macOS: /var and /tmp are links into /private
			expect(aliasesOf(real.slice(8))).toEqual([real]);
			expect(aliasesOf(real)).toEqual([real.slice(8)]);
		} else expect(aliasesOf(real)).toEqual([]);
		expect(aliasesOf(`${d}/missing`)).toEqual([]);
		// a folder outside /var and /tmp: /private + it is no folder of it, never assumed to be
		expect(aliasesOf(process.cwd())).not.toContain(`/private${realpathSync(process.cwd())}`);
	} finally { rmSync(d, { recursive: true, force: true }); }
});
