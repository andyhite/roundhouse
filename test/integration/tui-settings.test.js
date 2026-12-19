// The Settings page as a person uses it: bin/roundhouse in a real PTY (test/support/pty.js) against a daemon in this
// process serving one project (test/support/graph-fixture.js's ballast) whose checkout is a temp git repo with an identity,
// so every read and write is the real `roundhouse config` and `task run` the page runs, bound to the project's id. The
// views' read says the loop runs, and that it started with other settings while main's config differs from the one it
// last (re)started with: a Restart through the daemon starts it with what main has now. What the keys decide is in
// test/apps/tui/settings.test.js. TUI_SHOTS=<dir> keeps a text capture of each state named below.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startDaemon } from "../../src/daemon/server.ts";
import { runCommand } from "../../src/runtime/command.ts";
import { issueTree } from "../../src/tower/issues.ts";
import { makeViews } from "../../src/views/service.ts";
import { ballastIssues, ballastRepo } from "../support/graph-fixture.js";
import { fakeKataIssues } from "../support/fake-kata-issues.js";
import { identify } from "../support/identity.js";
import { TOOL, toolVersion } from "../../src/runtime/tool-root.ts";
import { KEY, pty } from "../support/pty.js";

const CHECKOUT = join(import.meta.dir, "../.."), BIN = join(CHECKOUT, "bin/roundhouse");
const ID = "22222222-2222-4222-8222-222222222222";
const RIGHT = "\x1b[C", HOME_KEY = "\x1b[H";

let cleanup = [];
afterEach(async () => { for (const f of cleanup.reverse()) await f(); cleanup = []; });

async function world() {
	const home = mkdtempSync("/tmp/rh-tuis-"), repo = join(home, "ballast"), bin = join(home, "bin");
	cleanup.push(() => rmSync(home, { recursive: true, force: true }));
	mkdirSync(join(repo, ".roundhouse"), { recursive: true });
	mkdirSync(bin);
	// a SystemOne judge, so a route may leave its roles on auto (Turn on routing writes the tiers alone)
	writeFileSync(join(repo, ".roundhouse/config.json"), `${JSON.stringify({ check: "true", model: { judgeType: "systemone", judge: "typesafe/jev-1.14.0" } }, null, 2)}\n`);
	const kata = fakeKataIssues(bin, ballastIssues());
	const env = { HOME: home, XDG_STATE_HOME: home, XDG_CONFIG_HOME: join(home, ".config"), PATH: `${bin}:${process.env.PATH}`, ...kata.env };
	identify(repo, env, ID);
	const git = async (...a) => (await runCommand(["git", ...a], { cwd: repo, env })).out.trim();
	await git("init", "-q", "-b", "main");
	await git("add", ".");
	await git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init");
	const mainConfig = () => git("show", "main:.roundhouse/config.json");
	let started = await mainConfig(); // what the running loop read when it (re)started
	const acts = [];
	const projects = [{ id: ID, name: "ballast", slots: 2, host: "headless", added: "x", shown: "ballast", path: repo, status: "ok", why: null, intent: null }];
	const views = makeViews({
		instance: "aaaaaaaa-0000-4000-8000-000000000001", env, poll: 400,
		list: async () => ({ revision: 1, projects }),
		loops: async () => ({ loops: [{ id: ID, desired: { revision: 1, run: true, mode: "continuous", paused: false }, observed: { stale: false, act: "running", alive: true } }] }),
		read: async () => { const r = ballastRepo(issueTree); return { ...r, status: { ...r.status, settingsChanged: (await mainConfig()) !== started } }; },
		act: async (kind) => { acts.push(kind); if (kind === "restart") started = await mainConfig(); return {}; },
	});
	// this release, so the Restart's writer connection is taken
	const d = await startDaemon({ env, release: toolVersion(TOOL), instance: "aaaaaaaa-0000-4000-8000-000000000001", methods: { ...views.methods, "projects.list": { access: "read", run: () => ({ revision: 1, projects }) } } });
	expect(d.code).toBe(0);
	await views.start();
	cleanup.push(async () => { views.close(); await d.stop(); });
	const open = async (cols, rows, cmd = ["project", "ballast"]) => {
		const t = await pty([process.execPath, BIN, ...cmd], { cols, rows, env });
		cleanup.push(() => t.close());
		return t;
	};
	const rh = (args) => runCommand([process.execPath, BIN, ...args], { cwd: repo, env });
	const config = async () => Object.fromEntries(JSON.parse((await rh(["config", "--json"])).out).keys.map((k) => [k.key, k]));
	const file = () => JSON.parse(readFileSync(join(repo, ".roundhouse/config.json"), "utf8"));
	return { home, repo, env, open, rh, git, config, file, acts };
}

const shot = (t, name) => { const dir = process.env.TUI_SHOTS; if (dir) { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, `${name}.txt`), `${t.screen()}\n`); } };
// What follows each focused mark ▌ on screen, up to the pane's border.
const marks = (t) => t.screen().split("\n").flatMap((l) => l.split("▌").slice(1).map((s) => s.split("│")[0] ?? ""));
const row = (t) => marks(t).find((s) => /^(• | {2})\S/.test(s)) ?? ""; // a focused settings row: its changed mark, then its label
const cat = (t) => marks(t).find((s) => /^\S/.test(s) && !s.startsWith("Categories")) ?? ""; // the focused category
// The Project's focused issue line (the list's region title aside).
const issue = (t) => marks(t).find((s) => !/^(Tree|List|Board|Graph|Inspector|Queue|Needs you)/.test(s)) ?? "";
// Home, then ↓ until what which() reads holds text.
async function to(t, which, text, max = 40) {
	await t.send(HOME_KEY, 20);
	for (let i = 0; i < max && !which(t).includes(text); i++) {
		const before = t.screen();
		await t.send(KEY.down, 20);
		await t.waitFor((s) => s !== before, 2_000).catch(() => {});
	}
	expect(which(t)).toContain(text);
}

describe("roundhouse project: the Settings page", () => {
	test("a shell's change shows live, the restart note and Restart, an edit as one commit on main, a refusal in place, Revert and Reset, routing on and off, a task added, run and removed, Back to the same issue", async () => {
		const w = await world(), t = await w.open(140, 42);
		await t.waitFor("Window restoration");
		await t.send(KEY.down);
		await t.waitFor(() => issue(t).includes("Restore windows after a crash"));
		const picked = issue(t);
		await t.send(",");
		await t.waitFor("Settings · ballast");
		await t.waitFor("Budget and limits");
		expect(t.screen()).not.toContain("Settings changed");
		await to(t, cat, "Budget and limits");
		await t.send(KEY.tab);
		await to(t, row, "Review rounds");
		expect(row(t)).toMatch(/^ {2}Review rounds/); // the project's file doesn't set it

		// a shell's config set shows in the open page, and the loop that started before it says so
		expect((await w.rh(["config", "set", "--project", "limits.rounds", "3"])).code).toBe(0);
		await t.waitFor(() => /^• Review rounds\s+‹ 3 ›/.test(row(t)), 10_000);
		await t.waitFor("Settings changed since its loop started: X restarts it to apply them.", 10_000);
		shot(t, "settings-restart-note");
		await t.send("X");
		await t.waitFor("Restart ballast's loop?");
		await t.waitFor("Its settings changed since it started: the restart applies them.");
		await t.send(KEY.enter);
		await t.waitFor("ballast: restarted.");
		expect(w.acts).toEqual(["restart"]);
		await t.waitFor((s) => !s.includes("Settings changed since"), 10_000);

		// a draft, saved: one commit on main that config --json reads
		const before = await w.git("rev-parse", "main");
		await t.send(RIGHT);
		await t.waitFor("‹ 4 › · edited: Enter saves, r reverts");
		await t.send(KEY.enter);
		await t.waitFor("set limits.rounds to 4, committed to main");
		expect((await w.config())["limits.rounds"]).toMatchObject({ value: 4, source: "project" });
		expect([await w.git("rev-parse", "main~1"), await w.git("log", "-1", "--format=%s", "main"), await w.git("diff", "--name-only", "main~1", "main")])
			.toEqual([before, "roundhouse config: set limits.rounds", ".roundhouse/config.json"]);
		await t.waitFor(() => /^• Review rounds\s+‹ 4 ›\s*$/.test(row(t)));

		// Reset unsets it: the default again, not set here
		await t.send("x");
		await t.waitFor("unset limits.rounds, committed to main");
		await t.waitFor(() => /^ {2}Review rounds/.test(row(t)));
		expect(w.file().limits).toBeUndefined();

		// a value the loop refuses: said under the row, the draft kept; Revert drops both
		await t.send("/");
		await t.send("shared");
		await t.send(KEY.enter);
		await t.waitFor(() => row(t).includes("Shared paths"));
		await t.send(KEY.enter);
		await t.send("../secret");
		await t.send(KEY.enter);
		await t.waitFor("Nothing changed.");
		expect(row(t)).toContain("../secret · edited");
		shot(t, "settings-refused");
		expect(w.file().shared).toBeUndefined();
		await t.send("r");
		await t.waitFor((s) => !s.includes("../secret") && !s.includes("Nothing changed."));

		// routing: the three tiers, then Turn on routing writes them as one route; Turn off routing removes it
		await t.send(KEY.esc); // clears the filter
		await t.send(KEY.tab);
		await to(t, cat, "Routing");
		await t.send(KEY.tab);
		for (const [label, sel] of [["Light", "a/light"], ["Standard", "a/standard"], ["Heavy", "a/heavy"]]) {
			await to(t, row, label);
			await t.send(KEY.enter);
			await t.send(sel);
			await t.send(KEY.enter);
			await t.waitFor(`${sel}`);
		}
		await to(t, row, "Turn on routing");
		await t.send(KEY.enter);
		await t.waitFor("set route to");
		expect(w.file().route).toEqual({ tiers: { light: "a/light", standard: "a/standard", heavy: "a/heavy" } });
		await t.waitFor("Turn off routing");
		await to(t, row, "Turn off routing");
		await t.send(KEY.enter);
		await t.waitFor("unset route, committed to main");
		expect((await w.config())["route.tiers.light"].value).toBeNull();
		await t.waitFor("Turn on routing");

		// a task: named, added, its command typed next and saved, run now, then removed
		await t.send(KEY.tab);
		await to(t, cat, "Tasks");
		await t.send(KEY.tab);
		await to(t, row, "New task");
		await t.send(KEY.enter);
		await t.send("nightly");
		await t.send(KEY.enter);
		await to(t, row, "Add task");
		await t.send(KEY.enter);
		await t.waitFor("kept as a draft");
		await t.waitFor(() => /^(• | {2})Command\s/.test(row(t)));
		await t.send("echo nightly-ran");
		await t.send(KEY.enter);
		await t.waitFor("set tasks.nightly.command to");
		expect(w.file().tasks).toEqual({ nightly: { at: "09:00", command: "echo nightly-ran" } });
		await t.waitFor("never run"); // read again: in main's file now, so it can run
		shot(t, "settings-task");
		await to(t, row, "never run");
		await t.send(KEY.enter);
		await t.waitFor("task nightly passed", 30_000);
		await to(t, row, "Remove task");
		await t.send(KEY.enter);
		await t.waitFor("Remove nightly? Enter removes · Esc keeps");
		await t.send(KEY.enter);
		await t.waitFor("unset tasks.nightly, committed to main");
		expect(w.file().tasks).toBeUndefined();
		await t.waitFor((s) => !/│[ ▏▌]nightly/.test(s)); // its category is gone

		// Back: the Project as it was left, the same issue selected
		await t.send(KEY.esc);
		await t.waitFor("Roundhouse · Project · ballast");
		await t.waitFor(() => issue(t) === picked);
		await t.send("q");
		expect(await t.exited).toBe(0);
	}, 120_000);

	test("Global from the Dashboard: a user setting saved to the user config, then Back to the Dashboard", async () => {
		const w = await world(), t = await w.open(120, 36, ["dashboard"]);
		await t.waitFor("ballast");
		await t.send(",");
		await t.waitFor("Settings · Global");
		await t.send("/");
		await t.send("notification");
		await t.send(KEY.enter);
		await t.send(KEY.tab);
		await t.waitFor(() => row(t).includes("Notification command"));
		await t.send(KEY.enter);
		await t.send("echo hi");
		await t.send(KEY.enter);
		await t.waitFor("set notify to");
		expect(JSON.parse(readFileSync(join(w.env.XDG_CONFIG_HOME, "roundhouse/config.json"), "utf8"))).toEqual({ notify: "echo hi" });
		expect(w.file().notify).toBeUndefined();
		await t.waitFor(() => /^• Notification command\s+echo hi/.test(row(t)));
		shot(t, "settings-global");
		await t.send(KEY.esc); // the filter
		await t.send(KEY.esc); // Back
		await t.waitFor("Roundhouse · Dashboard");
		await t.send("q");
		expect(await t.exited).toBe(0);
	}, 60_000);

	test("a change made elsewhere under a draft or an armed Remove is refused in place, the draft kept, and written once reviewed", async () => {
		const w = await world();
		expect((await w.rh(["config", "set", "--project", "tasks.tidy", '{"every":3600,"command":"true"}'])).code).toBe(0);
		const mine = (await w.config())["limits.rounds"].value + 1;
		const t = await w.open(160, 42);
		await t.waitFor("Window restoration");
		await t.send(",");
		await t.waitFor("Settings · ballast");
		await to(t, cat, "Budget and limits");
		await t.send(KEY.tab);
		await to(t, row, "Review rounds");
		await t.send(RIGHT);
		await t.waitFor(`‹ ${mine} › · edited: Enter saves, r reverts`);

		// another client sets it; once the page has read it, Save is refused with the draft kept
		expect((await w.rh(["config", "set", "--project", "limits.rounds", "5"])).code).toBe(0);
		await t.waitFor(() => /^• Review rounds/.test(row(t)), 10_000);
		await t.send(KEY.enter);
		await t.waitFor("Review rounds changed since you started here: it is 5 now.");
		shot(t, "settings-stale-draft");
		expect(row(t)).toContain(`‹ ${mine} › · edited`);
		expect(w.file().limits).toEqual({ rounds: 5 });
		// reviewed: the next Save writes it
		await t.send(KEY.enter);
		await t.waitFor(`set limits.rounds to ${mine}, committed to main`);
		expect(w.file().limits).toEqual({ rounds: mine });

		// Remove armed, then the task replaced under its name: the second press removes nothing
		await t.send(KEY.tab);
		await to(t, cat, "tidy");
		await t.send(KEY.tab);
		await to(t, row, "Remove task");
		await t.send(KEY.enter);
		await t.waitFor("Remove tidy? Enter removes · Esc keeps");
		expect((await w.rh(["config", "unset", "--project", "tasks.tidy"])).code).toBe(0);
		expect((await w.rh(["config", "set", "--project", "tasks.tidy", '{"at":"10:00","command":"echo replaced"}'])).code).toBe(0);
		await t.waitFor("10:00", 10_000);
		await t.send(KEY.enter);
		await t.waitFor("Task tidy changed since you started here.");
		shot(t, "settings-stale-remove");
		expect(w.file().tasks).toEqual({ tidy: { at: "10:00", command: "echo replaced" } });
		// asked again on the task shown now, then removed
		await t.send(KEY.enter);
		await t.waitFor("Remove tidy? Enter removes · Esc keeps");
		await t.send(KEY.enter);
		await t.waitFor("unset tasks.tidy, committed to main");
		expect(w.file().tasks).toBeUndefined();
		await t.send("q");
		expect(await t.exited).toBe(0);
	}, 90_000);
});
