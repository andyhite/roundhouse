// The tower answers and settings pages the dashboard block's form cases draw (test/tern/ui/dashboard/forms.cases.luau): each tower answer a whole
// towerView answer (the host's watcher prints it), each settings page what `roundhouse config view` prints (settingsView
// on real config reports, src/config/config.js's reportKeys):
//   form:          /r/alpha listed, set up, stopped, its source synced 2 min ago; /r/beta listed, not set up (Set up
//                  suggests check `bun test`, kata project beta); /r/gamma a loop found running, not listed (Add)
//   form-bound:    the same with beta's kata project bound by .kata.toml (beta-kata)
//   form-added:    the same with /src/zeta listed too (just added)
//   form-setup:    the same with beta set up (stopped)
//   form-gone:     beta and gamma: alpha no longer listed
//   form-synced-bad: the same as form with alpha's last sync failed
//   form-twins:    /r/alpha and /r/beta both named twin (listed, stopped; their scope labels are their paths), gamma as in form
//   view:          config view of the user config and alpha: the user config sets keepAwake to a value its schema doesn't
//                  list (hibernate), a generator preset and the MCP servers; alpha's sets its check, an evaluator preset
//                  and limits.rounds 4
import { reportKeys } from "../../../../src/config/config.js";
import { settingsView } from "../../../../src/config/settings.js";
import { towerView } from "../../../../src/tower/tower-view.js";

const NOW = 1_800_000_000_000, MIN = 60_000;
const repo = (dir, name, status, over = {}) => ({ dir, name, listed: true, last: null, error: null, waiting: [], feed: [], status, ...over });
const stopped = (over = {}) => ({ running: false, slots: null, main: {}, pending: [], active: [], recent: [], ...over });
const alpha = (source = { at: NOW - 2 * MIN, ok: true }) => repo("/r/alpha", "alpha", stopped({ source }));
const beta = (setup = { check: "bun test", project: "beta", bound: false }) => setup ? repo("/r/beta", "beta", null, { setup }) : repo("/r/beta", "beta", stopped());
const gamma = () => repo("/r/gamma", "gamma", { running: true, pid: 4343, session: "rh-gamma", slots: 1, main: { status: "ok" }, pending: [], recent: [], active: [] }, { listed: false });
const zeta = () => repo("/src/zeta", "zeta", stopped());
const answer = (repos) => JSON.stringify(towerView(repos, NOW, {}, {}));

const user = { keepAwake: "hibernate", model: { generatorPreset: "fast" }, mcpServers: ["kata"] };
const project = { check: "bun test", model: { evaluatorPreset: "deep" }, limits: { rounds: 4 } };
const merge = (a, b) => Object.fromEntries([...new Set([...Object.keys(a), ...Object.keys(b)])].map((k) => [k, a[k] && b[k] && typeof a[k] === "object" && !Array.isArray(a[k]) ? merge(a[k], b[k]) : b[k] ?? a[k]]));

export function fixtures() {
	return {
		form: answer([alpha(), beta(), gamma()]),
		"form-twins": answer([repo("/r/alpha", "twin", stopped()), repo("/r/beta", "twin", stopped()), gamma()]),
		"form-bound": answer([alpha(), beta({ check: "bun test", project: "beta-kata", bound: true }), gamma()]),
		"form-setup": answer([alpha(), beta(null), gamma()]),
		"form-added": answer([alpha(), beta(), gamma(), zeta()]),
		"form-gone": answer([beta(), gamma()]),
		"form-synced-bad": answer([alpha({ at: NOW - MIN, ok: false, error: "tracker said 401" }), beta(), gamma()]),
		view: JSON.stringify(settingsView({ keys: reportKeys(user, {}, user, true) }, [{ dir: "/r/alpha", name: "alpha", report: { keys: reportKeys(user, project, merge(user, project), false), tasks: [], running: false } }])),
	};
}
