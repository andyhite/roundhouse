// The entry shape S19 needs: non-TUI commands never touch OpenTUI; `dashboard` imports it lazily and, when the native
// binding cannot load, says so and exits 2 with the terminal untouched. The import itself succeeds without the binding:
// the native library loads in createCliRenderer, before any terminal mode changes, so that call is the probe.
//   bun lazy-cli.ts status | dashboard
import type { CliRenderer } from "@opentui/core"; // erased: loads nothing
const cmd = process.argv[2];
if (cmd === "status") {
	console.log(JSON.stringify({ ok: true, loaded: Object.keys(require.cache).filter((k) => k.includes("@opentui")).length }));
	process.exit(0);
}
if (cmd === "dashboard") {
	let core: typeof import("@opentui/core"), r: CliRenderer;
	try { core = await import("@opentui/core"); r = await core.createCliRenderer({ exitOnCtrlC: true }); }
	catch (e) {
		process.stderr.write(`roundhouse dashboard: the terminal UI is unavailable on ${process.platform}-${process.arch} (${e instanceof Error ? e.message.split("\n")[0] : String(e)}).\nEvery other command works without it: roundhouse status, roundhouse next, …\n`);
		process.exit(2);
	}
	r.root.add(new core.TextRenderable(r, { content: "dashboard (lazy) — q quits" }));
	r.keyInput.on("keypress", (k) => { if (k.name === "q") r.destroy(); });
} else { process.stderr.write("usage: lazy-cli.ts status|dashboard\n"); process.exit(64); }
