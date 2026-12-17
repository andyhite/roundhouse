// Model selectors and omp's presets: which model each role runs on, and how a selector is shown.
import { isObject } from "./load.ts";

// The model each role runs with: role flag > --model > pinned tier (route.roles) > routed tier (makeRouter) >
// config role key > config default/string > omp's own default (null). --model and the config default/string
// cover generator and evaluator only; the judge (askModel's small calls, or the SystemOne judge's when model.judgeType
// is systemone) is model.judge, @smol unless --judge-model or config judge names one. generator and evaluator are what a role launches on unrouted:
// with a route a failed judgment runs the standard tier (makeRouter).
export function resolveModels(args, configModel) {
	const c = typeof configModel === "string" ? { default: configModel } : configModel ?? {};
	const worker = (role) => args[`${role}Model`] ?? args.model ?? c[role] ?? c.default ?? null;
	return { generator: worker("generator"), evaluator: worker("evaluator"), judge: args.judgeModel ?? c.judge ?? "@smol" };
}

// The omp preset each role's sessions start on (model.generatorPreset, model.evaluatorPreset), null: none passed, so
// omp's own default preset (modelPreset) applies. A preset only maps omp's roles: the selector resolveModels (or a
// route) picks still goes as --model beside it, so it wins for the session's own model.
export const resolvePresets = (configModel) => ({ generator: configModel?.generatorPreset ?? null, evaluator: configModel?.evaluatorPreset ?? null });

// omp's model settings for a directory (a project .omp layer counts), from one read-only `omp config list --json`:
// { roles: modelRoles, presets: modelPresets, preset: modelPreset (omp's default preset's name, or null) }; presets is
// null for an omp before 19.6.1, which has no modelPreset setting. null when omp can't say (not installed, unreadable).
// exec is a runCommand-shaped function.
export async function readOmpModels(exec, cwd) {
	try {
		const r = await exec(["omp", "config", "list", "--json"], { cwd, timeout: 15_000 });
		if (r.code) return null;
		const all = JSON.parse(r.out);
		if (!isObject(all)) return null;
		const value = (k) => (isObject(all[k]?.value) ? all[k].value : null), has = "modelPreset" in all;
		return { roles: value("modelRoles") ?? {}, presets: has ? value("modelPresets") ?? {} : null, preset: has ? all.modelPreset?.value ?? null : null };
	} catch { return null; }
}

// The model roles a session started on preset name runs with, as omp resolves them: the preset's roles over modelRoles,
// a role it sets to null unset, the others inherited. No name: omp's default preset (modelPreset), when it names one
// omp has. null when omp can't say.
export function presetRoles(omp, name = null) {
	if (!omp) return null;
	const n = name ?? omp.preset, p = n ? omp.presets?.[n]?.modelRoles : null;
	if (!isObject(p)) return omp.roles;
	const roles = { ...omp.roles, ...p };
	for (const k of Object.keys(p)) if (p[k] === null) delete roles[k];
	return roles;
}

// Why sessions can't start on the configured presets ({ role: name | null }), or null: omp's config unreadable, an omp
// before 19.6.1 (no modelPreset: its --preset rewrote the saved roles), or a name omp has no preset for (omp would
// refuse the session). from(role) names where the role's preset came from. The loop refuses its start on it, before
// any claim; dry-run and doctor say the same.
export function presetRefusal(omp, presets, from) {
	const set = Object.entries(presets).filter(([, n]) => n);
	if (!set.length) return null;
	const named = set.map(([role, n]) => `${role} preset ${n}, from ${from(role)}`).join("; ");
	if (!omp) return `omp's model presets can't be read (omp config list --json failed), so the configured presets can't be checked (${named}).`;
	if (!omp.presets) return `The installed omp has no modelPreset setting: model presets need omp 19.6.1 or newer (${named}). Update omp, or remove the preset.`;
	const known = Object.keys(omp.presets).filter((k) => isObject(omp.presets[k])).sort();
	const missing = set.filter(([, n]) => !known.includes(n));
	return missing.length ? missing.map(([role, n]) => `Model preset ${n} (${role}, from ${from(role)}) is not one of omp's presets (${known.length ? known.join(", ") : "it has none"}).`).join("\n") : null;
}

// The omp role a selector names: none passed is the `default` role, `@smol` (or the same role under a `pi/` prefix) names smol; null for a concrete model.
export const selectorRole = (selector) => selector == null ? "default" : /^(?:pi\/|@)([\w-]+)(?::[\w-]+)?$/.exec(selector)?.[1] ?? null;

// What a launch records beside its requested selector: { modelRole, resolved }, the role it ran as (null: a concrete
// selector) and the concrete model:effort (null: roles unreadable, or the role unmapped).
export function resolveModel(selector, roles) {
	const role = selectorRole(selector);
	if (role === null) return { modelRole: null, resolved: selector };
	const effort = selector?.split(":")[1], mapped = roles?.[role] ?? null; // an explicit :effort overrides the role's own
	return { modelRole: role, resolved: effort && mapped ? mapped.replace(/(:[\w-]+)?$/, `:${effort}`) : mapped };
}

// The model a person reads for a run or log record: the resolved model:effort, else the role name (@default, @smol),
// never "omp default". Records from before roles were logged (model null, no modelRole) read as @default; absent
// model (not launched yet, or logged before models were) is "". bare drops a concrete selector's provider prefix.
// A session omp switched to a fallback model on a failure shows both, "m1 → m2" (fallback: the run record's or
// log.jsonl's; reported.fallback: what a running session's state file says).
const unprefixed = (m) => m.slice(m.indexOf("/") + 1);

export function modelShown(r, { bare = true } = {}) {
	const to = r.fallback ?? r.reported?.fallback?.to;
	let base = "";
	if (r.model !== undefined) {
		const role = r.modelRole === undefined ? selectorRole(r.model) : r.modelRole;
		base = role === null ? (bare ? unprefixed(r.model) : r.model) : r.resolved ? unprefixed(r.resolved) : `@${role}`;
	}
	return to ? `${base || "@default"} → ${bare ? unprefixed(to) : to}` : base;
}

// The roles a configured route picks models for: those no role flag or --model pins.
export const routableRoles = (args) => ["generator", "evaluator"].filter((role) => !(args[`${role}Model`] ?? args.model));
