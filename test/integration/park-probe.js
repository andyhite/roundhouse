// The parked-worker lifecycle probe (roundhouse#mq3e): whether Tern can launch, signal, reveal, re-park and recover a
// managed worker kept in a session's parked deck, checked on a real Tern, never on the fake SDK. Not a test file: it
// opens two real Tern windows on the desktop, on a `tern daemon` of its own (config, socket, logs and blobs in a temp
// dir, every TERN_* variable of the user's dropped, so the user's Tern and its plugins are never touched), and prints
// one line per primitive (what it tried, what Tern did) and the JSON report to stdout. Run it by hand:
//
//   bun test/integration/park-probe.js [--keep]      # --keep leaves the temp dir (its logs) and prints its path
//
// What only a window can do (park, unpark, move a parked pane to a tab, the session's parked panes, its agents) goes
// through the probe package test/tern/park-probe, linked into the temp daemon; the loop's side (launch, wait, close,
// capture, inspect) is the `tern` CLI, as src/loop/tabs.js and src/integrations/tern-view.js use it.
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";

const repo = resolve(import.meta.dir, "../..");
const tmp = realpathSync(mkdtempSync("/var/tmp/roundhouse-park-probe-"));
const env = {
	...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("TERN_"))),
	TERN_CONFIG_DIR: join(tmp, "config"), TERN_DAEMON_SOCKET: join(tmp, "daemon.sock"), TERN_BLOB_DIR: join(tmp, "blobs"), STENCIL_LOG_DIR: join(tmp, "logs"),
};
const sleep = (ms) => Bun.sleepSync(ms);
function tern(...args) {
	const r = Bun.spawnSync(["tern", ...args], { cwd: tmp, env, stdout: "pipe", stderr: "pipe" });
	return { code: r.exitCode, out: r.stdout.toString().trim(), err: r.stderr.toString().trim() };
}
const json = (...args) => { const r = tern(...args); try { return JSON.parse(r.out); } catch { return null; } };
const inspect = () => json("inspect", "--json");
const launch = (session, script) => json("new", "tab", session, "--keep-open", "--json", "--", "sh", "-c", script)?.block;
const results = [];
function record(primitive, ok, observed) {
	results.push({ primitive, ok, observed });
	console.log(`${ok ? "PASS" : "GAP "}  ${primitive}: ${typeof observed === "string" ? observed : JSON.stringify(observed)}`);
}

// One window on the temp daemon, with its control endpoint and the probe's request folder.
function openWindow(name) {
	const dir = join(tmp, name), sock = join(tmp, `${name}.sock`);
	mkdirSync(dir, { recursive: true });
	const proc = Bun.spawn(["tern", "--control", sock, tmp], { cwd: tmp, env: { ...env, PARK_PROBE_DIR: dir }, stdout: "ignore", stderr: "ignore" });
	let n = 0;
	for (let i = 0; i < 100 && tern("ctl", "--control", sock, "state").code; i++) sleep(100);
	const ctl = (...args) => tern("ctl", "--control", sock, ...args);
	// A frame: the window half's timers run only while its window draws (see "window timers" below).
	let h = 700;
	const nudge = () => ctl("resize", "1000", String((h = h === 700 ? 701 : 700)));
	// The probe's answer to one request, or null when none came: nudged, a frame each 100 ms; not nudged, it waits ms.
	function probe(op, extra = {}, { draw = true, ms = 4000 } = {}) {
		const req = { n: ++n, op, ...extra }, answer = join(dir, `answer-${req.n}.json`);
		writeFileSync(join(dir, "request.tmp"), JSON.stringify(req));
		renameSync(join(dir, "request.tmp"), join(dir, "request.json"));
		for (let t = 0; t < ms; t += 100) {
			if (draw) nudge();
			if (existsSync(answer)) return JSON.parse(readFileSync(answer, "utf8"));
			sleep(100);
		}
		return null;
	}
	return { proc, ctl, probe, nudge, quit: () => { ctl("quit"); proc.kill(); } };
}

const layoutOf = (w, name) => w.probe("layouts")?.result?.find((s) => s.name === name)?.tabs ?? null;
const deckCards = (w) => (JSON.parse(w.ctl("state").out || "{}").park?.cards ?? []).map((c) => c.pane);
const parked = (w) => (w.probe("panes")?.result ?? []).filter((p) => p.parked).map((p) => p.pane);

let w1, w2, daemon;
try {
	daemon = Bun.spawn(["tern", "daemon", "--socket", env.TERN_DAEMON_SOCKET], { cwd: tmp, env, stdout: "ignore", stderr: "ignore" });
	for (let i = 0; i < 100 && !existsSync(env.TERN_DAEMON_SOCKET); i++) sleep(100);
	if (tern("plugin", "dir").out !== join(env.TERN_CONFIG_DIR, "plugins")) throw new Error("tern is not on the temp daemon");
	record("tern version", true, tern("--version").out);
	if (tern("plugin", "link", join(repo, "test/tern/park-probe")).code) throw new Error("couldn't link the probe package");

	w1 = openWindow("win1");
	// The user's Dojo: a session of its own with a split, shown in window 1.
	const dojoLeft = json("new", "session", "dojo", "--json", "--", "sh", "-c", "sleep 3600")?.block;
	json("split", String(dojoLeft), "right", "--json", "--", "sh", "-c", "sleep 3600");
	w1.probe("switch", { session: "dojo" });
	const dojo = JSON.stringify(layoutOf(w1, "dojo"));

	// Launch: the CLI and the host have no parked launch; `tern new` makes a tab, which only a window can park.
	const help = tern("new", "--help").out;
	record("launch parked from the CLI", /park/i.test(help), "`tern new` takes [--cwd] [--keep-open] [--end-on-success]: no parked launch; the host SDK has no layout API");
	const beforeSession = w1.probe("current")?.result?.name;
	json("new", "session", "loop", "--keep-open", "--json", "--", "sh", "-c", "sleep 3600");
	const afterSession = w1.probe("current")?.result?.name;
	w1.probe("switch", { session: "dojo" });
	const live = launch("loop", "sleep 3600");
	const afterTab = w1.probe("current")?.result?.name;
	record("a CLI launch leaves the shown session", afterSession === beforeSession && afterTab === "dojo", `showing ${beforeSession}: after \`tern new session loop\` the window shows ${afterSession}; showing dojo: after \`tern new tab loop\` it shows ${afterTab}`);
	w1.probe("switch", { session: "dojo" });
	const tabBefore = inspect().sessions.find((s) => s.name === "loop").tabs.some((t) => t.blocks.some((b) => b.id === live));
	const parkedOk = w1.probe("park", { pane: live })?.result?.[0] === true;
	record("park a launched worker from the window half", parkedOk, tabBefore ? "the tab existed first (a flash in the loop's session), then parked" : "no tab seen");

	// Window timers: a request the window half isn't drawn for.
	const idle = w1.probe("current", {}, { draw: false, ms: 3000 });
	record("window half acts without a frame", idle !== null, idle ? "answered within 3 s undrawn" : "no answer in 3 s until the window drew a frame: a window-side parker stalls while its window is idle or occluded");
	w1.nudge(); sleep(300);

	// What the loop's CLI sees of a parked worker.
	const t = inspect();
	const inTabs = t.sessions.some((s) => s.tabs.some((tab) => tab.blocks.some((b) => b.id === live)));
	const detached = (t.detached ?? []).some((b) => b.id === live);
	record("CLI keeps a parked worker's session", inTabs, `in a session's tabs: ${inTabs}; in inspect's "detached" (no session named): ${detached}`);
	sleep(1000); // a host tick
	const hostFile = [...new Bun.Glob("**/host-panes.json").scanSync({ cwd: tmp, absolute: true, dot: true })][0];
	const hostPanes = hostFile ? JSON.parse(readFileSync(hostFile, "utf8")) : null;
	record("the host's pane list keeps a parked worker", !!hostPanes?.includes(live), hostPanes ? `tern.pane.list: ${JSON.stringify(hostPanes)}` : "the host half wrote nothing");

	// Discovery and a live question while parked.
	const asker = launch("loop", "sleep 2; printf '\\033]9;worker asks: pick one\\007'; sleep 3600");
	w1.probe("park", { pane: asker });
	sleep(3000);
	const agent = (w1.probe("agents")?.result ?? []).find((a) => a.pane === asker);
	record("agent discovery while parked", agent?.parked === true, agent ?? "not listed");
	const inbox = JSON.parse(w1.ctl("state").out || "{}").inbox?.entries?.find((e) => e.pane === asker);
	record("a parked worker's question reaches the inbox", inbox?.kind === "waiting", inbox ?? "no inbox entry");

	// Exit while parked: success, failure, its diagnostics, and cleanup.
	const ok0 = launch("loop", "sleep 2; exit 0"), fail = launch("loop", "sleep 2; echo diag-line; exit 7");
	w1.probe("park", { pane: ok0 }); w1.probe("park", { pane: fail });
	const s0 = json("wait", String(ok0), "--until", "exit", "--json")?.status, s7 = json("wait", String(fail), "--until", "exit", "--json")?.status;
	record("exit status of a parked worker (tern wait)", s0 === 0 && s7 === 7, { success: s0, failure: s7 });
	record("diagnostics of a parked failed worker (tern capture)", tern("capture", String(fail)).out.includes("diag-line"), "capture reads its screen");
	const failInbox = JSON.parse(w1.ctl("state").out || "{}").inbox?.entries?.some((e) => e.pane === fail && e.kind === "exited");
	record("a parked worker's failure in the inbox", !!failInbox, failInbox ? "listed" : "no exited entry for a parked pane (a tab's failure gets one)");
	tern("close", String(ok0));
	w1.nudge(); sleep(300);
	const ghost = parked(w1).includes(ok0);
	record("CLI close of a parked worker reaches the window", !ghost, ghost ? "closed in the daemon, still listed parked in the window" : "gone");

	// Reveal and re-park against the Dojo arrangement.
	const cliFocus = tern("focus", String(live)), cliMove = tern("move", String(live), "new-tab");
	record("reveal from the CLI", !cliFocus.code || !cliMove.code, `focus: ${cliFocus.err || "ok"}; move new-tab: ${cliMove.err || "ok"}`);
	w1.probe("switch", { session: "dojo" });
	w1.probe("unpark", { pane: live });
	const dealt = JSON.stringify(layoutOf(w1, "dojo"));
	w1.probe("park", { pane: live });
	const back = JSON.stringify(layoutOf(w1, "dojo"));
	const inDojoDeck = deckCards(w1).includes(live); // the shown session's deck: the Dojo's
	record("unpark/re-park leaves the Dojo as it was", dealt === dojo && back === dojo && !inDojoDeck,
		`unpark dealt it into the shown Dojo tab: ${dealt !== dojo}; after re-park the Dojo tree and focus match: ${back === dojo}; re-parked into the Dojo's deck, not the loop's: ${inDojoDeck}`);
	const other = launch("loop", "sleep 3600");
	w1.probe("park", { pane: other });
	const dojoBefore = JSON.stringify(layoutOf(w1, "dojo"));
	const moved = w1.probe("move_to_new_tab", { pane: other })?.result;
	const shown = w1.probe("current")?.result?.name;
	const dojoAfter = JSON.stringify(layoutOf(w1, "dojo"));
	w1.probe("park", { pane: other });
	const stays = w1.probe("current")?.result?.name;
	record("reveal into a tab of its own session (move_to_new_tab), re-park", Array.isArray(moved) && moved[0] != null && dojoAfter === dojoBefore,
		`revealed in a new tab of session ${shown}; Dojo unchanged: ${dojoAfter === dojoBefore}; after re-park the window stays on ${stays}`);
	w1.probe("switch", { session: "dojo" });

	// A second window: its own sessions.
	w2 = openWindow("win2");
	const seen = w2.probe("switch", { session: "loop" });
	const w2parked = parked(w2);
	record("a second window reveals the loop's parked worker", seen?.ok === true && w2parked.includes(other), seen?.ok ? `parked panes it sees: ${JSON.stringify(w2parked)}` : `switch to loop: ${seen?.err?.split("\n")[0] ?? "no answer"}`);
	w2.quit(); w2 = null;

	// Restart: the daemon stops and starts again; what the parked worker is afterwards.
	const before = inspect();
	w1.quit(); w1 = null;
	tern("daemon", "stop", "--socket", env.TERN_DAEMON_SOCKET);
	daemon.kill();
	sleep(1000);
	daemon = Bun.spawn(["tern", "daemon", "--socket", env.TERN_DAEMON_SOCKET], { cwd: tmp, env, stdout: "ignore", stderr: "ignore" });
	for (let i = 0; i < 100 && tern("inspect").code; i++) sleep(100);
	sleep(1500);
	const after = inspect();
	const was = (before.detached ?? []).find((b) => b.id === other), is = (after.detached ?? []).find((b) => b.id === other);
	const runs = (b) => b && [b.program, ...(b.args ?? [])].join(" ");
	record("a parked worker across a daemon restart", !!is && runs(is) === runs(was),
		is ? `still parked, session still unnamed; it runs: before ${JSON.stringify(runs(was))}, after ${JSON.stringify(runs(is))}` : "gone");
} catch (e) {
	record("probe", false, e.stack ?? String(e));
} finally {
	w2?.quit(); w1?.quit();
	tern("daemon", "stop", "--socket", env.TERN_DAEMON_SOCKET);
	daemon?.kill();
	console.log(JSON.stringify({ tern: tern("--version").out, results }, null, 2));
	if (process.argv.includes("--keep")) console.log(`kept ${tmp}`);
	else rmSync(tmp, { recursive: true, force: true });
}
