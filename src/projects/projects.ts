// roundhouse projects list|status|import|add|remove|move|set: the project registry (./registry.ts) and the daemon's
// shared views (src/views/) from the CLI, plus the Tern block's setup helpers (candidates|prepare|check-move|setup,
// ./project.ts). main(deps) (argv as after `roundhouse`) returns the exit code.
// - list [--json]: the registered projects in order, as the daemon answers them; when no daemon answers (list never starts
//   one), read from registry.json and labelled offline.
// - status [ID|NAME] [--json] [--watch]: the shared views as every client sees them (src/views/model.ts): the Dashboard's,
//   or one project's (its id, or a display name only one project has) with its issues and decisions. --json prints the
//   state as one JSON line { instance, seq, generation, projects }; --watch prints it again on every change, after a
//   gap or a slow spell (a fresh snapshot) and across daemon restarts (generation true when the daemon is another
//   instance), until interrupted. Needs a running daemon (it never starts one): without one, exit 1.
// - import [--kv FILE] [--apply DIGEST] [--json]: the Tern plugin's project list (its kv.json: --kv, else
//   $TERN_CONFIG_DIR/plugin-data/roundhouse/kv.json, else beside `tern plugin dir`; the plugin's data folder is the same for
//   a linked and an installed copy). Without --apply it previews what each entry resolves to, writes nothing and prints the
//   command that applies it, carrying the preview's digest, quoted for the platform's shell (sh; on Windows cmd and
//   PowerShell); --json gives it as `apply` and as `applyArgv`, its words. --apply DIGEST imports only the preview the operator reviewed:
//   the preview is made again (offline, before any no-op path) and a different digest is stale, so nothing is written and
//   no daemon is started; a digest the registry already records as imported is a finished retry. The daemon (started if
//   need be) then checks the same digest again under its lock. kv.json is only read; under --apply a missing one is the
//   empty list. A kv.json that can't be read or parsed imports nothing (exit 1). Import starts no loop: a listed `run`
//   becomes an unconfirmed intent.
// - add <dir> [--name NAME] [--slots N] [--host tern|headless] [--json]: lists the checkout dir is in (its main checkout,
//   by its validated identity); adding one already listed changes nothing. remove, move and set take a project (an id,
//   a path or a display name only one project has: ./target.ts) and send the list's revision, so a registry that
//   changed meanwhile is stale, never acted on. remove keeps its history and is refused while it has a loop or live
//   work. move --before OTHER | --last. set --display-name NAME | --clear-name, --slots N (saved; a running loop runs
//   that many from now on), --host tern|headless|none (the preference for future starts; a running loop keeps its
//   host), --path DIR (the project's checkout moved there: only a checkout holding its identity), --revision N (the
//   registry revision the change was decided on, as the Dashboard's Project settings sends it: another is stale, nothing
//   changed; without it, the revision listed now). set checks every value before it connects and sends the path with
//   the other fields as one projects.set, so a refused value or a stale revision changes nothing, the path included.
//   These start the daemon when none runs.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DaemonError, connect as daemonConnect, type ConnectOptions, type Connection } from "../daemon/client.ts";
import { validHost } from "../daemon/loops-store.ts";
import { applySlots } from "./control.ts";
import { resolveTarget, typedPath } from "./target.ts";
import { main as helpers } from "./project.ts";
import { errCode, isRecord } from "../runtime/files.ts";
import { runCommand, type RunCommand } from "../runtime/command.ts";
import { isUuid } from "../runtime/project-state.ts";
import { subscribe, watchViews, type ScopeParams, type State } from "../views/client.ts";
import { ACTIONS } from "../views/model.ts";
import { RegistryError, listProjects, parseTernKv, previewImport, readRegistry, validName, validSlots, type ImportPreview, type Listed } from "./registry.ts";

export const USAGE = "usage: roundhouse projects list [--json] | status [ID|NAME] [--json] [--watch] | import [--kv FILE] [--apply DIGEST] [--json] | add <dir> [--name NAME] [--slots N] [--host tern|headless] [--json] | remove <project> [--json] | move <project> (--before <project> | --last) [--json] | set <project> [--display-name NAME | --clear-name] [--slots N] [--host tern|headless|none] [--path DIR] [--revision N] [--json]";
// The Tern block's setup helpers (./project.ts), JSON for its pickers and dialogs.
const HELPERS = ["candidates", "prepare", "check-move", "setup"];

export interface ProjectsDeps {
	argv: string[];
	cwd?: string;
	env?: NodeJS.ProcessEnv;
	platform?: NodeJS.Platform;
	run?: RunCommand;
	stdout?: (s: string) => void;
	stderr?: (s: string) => void;
	connect?: (opts: ConnectOptions) => Promise<Connection>;
	signal?: AbortSignal; // ends status --watch (the real process: SIGINT or SIGTERM)
	alive?: (pid: unknown) => boolean; // whether a loop's pid lives (set --slots on a running loop)
}

const short = (id: string) => id.slice(0, 8);

function listText(source: string, projects: Listed[]): string {
	if (!projects.length) return `No projects registered${source === "offline" ? " (offline: no daemon answers; read from registry.json)" : ""}.`;
	return [
		...(source === "offline" ? ["offline: no daemon answers; read from registry.json"] : []),
		...projects.map((p) => `${p.shown}  ${short(p.id)}  ${p.path ?? "(no location)"}  ${p.status}${p.slots ? `  slots ${p.slots}` : ""}${p.host ? `  host ${p.host}` : ""}${p.intent?.run ? `  run intent (${p.intent.confirmed ? "confirmed" : `unconfirmed, from ${p.intent.source}`})` : ""}${p.why ? `\n    ${p.why}` : ""}`),
	].join("\n");
}

function statusText(s: State, generation: boolean): string {
	if (!s.projects.length) return "No projects registered.";
	return [...(generation ? [`daemon replaced: now instance ${s.instance.slice(0, 8)}`] : []), ...s.projects.map((p) => {
		const loop = typeof p.loop.observed?.act === "string" ? p.loop.observed.act : p.loop.desired?.run ? "starting" : "stopped";
		const can = ACTIONS.filter((a) => p.actions[a].enabled);
		return `${p.settings.name}  ${short(p.id)}  ${p.state}  loop ${loop}  needs ${p.needs.length}  can ${can.length ? can.join(",") : "nothing"}${p.settings.restart ? "  settings changed: restart to apply" : ""}${p.problem ? `\n    ${p.problem}` : ""}`;
	})].join("\n");
}

// A command line for the shell that runs roundhouse here: sh on POSIX; on Windows cmd or PowerShell (bin\roundhouse.cmd),
// which both keep a double-quoted word whole and pass its backslashes on. No Windows path holds a double quote.
// shortcut: a Windows path holding % (cmd), $ or ` (PowerShell) still expands inside double quotes; --json's applyArgv is
// exact for those, upgrade if such paths turn up.
const quote = (s: string, platform: NodeJS.Platform) => platform === "win32"
	? /^[\w@+=:,.\\/-]+$/.test(s) ? s : `"${s}"`
	: /^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replaceAll("'", `'\\''`)}'`;
export const commandLine = (argv: string[], platform: NodeJS.Platform) => argv.map((a) => quote(a, platform)).join(" ");
const applyArgv = (p: ImportPreview) => ["roundhouse", "projects", "import", "--kv", p.source, "--apply", p.digest];

function importText(p: ImportPreview, applied: boolean, platform: NodeJS.Platform): string {
	const lines = [`${applied ? "Imported" : "Preview of"} ${p.source}: ${p.entries.length} entr${p.entries.length === 1 ? "y" : "ies"}, ${p.changes} change${p.changes === 1 ? "" : "s"}.`];
	for (const e of p.entries) {
		lines.push(`${e.index + 1}. ${e.outcome}  ${e.path ?? "(no path)"}${e.id ? `  ${short(e.id)}` : ""}${e.name ? `  "${e.name}"` : ""}${e.intent ? "  run → unconfirmed intent" : ""}`);
		if (e.why) lines.push(`   ${e.why}`);
		if (e.sameName.length) lines.push(`   also shown by that name: ${e.sameName.map(short).join(", ")}`);
		if (e.next && e.outcome !== "add" && e.outcome !== "match") lines.push(`   next: ${e.next}`);
	}
	if (!applied && p.changes) lines.push(`Nothing was written. To import exactly this preview, run:\n  ${commandLine(applyArgv(p), platform)}`);
	if (applied) lines.push("No loop was started.");
	return lines.join("\n");
}

export async function main({ argv, cwd = process.cwd(), env = process.env, platform = process.platform, run = runCommand, stdout = console.log, stderr = console.error, connect = daemonConnect, signal, alive }: ProjectsDeps): Promise<number> {
	const [, sub, ...rest] = argv;
	if (sub !== undefined && HELPERS.includes(sub)) return helpers({ argv, cwd, env, run, stdout, stderr, platform });
	const deps = { env, platform, run };
	const fail = (e: unknown) => {
		if (e instanceof DaemonError || e instanceof RegistryError) { stderr(`roundhouse projects: ${e.message}${e.next ? `. ${e.next}` : ""}`); return 1; }
		throw e;
	};
	if (sub === "--help" || sub === "-h" || rest.includes("--help")) { stdout(USAGE); return 0; }
	if (sub === "list") {
		if (rest.length > 1 || (rest.length === 1 && rest[0] !== "--json")) { stderr(USAGE); return 2; }
		let out: { source: "daemon" | "offline"; revision: number; projects: Listed[] };
		try {
			let c: Connection | null = null;
			try { c = await connect({ env, platform, role: "reader", timeout: 3000 }); } catch (e) { if (!(e instanceof DaemonError) || e.kind !== "unavailable") throw e; }
			if (c) {
				const conn = c;
				const r = await conn.call("projects.list").finally(() => conn.close());
				if (!isRecord(r) || typeof r.revision !== "number" || !Array.isArray(r.projects)) throw new DaemonError("invalid", "the daemon's projects.list answer isn't one");
				out = { source: "daemon", revision: r.revision, projects: r.projects as Listed[] }; // the daemon's own listProjects
			} else out = { source: "offline", ...(await listProjects(deps)) };
		} catch (e) { return fail(e); }
		stdout(rest[0] === "--json" ? JSON.stringify(out) : listText(out.source, out.projects));
		return 0;
	}
	if (sub === "status") {
		const json = rest.includes("--json"), watch = rest.includes("--watch"), named = rest.filter((a) => a !== "--json" && a !== "--watch");
		if (named.length > 1 || named.some((a) => a.startsWith("-"))) { stderr(USAGE); return 2; }
		const reader = () => connect({ env, platform, role: "reader", timeout: 3000 });
		const print = (s: State, generation: boolean) => stdout(json ? JSON.stringify({ instance: s.instance, seq: s.seq, generation, projects: s.projects }) : statusText(s, generation));
		let scope: ScopeParams = { scope: "dashboard" };
		try {
			const c = await reader();
			try {
				const target = named[0];
				if (target !== undefined) {
					if (isUuid(target)) scope = { scope: "project", id: target };
					else {
						const all = await subscribe(c, { scope: "dashboard" }, () => {});
						await all.close();
						const hits = all.state().projects.filter((p) => p.settings.name === target);
						if (hits.length !== 1 || !hits[0]) throw new DaemonError("refused", hits.length ? `${hits.length} projects are named ${target}` : `no project is named ${target}`, "Name it by its id (roundhouse projects list).");
						scope = { scope: "project", id: hits[0].id };
					}
				}
				if (!watch) { const s = await subscribe(c, scope, () => {}); print(s.state(), false); await s.close(); return 0; }
			} finally { c.close(); }
			let stop = signal;
			if (!stop) {
				const ac = new AbortController();
				for (const sig of ["SIGINT", "SIGTERM"] as const) process.once(sig, () => ac.abort());
				stop = ac.signal;
			}
			await watchViews({ connect: reader, scope, signal: stop, onState: (s, why) => print(s, why === "generation"),
				onDown: (e) => stderr(`roundhouse projects: ${e.message}; reconnecting`) });
			return 0;
		} catch (e) { return fail(e); }
	}
	if (sub === "import") {
		let kv: string | null = null, apply: string | null = null, json = false;
		for (let i = 0; i < rest.length; i++) {
			const a = rest[i];
			if (a === "--apply") {
				apply = rest[++i] ?? "";
				if (!/^[0-9a-f]{64}$/.test(apply)) { stderr(`roundhouse projects: --apply takes the digest of the preview you reviewed: run \`roundhouse projects import\` first and use the command it prints.\n${USAGE}`); return 2; }
			} else if (a === "--json") json = true;
			else if (a === "--kv" && rest[i + 1]) kv = rest[++i] ?? null;
			else { stderr(USAGE); return 2; }
		}
		if (!kv) {
			if (env.TERN_CONFIG_DIR) kv = join(env.TERN_CONFIG_DIR, "plugin-data", "roundhouse", "kv.json");
			else {
				const r = await run(["tern", "plugin", "dir"], { env, timeout: 10_000 }).catch(() => null);
				if (!r || r.code !== 0 || !r.out.trim()) { stderr("roundhouse projects: can't find Tern's plugin data (tern plugin dir failed): pass --kv <its plugin-data/roundhouse/kv.json>."); return 1; }
				kv = join(dirname(r.out.trim()), "plugin-data", "roundhouse", "kv.json");
			}
		}
		let text: string;
		try { text = readFileSync(kv, "utf8"); } catch (e) {
			if (errCode(e) !== "ENOENT") { stderr(`roundhouse projects: can't read ${kv}: ${e instanceof Error ? e.message : String(e)}. Nothing was imported.`); return 1; }
			if (!apply) { stdout(json ? JSON.stringify({ source: kv, entries: [], changes: 0, applied: false }) : `No Tern project list at ${kv}: nothing to import.`); return 0; }
			text = '{"projects":[]}'; // a list gone since the preview is the empty one: compared below like any other change
		}
		const entries = parseTernKv(text);
		if (!Array.isArray(entries)) { stderr(`roundhouse projects: can't import ${kv}: ${entries.error}. Nothing was imported; the file is left as it is.`); return 1; }
		try {
			const p = await previewImport(deps, entries, kv);
			if (!apply) { stdout(json ? JSON.stringify({ ...p, applied: false, ...(p.changes ? { apply: commandLine(applyArgv(p), platform), applyArgv: applyArgv(p) } : {}) }) : importText(p, false, platform)); return 0; }
			if (p.digest !== apply) {
				const done = readRegistry(env, platform).imports.find((r) => r.digest === apply);
				if (done) {
					stdout(json ? JSON.stringify({ source: kv, applied: false, already: done }) : `That preview was already imported at ${done.at} (${done.added.length} added). Nothing was written.`);
					return 0;
				}
				stderr(`roundhouse projects: the Tern list, a checkout or the registry changed since the preview you reviewed (${apply.slice(0, 12)}, now ${p.digest.slice(0, 12)}). Nothing was imported. Preview again: ${commandLine(["roundhouse", "projects", "import", "--kv", kv], platform)}`);
				return 1;
			}
			if (!p.changes) { stdout(json ? JSON.stringify({ ...p, applied: false }) : importText(p, false, platform)); return 0; }
			const c = await connect({ env, platform, role: "writer", start: true, timeout: 60_000 });
			const done = await c.call("projects.import", { entries, source: kv, digest: apply }).finally(() => c.close());
			if (!isRecord(done) || !Array.isArray(done.entries)) throw new DaemonError("invalid", "the daemon's projects.import answer isn't one");
			stdout(json ? JSON.stringify(done) : importText(done as unknown as ImportPreview, true, platform)); // the daemon's own applyImport
			return 0;
		} catch (e) { return fail(e); }
	}
	if (sub === "add" || sub === "remove" || sub === "move" || sub === "set") {
		const usage = (why: string) => { stderr(`roundhouse projects ${sub}: ${why}\n${USAGE}`); return 2; };
		let target: string | undefined, json = false, name: string | null | undefined, slots: number | undefined, host: string | null | undefined, path: string | undefined, before: string | undefined, last = false, expected: number | undefined;
		for (let i = 0; i < rest.length; i++) {
			const a = rest[i] ?? "", v = rest[i + 1];
			if (a === "--json") json = true;
			else if ((a === "--name" && sub === "add") || (a === "--display-name" && sub === "set")) { if (v === undefined || !validName(v)) return usage(`${a} takes a name of 1 to 64 characters without control characters or outer spaces`); name = v; i++; }
			else if (a === "--clear-name" && sub === "set") name = null;
			else if (a === "--slots" && (sub === "add" || sub === "set")) { const n = Number(v); if (!/^\d+$/.test(v ?? "") || !validSlots(n)) return usage("--slots takes a whole number from 1 to 1000"); slots = n; i++; }
			else if (a === "--host" && (sub === "add" || sub === "set")) { if (!validHost(v) && !(v === "none" && sub === "set")) return usage(`--host takes tern or headless${sub === "set" ? " (none clears it)" : ""}`); host = v === "none" ? null : v; i++; }
			else if (a === "--path" && sub === "set") { if (!v) return usage("--path takes the checkout's new folder"); path = v; i++; }
			else if (a === "--revision" && sub === "set") { if (!/^\d+$/.test(v ?? "")) return usage("--revision takes the registry's revision, a whole number"); expected = Number(v); i++; }
			else if (a === "--before" && sub === "move") { if (!v) return usage("--before takes the project to go before"); before = v; i++; }
			else if (a === "--last" && sub === "move") last = true;
			else if (!a.startsWith("-") && target === undefined) target = a;
			else return usage(`unknown option ${JSON.stringify(a)}`);
		}
		if (target === undefined) return usage(sub === "add" ? "name the checkout's folder" : "name the project (its display name, id or path)");
		if (sub === "move" && (before === undefined) === !last) return usage("move takes --before <project> or --last");
		if (sub === "set" && name === undefined && slots === undefined && host === undefined && path === undefined) return usage("nothing to set");
		try {
			const c = await connect({ env, platform, role: "writer", start: true, timeout: 60_000 });
			try {
				const print = (r: unknown, text: string) => stdout(json ? JSON.stringify(r) : text);
				if (sub === "add") {
					const r = await c.call("projects.add", { path: typedPath(target, cwd, env), ...(name !== undefined && { name }), ...(slots !== undefined && { slots }), ...(host && { host }) });
					if (!isRecord(r) || !isRecord(r.member) || typeof r.member.id !== "string") throw new DaemonError("invalid", "the daemon's projects.add answer isn't one");
					print(r, r.added ? `Added ${typeof r.member.name === "string" ? `${r.member.name} ` : ""}(${short(r.member.id)}). No loop was started: roundhouse start ${r.member.id} starts one.` : `Already listed as ${short(r.member.id)}: nothing changed.`);
					return 0;
				}
				const l = await c.call("projects.list");
				if (!isRecord(l) || typeof l.revision !== "number" || !Array.isArray(l.projects)) throw new DaemonError("invalid", "the daemon's projects.list answer isn't one");
				const listed = l.projects as Listed[], revision = expected ?? l.revision; // the daemon's own listProjects
				const p = await resolveTarget({ ...deps, cwd }, listed, target), label = `${p.shown} (${short(p.id)})`;
				if (sub === "remove") {
					print(await c.call("projects.remove", { id: p.id, revision }), `Removed ${label} from the list. Its history stays; roundhouse projects add ${p.path ?? "<its folder>"} lists it again.`);
				} else if (sub === "move") {
					const order = listed.map((x) => x.id), from = order.indexOf(p.id);
					let to = order.length - 1;
					if (before !== undefined) {
						const o = await resolveTarget({ ...deps, cwd }, listed, before);
						if (o.id === p.id) return usage("a project can't go before itself");
						const at = order.indexOf(o.id);
						to = at > from ? at - 1 : at;
					}
					print(await c.call("projects.move", { id: p.id, to, revision }), `Moved ${label}${before !== undefined ? ` before ${before}` : " to the end"}.`);
				} else {
					// One projects.set carries the path with the other fields: a refused field or a stale revision moves nothing.
					const out = await c.call("projects.set", { id: p.id, revision, ...(path !== undefined && { path: typedPath(path, cwd, env) }), ...(name !== undefined && { name }), ...(slots !== undefined && { slots }), ...(host !== undefined && { host }) });
					const said: string[] = [];
					if (path !== undefined) said.push(`${label} is now at ${typedPath(path, cwd, env)}; nothing was moved.`);
					if (name !== undefined) said.push(name === null ? `${label} shows its folder's name again.` : `${label} is shown as ${name}.`);
					if (host !== undefined) said.push(`Host preference ${host ?? "cleared"}: it applies from the next start; a running loop keeps its host.`);
					if (slots !== undefined) {
						const pid = applySlots(p.id, slots, env, platform, alive);
						said.push(`Saved ${slots} slot${slots === 1 ? "" : "s"}${pid ? `; loop ${pid} runs that many from now on` : ": the next start runs that many"}.`);
					}
					print(out, said.join("\n"));
				}
				return 0;
			} finally { c.close(); }
		} catch (e) { return fail(e); }
	}
	stderr(USAGE);
	return 2;
}

if (import.meta.main) process.exit(await main({ argv: process.argv.slice(2) }));
