// apps/tui/settings.ts and the Settings page's keys in apps/tui/state.ts, on the model settingsView (src/config/settings.ts)
// makes of real reports: what each key drafts, writes (the argv its effect carries) and keeps when a write is refused,
// Back to the page it came from, and the restart note's Restart. The processes and the CLI round trip are in
// test/integration/tui-settings.test.js.
import { describe, expect, test } from "bun:test";
import { reportKeys, reportTasks } from "../../../src/config/config.ts";
import { mergeConfig } from "../../../src/config/load.ts";
import { settingsView } from "../../../src/config/settings.ts";
import { argvOf, modelOf, settingsOps } from "../../../apps/tui/settings.ts";
import { dashboard, draftKey, mayQuit, press, project, selected, settingsShown, settledSetting, start, top } from "../../../apps/tui/state.ts";

const DIR = "/work/app", ID = "11111111-1111-4111-8111-111111111111";
const files = { projectFile: "config.json", userFile: "user.json" };
// The model of DIR's page (or Global's) for these files, as `config view` builds it.
function model(projectConfig = { check: "true" }, user = {}, page = DIR) {
	const { config } = mergeConfig(projectConfig, user, files), userConfig = mergeConfig(null, user, files).config;
	const report = { scope: "project", ...files, running: false, keys: reportKeys(user, projectConfig, config, false), tasks: reportTasks(projectConfig, {}, config, null, 0) };
	const userReport = { scope: "user", userFile: files.userFile, projectFile: null, running: false, keys: reportKeys(user, null, userConfig, true) };
	return modelOf(JSON.parse(JSON.stringify(settingsView(userReport, [{ dir: DIR, name: "app", report }]))), page);
}
// ctx as the app builds it for the page on top: the regions' keys from what the page shows of m.
const ctx = (nav, m, extra = {}) => {
	const p = top(nav), s = p.kind === "settings" ? settingsShown(p, m) : null;
	return { width: "wide", keys: (r) => (r === "cats" ? s?.sections.map((x) => x.id) ?? [] : r === "rows" ? s?.rows.map((x) => x.id) ?? [] : r === "projects" ? ["a", "b", "c"] : r === "issues" ? ["i1", "i2"] : []),
		open: (_r, k) => ({ id: k, issue: null }), settings: m, ...(p.kind === "project" && { project: { issue: () => null } }), ...extra };
};
const keys = (nav, m, names, extra) => names.reduce((n, k) => press(n, typeof k === "string" ? (k.length === 1 ? { name: k, sequence: k } : { name: k }) : k, ctx(n, m, extra)).nav, nav);
const one = (nav, m, k, extra) => press(nav, typeof k === "string" ? (k.length === 1 ? { name: k, sequence: k } : { name: k }) : k, ctx(nav, m, extra));
// The project page's Settings, with cat and row selected and the rows focused.
const at = (m, cat, row, nav = start(project(ID))) => {
	const n = keys(nav, m, [","]);
	const p = top(n);
	return { ...n, pages: [...n.pages.slice(0, -1), { ...p, region: "rows", sel: { cats: { key: `${cat}@${DIR}`, at: 0 }, rows: { key: `${row}@${DIR}`, at: 0 } } }] };
};
const draft = (nav, row) => nav.drafts[draftKey(ID, `${row}@${DIR}`)]?.text;
const rev = (m, row, page = DIR) => m.sections.flatMap((s) => s.rows).find((r) => r.id === `${row}@${page}`).rev;

describe("the Settings page", () => {
	test("it opens from the Dashboard (Global) and from a Project (its own); Back returns to the exact page, focus and selection", () => {
		const m = model();
		let nav = keys(start(dashboard()), m, ["down", "down"]);
		nav = keys(nav, m, [","]);
		expect(top(nav)).toMatchObject({ kind: "settings", scope: "global" });
		nav = keys(nav, m, ["down", "tab", "escape"]);
		expect([nav.pages.length, top(nav).kind, selected(top(nav), "projects", ["a", "b", "c"])]).toEqual([1, "dashboard", 2]);

		nav = keys(start(project(ID)), m, ["down", "tab"]);
		const before = top(nav);
		nav = keys(nav, m, [",", "down", "down", "tab", "down"]);
		expect(top(nav)).toMatchObject({ kind: "settings", scope: ID, region: "rows" });
		nav = keys(nav, m, ["escape"]);
		expect(top(nav)).toEqual(before);
	});

	test("categories and a filter: the filter narrows both on a row's label or hint, Esc clears it before Back", () => {
		const m = model();
		let nav = keys(start(project(ID)), m, [","]);
		expect(settingsShown(top(nav), m).sections.map((s) => s.title)).toContain("Budget and limits");
		nav = keys(nav, m, ["/", ..."rounds"]);
		const shown = settingsShown(top(nav), m);
		expect(shown.sections.map((s) => s.title)).toEqual(["Budget and limits"]);
		expect(shown.rows.map((r) => r.id)).toEqual([`limits.rounds@${DIR}`]);
		nav = keys(nav, m, ["return", "escape"]);
		expect([top(nav).kind, top(nav).filter]).toEqual(["settings", ""]);
		nav = keys(nav, m, ["escape"]);
		expect(top(nav).kind).toBe("project");
	});

	test("a stepper's change is a draft until saved; a refusal stays under the row with the draft kept; Revert drops it", () => {
		const m = model();
		let nav = at(m, "budget", "limits.rounds");
		const was = m.sections.flatMap((s) => s.rows).find((r) => r.id === `limits.rounds@${DIR}`).control.value;
		nav = keys(nav, m, ["right", "right"]);
		expect(draft(nav, "limits.rounds")).toBe(String(was + 2));
		const out = one(nav, m, "return");
		expect(out.effect).toMatchObject({ kind: "setting", project: ID, row: `limits.rounds@${DIR}`, argv: ["config", "set", "--rev", rev(m, "limits.rounds"), "--project", "--text", "limits.rounds", String(was + 2)] });
		expect(top(out.nav).busy).toEqual({ row: `limits.rounds@${DIR}`, sent: out.effect.sent });
		expect(one(out.nav, m, "s").notice).toBeUndefined(); // a second write waits on the first
		expect(top(one(out.nav, m, "s").nav).notice).toContain("still being written");
		nav = settledSetting(out.nav, out.effect, { ok: false, error: "limits.rounds must be at most 20. Nothing changed." });
		expect([top(nav).busy, top(nav).errors[`limits.rounds@${DIR}`], draft(nav, "limits.rounds")]).toEqual([null, "limits.rounds must be at most 20. Nothing changed.", String(was + 2)]);
		nav = keys(nav, m, ["r"]);
		expect([draft(nav, "limits.rounds"), top(nav).errors]).toEqual([undefined, {}]);
		expect(top(keys(nav, m, ["s"])).notice).toContain("Nothing to save");
	});

	test("a text row: Enter types into it (a pasted line break is a space), Enter saves with --text, Esc leaves it with the draft kept; a success clears it", () => {
		const m = model();
		let nav = at(m, "checks", "precheck");
		nav = keys(nav, m, ["return", ..."bun t", { name: "paste", sequence: "est\nx" }, "backspace", "backspace"]);
		expect([top(nav).editing, draft(nav, "precheck")]).toEqual([`precheck@${DIR}`, "bun test"]);
		nav = keys(nav, m, ["escape"]);
		expect([top(nav).editing, draft(nav, "precheck"), top(nav).kind]).toEqual([null, "bun test", "settings"]);
		const out = one(keys(nav, m, ["return"]), m, "return");
		expect(out.effect.argv).toEqual(["config", "set", "--rev", rev(m, "precheck"), "--project", "--text", "precheck", "bun test"]);
		nav = settledSetting(out.nav, out.effect, { ok: true, message: ".roundhouse/config.json: set precheck to \"bun test\", committed to main as abc. It applies at the next loop start." });
		expect([draft(nav, "precheck"), top(nav).notice]).toEqual([undefined, ".roundhouse/config.json: set precheck to \"bun test\", committed to main as abc. It applies at the next loop start."]);
	});

	test("below the floor q never quits from under a setting being typed or the filter; Ctrl+C always does", () => {
		const m = model(), q = { name: "q", sequence: "q" }, ctrlC = { name: "c", ctrl: true };
		const typing = keys(at(m, "checks", "precheck"), m, ["return", ..."bun"]);
		const filtering = keys(start(project(ID)), m, [",", "/", ..."ro"]);
		expect([typing, filtering].map((n) => [mayQuit(n, q), mayQuit(n, ctrlC)])).toEqual([[false, true], [false, true]]);
		expect(draft(typing, "precheck")).toBe("bun");
		expect(mayQuit(keys(typing, m, ["escape"]), q)).toBe(true); // left the field: nothing typed would be lost
	});

	test("Reset unsets what this page's file sets, and says so when it sets nothing; a choice's Not set is its unset", () => {
		const m = model({ check: "true", limits: { rounds: 3 } });
		const nav = at(m, "budget", "limits.rounds");
		expect(one(nav, m, "x").effect.argv).toEqual(["config", "unset", "--rev", rev(m, "limits.rounds"), "--project", "limits.rounds"]);
		expect(top(one(at(m, "budget", "limits.infra"), m, "x").nav).notice).toContain("Nothing to reset");
	});

	test("routing: Turn on routing needs all three tiers and writes them as one route; a routed page's Turn off routing removes it", () => {
		let m = model();
		let nav = at(m, "routing", "route-on");
		let out = one(nav, m, "return");
		expect(top(out.nav).errors[`route-on@${DIR}`]).toBe("Fill in Light tier model, Standard tier model, Heavy tier model first.");
		for (const [tier, sel] of [["light", "a/l"], ["standard", "a/s"], ["heavy", "a/h"]]) {
			nav = { ...nav, pages: [...nav.pages.slice(0, -1), { ...top(nav), sel: { ...top(nav).sel, rows: { key: `route.tiers.${tier}@${DIR}`, at: 0 } } }] };
			nav = keys(nav, m, ["return", ...sel, "return"]);
		}
		nav = { ...nav, pages: [...nav.pages.slice(0, -1), { ...top(nav), sel: { ...top(nav).sel, rows: { key: `route-on@${DIR}`, at: 0 } } }] };
		out = one(nav, m, "return");
		expect(out.effect.argv).toEqual(["config", "set", "--rev", rev(m, "route-on"), "--project", "route", '{"tiers":{"light":"a/l","standard":"a/s","heavy":"a/h"}}']);
		nav = settledSetting(out.nav, out.effect, { ok: true, message: "set route" });
		expect(["light", "standard", "heavy"].map((t) => draft(nav, `route.tiers.${t}`))).toEqual([undefined, undefined, undefined]);

		m = model({ check: "true", route: { tiers: { light: "a/l", standard: "a/s", heavy: "a/h" }, roles: "standard" } });
		expect(one(at(m, "routing", "route-off"), m, "return").effect.argv).toEqual(["config", "unset", "--rev", rev(m, "route-off"), "--project", "route"]);
	});

	test("Tasks: Add task writes the named task and then edits its command; Run now runs it bound by name; Remove asks for a second press", () => {
		let m = model();
		let nav = at(m, "tasks", "task-name");
		nav = keys(nav, m, ["return", ..."nightly", "return"]);
		nav = { ...nav, pages: [...nav.pages.slice(0, -1), { ...top(nav), sel: { ...top(nav).sel, rows: { key: `task-add@${DIR}`, at: 0 } } }] };
		const out = one(nav, m, "return");
		expect(out.effect).toMatchObject({ argv: ["config", "set", "--project", "--new", "tasks.nightly", '{"at":"09:00"}'], then: `tasks.nightly.command@${DIR}` });
		nav = settledSetting(out.nav, out.effect, { ok: true, message: "kept as a draft" });
		expect(top(nav)).toMatchObject({ editing: `tasks.nightly.command@${DIR}`, region: "rows", sel: { cats: { key: `task.nightly@${DIR}` }, rows: { key: `tasks.nightly.command@${DIR}` } } });
		expect(draft(nav, "task-name")).toBeUndefined();

		m = model({ check: "true", tasks: { nightly: { at: "09:00", command: "make", timeout: 120 } } });
		const run = one(at(m, "task.nightly", "task-run.nightly"), m, "return").effect;
		expect([run.argv, run.timeout]).toEqual([["task", "run", "nightly"], (120 + 60) * 1000]);
		nav = at(m, "task.nightly", "task-remove.nightly");
		const first = one(nav, m, "return");
		expect([first.effect, top(first.nav).confirm]).toEqual([undefined, `task-remove.nightly@${DIR}`]);
		expect(top(keys(first.nav, m, ["escape"])).confirm).toBeNull(); // Esc keeps it
		expect(one(first.nav, m, "return").effect.argv).toEqual(["config", "unset", "--rev", rev(m, "task-remove.nightly"), "--project", "tasks.nightly"]);
	});

	test("X opens the Restart confirmation the scope offers (Dashboard's own), or says why there is none", () => {
		const m = model(), dialog = { kind: "choices", title: "Restart app's loop?", lines: [], choices: [], at: 0 };
		const nav = at(m, "budget", "limits.rounds");
		expect(one(nav, m, "X", { restart: (scope) => (scope === ID ? dialog : "no") }).nav.dialog).toBe(dialog);
		expect(top(one(nav, m, "X", { restart: () => "No running loop started with other settings" }).nav).notice).toBe("No running loop started with other settings");
		expect(one(start(project(ID)), m, "X", { restart: () => dialog }).nav.dialog).toBe(dialog); // from the Project's header note too
	});

	test("a write is bound to what was reviewed: the rev a draft or Remove's first press saw goes with it (the CLI refuses a change made before the next read); a change read since is refused here, the draft kept, and the next save writes", () => {
		const tasks = { nightly: { at: "09:00", command: "make" } };
		const m0 = model({ check: "true", tasks });
		// before the next read: the write carries the rev the draft was made on
		let nav = keys(at(m0, "budget", "limits.rounds"), m0, ["right"]);
		const b = model({ check: "true", tasks, limits: { rounds: 5 } }); // another client's write, read since
		expect(one(nav, m0, "return").effect.argv.slice(0, 4)).toEqual(["config", "set", "--rev", rev(m0, "limits.rounds")]);
		// an unrelated setting changed since: no conflict, still bound to the reviewed value
		const other = model({ check: "true", tasks, budget: { issue: 9 } });
		expect(rev(other, "limits.rounds")).toBe(rev(m0, "limits.rounds"));
		expect(one(nav, other, "return").effect.argv.slice(2, 4)).toEqual(["--rev", rev(m0, "limits.rounds")]);
		// after the read: refused here, the draft kept, then saved again on what was reported
		let out = one(nav, b, "return");
		expect([out.effect, top(out.nav).errors[`limits.rounds@${DIR}`], draft(out.nav, "limits.rounds")])
			.toEqual([undefined, "Review rounds changed since you started here: it is 5 now. Your draft is kept: save again to write it over that.", draft(nav, "limits.rounds")]);
		out = one(out.nav, b, "return");
		expect(out.effect.argv.slice(2, 4)).toEqual(["--rev", rev(b, "limits.rounds")]);
		// a refusal from the CLI (changed before the read) keeps the draft and its error
		nav = settledSetting(out.nav, out.effect, { ok: false, error: "limits.rounds changed since it was shown: it is 7 now. Nothing changed: look at it again, then write once more." });
		expect([draft(nav, "limits.rounds"), top(nav).errors[`limits.rounds@${DIR}`]]).toEqual([draft(out.nav, "limits.rounds"), expect.stringContaining("it is 7 now")]);

		// a task's field is bound to the task: another leaf changed is a change to it
		nav = keys(at(m0, "task.nightly", "tasks.nightly.command"), m0, ["return", ..." all", "escape"]);
		const moved = model({ check: "true", tasks: { nightly: { at: "10:00", command: "make" } } });
		out = one(nav, moved, "s");
		expect([out.effect, top(out.nav).errors[`tasks.nightly.command@${DIR}`]]).toEqual([undefined, "Task nightly changed since you started here. Your draft is kept: save again to write it over that."]);
		expect(one(out.nav, moved, "s").effect.argv.slice(2, 4)).toEqual(["--rev", rev(moved, "tasks.nightly.command")]);

		// Remove: the second press removes only the task the first press saw
		nav = at(m0, "task.nightly", "task-remove.nightly");
		const armed = one(nav, m0, "return").nav;
		expect(one(armed, m0, "return").effect.argv.slice(2, 4)).toEqual(["--rev", rev(m0, "task-remove.nightly")]); // before the read
		const replaced = model({ check: "true", tasks: { nightly: { every: 3600, command: "other" } } });
		out = one(armed, replaced, "return");
		expect([out.effect, top(out.nav).confirm, top(out.nav).errors[`task-remove.nightly@${DIR}`]])
			.toEqual([undefined, null, "Task nightly changed since you started here. Press Remove task again to apply it to what is there now."]);
		out = one(one(out.nav, replaced, "return").nav, replaced, "return"); // asked again, then removed
		expect(out.effect.argv).toEqual(["config", "unset", "--rev", rev(replaced, "task-remove.nightly"), "--project", "tasks.nightly"]);

		// Global: the user config's rows are bound the same way
		const g0 = model(undefined, {}, "global"), g1 = model(undefined, { limits: { rounds: 7 } }, "global");
		const gl = (n) => ({ ...n, pages: [...n.pages.slice(0, -1), { ...top(n), region: "rows", sel: { cats: { key: "budget@global", at: 0 }, rows: { key: "limits.rounds@global", at: 0 } } }] });
		nav = keys(gl(keys(start(dashboard()), g0, [","])), g0, ["right"]);
		expect(one(nav, g0, "return").effect.argv).toEqual(["config", "set", "--rev", rev(g0, "limits.rounds", "global"), "--user", "--text", "limits.rounds", expect.any(String)]);
		expect(top(one(nav, g1, "return").nav).errors["limits.rounds@global"]).toContain("Review rounds changed since you started here: it is 7 now.");
	});

	test("a row's argv fills its parts; settingsOps binds a project's writes and reads to its id and reads Global in HOME", async () => {
		expect(argvOf(["config", ["tasks.", { draft: "n" }, ".x"], { value: true }, { draft: "j", json: true }], (id) => (id === "n" ? " a " : "x\"y"), "v")).toEqual(["config", "tasks.a.x", "v", '"x\\"y"']);
		const ran = [];
		const run = async (cmd, o) => { ran.push([cmd.slice(1), o.cwd]); return { code: 0, out: JSON.stringify({ pages: [{ id: DIR }], leads: {}, sections: [] }), err: "" }; };
		const ops = settingsOps({ run, cwd: DIR, env: {}, roundhouse: ["rh"], page: DIR, checkout: ID });
		expect(await ops.read()).toEqual({ ok: true, model: { sections: [], disabled: null } });
		await ops.write(["config", "set", "--project", "--text", "k", "v"], 1000);
		await ops.write(["task", "run", "t"], 1000);
		await settingsOps({ run, cwd: "/home", env: {}, roundhouse: ["rh"], page: "global", checkout: null }).read();
		expect(ran).toEqual([
			[["config", "view", "--checkout", ID, "--json", DIR], DIR],
			[["config", "set", "--checkout", ID, "--project", "--text", "k", "v"], DIR],
			[["task", "run", "t", "--checkout", ID], DIR],
			[["config", "view", "--json"], "/home"],
		]);
	});
});
