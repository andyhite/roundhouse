// What `roundhouse config view` answers in the settings cases: settingsView (src/settings.js) itself, on config reports
// built by src/config.js's reportKeys and reportTasks over mergeConfig, as its report builds them.
//   the user config sets limits.rounds 5
//   ralpha (/r/ralpha): its loop runs; its .roundhouse.json sets check, push false, shared and limits.infra 4, and two
//                       tasks: nightly (daily at 02:00, a worktree command) and triage (every hour, an issue), never run
//   rbeta (/r/rbeta):   stopped; sets check alone
//   rcarol (/r/rcarol): not set up
// settingsAfter is the same once push is set back to true in ralpha and nightly has passed (the read after a write or a
// run). settingsRouted is settings with rbeta's file also setting a route (and a SystemOne judge; the three tiers,
// subagents light), for the routing cases. settingsPresets is settingsRouted with rbeta's file also setting
// model.generatorPreset fast. settingsBusy is settings while a run of nightly holds it (a live pid).
// settingsTower is the tower answer beside it (towerView): ralpha's loop runs with a pid and session, so its card
// offers Restart.
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { reportKeys, reportTasks } from "../../src/config.js";
import { mergeConfig } from "../../src/core.js";
import { towerView } from "../../src/tower-view.js";
import { settingsView } from "../../src/settings.js";

const NOW = 1_800_000_000_000;
const merged = (user, project) => mergeConfig(project, user, { projectFile: ".roundhouse.json", userFile: "config.json" }).config;
const keys = (user, project) => reportKeys(user, project, merged(user, project), !project);
const USER = { limits: { rounds: 5 } };
const ROUTE = { tiers: { light: "l/m", standard: "s/m", heavy: "h/m" }, subagents: "light" };
const TASKS = { nightly: { at: "02:00", command: "make nightly", worktree: true }, triage: { every: 3600, issue: { title: "Triage the inbox", labels: ["chore"] } } };
// a status dir (.git/roundhouse) holding nightly's record: rec, or none
const records = (rec) => {
	const dir = mkdtempSync(join(tmpdir(), "rh-settings-"));
	mkdirSync(join(dir, "tasks"));
	if (rec) writeFileSync(join(dir, "tasks/nightly.json"), JSON.stringify(rec));
	return dir;
};
const view = (alphaPush, betaRoute, rec, betaModel = {}) => {
	const alpha = { check: "bun test", push: alphaPush, shared: [".env", ".envrc"], limits: { infra: 4 }, tasks: TASKS };
	return JSON.stringify(settingsView({ keys: keys(USER, null) }, [
		{ dir: "/r/ralpha", name: "ralpha", report: { running: true, keys: keys(USER, alpha), tasks: reportTasks(alpha, {}, merged(USER, alpha), records(rec), NOW, (pid) => pid === 4242) } },
		{ dir: "/r/rbeta", name: "rbeta", report: { running: false, keys: keys(USER, { check: "make test", ...(betaRoute && { model: { judge: "j/judge", judgeType: "systemone", ...betaModel }, route: ROUTE }) }), tasks: [] } },
		{ dir: "/r/rcarol", name: "rcarol", error: "Set up first" },
	]));
};
const repo = (name, status) => ({ dir: `/r/${name}`, name, listed: true, last: null, error: null, waiting: [], feed: [], status: { main: { status: "ok" }, pending: [], active: [], recent: [], ...status } });

export function fixtures() {
	return {
		settings: view(false),
		settingsAfter: view(true, false, { started: NOW - 300_000, ended: NOW - 240_000, ok: true, skipped: false }),
		settingsRouted: view(false, true),
		settingsPresets: view(false, true, null, { generatorPreset: "fast" }),
		settingsBusy: view(false, false, { running: { pid: 4242, since: NOW - 10_000 } }),
		settingsTower: JSON.stringify(towerView([repo("ralpha", { running: true, slots: 2, pid: 4242, session: "ralpha" }), repo("rbeta", { running: false, slots: null }), repo("rcarol", { running: false, slots: null })], NOW, {}, {})),
	};
}
