// What the Dashboard's dialogs send (./dashboard.ts Op), each through the daemon every client uses, on a writer
// connection of its own that closes after it, so its outcome reaches every open client as their views change:
// - act: views.act with the basis the dialog showed (a view that changed since is refused stale, nothing done);
// - bulk: the same, once per previewed project, in order; one refused leaves the others acted on, and each is reported;
// - move, remove, add: projects.move/remove/add with the registry's revision (a list changed meanwhile is refused);
//   a move whose list no longer has the order it was decided on is refused here, never moved to another place;
// - preview: a start's dry run (`roundhouse --dry-run --json` in its checkout, at its slots), then the confirm that starts
//   it; a view whose start basis (checkout, host, slots, loop) changed while the dry run ran gets no confirm: its result
//   is dropped and Start… is asked again, so a launch list is never shown under settings it wasn't made for;
// - setup: `roundhouse projects setup <dir> --check … --project … --expect <id>`, what Tern's Set up runs, bound to the project
//   the form was opened for: a checkout that moved, was replaced or was removed since is refused before anything is written.
//   A failed one reopens the form on the project's view now, the check typed kept, with why; one no longer listed or set up
//   says so and quotes the check.
// - settings: Project settings…, the project as projects.list answers it now, with that registry revision;
// - set: its save, `roundhouse projects set <id> --revision N …` (the edited settings alone): a registry changed since the
//   form opened is refused stale, nothing changed, as is a path whose checkout doesn't hold the project's identity; a
//   refusal reopens the form on the registry now, the edits kept, with why. A saved slot count reaches a running loop as
//   the CLI's own does;
// - sync: Sync now, `roundhouse sync --checkout <id>` in the project's checkout (refused there if it isn't that project now).
// Each answers the lines to show: a notice, or a dialog (the preview, a bulk's per-project results, the settings form).
import { DaemonError, type Connection } from "../../src/daemon/client.ts";
import type { RunCommand } from "../../src/runtime/command.ts";
import { isRecord } from "../../src/runtime/files.ts";
import type { ProjectView } from "../../src/views/model.ts";
import { resultsDialog, settingsDialog, setupDialog, startDialog, type Dialog, type Member, type Op } from "./dashboard.ts";

export interface OpsDeps {
	write: () => Promise<Connection>; // a writer connection to the daemon
	run: RunCommand;
	roundhouse: string[]; // the argv that runs this roundhouse
	view: (id: string) => ProjectView | null; // the Dashboard's view of a project now
}
export type Done = { notice: string } | { dialog: Dialog };

const why = (e: unknown) => (e instanceof DaemonError ? `${e.message}${e.next ? `. ${e.next}` : ""}` : e instanceof Error ? e.message : String(e));
const PAST: Record<string, string> = { start: "started", pause: "paused", resume: "resumed", drain: "draining", detach: "stopped now", restart: "restarted" };

async function on<T>(deps: OpsDeps, fn: (c: Connection) => Promise<T>): Promise<T> {
	const c = await deps.write();
	try { return await fn(c); } finally { c.close(); }
}
const revision = async (c: Connection): Promise<{ revision: number; order: string[] }> => {
	const l = await c.call("projects.list");
	if (!isRecord(l) || typeof l.revision !== "number" || !Array.isArray(l.projects)) throw new Error("the daemon's projects.list answer isn't one");
	return { revision: l.revision, order: l.projects.map((p) => (isRecord(p) && typeof p.id === "string" ? p.id : "")) };
};
// A project as projects.list answers it, with the registry's revision; null when it isn't listed.
const listed = async (c: Connection, id: string): Promise<{ revision: number; m: Member } | null> => {
	const l = await c.call("projects.list");
	if (!isRecord(l) || typeof l.revision !== "number" || !Array.isArray(l.projects)) throw new Error("the daemon's projects.list answer isn't one");
	const p: unknown = l.projects.find((x) => isRecord(x) && x.id === id);
	if (!isRecord(p)) return null;
	const str = (v: unknown) => (typeof v === "string" ? v : null);
	return { revision: l.revision, m: { shown: str(p.shown) ?? id, name: str(p.name), path: str(p.path), slots: typeof p.slots === "number" ? p.slots : null, host: str(p.host) } };
};
const firstLine = (r: { code: number; out: string; err: string }) => (r.err.trim() || r.out.trim() || `exit ${r.code}`).split("\n")[0] ?? "";

export async function runOp(op: Op, deps: OpsDeps): Promise<Done> {
	try {
		switch (op.kind) {
			case "act": {
				await on(deps, (c) => c.call("views.act", { id: op.target.id, action: op.action, basis: op.target.basis }));
				return { notice: `${op.target.name}: ${PAST[op.action]}.` };
			}
			case "bulk": {
				const out = await on(deps, async (c) => {
					const out: { name: string; error: string | null }[] = [];
					for (const t of op.targets) {
						try { await c.call("views.act", { id: t.id, action: op.action, basis: t.basis }); out.push({ name: t.name, error: null }); }
						catch (e) { out.push({ name: t.name, error: why(e) }); }
					}
					return out;
				});
				return { dialog: resultsDialog(op.label, PAST[op.action] ?? op.action, out) };
			}
			case "move": {
				await on(deps, async (c) => {
					const l = await revision(c);
					if (l.order.join() !== op.order.join()) throw new Error("the list changed since it was shown: look again, then move it");
					await c.call("projects.move", { id: op.id, to: op.to, revision: l.revision });
				});
				return { notice: `Moved ${op.name} to place ${op.to + 1}.` };
			}
			case "remove": {
				await on(deps, async (c) => c.call("projects.remove", { id: op.id, revision: (await revision(c)).revision }));
				return { notice: `Removed ${op.name} from the list. Its history stays.` };
			}
			case "add": {
				const r = await on(deps, async (c) => c.call("projects.add", { path: op.path, revision: (await revision(c)).revision }));
				const m = isRecord(r) && isRecord(r.member) ? r.member : null;
				return { notice: isRecord(r) && r.added === false ? `${op.path} is already listed.` : `Added ${typeof m?.id === "string" ? m.id.slice(0, 8) : op.path}. No loop was started.` };
			}
			case "preview": {
				const v = deps.view(op.id);
				if (!v) return { notice: "That project is no longer listed." };
				if (!v.settings.path) return { dialog: startDialog(v, null, "its checkout is missing") };
				// --checkout: another project that took this path since the view was read is refused before any of it is read
				const r = await deps.run([...deps.roundhouse, "--dry-run", "--json", "--slots", String(v.settings.slots ?? 2), "--checkout", v.id], { cwd: v.settings.path, timeout: 30_000 });
				const now = deps.view(op.id);
				if (!now) return { notice: "That project is no longer listed." };
				if (now.actions.start.basis !== v.actions.start.basis) return { notice: `${v.settings.name} changed while its preview ran, so it was dropped: choose Start… again for a fresh one.` };
				let dry: unknown = null;
				try { dry = JSON.parse(r.out); } catch { /* not JSON: said below */ }
				if (isRecord(dry) && dry.refused === "checkout") return { notice: `${v.settings.name} wasn't previewed or started: ${String(dry.error)}` };
				return { dialog: startDialog(v, dry, dry === null ? (r.err || r.out || `exit ${r.code}`).split("\n")[0] ?? null : null) };
			}
			case "setup": {
				const r = await deps.run([...deps.roundhouse, "projects", "setup", op.dir, "--check", op.check, "--project", op.project, "--expect", op.id], { timeout: 120_000 });
				if (r.code === 0) return { notice: `${op.name} is set up.` };
				let answer: unknown = null;
				try { answer = JSON.parse(r.out); } catch { /* not JSON: its first line below */ }
				const error = isRecord(answer) && typeof answer.error === "string" ? answer.error : (r.err || r.out || `exit ${r.code}`).split("\n")[0] ?? "";
				const now = deps.view(op.id), setup = now?.summary?.setup ?? null;
				return now && setup && now.settings.path ? { dialog: setupDialog(now, setup, now.settings.path, op.check, error) }
					: { notice: `Set up ${op.name} failed: ${error} It is no longer listed or no longer needs setup; your check was: ${op.check}` };
			}
			case "settings": {
				const at = await on(deps, (c) => listed(c, op.id));
				return at ? { dialog: settingsDialog(op.id, at.m, at.revision) } : { notice: `${op.name} is no longer listed.` };
			}
			case "set": {
				const r = await deps.run([...deps.roundhouse, "projects", "set", op.id, "--revision", String(op.revision), ...op.flags], { timeout: 60_000 });
				if (r.code === 0) return { notice: r.out.trim().split("\n").join(" ") || `${op.name}: saved.` };
				const error = firstLine(r).replace(/^roundhouse projects( set)?: /, "");
				const at = await on(deps, (c) => listed(c, op.id));
				return at ? { dialog: settingsDialog(op.id, at.m, at.revision, op.edits, error) } : { notice: `${op.name}'s settings weren't saved: ${error} It is no longer listed.` };
			}
			case "sync": {
				const r = await deps.run([...deps.roundhouse, "sync", "--checkout", op.id], { cwd: op.dir, timeout: 600_000 });
				return { notice: r.code === 0 ? `${op.name} synced: ${r.out.trim().split("\n").at(-1) ?? ""}.` : `${op.name}: Sync failed: ${firstLine(r).replace(/^roundhouse sync( stopped)?: /, "")}` };
			}
		}
	} catch (e) {
		return { notice: `Not done: ${why(e)}` };
	}
}
