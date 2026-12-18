// The S04 evidence run: every scenario in a real PTY (pty.ts), captures under out/, verdicts in out/results.json.
//   bun scenarios.ts            (all)      bun scenarios.ts <name-filter>
import { session } from "./pty.ts";
import { readFileSync, writeFileSync, rmSync, existsSync } from "node:fs";

const K = { tab: "\t", stab: "\x1b[Z", enter: "\r", esc: "\x1b", up: "\x1b[A", down: "\x1b[B", right: "\x1b[C", left: "\x1b[D", pgdn: "\x1b[6~" };
const results: { scenario: string; check: string; pass: boolean; detail: string }[] = [];
const ok = (scenario: string, check: string, pass: boolean, detail = "") => { results.push({ scenario, check, pass, detail }); console.log(`${pass ? "PASS" : "FAIL"}  ${scenario} · ${check}${detail ? `  (${detail})` : ""}`); };
const filter = process.argv[2];
const SIZES = [[80, 24], [140, 42]] as const;

async function app(name: string, args: string[], cols: number, rows: number, env: Record<string, string> = {}, runtime = ["bun"]) {
	const out = `out/${name}`, log = `${out}/events.jsonl`;
	rmSync(out, { recursive: true, force: true });
	const s = await session([...runtime, "app.ts", ...args], { cols, rows, out, env: { SPIKE_LOG: log, ...env } });
	const events = () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>) : []);
	return Object.assign(s, { events, last: () => events().filter((e) => e.ev === "render").at(-1) });
}
const run = async (name: string, fn: () => Promise<void>) => { if (filter && !name.includes(filter)) return; try { await fn(); } catch (e) { ok(name, "ran to completion", false, String(e).split("\n")[0]!); } };
const lineWith = (scr: string, needle: string) => scr.split("\n").find((l) => l.includes(needle)) ?? "";

for (const [c, rws] of SIZES) {
	const sz = `${c}x${rws}`;
	await run(`dashboard-${sz}`, async () => {
		const s = await app(`dashboard-${sz}`, ["dashboard"], c, rws);
		await s.waitFor("Needs you");
		s.capture("01-initial");
		ok(`dashboard-${sz}`, "frame aligned (right border on every row)", s.misaligned().length === 0, `misaligned rows: ${s.misaligned().join(",") || "none"}`);
		await s.send(K.down); await s.send(K.down); await s.send(K.down); await s.send(K.down);
		const t1 = s.capture("02-row-4");
		ok(`dashboard-${sz}`, "↓ moves the table selection", lineWith(t1, "▌").includes("Ballast"), lineWith(t1, "▌").trim());
		await s.send(K.tab); await s.send(K.down);
		const t2 = s.capture("03-needs-rail");
		ok(`dashboard-${sz}`, "Tab focuses Needs you; ↓ moves inside it", lineWith(t2, "▌").includes("▤"), lineWith(t2, "▌").trim());
		ok(`dashboard-${sz}`, "table keeps its selection while unfocused (▏)", lineWith(t2, "▏").includes("Ballast"), lineWith(t2, "▏").trim());
		await s.send(K.tab);
		const t3 = s.capture("04-activity-rail");
		ok(`dashboard-${sz}`, "Tab reaches Activity", lineWith(t3, "▌").includes("Brainforge · Merge started"), lineWith(t3, "▌").trim());
		await s.send(K.tab);
		const t4 = s.capture("05-back-to-table");
		ok(`dashboard-${sz}`, "Tab wraps to the table with its row restored", lineWith(t4, "▌").includes("Ballast"), lineWith(t4, "▌").trim());
		await s.send(K.up); await s.send(K.up); await s.send(K.up); await s.send(K.up); await s.send(K.enter);
		const t5 = s.capture("06-fold");
		ok(`dashboard-${sz}`, "Enter folds the selected project", t5.includes("▸ Roundhouse") && !t5.includes("Repair failing main check"));
		await s.send("q", 500);
		ok(`dashboard-${sz}`, "q exits 0 and restores the terminal", s.exit === 0 && s.modes().buffer === "normal" && s.modes().cooked, JSON.stringify(s.modes()));
		await s.close();
	});

	await run(`inspector-${sz}`, async () => {
		const s = await app(`inspector-${sz}`, ["inspector"], c, rws);
		await s.waitFor("Search issues");
		for (let i = 0; i < 5; i++) await s.send(K.down);
		const t0 = s.capture("01-list");
		ok(`inspector-${sz}`, "↓ selects the long-titled blocked issue", lineWith(t0, "▌").includes("Restore windows"), lineWith(t0, "▌").trim());
		if (c >= 100) await s.send(K.tab); else await s.send(K.enter);
		const t1 = s.capture("02-detail-top");
		ok(`inspector-${sz}`, "inspector shows the issue (Tab wide / Enter narrow)", t1.includes("Retry limit reached") && t1.includes("◆ focused"));
		ok(`inspector-${sz}`, "frame aligned", s.misaligned(3).length === 0, `misaligned rows: ${s.misaligned(3).join(",") || "none"}`);
		let pages = 0, seen = t1;
		while (!s.screen().includes("Round 2 · Failed · stale") && pages++ < 12) { await s.send(K.pgdn, 200); seen += s.screen(); }
		const t2 = s.capture("03-description-and-criteria");
		ok(`inspector-${sz}`, "PageDown scrolls the focused inspector to the expanded stale evidence", t2.includes("Round 2 · Failed · stale"), `${pages} PageDown`);
		for (let i = 0; i < 2; i++) await s.send(K.pgdn, 200);
		const t3 = s.capture("04-evidence-end");
		ok(`inspector-${sz}`, "evidence facts wrap inside the pane", t3.includes("Evidence: ") && s.misaligned(3).length === 0, `misaligned rows: ${s.misaligned(3).join(",") || "none"}`);
		const md = seen + t3;
		ok(`inspector-${sz}`, "Markdown: headings concealed, code and table rendered", !md.includes("## ") && md.includes("func restore") && /Built-in\s*│?\s*2/.test(md), "");
		if (c < 100) {
			await s.send(K.esc);
			const t4 = s.capture("05-back");
			ok(`inspector-${sz}`, "Esc returns to the list with the same issue selected (focus restored)", lineWith(t4, "▌").includes("Restore windows"), lineWith(t4, "▌").trim());
		} else {
			await s.send(K.tab);
			const t4 = s.capture("05-tab-back");
			ok(`inspector-${sz}`, "Tab returns focus to the list with the same issue selected", lineWith(t4, "▌").includes("Restore windows"), lineWith(t4, "▌").trim());
		}
		await s.close();
	});

	await run(`graph-${sz}`, async () => {
		const s = await app(`graph-${sz}`, ["graph"], c, rws);
		await s.waitFor("Graph");
		s.capture("01-initial");
		await s.send(K.down);
		const t1 = s.capture("02-down");
		const drawn = rws >= 35 && c >= 100;
		ok(`graph-${sz}`, drawn ? "layered drawing with direct/indirect edges" : "outline below the drawing's 100×35 floor", drawn ? t1.includes("▼") && t1.includes("╌") && t1.includes("╔") : t1.includes("└──▶") && t1.includes("└╌╌▶"));
		ok(`graph-${sz}`, "↓ moves to the dependent layer / next node", drawn ? lineWith(t1, "Selected:").includes("Release preparation") : lineWith(t1, "▌").includes("Approve"), (drawn ? lineWith(t1, "Selected:") : lineWith(t1, "▌")).trim());
		if (drawn) { await s.send(K.right); const t2 = s.capture("03-right"); ok(`graph-${sz}`, "→ moves within the layer", lineWith(t2, "Selected:").includes("WEB-142"), lineWith(t2, "Selected:").trim()); }
		ok(`graph-${sz}`, "frame aligned", s.misaligned().length === 0, `misaligned rows: ${s.misaligned().join(",") || "none"}`);
		await s.close();
	});

	await run(`board-${sz}`, async () => {
		const s = await app(`board-${sz}`, ["board"], c, rws);
		await s.waitFor("Group by");
		s.capture("01-initial");
		if (c >= 100) { await s.send(K.right); await s.send(K.down); } else for (let i = 0; i < 6; i++) await s.send(K.down);
		const t1 = s.capture("02-moved");
		ok(`board-${sz}`, c >= 100 ? "columns; → then ↓ selects To do's second card" : "stacked groups; ↓×6 crosses into To do and scrolls", lineWith(t1, "▌").includes("Build the recovery form"), lineWith(t1, "▌").trim());
		ok(`board-${sz}`, "frame aligned", s.misaligned().length === 0, `misaligned rows: ${s.misaligned().join(",") || "none"}`);
		await s.close();
	});

	await run(`decision-${sz}`, async () => {
		const s = await app(`decision-${sz}`, ["decision"], c, rws);
		await s.waitFor("Needs you");
		await s.send(K.down); await s.send(K.down); await s.send(K.enter);
		s.capture("01-open");
		await s.send(K.esc);
		const t1 = s.capture("02-cancelled");
		ok(`decision-${sz}`, "Esc closes the form and focus returns to the request that opened it", !t1.includes("Preview only") && lineWith(t1, "▌").includes("Question"), lineWith(t1, "▌").trim());
		await s.send(K.enter); await s.send(K.down); await s.send(K.down);
		const t2 = s.capture("03-something-else");
		ok(`decision-${sz}`, "↓ picks “Something else” and reveals the field", t2.includes("◉ Something else") && t2.includes("Describe a different binding"));
		await s.send(K.enter);
		await s.send("Ctrl+");
		const bp = await s.paste("Shift+P — 漢字 🚀\nsecond line");
		const t3 = s.capture("04-typed-and-pasted");
		const pasted = s.events().filter((e) => e.ev === "paste").at(-1);
		ok(`decision-${sz}`, "bracketed paste is on while running and arrives as one paste event", bp && pasted?.text === "Shift+P — 漢字 🚀\nsecond line", JSON.stringify(pasted?.text));
		ok(`decision-${sz}`, "typed text and paste land in the focused field", /Ctrl\+Shift\+P — 漢字 🚀/.test(t3), lineWith(t3, "Ctrl+").trim());
		ok(`decision-${sz}`, "frame aligned with CJK and emoji in the field", s.misaligned().length === 0, `misaligned rows: ${s.misaligned().join(",") || "none"}`);
		await s.send(K.tab); await s.send(K.enter);
		const sub = s.events().find((e) => e.ev === "submit");
		const t4 = s.capture("05-submitted");
		ok(`decision-${sz}`, "Tab to buttons, Enter submits the answer", sub?.choice === "Something else" && String(sub?.other).startsWith("Ctrl+Shift+P"), JSON.stringify(sub));
		ok(`decision-${sz}`, "after submit focus is back on the request", lineWith(t4, "▌").includes("Question"), lineWith(t4, "▌").trim());
		await s.close();
	});
}

await run("resize", async () => {
	const s = await app("resize", ["inspector"], 140, 42);
	await s.waitFor("Search issues");
	for (let i = 0; i < 5; i++) await s.send(K.down);
	s.capture("01-140x42");
	await s.resize(80, 24);
	const t1 = s.capture("02-80x24");
	ok("resize", "140×42 → 80×24 relayouts to the narrow list, selection kept", t1.includes("80×24") && lineWith(t1, "▌").includes("Restore windows") && !t1.includes("Retry limit"), lineWith(t1, "▌").trim());
	await s.send(K.enter);
	await s.resize(140, 42);
	const t2 = s.capture("03-back-140x42");
	ok("resize", "back to 140×42 shows list and inspector, selection kept", t2.includes("140×42") && t2.includes("Retry limit reached") && t2.includes("Restore windows"), lineWith(t2, "▌").trim());
	await s.resize(60, 18);
	const t3 = s.capture("04-60x18");
	ok("resize", "below 80×24 says so instead of clipping", t3.includes("needs at least 80×24"), t3.split("\n")[0]!.trim());
	await s.resize(100, 30);
	const t4 = s.capture("05-100x30");
	ok("resize", "recovers at 100×30 (mid rule: list + inspector)", t4.includes("Retry limit reached") && s.misaligned(3).length === 0, `misaligned rows: ${s.misaligned(3).join(",") || "none"}`);
	for (const [w, h] of [[90, 30], [130, 40], [81, 25], [140, 42]] as const) await s.resize(w, h); // rapid sequence
	const t5 = s.capture("06-rapid-then-140x42");
	ok("resize", "rapid resize sequence settles on the last size", t5.includes("140×42") && s.misaligned(3).length === 0);
	await s.close();
});

for (const [label, env] of [["unicode (auto)", {}], ["wcwidth (OPENTUI_FORCE_WCWIDTH)", { OPENTUI_FORCE_WCWIDTH: "1" }]] as const) {
	await run(`unicode-${label.split(" ")[0]}`, async () => {
		const name = `unicode-${label.split(" ")[0]}`;
		const s = await app(name, ["dashboard"], 140, 42, env);
		await s.waitFor("Needs you");
		const scr = s.capture("01-dashboard");
		const wm = s.last()?.widthMethod;
		const bad = s.misaligned();
		const rowOf = (needle: string) => scr.split("\n").findIndex((l) => l.includes(needle));
		const zwj = rowOf("Brainforge"), cjk = rowOf("Ballast 漢字"), emoji = rowOf("🚀 Vig"), comb = rowOf("Culora"), vs16 = emoji;
		const col = (y: number) => { const l = s.term.buffer.active.getLine(y)!; for (let x = 0; x < s.term.cols; x++) if (l.getCell(x)!.getChars() === "●" || l.getCell(x)!.getChars() === "○") return x; return -1; };
		const ref = col(rowOf("Audit Toolkit"));
		for (const [what, y] of [["CJK 漢字", cjk], ["emoji 🚀 + VS16 ☁️", vs16], ["ZWJ 👩‍💻", zwj], ["combining é+◌́", comb]] as const)
			ok(name, `${label}: Loop column aligned after ${what}`, col(y) === ref, `widthMethod ${wm}; col ${col(y)} vs ${ref}`);
		ok(name, `${label}: frame aligned`, bad.length === 0, `widthMethod ${wm}; misaligned rows: ${bad.join(",") || "none"}`);
		await s.close();
	});
}

for (const [mode, args, keys] of [["key-handler-default", ["dashboard"], "!"], ["key-handler-safe", ["dashboard", "--safe"], "!"], ["startup-safe", ["dashboard", "--safe", "--crash-start"], ""], ["sigterm", ["dashboard"], ""], ["ctrl-c", ["dashboard"], "\x03"]] as const) {
	await run(`cleanup-${mode}`, async () => {
		const name = `cleanup-${mode}`;
		const s = await app(name, [...args], 80, 24);
		await s.waitFor("Needs you");
		const during = s.modes();
		if (keys) await s.send(keys, 300);
		if (mode === "sigterm") s.proc.kill("SIGTERM");
		const end = Date.now() + 3000;
		while (s.exit === null && Date.now() < end) await s.settle(100);
		await s.settle(300);
		const after = s.modes(), scr = s.capture("01-after");
		const clean = (m: typeof after) => m.buffer === "normal" && !m.cursorHidden && m.mouse === "none" && !m.bracketedPaste && m.cooked;
		ok(name, "while running: alt screen, raw, mouse and bracketed paste on", during.buffer === "alternate" && !during.cooked && during.mouse !== "none" && during.bracketedPaste, JSON.stringify(during));
		if (mode === "key-handler-default") {
			await s.send(K.down, 300);
			ok(name, "default policy: OpenTUI logs the throw and keeps running (no exit, no overlay, still in raw/alt mode)", s.exit === null && after.buffer === "alternate" && !scr.includes("spike: crash") && lineWith(s.screen(), "▌").includes("Fixing"), `exit=${s.exit}; next ↓ still handled`);
			s.proc.kill("SIGTERM"); await s.proc.exited; await s.settle(300);
			ok(name, "SIGTERM afterwards still restores the terminal", clean(s.modes()), JSON.stringify(s.modes()));
		} else ok(name, "process exits and the terminal is restored", s.exit !== null && clean(after), `exit=${s.exit} ${JSON.stringify(after)}`);
		if (mode.endsWith("safe")) ok(name, "the error message is printed on the restored screen", scr.includes("roundhouse: spike: crash"), lineWith(scr, "roundhouse:").trim());
		await s.close();
	});
}

// Keys typed while OpenTUI is still answering its startup terminal probes: sent the moment the first frame shows.
await run("startup-keys", async () => {
	let lost = 0; const N = 8;
	for (let i = 0; i < N; i++) {
		const s = await app(`startup-keys`, ["dashboard"], 80, 24);
		await s.waitFor("Needs you", 8000);
		await s.send(K.down, 600);
		if (!lineWith(s.screen(), "▌").includes("Fixing")) lost++;
		if (i === 0) s.capture("01-first-key");
		await s.close();
	}
	ok("startup-keys", "a key sent on the first frame is handled", lost === 0, `${lost}/${N} cold starts lost the first ↓`);
});

await run("runtime-node", async () => {
	const s = await app("runtime-node", ["dashboard"], 80, 24, {}, ["node", "--experimental-ffi", "--no-warnings"]);
	try { await s.waitFor("Needs you", 10000); s.capture("01-node"); ok("runtime-node", `Node ${process.env.SPIKE_NODE ?? ""} --experimental-ffi renders the dashboard`, true); }
	catch (e) { s.capture("01-node-failed"); ok("runtime-node", "Node --experimental-ffi renders the dashboard", false, s.screen().split("\n").filter((l) => l.trim()).slice(0, 4).join(" | ").slice(0, 300)); }
	await s.send("q", 500);
	ok("runtime-node", "q restores the terminal under Node", s.modes().buffer === "normal" && s.modes().cooked, JSON.stringify(s.modes()));
	await s.close();
});

if (!filter) writeFileSync("out/results.json", JSON.stringify(results, null, 1));
const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
