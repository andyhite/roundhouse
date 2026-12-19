// roundhouse projects list|status|import: the project registry (./registry.ts) and the daemon's shared views
// (src/views/) from the CLI. main(deps) (argv as after `roundhouse`) returns the exit code.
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
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DaemonError, connect as daemonConnect, type ConnectOptions, type Connection } from "../daemon/client.ts";
import { errCode, isRecord } from "../runtime/files.ts";
import { runCommand, type RunCommand } from "../runtime/command.ts";
import { isUuid } from "../runtime/project-state.ts";
import { subscribe, watchViews, type ScopeParams, type State } from "../views/client.ts";
import { ACTIONS } from "../views/model.ts";
import { RegistryError, listProjects, parseTernKv, previewImport, readRegistry, type ImportPreview, type Listed } from "./registry.ts";

export const USAGE = "usage: roundhouse projects list [--json] | status [ID|NAME] [--json] [--watch] | import [--kv FILE] [--apply DIGEST] [--json]";

export interface ProjectsDeps {
	argv: string[];
	env?: NodeJS.ProcessEnv;
	platform?: NodeJS.Platform;
	run?: RunCommand;
	stdout?: (s: string) => void;
	stderr?: (s: string) => void;
	connect?: (opts: ConnectOptions) => Promise<Connection>;
	signal?: AbortSignal; // ends status --watch (the real process: SIGINT or SIGTERM)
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
		return `${p.settings.name}  ${short(p.id)}  ${p.state}  loop ${loop}  needs ${p.needs.length}  can ${can.length ? can.join(",") : "nothing"}${p.problem ? `\n    ${p.problem}` : ""}`;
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

export async function main({ argv, env = process.env, platform = process.platform, run = runCommand, stdout = console.log, stderr = console.error, connect = daemonConnect, signal }: ProjectsDeps): Promise<number> {
	const [, sub, ...rest] = argv;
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
	stderr(USAGE);
	return 2;
}

if (import.meta.main) process.exit(await main({ argv: process.argv.slice(2) }));
