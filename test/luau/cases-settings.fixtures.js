// What `roundhouse config view` answers in the settings cases: settingsView (src/settings.js) itself, on config reports
// built by src/config.js's reportKeys over mergeConfig, as its report builds them.
//   the user config sets limits.rounds 5
//   ralpha (/r/ralpha): its loop runs; its .roundhouse.json sets check, push false, shared and limits.infra 4
//   rbeta (/r/rbeta):   stopped; sets check alone
//   rcarol (/r/rcarol): not set up
// settingsAfter is the same once push is set back to true in ralpha (the read after a write). settingsRouted is
// settings with rbeta's file also setting a route (and a SystemOne judge; the three tiers, subagents light), for the routing cases.
// settingsTower is the tower answer beside it (towerView): ralpha's loop runs with a pid and session, so its card
// offers Restart.
import { reportKeys } from "../../src/config.js";
import { mergeConfig, towerView } from "../../src/core.js";
import { settingsView } from "../../src/settings.js";

const keys = (user, project) => reportKeys(user, project, mergeConfig(project, user, { projectFile: ".roundhouse.json", userFile: "config.json" }).config, !project);
const USER = { limits: { rounds: 5 } };
const ROUTE = { tiers: { light: "l/m", standard: "s/m", heavy: "h/m" }, subagents: "light" };
const view = (alphaPush, betaRoute) => {
	const alpha = { check: "bun test", push: alphaPush, shared: [".env", ".envrc"], limits: { infra: 4 } };
	return JSON.stringify(settingsView({ keys: keys(USER, null) }, [
		{ dir: "/r/ralpha", name: "ralpha", report: { running: true, keys: keys(USER, alpha) } },
		{ dir: "/r/rbeta", name: "rbeta", report: { running: false, keys: keys(USER, { check: "make test", ...(betaRoute && { model: { judge: "j/judge", judgeType: "systemone" }, route: ROUTE }) }) } },
		{ dir: "/r/rcarol", name: "rcarol", error: "Set up first" },
	]));
};

const NOW = 1_800_000_000_000;
const repo = (name, status) => ({ dir: `/r/${name}`, name, listed: true, last: null, error: null, waiting: [], feed: [], status: { main: { status: "ok" }, pending: [], active: [], recent: [], ...status } });

export function fixtures() {
	return {
		settings: view(false),
		settingsAfter: view(true),
		settingsRouted: view(false, true),
		settingsTower: JSON.stringify(towerView([repo("ralpha", { running: true, slots: 2, pid: 4242, session: "ralpha" }), repo("rbeta", { running: false, slots: null }), repo("rcarol", { running: false, slots: null })], NOW, {}, {})),
	};
}
