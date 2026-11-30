// What `roundhouse config view` answers in the settings cases: settingsView (src/settings.js) itself, on config reports
// built from SCHEMA the way src/config.js's report does.
//   the user config sets limits.rounds 5
//   ralpha (/r/ralpha): its loop runs; its .roundhouse.json sets check, push false, shared and limits.infra 4
//   rbeta (/r/rbeta):   stopped; sets check alone
//   rcarol (/r/rcarol): not set up
// settingsAfter is the same once push is set back to true in ralpha (the read after a write). settingsTower is the tower
// answer beside it (towerView): ralpha's loop runs with a pid and session, so its card offers Restart.
import { SCHEMA } from "../../src/config.js";
import { towerView } from "../../src/core.js";
import { settingsView } from "../../src/settings.js";

const get = (o, key) => key.split(".").reduce((v, k) => (v && typeof v === "object" ? v[k] : undefined), o);
const keys = (user, project) => SCHEMA.filter((s) => project || s.user).map((s) => {
	const u = s.user ? get(user, s.key) : undefined, p = project ? get(project, s.key) : undefined;
	return { ...s, userValue: u, projectValue: p, value: p ?? u ?? s.default, source: p !== undefined ? "project" : u !== undefined ? "user" : "default" };
});
const USER = { limits: { rounds: 5 } };
const view = (alphaPush) => {
	const alpha = { check: "bun test", push: alphaPush, shared: [".env", ".envrc"], limits: { infra: 4 } };
	return JSON.stringify(settingsView({ keys: keys(USER, null) }, [
		{ dir: "/r/ralpha", name: "ralpha", report: { running: true, keys: keys(USER, alpha) } },
		{ dir: "/r/rbeta", name: "rbeta", report: { running: false, keys: keys(USER, { check: "make test" }) } },
		{ dir: "/r/rcarol", name: "rcarol", error: "Set up first" },
	]));
};

const NOW = 1_800_000_000_000;
const repo = (name, status) => ({ dir: `/r/${name}`, name, listed: true, last: null, error: null, waiting: [], feed: [], status: { main: { status: "ok" }, pending: [], active: [], recent: [], ...status } });

export function fixtures() {
	return {
		settings: view(false),
		settingsAfter: view(true),
		settingsTower: JSON.stringify(towerView([repo("ralpha", { running: true, slots: 2, pid: 4242, session: "ralpha" }), repo("rbeta", { running: false, slots: null }), repo("rcarol", { running: false, slots: null })], NOW, {}, {})),
	};
}
