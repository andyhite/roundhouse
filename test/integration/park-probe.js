// The parked-worker lifecycle probe (roundhouse#mq3e, roundhouse#1csg): whether Tern can launch, signal, reveal,
// re-park and recover a managed worker kept in a session's parked deck, checked on a real Tern, never on the fake SDK.
// Not a test file: it opens real Tern windows on the desktop, on a `tern daemon` of its own (config, socket, logs and
// blobs in a temp dir, every TERN_* variable of the user's dropped, so the user's Tern and its plugins are never
// touched), and prints one line per primitive (what it tried, what Tern did) and the JSON report to stdout. It starts
// no real omp: its workers are a stand-in (below). Run it by hand:
//
//   bun test/integration/park-probe.js [--keep]      # --keep leaves the temp dir (its logs) and prints its path
//
// What only a window can do (park, unpark, move a parked pane to a tab, the session's parked panes, its agents) goes
// through the probe package test/tern/park-probe, linked into the temp daemon; the loop's side (launch, wait, close,
// capture, inspect) is the `tern` CLI, as src/loop/tabs.ts and src/integrations/tern-view.ts use it, and its recovery
// after a restart is theirs, run here on the temp daemon.
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { makeTernView } from "../../src/integrations/tern-view.ts";
import { makeTabs } from "../../src/loop/tabs.ts";

const repo = resolve(import.meta.dir, "../..");
const tmp = realpathSync(mkdtempSync("/var/tmp/roundhouse-park-probe-"));
// The worker fixture: a stand-in omp that costs nothing (no model, no network, no ~/.omp). It reports a session file
// the way omp does, with the `omp_session_file` user variable (OSC 1337 SetUserVar), so Tern takes it for an omp
// chat it can restore; logs each start (`<name> <pid> <args>`) to starts.log; and runs until stop-<name> appears, then
// exits with the status written in it. --name names it; a restored one (`--restore <file>`) is named by its file.
const fakeOmp = join(tmp, "bin", "omp");
mkdirSync(join(tmp, "bin")); mkdirSync(join(tmp, "sessions"));
writeFileSync(fakeOmp, `#!/bin/sh
name=; prev=
for a in "$@"; do
	[ "$prev" = --name ] && name=$a
	[ "$prev" = --restore ] || [ "$prev" = --resume ] && name=$(basename "$a" .jsonl)
	prev=$a
done
file=${tmp}/sessions/$name.jsonl
touch "$file"
echo "$name $$ $*" >> ${tmp}/starts.log
printf '\\033]1337;SetUserVar=omp_session_file=%s\\007' "$(printf %s "$file" | base64)"
while [ ! -e ${tmp}/stop-$name ]; do sleep 0.2; done
exit "$(cat ${tmp}/stop-$name)"
`);
chmodSync(fakeOmp, 0o755);
const startsOf = (name) => (existsSync(join(tmp, "starts.log")) ? readFileSync(join(tmp, "starts.log"), "utf8").split("\n") : [])
	.map((l) => l.match(/^(\S+) (\d+) ?(.*)$/)).filter((m) => m && m[1] === name).map((m) => ({ pid: Number(m[2]), args: m[3] }));
// A file the probe package's host half writes under its plugin data, one JSON value per line.
const readJsonl = (name) => [...new Bun.Glob(`**/${name}`).scanSync({ cwd: tmp, absolute: true, dot: true })]
	.flatMap((f) => readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)));
const env = {
	...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("TERN_"))),
	TERN_CONFIG_DIR: join(tmp, "config"), TERN_DAEMON_SOCKET: join(tmp, "daemon.sock"), TERN_BLOB_DIR: join(tmp, "blobs"), STENCIL_LOG_DIR: join(tmp, "logs"),
	PARK_PROBE_OMP: fakeOmp,
};
const sleep = (ms) => Bun.sleepSync(ms);
// Each call is bounded: a window that isn't drawing (occluded, a locked screen) can hold a `tern ctl` call indefinitely.
function tern(...args) {
	const r = Bun.spawnSync(["tern", ...args], { cwd: tmp, env, stdout: "pipe", stderr: "pipe", timeout: 30_000 });
	return { code: r.exitCode ?? -1, out: r.stdout.toString().trim(), err: r.stderr.toString().trim() || (r.exitCode == null ? "timed out after 30 s" : "") };
}
const json = (...args) => { const r = tern(...args); try { return JSON.parse(r.out); } catch { return null; } };
const inspect = () => json("inspect", "--json");
const launch = (session, script) => json("new", "tab", session, "--keep-open", "--json", "--", "sh", "-c", script)?.block;
const results = [];
// ok: true PASS, false GAP (Tern did something else), null N/A (the window half never answered: nothing proven).
function record(primitive, ok, observed) {
	results.push({ primitive, ok, observed });
	console.log(`${ok === null ? "N/A " : ok ? "PASS" : "GAP "}  ${primitive}: ${typeof observed === "string" ? observed : JSON.stringify(observed)}`);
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
	// The probe's answer to one request, or null when none came within ms: nudged, a frame each 100 ms. A window
	// that's occluded or on another Space can take many seconds to tick, so the wait is long.
	function probe(op, extra = {}, { draw = true, ms = 15000 } = {}) {
		const req = { n: ++n, op, ...extra }, answer = join(dir, `answer-${req.n}.json`);
		writeFileSync(join(dir, "request.tmp"), JSON.stringify(req));
		renameSync(join(dir, "request.tmp"), join(dir, "request.json"));
		for (const end = Date.now() + ms; Date.now() < end;) {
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
const parked = (w) => { const r = w.probe("panes")?.result; return r ? r.filter((p) => p.parked).map((p) => p.pane) : null; };
const answered = (...xs) => xs.every((x) => x != null && x !== "null"); // a window step that got no answer proves nothing

let w1, w2, daemon;
try {
	daemon = Bun.spawn(["tern", "daemon", "--socket", env.TERN_DAEMON_SOCKET], { cwd: tmp, env, stdout: "ignore", stderr: "ignore" });
	for (let i = 0; i < 100 && !existsSync(env.TERN_DAEMON_SOCKET); i++) sleep(100);
	if (tern("plugin", "dir").out !== join(env.TERN_CONFIG_DIR, "plugins")) throw new Error("tern is not on the temp daemon");
	const exe = realpathSync(Bun.which("tern"));
	record("tern version", true, { version: tern("--version").out, exe, sha256: new Bun.CryptoHasher("sha256").update(readFileSync(exe)).digest("hex") });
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
	record("a CLI launch leaves the shown session", answered(beforeSession, afterSession, afterTab) ? afterSession === beforeSession && afterTab === "dojo" : null, `showing ${beforeSession}: after \`tern new session loop\` the window shows ${afterSession}; showing dojo: after \`tern new tab loop\` it shows ${afterTab}`);
	w1.probe("switch", { session: "dojo" });
	const tabBefore = inspect().sessions.find((s) => s.name === "loop").tabs.some((t) => t.blocks.some((b) => b.id === live));
	const parkLive = w1.probe("park", { pane: live });
	record("park a launched worker from the window half", parkLive ? parkLive.result?.[0] === true : null, !parkLive ? "the window didn't answer" : tabBefore ? "the tab existed first (a flash in the loop's session), then parked" : "no tab seen");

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
	const agents = w1.probe("agents")?.result, agent = agents?.find((a) => a.pane === asker);
	record("agent discovery while parked", agents ? agent?.parked === true : null, agent ?? (agents ? "not listed" : "the window didn't answer"));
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
	const ghost = parked(w1)?.includes(ok0) ?? null;
	record("CLI close of a parked worker reaches the window", ghost === null ? null : !ghost, ghost === null ? "the window didn't answer" : ghost ? "closed in the daemon, still listed parked in the window" : "gone");

	// Reveal and re-park against the Dojo arrangement.
	const cliFocus = tern("focus", String(live)), cliMove = tern("move", String(live), "new-tab");
	record("reveal from the CLI", !cliFocus.code || !cliMove.code, `focus: ${cliFocus.err || "ok"}; move new-tab: ${cliMove.err || "ok"}`);
	w1.probe("switch", { session: "dojo" });
	w1.probe("unpark", { pane: live });
	const dealt = JSON.stringify(layoutOf(w1, "dojo"));
	w1.probe("park", { pane: live });
	const back = JSON.stringify(layoutOf(w1, "dojo"));
	const inDojoDeck = deckCards(w1).includes(live); // the shown session's deck: the Dojo's
	record("unpark/re-park leaves the Dojo as it was", answered(dojo, dealt, back) ? dealt === dojo && back === dojo && !inDojoDeck : null,
		`unpark dealt it into the shown Dojo tab: ${dealt !== dojo}; after re-park the Dojo tree and focus match: ${back === dojo}; re-parked into the Dojo's deck, not the loop's: ${inDojoDeck}`);
	const other = launch("loop", "sleep 3600");
	w1.probe("park", { pane: other });
	const dojoBefore = JSON.stringify(layoutOf(w1, "dojo"));
	const moved = w1.probe("move_to_new_tab", { pane: other })?.result;
	const shown = w1.probe("current")?.result?.name;
	const dojoAfter = JSON.stringify(layoutOf(w1, "dojo"));
	w1.probe("park", { pane: other });
	const stays = w1.probe("current")?.result?.name;
	record("reveal into a tab of its own session (move_to_new_tab), re-park", answered(moved, dojoBefore, dojoAfter) ? Array.isArray(moved) && moved[0] != null && dojoAfter === dojoBefore : null,
		`revealed in a new tab of session ${shown}; Dojo unchanged: ${dojoAfter === dojoBefore}; after re-park the window stays on ${stays}`);
	w1.probe("switch", { session: "dojo" });

	// A second window: its own sessions.
	w2 = openWindow("win2");
	const seen = w2.probe("switch", { session: "loop" });
	const w2parked = parked(w2);
	record("a second window reveals the loop's parked worker", seen ? seen.ok === true && !!w2parked?.includes(other) : null, seen?.ok ? `parked panes it sees: ${JSON.stringify(w2parked)}` : `switch to loop: ${seen?.err?.split("\n")[0] ?? "no answer"}`);
	w2.quit(); w2 = null;

	// Restart, with real workers: a shell running `sleep` says nothing about a restorable agent (Tern runs no script
	// again, only agent CLIs), so two stand-in omps (fixture above) run through it, one in a visible tab, one parked.
	// Each restore is checked: what Tern reopens it as (its reopen event, the stand-in's own start log), and what the
	// loop's own recovery (makeTernView's block, makeTabs' exitCode, as runs.ts's recover uses them) makes of it once
	// it ends: adopted once with its real status, or settled once as gone, never a second worker.
	const visible = launch("loop", `${fakeOmp} --name visible --session-id 1 '/roundhouse-next generator v1'`);
	const parkedW = launch("loop", `${fakeOmp} --name parked --session-id 2 '/roundhouse-next generator p1'`);
	for (let i = 0; i < 50 && startsOf("visible").length + startsOf("parked").length < 2; i++) sleep(100);
	// Parked through the window's own control commands (show its tab, Park pane), not the probe package: those work
	// while the window half's timers stall. The window is told; inspect says whether it took.
	const tabAt = inspect().sessions.find((s) => s.name === "loop").tabs.findIndex((t) => t.blocks.some((b) => b.id === parkedW)) + 1;
	const parkCmds = [w1.ctl("session", "switch", "loop"), w1.ctl("tab", String(tabAt)), w1.ctl("park")].map((r) => r.code ? r.err || `status ${r.code}` : "ok");
	sleep(1500);
	const where = (t, pane) => ({ session: t?.sessions.find((s) => s.tabs.some((tab) => tab.blocks.some((b) => b.id === pane)))?.name ?? null, detached: (t?.detached ?? []).some((b) => b.id === pane) });
	const beforeRestart = inspect();
	const parkTook = where(beforeRestart, parkedW).detached;
	record("park the parked worker fixture (ctl session switch, tab, park)", parkCmds.every((c) => c === "ok") || parkTook ? parkTook : null,
		{ commands: parkCmds, inspect: where(beforeRestart, parkedW), deck: deckCards(w1) });
	// what the second worker is called below: parked only if the park took
	const label = (name) => (name === "parked" && !parkTook ? "second visible (its park didn't take)" : name);
	const agentsBefore = w1.probe("agents")?.result ?? null;
	for (const [name, pane] of [["visible", visible], ["parked", parkedW]]) {
		const a = agentsBefore?.find((x) => x.pane === pane);
		record(`the ${name} worker fixture is a Tern agent`, agentsBefore ? !!a : null,
			a ? { state: a.state, parked: a.parked ?? false } : agentsBefore ? "not in cx.agents:list()" : "the window didn't answer");
	}
	w1.quit(); w1 = null;
	tern("daemon", "stop", "--socket", env.TERN_DAEMON_SOCKET);
	daemon.kill();
	sleep(1000);
	daemon = Bun.spawn(["tern", "daemon", "--socket", env.TERN_DAEMON_SOCKET], { cwd: tmp, env, stdout: "ignore", stderr: "ignore" });
	for (let i = 0; i < 100 && tern("inspect").code; i++) sleep(100);
	for (let i = 0; i < 150 && startsOf("visible").length + startsOf("parked").length < 4; i++) sleep(100);
	sleep(1000); // a second start, were one coming, has had time to log
	const after = inspect();
	const reopens = readJsonl("reopen.jsonl");
	for (const [name, pane] of [["visible", visible], ["parked", parkedW]]) {
		const ev = reopens.find((e) => e.pane === pane), runs = startsOf(name);
		record(`a daemon restart reopens the ${label(name)} worker as itself`, runs.length === 2 && !!ev && /--(restore|resume) \S+\.jsonl/.test(runs[1].args),
			{ reopen: ev ? { agent: ev.agent, how: ev.how, command: ev.command, session: ev.session, line: ev.line ?? null } : null, starts: runs.map((r) => r.args), before: where(beforeRestart, pane), after: where(after, pane) });
	}
	const wasParked = where(beforeRestart, parkedW).detached, staysParked = where(after, parkedW).detached;
	record("a parked worker stays parked across a daemon restart", wasParked ? staysParked : null,
		wasParked ? (staysParked ? "still in no tab" : `back in a tab of session ${where(after, parkedW).session}`) : "it wasn't parked before the restart: nothing proven");
	// The loop's recovery on the restarted daemon: its Tern view and exitCode, as recover() runs them for a running record.
	const waits = [];
	let tabs = null;
	const view = makeTernView({ env, cwd: tmp, inspect: async () => inspect(), changed: (id) => tabs?.changed(id),
		spawn: (argv, o) => Bun.spawn(argv, { ...o, env, cwd: tmp }) });
	tabs = makeTabs({ session: "loop", view: () => view, root: tmp, env, ms: (n) => n, gone: () => false, cleanups: [],
		time: { sleep: (ms) => Bun.sleep(ms) }, alert: () => {}, run: null, must: null,
		spawn: (argv, o) => { if (argv[1] === "wait") waits.push(argv[2]); return Bun.spawn(argv, o); } });
	await view.ready;
	const settled = { visible: [], parked: [] }, known = { visible: view.block(visible), parked: view.block(parkedW) };
	tabs.exitCode({ tab: String(visible) }).then((s) => settled.visible.push(s));
	tabs.exitCode({ tab: String(parkedW) }).then((s) => settled.parked.push(s));
	await Bun.sleep(1000);
	writeFileSync(join(tmp, "stop-visible"), "0"); writeFileSync(join(tmp, "stop-parked"), "3");
	for (let i = 0; i < 150 && (!settled.visible.length || !settled.parked.length); i++) await Bun.sleep(100);
	await Bun.sleep(2500); // a duplicate settle or start would come within the waits' 2 s retry
	for (const [name, pane, status] of [["visible", visible, 0], ["parked", parkedW, 3]]) {
		const k = known[name];
		record(`the loop's recovery adopts the restored ${label(name)} worker once`, !!k && settled[name].length === 1 && settled[name][0] === status && startsOf(name).length === 2,
			{ viewBlock: k ? { session: k.session ?? null, program: k.program ?? null, args: k.args ?? null } : k, settled: settled[name], expected: status,
				ternWaits: waits.filter((t) => t === String(pane)).length, startsAfterRestart: startsOf(name).length - 1 });
	}
	view.close();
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
