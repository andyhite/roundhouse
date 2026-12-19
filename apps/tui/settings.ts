// The Settings page's model and commands: what `roundhouse config view --json` answers (settingsView,
// src/config/settings.ts) narrowed to one page's sections, rows and the argv each row's write runs, and the commands that
// read and write it, run like the Tern block's (tern/host/settings.luau): Global's in HOME on the user config, a
// project's in its checkout, each bound to the project's id (`--checkout <id>`), so a path another project took since
// the view was read is refused before anything is read or written. Nothing here is OpenTUI; ./state.ts decides the keys.
// - A row's argv element is a string, a part ({ value: true }: the text typed; { draft: <row id>, json }: that draft row's
//   text, trimmed, JSON-encoded with json) or a list of parts joined into one (argvOf).
// - The Applying section's Restart rows are left out: the page's restart note (the view's settings.restart) and X open
//   the Dashboard's own Restart confirmation instead.
import type { RunCommand } from "../../src/runtime/command.ts";
import { isRecord } from "../../src/runtime/files.ts";
import type { Result } from "./ops.ts";

export type Part = string | { value: true } | { draft: string; json: boolean };
export type Argv = (Part | Part[])[];
export type Control =
	| { k: "switch"; on: boolean }
	| { k: "choice"; value: string; options: { value: string; label: string }[] }
	| { k: "number"; value: number; min: number | null; max: number | null; step: number; unit: string }
	| { k: "text"; value: string; placeholder: string }
	| { k: "action"; act: string; label: string };
// then: the row a write's success edits next (Add task: the new task's command; a task's Action: its first field), by value for a choice
// rev: what the row's write is bound to (config view's; passed as --rev, see ./state.ts settingsKey)
export interface Row {
	id: string; label: string; hint: string; control: Control; set: Argv | null; unset: Argv | null; run: Argv | null;
	changed: boolean; defaultLabel: string | null; draft: boolean; needs: string[]; task: string | null; wait: number | null;
	disabled: string | null; swaps: Record<string, Argv> | null; then: Record<string, Part | Part[]>; confirm: string | null; rev: string | null;
}
export interface Section { id: string; title: string; rows: Row[] }
export interface Model { sections: Section[]; disabled: string | null }

const str = (v: unknown): v is string => typeof v === "string";
const part = (v: unknown): Part | null => str(v) ? v : isRecord(v) && v.value === true ? { value: true } : isRecord(v) && str(v.draft) ? { draft: v.draft, json: v.json === true } : null;
const parts = (v: unknown): Part | Part[] | null => {
	if (!Array.isArray(v)) return part(v);
	const out = v.map(part);
	return out.every((x) => x !== null) ? out as Part[] : null;
};
function argv(v: unknown): Argv | null {
	if (!Array.isArray(v)) return null;
	const out = v.map(parts);
	return out.every((x) => x !== null) ? out as Argv : null;
}
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const textOf = (v: unknown) => (str(v) ? v : v === null || v === undefined ? "" : String(v));

function control(v: unknown): Control | null {
	if (!isRecord(v)) return null;
	if (v.k === "switch") return { k: "switch", on: v.on === true };
	if (v.k === "choice" && Array.isArray(v.options)) {
		const options = v.options.flatMap((o) => (isRecord(o) && str(o.value) ? [{ value: o.value, label: str(o.label) ? o.label : o.value }] : []));
		return { k: "choice", value: textOf(v.value), options };
	}
	if (v.k === "number") return { k: "number", value: num(v.value) ?? 0, min: num(v.min), max: num(v.max), step: num(v.step) ?? 1, unit: str(v.unit) ? v.unit : "" };
	if (v.k === "text") return { k: "text", value: textOf(v.value), placeholder: textOf(v.placeholder) };
	if (v.k === "action" && str(v.act)) return { k: "action", act: v.act, label: str(v.label) ? v.label : v.act };
	return null;
}

function row(v: unknown): Row | null {
	if (!isRecord(v) || !str(v.id)) return null;
	const c = control(v.control);
	if (!c) return null;
	const then: Record<string, Part | Part[]> = {};
	if (isRecord(v.then) && "id" in v.then) { const id = parts(v.then.id); if (id) then[""] = id; }
	else if (isRecord(v.then)) for (const [k, x] of Object.entries(v.then)) { const id = isRecord(x) ? parts(x.id) : null; if (id) then[k] = id; }
	const swaps: Record<string, Argv> = {};
	if (isRecord(v.swaps)) for (const [k, x] of Object.entries(v.swaps)) { const a = argv(x); if (a) swaps[k] = a; }
	return {
		id: v.id, label: textOf(v.label), hint: textOf(v.hint), control: c, set: argv(v.set), unset: argv(v.unset), run: argv(v.run),
		changed: v.changed === true, defaultLabel: str(v.defaultLabel) ? v.defaultLabel : null, draft: v.draft === true,
		needs: Array.isArray(v.needs) ? v.needs.filter(str) : [], task: str(v.task) ? v.task : null, wait: num(v.wait),
		disabled: str(v.disabled) ? v.disabled : null, swaps: isRecord(v.swaps) ? swaps : null, then,
		confirm: isRecord(v.confirm) && str(v.confirm.label) ? v.confirm.label : null, rev: str(v.rev) ? v.rev : null,
	};
}

// One page's model ("global", or the project's dir as config view names it) from config view's answer, null when it isn't one.
export function modelOf(v: unknown, page: string): Model | null {
	if (!isRecord(v) || !Array.isArray(v.sections) || !Array.isArray(v.pages)) return null;
	const sections: Section[] = [];
	for (const s of v.sections) {
		if (!isRecord(s) || s.page !== page || !str(s.id) || !Array.isArray(s.rows) || s.id.startsWith("applying@")) continue;
		sections.push({ id: s.id, title: textOf(s.title), rows: s.rows.flatMap((r) => { const x = row(r); return x ? [x] : []; }) });
	}
	const pg = v.pages.find((p) => isRecord(p) && p.id === page);
	return { sections, disabled: isRecord(pg) && str(pg.disabled) ? pg.disabled : null };
}

// What a row holds now, as its field's text: a text row's value, a number's, a switch's true/false, a choice's value.
export function valueText(c: Control): string {
	return c.k === "text" ? c.value : c.k === "number" ? String(c.value) : c.k === "switch" ? String(c.on) : c.k === "choice" ? c.value : "";
}

// An argv's strings: value fills a { value } part, draft(id) a { draft } part's text (trimmed; JSON-encoded with json).
export function argvOf(a: Argv, draft: (id: string) => string, value = ""): string[] {
	const one = (p: Part) => (str(p) ? p : "value" in p ? value : p.json ? JSON.stringify(draft(p.draft).trim()) : draft(p.draft).trim());
	return a.map((x) => (Array.isArray(x) ? x.map(one).join("") : one(x)));
}
export const idOf = (id: Part | Part[], draft: (id: string) => string): string => argvOf([id], draft)[0] ?? "";

// The sections a filter leaves (each with only its matching rows; label and hint, case-insensitively, every word).
export function shown(m: Model | null, filter: string): Section[] {
	const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
	if (!m) return [];
	if (!words.length) return m.sections;
	return m.sections.map((s) => ({ ...s, rows: s.rows.filter((r) => { const hay = `${s.title} ${r.label} ${r.hint}`.toLowerCase(); return words.every((w) => hay.includes(w)); }) })).filter((s) => s.rows.length);
}

export interface SettingsOps {
	read(): Promise<{ ok: true; model: Model } | { ok: false; error: string }>;
	write(argv: string[], timeout: number): Promise<Result>;
}
// page: "global" (the user config, in HOME) or the project's checkout path, bound to its id (checkout).
export function settingsOps({ run, cwd, env, roundhouse, page, checkout }: { run: RunCommand; cwd: string; env: NodeJS.ProcessEnv; roundhouse: string[]; page: string; checkout: string | null }): SettingsOps {
	const bind = (a: string[]) => (!checkout ? a : a[0] === "config" ? [...a.slice(0, 2), "--checkout", checkout, ...a.slice(2)] : [...a, "--checkout", checkout]);
	const cli = async (a: string[], timeout: number): Promise<Result> => {
		const r = await run([...roundhouse, ...bind(a)], { cwd, env, timeout });
		return r.code === 0 ? { ok: true, message: r.out.trim() } : { ok: false, error: r.err.trim() || r.out.trim() || `exit ${r.code}` };
	};
	return {
		read: async () => {
			const r = await cli(["config", "view", "--json", ...(page === "global" ? [] : [page])], 30_000);
			if (!r.ok) return r;
			let v: unknown;
			try { v = JSON.parse(r.message); } catch { return { ok: false, error: "roundhouse config view answered something that isn't JSON" }; }
			const model = modelOf(v, page);
			return model ? { ok: true, model } : { ok: false, error: "roundhouse config view answered something unexpected" };
		},
		write: (a, timeout) => cli(a, timeout),
	};
}
