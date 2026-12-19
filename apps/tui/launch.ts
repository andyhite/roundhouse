// What `roundhouse dashboard` and `roundhouse project [PROJECT]` decide before any terminal mode changes: help (printed,
// never interactive), usage errors, a stdin or stdout that isn't a terminal (scripts get `projects status --json`
// instead), and which registered project `project` means (src/projects/target.ts: an id, a path, a display name only
// one project has, or the checkout it runs in; never a guess). Each refusal is one line on stderr and an exit code: 2
// usage or no terminal, 1 a project that can't be resolved or a daemon that doesn't answer.
import { DaemonError, type ConnectOptions, type Connection } from "../../src/daemon/client.ts";
import { isRecord } from "../../src/runtime/files.ts";
import type { RunCommand } from "../../src/runtime/command.ts";
import { RegistryError, type Listed } from "../../src/projects/registry.ts";
import { resolveTarget } from "../../src/projects/target.ts";
import { dashboard, project, type DashboardPage, type ProjectPage } from "./state.ts";

const HELPERS = ["candidates", "prepare", "check-move", "setup"];

export const USAGE = `usage: roundhouse dashboard | roundhouse project [PROJECT]
  dashboard: every registered project; Enter opens one as its Project view, Esc comes back.
  project: one project's issues. PROJECT is its display name (when only one project has it), its id or its checkout's
  path; without one, the checkout you are in.
  Both need a terminal and read the daemon's shared views (started if none runs). Quitting stops nothing: loops and
  sessions keep running. For scripts: roundhouse projects status [PROJECT] --json [--watch].`;

export interface LaunchDeps {
	argv: string[]; // as after `roundhouse`: ["dashboard"] or ["project", …]
	cwd: string;
	env: NodeJS.ProcessEnv;
	platform: NodeJS.Platform;
	tty: boolean; // stdin and stdout are both terminals
	run: RunCommand;
	connect: (opts: ConnectOptions) => Promise<Connection>;
	stdout: (s: string) => void;
	stderr: (s: string) => void;
}

export async function prepare(d: LaunchDeps): Promise<{ page: DashboardPage | ProjectPage } | { code: number }> {
	const [cmd = "dashboard", ...rest] = d.argv;
	if (rest.includes("--help") || rest.includes("-h")) { d.stdout(USAGE); return { code: 0 }; }
	const flag = rest.find((a) => a.startsWith("-")), named = rest.filter((a) => !a.startsWith("-"));
	// The Tern block's setup helpers were `project <verb>` before this view took the name: such a call is theirs, never a
	// project to open (a project of that name opens by its id or path).
	if (cmd === "project" && named[0] !== undefined && HELPERS.includes(named[0])) {
		d.stderr(`roundhouse project: \`project ${named[0]}\` is the old spelling of the Tern block's setup helper: it is \`roundhouse projects ${named[0]}\` now. A project named ${named[0]} opens by its id or path.`);
		return { code: 2 };
	}
	const wrong = flag !== undefined ? `unknown option ${JSON.stringify(flag)}` : cmd === "dashboard" && named.length ? "dashboard takes no project: roundhouse project <PROJECT> opens one" : named.length > 1 ? "name one project" : null;
	if (wrong) { d.stderr(`roundhouse ${cmd}: ${wrong}.\n${USAGE}`); return { code: 2 }; }
	if (!d.tty) {
		d.stderr(`roundhouse ${cmd}: the terminal views need a terminal (stdin and stdout), and this isn't one. For scripts: roundhouse projects status${cmd === "project" ? " [PROJECT]" : ""} --json [--watch].`);
		return { code: 2 };
	}
	if (cmd === "dashboard") return { page: dashboard() };
	try {
		const c = await d.connect({ env: d.env, platform: d.platform, role: "reader", client: "tui", start: true, timeout: 60_000 });
		const l = await c.call("projects.list").finally(() => c.close());
		if (!isRecord(l) || !Array.isArray(l.projects)) throw new DaemonError("invalid", "the daemon's projects.list answer isn't one");
		const p = await resolveTarget({ env: d.env, platform: d.platform, run: d.run, cwd: d.cwd }, l.projects as Listed[], named[0]); // the daemon's own listProjects
		return { page: project(p.id) };
	} catch (e) {
		if (!(e instanceof DaemonError || e instanceof RegistryError)) throw e;
		d.stderr(`roundhouse project: ${e.message}${e.next ? `. ${e.next}` : ""}`);
		return { code: 1 };
	}
}
