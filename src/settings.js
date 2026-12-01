// settingsView(user, projects): the block's settings page (a Tern `prefs` node, host.luau's settingsNode), from what
// `roundhouse config --json` reports (src/config.js report): user is the --user report, projects [{ dir, name, report }]
// for each listed project, or [{ dir, name, error }] for one that can't be read (its page disabled with the error).
// Returns { pages, leads, sections }:
// - pages: Global (the user config), then each project under the Projects group; `changed` is how many leaves that
//   scope's file sets.
// - leads: page id -> the line under its title, while a loop it affects runs.
// - sections: every page's, each with its `page`; a row id is `<key>@<page id>` (a page id is "global" or the
//   project's dir), so a search across pages names each row apart. A row's control follows its schema: boolean a
//   switch, enum a choice, integer a stepper, the rest text (a list comma-separated). A text row holds only what its
//   file sets: what applies without it (the default, or a project's inherited value) is its placeholder. A project row
//   shows the effective value, `changed` when the project file sets it, and `defaultLabel` the value it falls back to
//   and where from. A page
//   whose loop runs starts with an Applying section: Restart (Restart all on Global, for the loops running).
// Routing: a route needs all three tiers at once, so a page with no route (none applies there) can't
// write its leaves one at a time. Its Routing section then holds only those three, as rows marked `draft` whose text the
// block keeps, and a Turn on routing row (act route-on) whose `needs` are their row ids: the block writes them as one
// `route` once all three hold something. A page with a route edits each leaf, and its Turn off routing row (act
// route-off) says how in `off`: "unset" removes the file's route, "null" sets it null where a user route would apply.
// host.luau sends a row's change as `roundhouse config set --<scope> --text <key> <text>` (fromText reads it), Reset
// and a choice's Not set as unset. A row is named by its schema label; its hint is the doc line with the keypath after
// it, so the search (on label and hint) finds a row by either. A choice's options carry the schema's optionLabels; the
// value stays raw.

const SECTIONS = [
	["models", "Models", (k) => k.startsWith("model.")],
	["routing", "Routing", (k) => k.startsWith("route.")],
	["budget", "Budget and limits", (k) => /^(budget|limits)\.|^(holdWhenLocked|keepAwake)$/.test(k)],
	["checks", "Checks", (k) => /^(check|precheck|lock)$|^checks\./.test(k)],
	["worktrees", "Worktrees", (k) => ["worktrees", "shared", "clone"].includes(k)],
	["publishing", "Publishing", (k) => ["push", "publish", "publishMethod"].includes(k)],
	["intake", "Intake and questions", (k) => k === "authors" || /^(intake|ask)\./.test(k)],
	["source", "Source", (k) => k.startsWith("source.")],
	["board", "Board", (k) => k.startsWith("board.")],
	["notifications", "Notifications", (k) => k === "notify"],
];
// The leaves a route can't be without (core routeProblem), written together by Turn on routing.
const ROUTE_NEEDS = /^route\.tiers\./;
const RESTART = "Running loops read settings when they start";
// Steppers whose unit is too small to step by one.
const STEPS = { "ask.timeoutSeconds": 60 };

const shown = (v) => (v === null || v === undefined ? "not set" : Array.isArray(v) && v.every((x) => typeof x === "string") ? v.join(", ") || "none" : typeof v === "object" ? JSON.stringify(v) : String(v));
const hint = (k) => `${k.doc} (${k.key})`;
const text = (v) => (v === null || v === undefined ? "" : Array.isArray(v) && v.every((x) => typeof x === "string") ? v.join(", ") : typeof v === "object" ? JSON.stringify(v) : String(v));
// What an unset key falls back to past its schema default (core resolveModels): a role's model to the page's Default
// model, and that to omp's own default role, @default.
const fallback = (keys, k, inherited) => inherited
	?? (/^model\.(generator|evaluator)$/.test(k.key) ? keys.find((x) => x.key === "model.default")?.value : null)
	?? (/^model\.(default|generator|evaluator)$/.test(k.key) ? "@default" : null);

// One key's control: set is what this scope's file sets (undefined when unset), inherited what applies without it.
export function control(k, set, inherited) {
	// a file's null turns a setting off: the loop reads the default
	const value = set === undefined ? inherited : set ?? k.default;
	if (k.type === "boolean") return { k: "switch", on: value === true };
	if (k.type === "enum") {
		const options = [...(k.default === null ? [{ value: "", label: "Not set" }] : []), ...k.enum.map((v) => ({ value: v, label: k.optionLabels?.[v] ?? v }))];
		return { k: "choice", value: value ?? "", options };
	}
	if (k.type === "integer") return { k: "number", value: value ?? k.default ?? k.min ?? 0, min: k.min, max: k.max, step: STEPS[k.key] ?? 1 };
	return { k: "text", value: text(set), mono: true, placeholder: text(inherited) || (k.type === "string[]" ? "None (comma-separated)" : "Not set") };
}

// The models a route replaces: with one, every role launches on a tier (a failed judgment on the standard one).
const ROLE_MODELS = /^model\.(default|generator|evaluator)$/;
// A page's sections. off: how its Turn off routing removes the route (see the header). A routed page leaves out the
// role models, which nothing it launches runs.
function rows(page, keys, row, off) {
	const routed = keys.find((k) => k.key === "route.tiers.light")?.value != null;
	return SECTIONS.map(([id, title, has]) => {
		let list = keys.filter((k) => has(k.key) && !(routed && ROLE_MODELS.test(k.key))).map(row);
		if (id === "routing" && routed) list.push({ id: `route-off@${page}`, label: "Turn off routing", hint: "Removes the route: sessions run on the Models section's models.", off, control: { k: "action", act: "route-off", label: "Turn off" } });
		else if (id === "routing") {
			list = keys.filter((k) => ROUTE_NEEDS.test(k.key)).map((k) => ({ id: `${k.key}@${page}`, label: k.label, hint: hint(k), draft: true, control: { k: "text", value: "", mono: true, placeholder: "Not set" } }));
			list.push({ id: `route-on@${page}`, label: "Turn on routing", hint: "Writes the three tier models together, as one route.", needs: list.map((r) => r.id), control: { k: "action", act: "route-on", label: "Turn on" } });
		}
		return { id: `${id}@${page}`, title, page, rows: list };
	}).filter((s) => s.rows.length);
}

export function settingsView(user, projects) {
	const running = projects.filter((p) => p.report?.running);
	const pages = [{ id: "global", label: "Global", icon: "globe", changed: user.keys.filter((k) => k.userValue !== undefined).length }];
	const leads = {};
	const sections = [];
	if (running.length) {
		leads.global = `${RESTART}. Running now: ${running.map((p) => p.name).join(", ")}.`;
		sections.push({ id: "applying@global", title: "Applying", page: "global", rows: [{ id: "restart-all@global", label: "Restart all", hint: `Restarts ${running.map((p) => p.name).join(", ")}.`, control: { k: "action", act: "restart-all", label: "Restart all" } }] });
	}
	sections.push(...rows("global", user.keys, (k) => ({
		id: `${k.key}@global`, label: k.label, hint: hint(k),
		changed: k.userValue !== undefined, defaultLabel: `Default: ${shown(k.default)}`,
		control: control(k, k.userValue, fallback(user.keys, k, k.default)),
	}), "unset"));
	for (const p of projects) {
		if (p.error) {
			pages.push({ id: p.dir, label: p.name, group: "Projects", icon: "folder", disabled: p.error });
			continue;
		}
		const keys = p.report.keys;
		pages.push({ id: p.dir, label: p.name, group: "Projects", icon: "folder", changed: keys.filter((k) => k.projectValue !== undefined).length });
		if (p.report.running) {
			leads[p.dir] = `${RESTART}. This project's loop is running.`;
			sections.push({ id: `applying@${p.dir}`, title: "Applying", page: p.dir, rows: [{ id: `restart@${p.dir}`, label: "Restart loop", hint: RESTART, control: { k: "action", act: "restart", label: "Restart" } }] });
		}
		const userRoute = keys.find((k) => k.key === "route.tiers.light")?.userValue != null;
		sections.push(...rows(p.dir, keys, (k) => ({
			id: `${k.key}@${p.dir}`, label: k.label, hint: hint(k),
			changed: k.projectValue !== undefined,
			defaultLabel: k.user && k.userValue !== undefined ? `Global: ${shown(k.userValue)}` : `Default: ${shown(k.default)}`,
			control: control(k, k.projectValue, fallback(keys, k, k.user && k.userValue !== undefined ? k.userValue : k.default)),
		}), userRoute ? "null" : "unset"));
	}
	return { pages, leads, sections };
}
