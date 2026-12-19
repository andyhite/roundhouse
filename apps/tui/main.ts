// The terminal views' entry, the @roundhouse/tui workspace: apps/cli/main.ts imports it (by path: no workspace imports
// another) for `roundhouse dashboard` and `roundhouse project [PROJECT]`, and it runs on import. Order matters, so that
// a refusal leaves the terminal as it was: ./launch.ts first (help, usage, no terminal, which project), then the root
// page's views read once (a daemon that doesn't answer is said on the normal screen), then OpenTUI, loaded only here and
// only now (it costs about 56 ms, and no other command may pay it). The native library loads in createCliRenderer,
// before any terminal mode changes, so that call is guarded with the import: a platform without it exits 2, untouched.
// Ctrl-C, q, SIGINT, SIGTERM and SIGHUP all tear the renderer down before exiting (cooked mode, main screen, cursor,
// mouse and paste modes restored), so the renderer is made with no exit handling of its own.
import { join } from "node:path";
import type { CliRenderer } from "@opentui/core"; // erased: the type loads nothing
import { connect as daemonConnect } from "../../src/daemon/client.ts";
import { runCommand } from "../../src/runtime/command.ts";
import { BIN, TOOL } from "../../src/runtime/tool-root.ts";
import type { App } from "./app.ts"; // erased: loads no OpenTUI
import { follow, type Feed } from "./feeds.ts";
import { issueOps } from "./ops.ts";
import { settingsOps } from "./settings.ts";
import { prepare } from "./launch.ts";
import { start } from "./state.ts";

const argv = process.argv.slice(2), cmd = argv[0] ?? "dashboard", env = process.env, platform = process.platform;
const prepared = await prepare({ argv, cwd: process.cwd(), env, platform, tty: Boolean(process.stdin.isTTY && process.stdout.isTTY), run: runCommand,
	connect: daemonConnect, stdout: (s) => console.log(s), stderr: (s) => console.error(s) });
if ("code" in prepared) process.exit(prepared.code);
const { page } = prepared;

// The first connection may start the daemon (as `project` already did); a reconnect only waits for one to answer again.
let lazy = true;
const connect = () => { const startIt = lazy; lazy = false; return daemonConnect({ env, platform, role: "reader", client: "tui", start: startIt, timeout: startIt ? 60_000 : 5_000 }); };
const feeds = new Map<string, Feed>();
let app: App | null = null; // the root feed redraws it once it exists
const root = follow(connect, page.kind === "dashboard" ? { scope: "dashboard" } : { scope: "project", id: page.id }, () => app?.redraw());
feeds.set(page.kind === "dashboard" ? "dashboard" : page.id, root);
await root.first;
if (!root.state) {
	root.stop();
	console.error(`roundhouse ${cmd}: ${root.ended ?? root.down}`);
	process.exit(1);
}

// Lazy on purpose (see above): OpenTUI and the app load only once a terminal UI will run.
let renderer: CliRenderer;
try {
	const core = await import("@opentui/core");
	renderer = await core.createCliRenderer({ exitOnCtrlC: false, exitSignals: [], openConsoleOnError: false, targetFps: 30 });
} catch (e) {
	root.stop();
	console.error(`roundhouse ${cmd}: the terminal UI is unavailable on ${platform}-${process.arch} (${e instanceof Error ? e.message.split("\n")[0] : String(e)}). Every other command works without it; for scripts: roundhouse projects status --json.`);
	process.exit(2);
}
const { runApp } = await import("./app.ts");
// The issue edits are the Tern block's own commands, this checkout's roundhouse run in the project's checkout, each
// refused there unless that checkout is still the project (--project). Loop actions go on a writer connection of their
// own, one per action; the dry run and Set up run this roundhouse. Every child runs on this process's Bun (an installed
// release's pinned runtime/bun) and this release's real path: bin/roundhouse's `env bun` shebang would take PATH's.
const roundhouse = [process.execPath, join(TOOL, BIN, "roundhouse")];
const actions = { write: () => daemonConnect({ env, platform, role: "writer", client: "tui", start: false, timeout: 10_000 }), run: runCommand, roundhouse };
// Settings: Global's in HOME on the user config; a project's in its checkout, bound to its id (--checkout).
const settingsFor = (at: { path: string; project: string } | null) => settingsOps({ run: runCommand, cwd: at?.path ?? env.HOME ?? "/", env, roundhouse, page: at?.path ?? "global", checkout: at?.project ?? null });
const ui = runApp(renderer, start(page), feeds, connect, ({ path, project }) => issueOps({ run: runCommand, cwd: path, project, env, roundhouse }), settingsFor, actions);
app = ui;
// While a guided command has the terminal (Unblock or Plan with agent), Ctrl-C's SIGINT is that command's: this process
// stays, and takes the terminal back once it exits.
for (const [sig, n] of [["SIGINT", 2], ["SIGTERM", 15], ["SIGHUP", 1]] as const) process.on(sig, () => { if (sig !== "SIGINT" || !ui.handed()) ui.quit(128 + n); });
process.exit(await ui.done);
