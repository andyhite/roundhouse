// settingsView's rows against the config SCHEMA, both ways: what the schema says each key is (user or project only, its type)
// is what the page offers, with no counts to keep in step.
import { expect, test } from "bun:test";
import { reportKeys, SCHEMA } from "../../../src/config/config.ts";
import { settingsView } from "../../../src/config/settings.ts";

const ROUTE = { route: { tiers: { light: "a", standard: "b", heavy: "c" } } };
const config = (raw) => ({ ...raw, tasks: {}, checks: { timeout: 600 } });
const userReport = (raw = {}) => ({ keys: reportKeys(raw, null, config(raw), true) });
const projectReport = (raw = {}) => ({ running: false, keys: reportKeys({}, raw, config(raw), false), tasks: [] });
const view = (user, project) => settingsView(user, [{ dir: "/p/demo", name: "demo", report: project }]);
const rowsOf = (v, page) => new Map(v.sections.filter((s) => s.page === page).flatMap((s) => s.rows).map((r) => [r.id, r]));
const unrouted = view(userReport(), projectReport()), routed = view(userReport(ROUTE), projectReport(ROUTE)), requests = view(userReport(), projectReport({ publish: "merge-request" }));
const on = (key, page) => [unrouted, routed, requests].map((v) => rowsOf(v, page).get(`${key}@${page}`)).find(Boolean);

test("every user key has a global row, and no project-only key has one", () => {
	for (const k of SCHEMA) expect(Boolean(on(k.key, "global")), k.key).toBe(k.user);
	for (const key of ["check", "precheck", "shared", "lock", "publish", "autoMerge", "source.command", "source.every", "mcpServers"]) expect(on(key, "global"), key).toBeUndefined();
	for (const key of ["checks.concurrent", "checks.scope", "checks.timeout"]) expect(on(key, "global"), key).toBeDefined();
});

test("every key has a row on a project page, its control following the schema", () => {
	for (const k of SCHEMA) {
		const row = on(k.key, "/p/demo");
		expect(row, k.key).toBeDefined();
		if (row.draft) continue; // routing's tier drafts are text
		const c = row.control;
		if (k.type === "boolean") expect(c.k, k.key).toBe("switch");
		else if (k.type === "enum") {
			expect(c.k, k.key).toBe("choice");
			expect(c.options.map((o) => o.value).filter((v) => v !== ""), k.key).toEqual(k.enum);
			expect(c.options.some((o) => o.value === ""), k.key).toBe(k.default === null);
		} else if (k.type === "integer") expect(c, k.key).toMatchObject({ k: "number", min: k.min, max: k.max });
		else expect(c.k, k.key).toBe("text");
	}
});

test("an unrouted page takes the route as three drafts and Turn on routing; a routed page edits them and hides the role models", () => {
	for (const page of ["global", "/p/demo"]) {
		const off = rowsOf(unrouted, page), on_ = rowsOf(routed, page);
		for (const t of ["light", "standard", "heavy"]) expect(off.get(`route.tiers.${t}@${page}`).draft).toBe(true);
		expect(off.has(`route-on@${page}`)).toBe(true);
		for (const key of ["route.roles.generator", "route.roles.evaluator", "route.subagents"]) expect(off.has(`${key}@${page}`), key).toBe(false);
		for (const key of ["model.default", "model.generator", "model.evaluator"]) expect(off.has(`${key}@${page}`), key).toBe(true);

		expect(on_.has(`route-off@${page}`)).toBe(true);
		for (const key of ["route.tiers.light", "route.roles.generator", "route.subagents"]) expect(on_.get(`${key}@${page}`)?.draft, key).toBeUndefined();
		for (const key of ["route.roles.generator", "route.subagents"]) expect(on_.has(`${key}@${page}`), key).toBe(true);
		for (const key of ["model.default", "model.generator", "model.evaluator"]) expect(on_.has(`${key}@${page}`), key).toBe(false);
	}
});

test("no page has a Name row: the display name lives in the Dashboard's project dialog", () => {
	for (const v of [unrouted, routed]) for (const s of v.sections) for (const r of s.rows) expect(r.id.startsWith("name@")).toBe(false);
});

test("Auto-merge is offered only while the publish method is a merge request, the only publishing it acts on", () => {
	expect(rowsOf(unrouted, "/p/demo").has("autoMerge@/p/demo")).toBe(false);
	expect(rowsOf(requests, "/p/demo").get("autoMerge@/p/demo").control).toEqual({ k: "switch", on: false });
	for (const key of ["integration", "publish", "push"]) expect(rowsOf(unrouted, "/p/demo").has(`${key}@/p/demo`), key).toBe(true);
});
