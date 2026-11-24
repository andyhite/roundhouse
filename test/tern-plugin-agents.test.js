// What only a real Tern shows of the agents in a loop session's tab: its own banners for a real agent's progress and the tab
// strip drawing the plugin's title. What the plugin decides about agents (kv agents and asked, no toast for an agent
// event, which tab reads "needs you") is in test/luau/cases-host.luau. In a Tern of its own (test/tern-harness.js),
// beside the other plugin test files.
import { afterAll, afterEach, beforeAll, expect } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { board, ctl, ends, onEnd, owner, repo, running, setProjects, shellIn, start, stop, test, tmp, until } from "./tern-harness.js";

beforeAll(start);
afterEach(ends);
afterAll(stop);

// Two stand-in omps typed into a tab's shell: Tern lists each as an agent from the progress (OSC 9;4) it prints, and
// banners (its notification engine, not a plugin toast) one that waits for input or fails.
test("Tern banners a real agent waiting for input or failing, and kv agents lists it", async () => {
	const eta = repo("eta");
	owner(eta, 2);
	board(eta, {});
	setProjects(eta.dir);
	ctl("plugins", "fixtures"); // loads the plugin when this test runs alone (-t), reloads it after the others
	const bin = join(tmp, "eta-bin");
	mkdirSync(bin, { recursive: true });
	onEnd(() => Bun.spawnSync(["pkill", "-f", join(bin, "omp")])); // each exits on x at the end; a failed test leaves them
	// omp <name> works, then takes commands on the FIFO $bin/<name>: d ends its turn (progress cleared), w waits for input
	// (paused progress), f ends its turn failed, x exits. It says it works every 0.3 s until the first command: Tern can
	// miss a report sent as the command starts.
	writeFileSync(join(bin, "omp"), `#!/bin/sh\n(while :; do printf '\\033]9;4;3\\007'; sleep 0.3; done) & t=$!\ntrap 'kill $t 2>/dev/null' EXIT\n` +
	`while read c < "${bin}/$1"; do kill $t 2>/dev/null && wait $t 2>/dev/null; case $c in\n` +
		`d) printf '\\033]9;4;0\\007';;\nf) printf '\\033]9;4;2\\007';;\nw) printf '\\033]9;4;4\\007';;\n*) exit 0;;\nesac; done\n`, { mode: 0o755 });
	// A write to a FIFO nothing reads (its omp gone) would block this whole process, the tests' timers too: it fails in 5 s.
	const send = (name, c) => {
		const r = Bun.spawnSync(["sh", "-c", `echo ${c} > "${join(bin, name)}"`], { timeout: 5_000 });
		if (r.exitCode !== 0) throw new Error(`nothing read "${c}" from the FIFO ${join(bin, name)} within 5 s: its omp has exited`);
	};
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
		expect(Bun.spawnSync(["mkfifo", join(bin, name)]).exitCode).toBe(0);
		const pane = await shellIn(eta.dir);
		ctl("type", JSON.stringify(`export PATH=${bin}:$PATH`));
		ctl("key", "Enter");
		await Bun.sleep(300);
		ctl("type", JSON.stringify(`exec omp ${name}`));
		ctl("key", "Enter");
		await settles(`omp ${name} working`, pane, "working");
		return pane;
	};
	const g = await agentIn("g"), d = await agentIn("d");
	await agentIn("o"); // the last tab is the focused one: Tern banners the others
	// Tern's own banners: their texts, the tab's title then the state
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
	send("d", "d"); // the turn ends
	await settles("d's turn over", d, "idle");
	send("d", "w");
	await settles("d waiting", d, "waiting_input");
	await until("Tern's banner for d waiting", drawn(() => banners().includes("exec omp d | Waiting for you")), 10_000);
	ctl("shot", "agent-waiting");
	send("g", "f");
	await settles("g's turn over", g, "idle");
	await until("Tern's banner for g failing", drawn(() => banners().includes("exec omp g | Failed")), 10_000);
	ctl("shot", "agent-failed");
	for (const name of ["g", "d", "o"]) send(name, "x"); // each omp was exec'd: its exit ends its tab's shell
}, 120_000);

// A loop session's tab (named as the loop names it, and listed by tabs' run records) whose agent waits for input is
// drawn in the tab strip as "<name> · needs you", and as its name again when the agent works. The agent is a fake omp
// typed at the tab's prompt: Tern reads its state from OSC 9;4 progress (paused: waiting_input), which it prints from
// the file named by its argument whenever that changes.
test("the tab strip draws a loop session's title with needs you while its real agent waits for input", async () => {
	const tabs = repo("tabs"), bin = join(tmp, "agent-bin"), file = join(bin, "state");
	owner(tabs, 3);
	board(tabs, {});
	setProjects(tabs.dir);
	ctl("plugins", "fixtures"); // loads the plugin when this test runs alone (-t), reloads it after the others
	mkdirSync(bin, { recursive: true });
	writeFileSync(join(bin, "omp"), `#!/bin/sh\nlast=\nwhile :; do s=$(cat "$1" 2>/dev/null); [ "$s" = exit ] && printf '\\033]9;4;0;0\\007' && exit 0; [ -n "$s" ] && [ "$s" != "$last" ] && printf '\\033]9;4;%s;50\\007' "$s" && last=$s; sleep 0.1; done\n`, { mode: 0o755 });
	onEnd(() => { // the test ends the agent at its end; a failed one leaves it running
		writeFileSync(file, "exit");
		Bun.spawnSync(["pkill", "-f", join(bin, "omp")]);
	});
	const pane = await shellIn(tabs.dir);
	ctl("rename", JSON.stringify("Name the thing · generator"));
	writeFileSync(file, "1");
	ctl("type", JSON.stringify(`PATH=${bin}:$PATH; omp ${file}`));
	ctl("key", "Enter");
	running(tabs, { runId: "k1", id: "k1", title: "Name the thing", tab: String(pane) });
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
	const titled = (what, ok) => until(what, () => ok(titles().at(-1)), 30_000, {
		step: async () => { ctl("wait", "500"); await Bun.sleep(300); },
		why: () => `: the tabs read ${JSON.stringify(titles())}`,
	});
	await titled("the tab's name", (t) => t === "Name the thing · generator");
	writeFileSync(file, "4");
	await titled("the tab needing you", (t) => t === "Name the thing · generator · needs you");
	ctl("shot", "tab-needs-you");
	writeFileSync(file, "1");
	await titled("the tab back", (t) => t === "Name the thing · generator");
	ctl("shot", "tab-back");
	// the tab is the last one: end its agent, then close it
	writeFileSync(file, "exit");
	ctl("tab", String(ctl("state").tabs.length));
	ctl("ready");
	ctl("close");
}, 120_000);
