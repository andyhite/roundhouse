// The Tern plugin and the agents Tern lists in a loop session's tab: Tern's own banners, kv agents and the tab's
// title. In a Tern of its own (test/tern-harness.js), beside the other plugin test files.
import { afterAll, afterEach, beforeAll, expect } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { patient } from "./loop-fixture.js";
import { board, ctl, ends, onEnd, owner, repo, running, setProjects, shellIn, start, stop, test, tmp, until } from "./tern-harness.js";

beforeAll(start);
afterEach(ends);
afterAll(stop);

// Eta's sessions run a stand-in omp each: three in a tab's shell (typed: serve can't make a tab whose program is omp, as the loop's are) and
// one in an agent block, which is what reports an exit; a fifth runs in a tab no loop session names. kv
// `agents` follows each, and the plugin toasts none of them: Tern itself banners an agent that waits for input
// or fails (and lists it in its Needs you inbox), so a plugin toast would be the same news twice (roundhouse#sgwa).
test("Tern banners a loop session's agent waiting or failing and the plugin toasts no agent event; kv agents follows each", async () => {
	const eta = repo("eta");
	owner(eta, 4);
	board(eta, {});
	setProjects(eta.dir);
	ctl("plugins", "fixtures"); // loads the plugin when this test runs alone (-t), reloads it after the others
	const bin = join(tmp, "eta-bin");
	mkdirSync(bin, { recursive: true });
	onEnd(() => Bun.spawnSync(["pkill", "-f", join(bin, "omp")])); // each exits on x at the end; a failed test leaves them
	// omp <name> works, as omp shows it in Tern (OSC 9;4 progress), then takes commands on the FIFO
	// $bin/<name>: d ends its turn (progress cleared), f ends it failed (progress error), x exits. It says it
	// works every 0.3 s until the first command: Tern can miss a report sent as the command starts.
	writeFileSync(join(bin, "omp"), `#!/bin/sh\n(while :; do printf '\\033]9;4;3\\007'; sleep 0.3; done) & t=$!\ntrap 'kill $t 2>/dev/null' EXIT\n` +
	`while read c < "${bin}/$1"; do kill $t 2>/dev/null && wait $t 2>/dev/null; case $c in\n` +
		`d) printf '\\033]9;4;0\\007';;\nf) printf '\\033]9;4;2\\007';;\nw) printf '\\033]9;4;4\\007';;\n*) exit 0;;\nesac; done\n`, { mode: 0o755 });
	// A write to a FIFO nothing reads (its omp gone) would block this whole process, the tests' timers too: it fails in 5 s.
	const send = (name, c) => {
		const r = Bun.spawnSync(["sh", "-c", `echo ${c} > "${join(bin, name)}"`], { timeout: 5_000 });
		if (r.exitCode !== 0) throw new Error(`nothing read "${c}" from the FIFO ${join(bin, name)} within 5 s: its omp has exited`);
	};
	const fifo = (name) => expect(Bun.spawnSync(["mkfifo", join(bin, name)]).exitCode).toBe(0);
	const kv = () => JSON.parse(readFileSync(join(tmp, "config/plugin-data/roundhouse/kv.json"), "utf8"));
	const agent = (pane) => (kv().agents ?? {})[pane];
	// serve's window ticks only while something draws: each look draws a frame first, so a missed event
	// still reaches kv `agents` at the window's next tick.
	const drawn = (ok) => () => { ctl("wait", "100"); return ok(); };
	const settles = async (what, pane, state) => {
		try { await until(what, drawn(() => agent(pane) === state), 10_000); }
		catch (err) { throw new Error(`${err.message}: pane ${pane} reads ${agent(pane)}; kv agents ${JSON.stringify(kv().agents)}; focused ${JSON.stringify(ctl("state").focused)}`); }
	};
	const agentIn = async (name) => {
		fifo(name);
		const pane = await shellIn(eta.dir);
		ctl("type", JSON.stringify(`export PATH=${bin}:$PATH`));
		ctl("key", "Enter");
		await Bun.sleep(300);
		ctl("type", JSON.stringify(`exec omp ${name}`));
		ctl("key", "Enter");
		await settles(`omp ${name} working`, pane, "working");
		return pane;
	};
	const g = await agentIn("g"), d = await agentIn("d"), out = await agentIn("o"), c = await agentIn("c");
	// Some commands take effect but answer only on a frame serve doesn't draw while idle: they time out.
	const unanswered = (...args) => { try { ctl(...args); } catch (err) { if (!/timed out/.test(err.message)) throw err; } };
	// The agent block runs omp x beside c's shell.
	fifo("x");
	unanswered("agent-command", JSON.stringify(`${join(bin, "omp")} x`));
	ctl("plugins", "run", "new_agent_block");
	await until("the agent block", () => ctl("state").focused.id !== c, 10_000);
	const x = ctl("state").focused.id;
	await settles("the block's omp x working", x, "working");
	running(eta, { runId: "e1", id: "e1", title: "Eta builds", tab: String(g) });
	running(eta, { runId: "e2", id: "e2", role: "evaluator", title: "Eta checks", tab: String(d) });
	running(eta, { runId: "e3", id: "e3", title: "Eta closes", tab: String(c) });
	running(eta, { runId: "e4", id: "e4", title: "Eta exits", tab: String(x) });
	await until("eta's sessions in kv tower", () => [g, d, c, x].every((p) => kv().tower?.sessions?.[p]), 30_000);
	const toast = () => {
		const out = [];
		const walk = (n, keep) => {
			if (Array.isArray(n)) n.forEach((c) => walk(c, keep));
			else if (n && typeof n === "object") {
				keep ||= /\btoast\b/.test(n.class ?? "");
				if (keep && n.text) out.push(n.text);
				walk(n.children, keep);
			}
		};
		walk(ctl("tree").tree, false);
		return out.join(" | ");
	};
	// The toasts that show within 4.5 s: well past the window's next look at its agents (250 ms).
	const shownWithin = async () => {
		const seen = [];
		for (const end = Date.now() + 4_500; Date.now() < end; await Bun.sleep(150)) {
			const t = toast();
			if (t && t !== seen.at(-1)) seen.push(t);
		}
		return seen;
	};

	send("x", "x"); // exited
	await settles("the block's agent gone", x, undefined);
	expect(await shownWithin()).toEqual([]);
	ctl("plugins", "run", "close_pane"); // the exited block
	await until("the block closed", () => ctl("state").focused.id === c, 10_000);
	unanswered("confirm-close", "never"); // no "Close block?" over the shots below
	unanswered("tab", "close"); // closed: c's tab, with omp running in its shell
	await settles("c's agent gone", c, undefined);
	unanswered("key", "Escape"); // the "Close block?" serve still draws for c's closed tab
	expect(await shownWithin()).toEqual([]);
	send("d", "d"); // the turn ends
	await settles("d's turn over", d, "idle");
	expect(await shownWithin()).toEqual([]);
	send("o", "f"); // failed, outside any loop session
	await settles("the outside agent's turn over", out, "idle");
	expect(await shownWithin()).toEqual([]);

	// Tern's own banners (its notification engine, not a plugin toast): their texts, the tab's title then the state
	const banners = () => {
		const out = [];
		const walk = (n, keep) => {
			if (Array.isArray(n)) n.forEach((c) => walk(c, keep));
			else if (n && typeof n === "object") {
				keep ||= /\btn-bn\b/.test(n.class ?? "");
				if (keep && n.text) out.push(n.text);
				walk(n.children, keep);
			}
		};
		walk(ctl("tree").tree, false);
		return out.join(" | ");
	};
	// A loop session's agent waiting for input, then one failing: Tern banners each, the plugin toasts neither.
	send("d", "w");
	await settles("d waiting", d, "waiting_input");
	await until("Tern's banner for d waiting", drawn(() => banners().includes("exec omp d | Waiting for you")), 10_000);
	ctl("shot", "agent-waiting");
	expect(await shownWithin()).toEqual([]);
	send("g", "f");
	await settles("g's turn over", g, "idle");
	await until("Tern's banner for g failing", drawn(() => banners().includes("exec omp g | Failed")), 10_000);
	ctl("shot", "agent-failed");
	expect(await shownWithin()).toEqual([]);
	for (const name of ["g", "d", "o"]) send(name, "x"); // each omp was exec'd: its exit ends its tab's shell
}, 180_000);

// Tab titles: a loop session's tab (named as the loop names it, and listed by tabs' run records) whose agent
// waits for input reads "<name> · needs you", and goes back when the agent works again. A session's tab the
// user renamed, and a tab that is no session's, keep their titles while their agents wait. The agents are a
// fake omp typed at each tab's prompt: Tern reads its state from OSC 9;4 progress (paused: waiting_input),
// which it prints from the file named by its argument whenever that changes.
test("a loop session's tab title says when its agent needs you; renamed and other tabs keep theirs", async () => {
	const tabs = repo("tabs"), bin = join(tmp, "agent-bin");
	owner(tabs, 3);
	board(tabs, {});
	setProjects(tabs.dir);
	ctl("plugins", "fixtures"); // loads the plugin when this test runs alone (-t), reloads it after the others
	mkdirSync(bin, { recursive: true });
	writeFileSync(join(bin, "omp"), `#!/bin/sh\nlast=\nwhile :; do s=$(cat "$1" 2>/dev/null); [ "$s" = exit ] && printf '\\033]9;4;0;0\\007' && exit 0; [ -n "$s" ] && [ "$s" != "$last" ] && printf '\\033]9;4;%s;50\\007' "$s" && last=$s; sleep 0.1; done\n`, { mode: 0o755 });
	const agents = [];
	onEnd(() => { // the test ends each at its end; a failed one leaves them running
		for (const f of agents) writeFileSync(f, "exit");
		Bun.spawnSync(["pkill", "-f", join(bin, "omp")]);
	});
	const agentIn = async (name, state) => {
		const pane = await shellIn(tabs.dir);
		if (name) ctl("rename", JSON.stringify(name));
		const file = join(bin, `state-${pane}`);
		writeFileSync(file, state);
		ctl("type", JSON.stringify(`PATH=${bin}:$PATH; omp ${file}`));
		ctl("key", "Enter");
		agents.push(file);
		return { pane, set: (s) => writeFileSync(file, s) };
	};
	const ours = await agentIn("Name the thing · generator", "1");
	running(tabs, { runId: "k1", id: "k1", title: "Name the thing", tab: String(ours.pane) });
	const renamed = await agentIn("my tab", "4");
	running(tabs, { runId: "k2", id: "k2", title: "Renamed", tab: String(renamed.pane) });
	await agentIn(null, "4"); // a tab that is no session's
	// the titles the tab strip draws (ctl state's tabs give Tern's own, before any formatter)
	const titles = () => {
		const out = [];
		const walk = (n, keep) => {
			if (Array.isArray(n)) n.forEach((c) => walk(c, keep));
			else if (n && typeof n === "object") {
				keep ||= /\btb-tabs\b/.test(n.class ?? "");
				if (keep && /\bnm\b/.test(n.class ?? "") && n.text) out.push(n.text);
				walk(n.children, keep);
			}
		};
		walk(ctl("tree").tree, false);
		return out;
	};
	// serve's window runs its timers only while it draws: wait advances its clock. A harness deadline (patient), as
	// until's: the title follows a `roundhouse tower` poll, which a loaded machine slows far past its quiet 2-3 s.
	const titled = async (what, ok) => {
		const end = Date.now() + patient(30_000);
		do {
			if (ok(titles())) return;
			ctl("wait", "500");
			await Bun.sleep(300);
		} while (Date.now() < end);
		throw new Error(`${what}: the tabs read ${JSON.stringify(titles())}`);
	};
	// the last three tabs are this test's; the others (the Roundhouse block's among them) have titles of their own
	const ours3 = () => titles().slice(-3);
	await titled("the three tabs' titles", () => { const [a, b, c] = ours3(); return a === "Name the thing · generator" && b === "my tab" && c.includes("omp "); });
	const [, mine, others] = ours3();
	ours.set("4");
	await titled("ours needing you", () => ours3()[0] === "Name the thing · generator · needs you");
	expect(ours3()).toEqual(["Name the thing · generator · needs you", mine, others]);
	ctl("shot", "tab-needs-you");
	ours.set("1");
	await titled("ours back", () => ours3()[0] === "Name the thing · generator");
	expect(ours3()).toEqual(["Name the thing · generator", mine, others]);
	ctl("shot", "tab-back");
	// the three tabs are the last ones: end each agent, then close its tab
	for (const f of agents) writeFileSync(f, "exit");
	for (let i = 0; i < 3; i++) {
		ctl("tab", String(ctl("state").tabs.length));
		ctl("ready");
		ctl("close");
	}
}, 120_000);

