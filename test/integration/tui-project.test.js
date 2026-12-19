// `roundhouse project` as a person edits issues with it: bin/roundhouse in a real PTY (test/support/pty.js) against a
// daemon in this process serving the Graph study's project (test/support/graph-fixture.js), whose checkout is a temp git
// repo and whose kata is a fake on PATH (test/support/fake-kata-issues.js), so the inspector's reads and edits are the real
// `roundhouse issue …` commands the Tern block runs. What the keys decide is in test/apps/tui/state.test.js; here: what
// only the real process shows. TUI_SHOTS=<dir> keeps a text capture of each state named below (narrow and wide).
import { afterEach, describe, expect, test } from "bun:test";
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { startDaemon } from "../../src/daemon/server.ts";
import { proposalsDir } from "../../src/publish/guarded.ts";
import { issueTree } from "../../src/tower/issues.ts";
import { makeViews } from "../../src/views/service.ts";
import { ballastIssues, ballastRepo, NOW } from "../support/graph-fixture.js";
import { fakeKataIssues } from "../support/fake-kata-issues.js";
import { identify } from "../support/identity.js";
import { runCommand } from "../../src/runtime/command.ts";
import { SHIPPED } from "../../src/release/build.ts";
import { launcherText } from "../../src/release/release.ts";
import { KEY, pty } from "../support/pty.js";

const CHECKOUT = join(import.meta.dir, "../.."), BIN = join(CHECKOUT, "bin/roundhouse");
const ID = "22222222-2222-4222-8222-222222222222", OTHER = "33333333-3333-4333-8333-333333333333";
const RIGHT = "\x1b[C", LEFT = "\x1b[D";

let cleanup = [];
afterEach(async () => { for (const f of cleanup.reverse()) await f(); cleanup = []; });

// work: the loop also offers a capacity boost (w1), runs a Run of w3 (revision 2 under loop run 171, one session of it
// working beside the three regular ones) and three requests wait on you, as tower reads them from `status --json` and
// `roundhouse waiting`: n601's question under a hold since replaced, w4's question already answered (kata no longer has
// it waiting) and kn1's proposal whose patch changed since. The temp checkout has an identity but no loop running.
// stopped: the status read says no loop runs either.
// guided (with work): appr is a tracker ticket's mirror waiting on you (Plan with agent), w2's session (run r5) asks a live
// omp question (ask-1 of omp run g1; w.ask(id) asks another, in its state file now and in the view's next read: w.reread()),
// its transcript holding each ask's form (ask-1 alone in its frame, with a long option; ask-2 another question),
// and a fake omp on PATH prints its argv and the terminal's mode, then reads a line from the terminal: "fail" exits 1, EOF
// exits 3, anything else 0. A responder stands in for r5's omp: every answer in its inbox gets an ok receipt.
// installed: run the view as an installed release (src/release/install.ts's layout) under a root whose path has spaces,
// through the stable launcher, with PATH=<fake kata>:/usr/bin:/bin ("none": no Bun on it) or a decoy `bun` first
// ("decoy": it records that it ran and fails). The release is this checkout's shipped files, on its own runtime/bun.
async function world({ work = false, stopped = false, installed = null, guided = false } = {}) {
	const home = mkdtempSync("/tmp/rh-tuip-"), repo = join(home, "ballast"), bin = join(home, "bin");
	cleanup.push(() => rmSync(home, { recursive: true, force: true }));
	mkdirSync(join(repo, ".roundhouse"), { recursive: true });
	mkdirSync(bin);
	writeFileSync(join(repo, ".roundhouse/config.json"), JSON.stringify({ check: "true" }));
	const kata = fakeKataIssues(bin, ballastIssues());
	const env = { HOME: home, XDG_STATE_HOME: home, XDG_CONFIG_HOME: home, PATH: `${bin}:${process.env.PATH}`, ...kata.env };
	if (guided) {
		kata.change((s) => { const a = s.issues.find((i) => i.short_id === "appr"); a.labels = ["source"]; a.metadata = { ...a.metadata, "work.attention": "needs-human", "source.key": "WEB-9" }; });
		writeFileSync(join(bin, "omp"), "#!/bin/sh\necho \"fake omp: $*\"\nif stty -a | grep -q -- -icanon; then echo 'terminal: raw'; else echo 'terminal: cooked'; fi\nprintf 'say> '\nIFS= read -r line || exit 3\necho \"heard: $line\"\n[ \"$line\" = fail ] && exit 1\nexit 0\n", { mode: 0o755 });
	}
	let argv = [process.execPath, BIN], release = null;
	if (installed) {
		const root = join(home, "share dir/roundhouse"), at = (v) => join(root, "releases", v), launcher = join(home, "my bin/roundhouse");
		// the workspaces' node_modules are links into the root's store, copied as links to this checkout's
		for (const p of SHIPPED) cpSync(join(CHECKOUT, p), join(at("1.0.0"), p), { recursive: true });
		symlinkSync(join(CHECKOUT, "node_modules"), join(at("1.0.0"), "node_modules"));
		mkdirSync(join(at("1.0.0"), "runtime"));
		symlinkSync(process.execPath, join(at("1.0.0"), "runtime/bun"));
		symlinkSync("releases/1.0.0", join(root, "current"));
		mkdirSync(dirname(launcher));
		writeFileSync(launcher, launcherText(root, process.platform), { mode: 0o755 });
		const decoy = join(home, "decoy bin");
		mkdirSync(decoy);
		writeFileSync(join(decoy, "bun"), `#!/bin/sh\necho "$@" >> '${decoy}/ran'\necho "decoy bun" >&2\nexit 1\n`, { mode: 0o755 });
		env.PATH = installed === "decoy" ? `${bin}:${decoy}:/usr/bin:/bin` : `${bin}:/usr/bin:/bin`;
		argv = [launcher];
		// current names another release, whose every run records itself and fails: a launch from now on runs it
		const switchCurrent = () => {
			for (const f of ["bin/roundhouse", "runtime/bun"]) {
				mkdirSync(dirname(join(at("2.0.0"), f)), { recursive: true });
				writeFileSync(join(at("2.0.0"), f), `#!/bin/sh\necho "$@" >> '${at("2.0.0")}/ran'\nexit 1\n`, { mode: 0o755 });
			}
			rmSync(join(root, "current"));
			symlinkSync("releases/2.0.0", join(root, "current"));
		};
		release = { launcher, switchCurrent, decoyRan: join(decoy, "ran"), otherRan: join(at("2.0.0"), "ran") };
	}
	// the checkout holds ID, as roundhouse init leaves it: the inspector's commands are bound to it (--project)
	const repoOf = async (dir, id) => {
		const state = identify(dir, env, id);
		const git = (...a) => runCommand(["git", ...a], { cwd: dir });
		await git("init", "-q", "-b", "main");
		await git("add", ".");
		await git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init");
		return state;
	};
	const state = await repoOf(repo, ID);
	if (work) {
		mkdirSync(proposalsDir(state));
		writeFileSync(join(proposalsDir(state), "kn1.json"), JSON.stringify({ id: "kn1", files: ["AGENTS.md"], patch: "--- a/AGENTS.md\n+++ b/AGENTS.md\n@@ -1 +1 @@\n-old\n+new\n", branch: "kn1-order", by: "generator" }));
	}
	const live = { ask: "ask-1" }, runs = join(state, "runs"), inbox = join(runs, "r5.inbox.jsonl"), stateFile = join(runs, "r5.state.json");
	const reported = () => ({ state: "waiting_input", since: new Date(NOW - 2 * 60_000).toISOString(), ask: { id: live.ask, since: new Date(NOW - 2 * 60_000).toISOString() }, generation: "g1" });
	if (guided) {
		mkdirSync(runs, { recursive: true });
		const sessions = join(home, ".omp/agent/sessions/ballast"), transcript = join(sessions, "s-r5.jsonl"), ompFile = join(runs, "r5.omp.json");
		mkdirSync(sessions, { recursive: true });
		const ask = (id, html) => JSON.stringify({ type: "message", message: { role: "assistant", content: [{ type: "toolCall", id, name: "ask", arguments: { i: "Asking", html } }] } });
		writeFileSync(transcript, `${[ask("ask-1", `<form><p>Which token scheme?</p><label><input type="radio" name="t" value="a" checked> Single-use tokens</label><label><input type="radio" name="t" value="b"> ${LONG_OPTION}</label><script>alert(1)</script></form>`),
			ask("ask-2", "<form><p>Rotate the keys now or later?</p></form>")].join("\n")}\n`);
		writeFileSync(ompFile, JSON.stringify({ id: "s-r5", file: transcript }));
		writeFileSync(join(runs, "r5.json"), JSON.stringify({ runId: "r5", id: "w2", role: "generator", title: "w2", state: "running", start: NOW - 60_000, stateFile, inboxFile: inbox, ompFile, ompSession: "s-r5" }));
		writeFileSync(stateFile, JSON.stringify(reported()));
		writeFileSync(inbox, "");
		const acked = new Set(), answers = () => readFileSync(inbox, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l).answer).filter(Boolean);
		const responder = setInterval(() => { for (const a of answers()) if (!acked.has(a.id)) { acked.add(a.id); appendFileSync(`${inbox}.answers`, `${JSON.stringify({ id: a.id, ok: true })}\n`); } }, 50);
		cleanup.push(() => clearInterval(responder));
	}
	const projects = [{ id: ID, name: "ballast", slots: 2, host: "headless", added: "x", shown: "ballast", path: repo, status: "ok", why: null, intent: null }];
	let gone = new Set();
	const asked = (id, title, body) => ({ id, uid: `u-${id}`, title, question: { body, author: "generator", at: new Date(NOW - 5 * 60_000).toISOString() }, hold: "0123456789abcdef" });
	const extra = (r) => !work ? r : { ...r,
		waiting: [asked("n601", "Restore windows after a crash", "Which window wins?"), asked("w4", "Build the recovery form", "Which fields?"),
			{ id: "kn1", uid: "u-kn1", title: "Pick the focus order", question: null, why: "proposes a change to AGENTS.md", proposal: { files: ["AGENTS.md"], diff: "-old\n+older\n", digest: "a".repeat(64), branch: "kn1-order", by: "generator" } }],
		status: { ...r.status, run: 171, boost: { slots: 3, starts: [{ id: "w1", role: "generator" }], waits: [], plan: "fedcba9876543210" },
			active: [...r.status.active, { runId: "r4", id: "w3", role: "generator", title: "w3", state: "running", start: NOW - 60_000, tab: "10", scope: "r1a" }],
			runs: [{ id: "r1a", kind: "issue", issue: "w3", revision: 2, paused: false, stopping: false, models: { generator: null, evaluator: null }, plan: { base: "main" } }] } };
	const read = () => {
		const r = extra(ballastRepo(issueTree)), g = !guided ? r : { ...r,
			waiting: [...r.waiting, { id: "appr", uid: "u-appr", title: "Approve the recovery email template", question: { body: "Plan WEB-9 with me.", author: "roundhouse", at: new Date(NOW - 60_000).toISOString() }, hold: "fedcba9876543210", source: "WEB-9" }],
			status: { ...r.status, active: [...r.status.active, { runId: "r5", id: "w2", role: "generator", title: "w2", state: "running", start: NOW - 60_000, tab: "11", reported: reported() }] } };
		return { ...g, issues: g.issues.filter((i) => !gone.has(i.id)), ...(stopped && { status: { ...g.status, running: false, active: [] } }) };
	};
	// restart: the daemon replaced by another instance serving the same rows (a reconnect, read afresh)
	const serve = async (instance) => {
		const views = makeViews({
			instance, env, poll: 3_600_000,
			list: async () => ({ revision: 1, projects }),
			loops: async () => ({ loops: [{ id: ID, desired: { revision: 1, run: true, mode: "continuous", paused: false }, observed: { stale: false, act: "running", alive: true } }] }),
			read: async () => read(), act: async () => ({}),
		});
		const d = await startDaemon({ env, release: "1.0.0", instance, methods: { ...views.methods, "projects.list": { access: "read", run: () => ({ revision: 1, projects }) } } });
		expect(d.code).toBe(0);
		await views.start();
		let up = true;
		const stop = async () => { if (up) { up = false; views.close(); await d.stop(); } };
		cleanup.push(stop);
		return { views, stop };
	};
	let daemon = await serve("aaaaaaaa-0000-4000-8000-000000000001");
	const open = async (cols, rows, { args = ["project", "ballast"], ...o } = {}) => {
		const t = await pty([...argv, ...args], { cols, rows, env, ...o });
		cleanup.push(() => t.close());
		return t;
	};
	// drop: the issues the next read leaves out (a selection disappearing under the view); member: change the registry's
	// entry for ballast, then refresh (a path another project took, a missing checkout, a relocation)
	return { home, repo, state, kata, open, repoOf, env, release, drop: async (...ids) => { gone = new Set(ids); await daemon.views.refresh(ID); },
		ask: (id) => { live.ask = id; writeFileSync(stateFile, JSON.stringify(reported())); }, reread: () => daemon.views.refresh(ID),
		answers: () => readFileSync(inbox, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l).answer),
		member: async (o) => { projects[0] = { ...projects[0], ...o }; await daemon.views.refresh(ID); },
		restart: async () => { await daemon.stop(); daemon = await serve("bbbbbbbb-0000-4000-8000-000000000002"); } };
}

const shot = (t, name) => { const dir = process.env.TUI_SHOTS; if (dir) { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, `${name}.txt`), `${t.screen()}\n`); } };
// ask-1's second option: long enough to wrap over several lines, its last word the proof it is shown whole
const LONG_OPTION = `Keep the current session tokens and rotate them only when a person signs out from every device they own, ${"then audit the rotation log once a week ".repeat(4)}zz-option-end`;
// The focused selection's line, after its mark.
const chosen = (t) => t.screen().split("\n").find((l) => l.includes("▌") && !/▌(Tree|List|Board|Graph|Inspector|Queue|Needs you|Request)/.test(l))?.split("▌")[1] ?? "";
// ↓ (or ↑) until the focused selection reads text (the Graph's cards are in reading order).
async function downTo(t, text, key = KEY.down, max = 30) {
	for (let i = 0; i < max && !chosen(t).includes(text); i++) {
		const before = chosen(t);
		await t.send(key, 20);
		// each move drawn before the next is read: a move still unread under load would carry the selection past the text
		await t.waitFor(() => chosen(t) !== before, 10_000).catch(() => {});
	}
	expect(chosen(t)).toContain(text);
}
// A lone Esc and the key after it, read together, are one Alt+key: a terminal can't tell them apart, and the views bind
// no Alt keys, so the Esc is lost (the draft case once typed its c into the open dialog). Each Esc is seen done first.
async function esc(t, done) {
	await t.send(KEY.esc);
	await t.waitFor(done);
}

describe("roundhouse project: browse, inspect and edit issues", () => {
	test("wide: inspect, comment with a kept draft, label, a stale publication refused, a cycle refused on the Graph, a disappearing selection", async () => {
		const w = await world(), t = await w.open(140, 42);
		await t.waitFor("Window restoration");
		shot(t, "wide-tree");
		await t.send(KEY.down);
		await t.waitFor(() => chosen(t).includes("Restore windows after a crash"));
		await t.send(KEY.tab);
		await t.waitFor("Which window wins?"); // its detail, read through `roundhouse issue n601 --json`
		expect(t.screen()).toContain("[Issue]");
		shot(t, "wide-inspector");
		await t.send(RIGHT);
		await t.waitFor("No comments yet");
		await t.send("c");
		await t.send("Looks right");
		await t.send(KEY.enter);
		await t.send("second line");
		await t.waitFor("second line█");
		shot(t, "wide-comment");
		await t.send(KEY.tab);
		await t.send(KEY.enter);
		await t.waitFor("Posted your comment on n601.");
		expect(w.kata.read().writes).toContainEqual(["comment", "n601", "Looks right\nsecond line", null]);
		await t.waitFor("you · "); // read again after the post
		shot(t, "wide-comments");

		// a draft stays with its issue while another is inspected: each step's selection, dialog and draft seen before
		// the next, and what has no lone Esc sent as one write (fast input)
		await t.send(KEY.tab); // back to the list
		await t.waitFor((s) => s.includes("│▌Tree") && chosen(t).includes("Restore windows after a crash"));
		await t.send(`${KEY.down}cdraft for lay`);
		await t.waitFor((s) => s.includes("Comment on lay") && s.includes("draft for lay█")); // the text field has the focus
		await esc(t, (s) => !s.includes("Comment on lay"));
		expect(chosen(t)).toContain("Session layout");
		await t.send(`${KEY.up}c`);
		await t.waitFor("Comment on n601"); // the dialog names its issue: the selection moved back
		expect(t.screen()).not.toContain("draft for lay"); // n601's own draft: empty, the posted one gone
		await esc(t, (s) => !s.includes("Comment on n601"));
		await t.send(`${KEY.down}c`);
		await t.waitFor((s) => s.includes("Comment on lay") && s.includes("draft for lay█"));
		await esc(t, (s) => !s.includes("Comment on lay"));

		await t.send("l");
		await t.send("docs");
		await t.waitFor("Enter adds “docs”");
		await t.send(KEY.enter);
		await t.waitFor("Added label docs to lay.");
		expect(w.kata.read().writes).toContainEqual(["label", "add", "lay", "docs"]);

		// publication: the shown rev goes stale under the open editor, the save is refused and the draft stays
		await t.send(KEY.up);
		await t.send(KEY.up);
		await t.waitFor(() => chosen(t).includes("Window restoration"));
		await t.send(KEY.tab); // into the inspector: ← back to its Issue tab, then Tab back to the list
		await t.send(LEFT);
		await t.send(KEY.tab);
		await t.waitFor("Merge each issue into main"); // its publication summary
		await t.send("p");
		await t.waitFor("Publication of win");
		await t.send(KEY.down);
		await t.send(RIGHT);
		await t.waitFor("‹ merge ›");
		w.kata.change((s) => { const i = s.issues.find((x) => x.short_id === "win"); i.metadata = { ...i.metadata, "publication.publish": "merge-request" }; });
		await t.send(KEY.enter);
		await t.waitFor("changed since it was shown");
		expect(t.screen()).toContain("‹ merge ›"); // the draft is kept
		shot(t, "wide-publication-stale");
		expect(w.kata.read().writes.filter((x) => x[0] === "meta")).toEqual([]);
		await esc(t, (s) => !s.includes("Publication of win"));

		// Graph: Release preparation already waits for Keyboard navigation, so the reverse link would close a cycle
		await t.send("v");
		await t.send(LEFT);
		await t.send(KEY.enter);
		await t.waitFor("▌Graph");
		await downTo(t, "Release preparation");
		await t.send("L");
		await downTo(t, "Keyboard navigation", KEY.up);
		await t.send(KEY.enter);
		await t.waitFor("Add dependency");
		await t.waitFor("That would make a cycle");
		shot(t, "wide-graph-link");
		await t.send(KEY.enter);
		await t.settle(300);
		expect(w.kata.read().writes.filter((x) => x[0] === "edit")).toEqual([]);
		await esc(t, (s) => !s.includes("Add dependency"));
		await t.send("v");
		await t.send(RIGHT);
		await t.send(KEY.enter); // Tree again

		// the issue a dialog is open on leaves the list: the dialog closes, its draft stays
		await t.send("/");
		await t.send("launch performance");
		await t.send(KEY.enter);
		await t.waitFor(() => chosen(t).includes("Check launch performance"));
		await t.send("c");
		await t.send("halfway");
		await w.drop("perf");
		await t.waitFor("perf is no longer in the list: its dialog closed; your draft is kept.");
		shot(t, "wide-disappeared");
		await t.send("/");
		await esc(t, (s) => s.includes("· / search")); // clears the search
		await t.send("v");
		await t.send(RIGHT);
		await t.send(RIGHT);
		await t.send(KEY.enter);
		await t.waitFor("▌Board");
		await t.waitFor(/In progress · 3/); // lanes side by side
		await t.send(RIGHT); // to the next lane
		shot(t, "wide-board");
		await t.send("q");
		expect(await t.exited).toBe(0);
	}, 60_000);

	test("a comment dialog keeps its issue and draft from wide to narrow to wide, and posts to that issue", async () => {
		const w = await world(), t = await w.open(140, 42);
		await t.waitFor("Window restoration");
		await t.send(KEY.down);
		await t.waitFor(() => chosen(t).includes("Restore windows after a crash"));
		await t.send("c");
		await t.send("kept through resizes");
		await t.waitFor("kept through resizes█");
		await t.resize(90, 30); // narrow: the list alone, the dialog over it
		await t.waitFor((s) => s.includes("Comment on n601") && s.includes("kept through resizes█") && !s.includes("Inspector"));
		shot(t, "narrow-comment-resized");
		await t.resize(140, 42);
		await t.waitFor((s) => s.includes("Inspector") && s.includes("Comment on n601") && s.includes("kept through resizes█"));
		await t.send(KEY.tab);
		await t.send(KEY.enter);
		await t.waitFor("Posted your comment on n601.");
		expect(w.kata.read().writes.filter((x) => x[0] === "comment")).toEqual([["comment", "n601", "kept through resizes", null]]);
		await t.send("q");
		expect(await t.exited).toBe(0);
	}, 60_000);

	test("a daemon restart under an open dialog: the same rows and selection, the draft kept, and the post goes to the dialog's issue", async () => {
		const w = await world(), t = await w.open(140, 42);
		await t.waitFor("Window restoration");
		await t.send(KEY.down);
		await t.waitFor(() => chosen(t).includes("Restore windows after a crash"));
		const rows = t.screen().split("\n").filter((l) => l.includes("│")).map((l) => l.slice(0, 50)); // the list's side
		await t.send("c");
		await t.send("across a restart");
		await t.waitFor("across a restart█");
		await w.restart();
		await t.waitFor((s) => s.includes("The daemon restarted; this view was read afresh.") && !s.includes("Offline: "));
		expect(t.screen()).toContain("Comment on n601");
		expect(t.screen()).toContain("across a restart█");
		shot(t, "wide-comment-restarted");
		await esc(t, (s) => !s.includes("Comment on n601") && chosen(t).includes("Restore windows after a crash")); // the dialog closes, its draft kept: the list under it is as it was
		expect(t.screen().split("\n").filter((l) => l.includes("│")).map((l) => l.slice(0, 50))).toEqual(rows);
		await t.send("c");
		await t.waitFor("across a restart█");
		await t.send(KEY.tab);
		await t.send(KEY.enter);
		await t.waitFor("Posted your comment on n601.");
		expect(w.kata.read().writes.filter((x) => x[0] === "comment")).toEqual([["comment", "n601", "across a restart", null]]);
		await t.send("q");
		expect(await t.exited).toBe(0);
	}, 60_000);

	test("Enter on a Dashboard Needs you row opens that request selected in its Project's Needs you; Back returns to the row", async () => {
		const w = await world({ work: true }), t = await w.open(140, 42, { args: ["dashboard"] });
		await t.waitFor("Proposal: kn1");
		await t.send(KEY.tab); // Needs you
		await downTo(t, "kn1"); // the last of three: not the row a fresh list would select
		await t.send(KEY.enter);
		await t.waitFor((s) => s.includes("Project · ballast") && s.includes("[3 Needs you") && chosen(t).includes("Pick the focus order"));
		shot(t, "dashboard-need-opened");
		await t.send(KEY.esc);
		await t.waitFor("Roundhouse · Dashboard");
		expect(chosen(t)).toContain("kn1");
		await t.send("q");
		expect(await t.exited).toBe(0);
	}, 60_000);

	test("a comment's late answer, after Esc and a newer edit of the same draft, keeps the newer text and its dialog", async () => {
		const w = await world(), t = await w.open(140, 42);
		await t.waitFor("Window restoration");
		await t.send(KEY.down);
		await t.waitFor(() => chosen(t).includes("Restore windows after a crash"));
		w.kata.hold();
		await t.send("c");
		await t.send("first");
		await t.waitFor("first█");
		await t.send(KEY.tab);
		await t.send(KEY.enter);
		await t.waitFor("Working…");
		await t.send(KEY.esc); // the post still runs
		await t.waitFor(() => !t.screen().includes("Working…"));
		await t.send("c");
		await t.waitFor("first█");
		await t.send(" more");
		await t.waitFor("first more█");
		w.kata.release();
		await t.waitFor("Posted your comment on n601.");
		expect(w.kata.read().writes).toEqual([["comment", "n601", "first", null]]);
		expect(t.screen()).toContain("first more█"); // the newer draft and its dialog stay, not busy
		expect(t.screen()).not.toContain("Working…");
		await esc(t, (s) => !s.includes("first more█"));
		await t.send("c");
		await t.waitFor("first more█"); // kept after the dialog closed and reopened too
		await esc(t, (s) => !s.includes("first more█"));
		await t.send("q");
		expect(await t.exited).toBe(0);
	}, 60_000);

	test("narrow: the inspector is a page, the Board stacks, the Graph is an outline; long titles end with …", async () => {
		const w = await world(), t = await w.open(80, 24);
		await t.waitFor("Window restoration");
		await downTo(t, "Retain split ratios");
		expect(chosen(t)).toMatch(/Retain split ratios across d.*… +Held back/); // a 300-character title, end-cut
		shot(t, "narrow-tree");
		await t.send(KEY.enter);
		await t.waitFor("Inspector · Esc returns to the list");
		await t.waitFor("Retain split ratios across display changes, Retain split ratios"); // the inspector wraps it whole
		shot(t, "narrow-inspector");
		await esc(t, (s) => !s.includes("Inspector · Esc returns to the list"));
		await t.send("v");
		await t.send(RIGHT);
		await t.send(RIGHT);
		await t.send(KEY.enter);
		await t.waitFor("▌Board");
		await t.waitFor(/In progress · \d/);
		shot(t, "narrow-board");
		await t.send("v");
		await t.send(RIGHT);
		await t.send(KEY.enter);
		await t.waitFor("▌Graph");
		await t.waitFor("└──▶");
		shot(t, "narrow-graph");
		await t.send("q");
		expect(await t.exited).toBe(0);
		expect(w.kata.read().writes).toEqual([]);
	}, 60_000);

	// A long description (first and last paragraphs named, 70 numbered between) read with the documented keys: the offset
	// survives a feed update, the help sheet and a resize, and a different issue starts at its top.
	for (const [cols, rows] of [[80, 24], [140, 42]]) {
		test(`${cols}×${rows}: the inspector scrolls by line, page and Home/End, and stays put through updates`, async () => {
			const w = await world();
			w.kata.change((s) => { for (const i of s.issues) i.body = [`FIRST ${i.short_id}`, ...Array.from({ length: 70 }, (_, n) => `Paragraph ${String(n + 1).padStart(2, "0")} of ${i.short_id}.`), `LAST ${i.short_id}`].join("\n\n"); });
			const t = await w.open(cols, rows);
			const PGDN = "\x1b[6~", PGUP = "\x1b[5~", HOME = "\x1b[H", END = "\x1b[F";
			const rowOf = (text) => t.screen().split("\n").findIndex((l) => l.includes(text));
			const para = () => /Paragraph (\d\d) of lay/.exec(t.screen())?.[1];
			const refresh = async (...ids) => { const before = t.line(" issues"); await w.drop(...ids); await t.waitFor(() => t.line(" issues") !== before); await t.settle(300); };
			await t.waitFor("Window restoration");
			await downTo(t, "Session layout");
			await t.send(KEY.enter);
			await t.waitFor("FIRST lay");
			expect(t.screen()).not.toContain("LAST lay");

			await t.send(PGDN);
			await t.waitFor((s) => !s.includes("FIRST lay"));
			const p = para(), at = rowOf(`Paragraph ${p} of lay`);
			expect(Number(p)).toBeGreaterThanOrEqual(1); // a page past the title: at 80×24 the list row above leaves it at paragraph 1
			await refresh("chk"); // a feed update redraws the page: same place
			expect([para(), rowOf(`Paragraph ${p} of lay`)]).toEqual([p, at]);
			await t.send("?");
			await t.waitFor("quit: loops and sessions keep running");
			await t.send("?");
			await t.waitFor((s) => !s.includes("quit: loops and sessions keep running"));
			expect([para(), rowOf(`Paragraph ${p} of lay`)]).toEqual([p, at]);
			await t.send(PGUP);
			await t.waitFor("FIRST lay");

			await t.send(END);
			await t.waitFor("LAST lay");
			const last = rowOf("LAST lay");
			await refresh("chk", "guide");
			expect(rowOf("LAST lay")).toBe(last);
			await t.send(HOME);
			await t.waitFor("FIRST lay");
			const top = rowOf("FIRST lay");
			for (let i = 0; i < 3; i++) await t.send(KEY.down, 30);
			await t.waitFor(() => rowOf("FIRST lay") === top - 3);
			for (let i = 0; i < 3; i++) await t.send(KEY.up, 30);
			await t.waitFor(() => rowOf("FIRST lay") === top);
			// Keys inside one frame (one write: each redraws before the box it moved is laid out) keep every move, also with a
			// feed update between them and End's position as the base.
			await t.send(KEY.down.repeat(3), 0);
			await t.waitFor(() => rowOf("FIRST lay") === top - 3);
			await t.send(KEY.up.repeat(3), 0);
			await t.waitFor(() => rowOf("FIRST lay") === top);
			await t.send(KEY.down.repeat(3), 0);
			await w.drop("chk");
			await t.send(KEY.down.repeat(2), 0);
			await t.waitFor(() => rowOf("FIRST lay") === top - 5);
			await t.send(END + KEY.up.repeat(2), 0);
			await t.waitFor(() => rowOf("LAST lay") === last + 2);

			await t.send(END);
			await t.waitFor("LAST lay");
			await t.resize(cols + 20, rows + 6); // wider and taller: still at the end, within the content
			await t.waitFor("LAST lay");
			expect(t.screen()).not.toContain("FIRST lay");
			await t.send(HOME); // a burst across a resize back keeps its moves too
			await t.waitFor("FIRST lay");
			await t.send(KEY.down.repeat(3), 0);
			await t.resize(cols, rows);
			await t.send(KEY.down, 0);
			await t.waitFor(() => rowOf("FIRST lay") === top - 4);

			await esc(t, (s) => s.includes("▌Tree")); // another issue starts at its top, and so does this one when it comes back
			await t.send(KEY.down);
			await t.send(KEY.enter);
			await t.waitFor(/FIRST (?!lay)\w+/);
			await esc(t, (s) => s.includes("▌Tree"));
			await t.send(KEY.up);
			await t.send(KEY.enter);
			await t.waitFor("FIRST lay");
			await t.send("q");
			expect(await t.exited).toBe(0);
		}, 60_000);
	}

	test("a swapped path is refused at the command, a missing checkout before it, and the draft posts once the project is relocated", async () => {
		const w = await world(), t = await w.open(140, 42);
		await t.waitFor("Window restoration");
		await t.send(KEY.down);
		await t.waitFor(() => chosen(t).includes("Restore windows after a crash"));
		await t.send("c");
		await t.send("for ballast only");
		await t.send(KEY.tab);
		// another project, whose kata knows the same short ids, now sits where ballast's view says its checkout is
		const other = join(w.home, "other");
		mkdirSync(other);
		await w.repoOf(other, OTHER);
		await w.member({ path: other });
		// the path isn't drawn: an issue leaving in the next read shows the view has the new path before Enter sends
		const before = t.line(" issues");
		await w.drop("chk");
		await t.waitFor(() => t.line(" issues") !== before);
		await t.send(KEY.enter);
		await t.waitFor("then try again. Nothing was read or changed."); // the CLI's refusal, wrapped in the dialog
		expect(t.screen()).toContain(`/other is project ${OTHER.slice(0, 14)}`);
		expect(t.screen()).toContain(`now, not ${ID.slice(0, 24)}`);
		expect(t.screen()).toContain("for ballast only"); // the dialog and its draft stay
		shot(t, "wide-swapped");
		await w.member({ status: "missing", why: `${other} holds project ${OTHER}` });
		await t.waitFor("Missing:");
		await t.send(KEY.enter);
		await t.waitFor("Its checkout is missing");
		expect(w.kata.read().writes).toEqual([]);
		// ballast's checkout moved; the registry points at it and the view is read afresh
		const moved = join(w.home, "ballast-moved");
		renameSync(w.repo, moved);
		await w.member({ path: moved, status: "ok", why: null });
		await t.waitFor(() => !t.screen().includes("Missing:"));
		await t.send(KEY.enter);
		await t.waitFor("Posted your comment on n601.");
		expect(w.kata.read().writes).toEqual([["comment", "n601", "for ballast only", null]]);
		await t.send("q");
		expect(await t.exited).toBe(0);
	}, 60_000);

	test("reads the command refused at a swapped path are read afresh once the project is relocated, with no edit to the issue", async () => {
		const w = await world(), t = await w.open(140, 42);
		await t.waitFor("Window restoration");
		// another project now sits where ballast's view says its checkout is, before any issue is read
		const other = join(w.home, "other");
		mkdirSync(other);
		await w.repoOf(other, OTHER);
		await w.member({ path: other });
		const before = t.line(" issues");
		await w.drop("chk"); // an issue leaving in the next read shows the view has the new path
		await t.waitFor(() => t.line(" issues") !== before);
		await t.send(KEY.down);
		await t.waitFor(() => chosen(t).includes("Restore windows after a crash"));
		await t.waitFor("again. Nothing was read or changed."); // the CLI's refusal, wrapped in the inspector
		expect(t.screen()).toContain(`/other is project ${OTHER.slice(0, 14)}`);
		expect(t.screen()).not.toContain("Which window wins?");
		// ballast's checkout moved; only the registry changes: the issue is neither posted to nor edited
		const moved = join(w.home, "ballast-moved");
		renameSync(w.repo, moved);
		await w.member({ path: moved });
		await t.waitFor("Which window wins?"); // read afresh at the new path
		expect(t.screen()).not.toContain("Nothing was read or changed.");
		expect(w.kata.read().writes).toEqual([]);
		await t.send("q");
		expect(await t.exited).toBe(0);
	}, 60_000);

	test("Queue, Runs and Needs you: each dialog runs the real command on what it showed, and a refusal keeps it and its draft", async () => {
		const w = await world({ work: true }), t = await w.open(140, 42);
		await t.waitFor("3 of 3 regular slots busy · 1 manual worker"); // the Run's session is counted apart from the regular slots
		// Needs you: a replaced hold, an answered request and a changed patch, each refused by its command with the draft kept
		await t.send("3");
		await t.waitFor("Question · Restore windows after a crash");
		shot(t, "wide-needs");
		await t.send("a");
		await t.waitFor("Reply to n601");
		await t.send("Newest wins");
		await t.send(KEY.tab);
		await t.send(KEY.enter);
		await t.waitFor("asks something else now than what you replied to");
		expect(t.screen()).toContain("Newest wins");
		shot(t, "wide-needs-hold-changed");
		await esc(t, (s) => !s.includes("Reply to n601"));
		await t.send("a");
		await t.waitFor("Newest wins"); // the draft outlives the dialog
		await esc(t, (s) => !s.includes("Reply to n601"));
		await downTo(t, "Build the recovery form");
		await t.send("a");
		await t.send("All of them");
		await t.send(KEY.tab);
		await t.send(KEY.enter);
		await t.waitFor("w4 isn't waiting on you");
		await esc(t, (s) => !s.includes("Reply to w4"));
		await downTo(t, "Pick the focus order");
		await t.send("a");
		await t.waitFor("Approve applies patch aaaaaaaaaaaa");
		await t.send(KEY.tab);
		await t.send(KEY.tab); // the reason field, Reject, then Approve
		await t.send(KEY.enter);
		await t.waitFor("proposal changed since the patch you reviewed");
		shot(t, "wide-needs-patch-changed");
		await esc(t, (s) => !s.includes("Approve applies patch"));
		expect(chosen(t)).toContain("Pick the focus order"); // focus is back on the request

		// Queue: the Run apart from the slots, a boost the loop no longer offers, Run controls on an owner that left
		await t.send("2");
		await t.waitFor("Capacity boost on offer: 1 more could start now (3 → "); // cut by the list's width; the dialog says it whole
		await t.waitFor("Running · 1 session running · outside the regular slots"); // the selected Run's issue, in the inspector
		expect(chosen(t)).toContain("Create single-use recovery tokens · Running");
		shot(t, "wide-queue");
		await t.send("b");
		await t.waitFor("Add 1 to ballast?");
		await t.send(KEY.down);
		await t.send(KEY.enter);
		await t.waitFor("No slots added: no loop is running.");
		shot(t, "wide-queue-boost-refused");
		await esc(t, (s) => !s.includes("Add 1 to ballast?"));
		await t.send("R");
		await t.waitFor("Run of w3");
		await t.send(KEY.enter); // Pause, on revision 2 under loop run 171
		await t.waitFor("Run r1a not changed");
		shot(t, "wide-queue-run-refused");
		await esc(t, (s) => !s.includes("Run of w3"));
		await t.send("q");
		expect(await t.exited).toBe(0);
		expect(w.kata.read().writes).toEqual([]);

		const n = await w.open(80, 24);
		await n.waitFor("Window restoration");
		await n.send("2");
		await n.waitFor("Up next · 2");
		shot(n, "narrow-queue");
		await n.send("3");
		await n.send(KEY.enter);
		await n.waitFor("Request · Esc returns to the list");
		shot(n, "narrow-request");
		await esc(n, (s) => !s.includes("Request · Esc returns to the list"));
		await n.send("q");
		expect(await n.exited).toBe(0);
	}, 60_000);

	test("a Run start, a Run's control, a reply and an approval are refused at the command once another project holds the path, with nothing claimed or written there and each dialog kept; relocated, they reach the project's own checks", async () => {
		const w = await world({ work: true }), t = await w.open(140, 42);
		await t.waitFor("3 of 3 regular slots busy · 1 manual worker");
		await t.send("R"); // the Run dialog of win, opened while ballast's view still names its own checkout
		await t.waitFor("Start an epic Run of win");
		// another project, whose kata knows the same short ids, now sits where ballast's view says its checkout is
		const other = join(w.home, "other");
		mkdirSync(other);
		const otherState = await w.repoOf(other, OTHER);
		await w.member({ path: other });
		const before = t.line(" issues");
		await w.drop("chk");
		await t.waitFor(() => t.line(" issues") !== before);
		// the dialog's own text, whitespace dropped: the refusal wraps at the dialog's width
		const dialog = () => {
			const ls = t.screen().split("\n"), top = ls.findIndex((l) => l.indexOf("┌─ ") > 0), c = ls[top]?.indexOf("┌─ ") ?? -1, e = ls[top]?.indexOf("┐", c) ?? -1;
			const end = ls.findIndex((l, i) => i > top && l[c] === "└");
			return top < 0 ? "" : ls.slice(top, end).map((l) => l.slice(c + 1, e)).join("").replace(/\s/g, "");
		};
		const refused = async (draft) => { // the CLI's refusal, wrapped in the dialog, which stays with what was typed
			await t.waitFor("then try again.");
			expect(dialog()).toMatch(new RegExp(`otherisproject${OTHER}(now)?,not${ID}:itscheckoutmovedorwasreplaced\\.`));
			if (draft) expect(dialog()).toContain(draft.replace(/\s/g, ""));
		};
		// Esc, then the dialog gone before the next key: an Esc and a key read together would be one Alt-key
		const close = async () => { await t.send(KEY.esc); await t.waitFor(() => dialog() === ""); };
		await t.send(KEY.enter);
		await refused("Start an epic Run of win");
		expect(dialog()).toContain("Nothingwasstartedorchanged.");
		shot(t, "wide-swapped-run");
		await close();
		// the Run's controls, a reply and an approval, each opened on what the view showed
		await t.send("2");
		await t.waitFor("Running · 1 session running · outside the regular slots");
		await t.send("R");
		await t.waitFor("Run of w3");
		await t.send(KEY.enter);
		await refused("Run of w3");
		await close();
		await t.send("3");
		await t.waitFor("Question · Restore windows after a crash");
		await t.send("a");
		await t.send("Newest wins");
		await t.send(KEY.tab);
		await t.send(KEY.enter);
		await refused("Newest wins");
		expect(dialog()).toContain("Nothingwasposted.");
		await close();
		await downTo(t, "Pick the focus order");
		await t.send("a");
		await t.waitFor("Approve applies patch aaaaaaaaaaaa");
		await t.send(KEY.tab);
		await t.send(KEY.tab);
		await t.send(KEY.enter);
		await refused("Approve applies patch aaaaaaaaaaaa");
		shot(t, "wide-swapped-approve");
		// nothing reached the other project, nor ballast: no kata write, no Run, boost, reply, approval or main commit
		expect(w.kata.read().writes).toEqual([]);
		for (const dir of [otherState, w.state]) expect(readdirSync(dir).filter((n) => n !== "project.json" && n !== "proposals")).toEqual([]);
		expect((await runCommand(["git", "rev-list", "--count", "main"], { cwd: other })).out.trim()).toBe("1");
		expect(readdirSync(proposalsDir(w.state))).toEqual(["kn1.json"]);

		// ballast's checkout moved; the registry points at it: the same dialog reaches ballast's own checks
		const moved = join(w.home, "ballast-moved");
		renameSync(w.repo, moved);
		const shown = t.line(" issues");
		await w.member({ path: moved });
		await w.drop("chk", "perf"); // an issue leaving in the same read shows the view has the moved path
		await t.waitFor(() => t.line(" issues") !== shown);
		await t.send(KEY.enter);
		await t.waitFor("proposal changed since the patch you reviewed");
		await close();
		await t.send("1");
		await t.waitFor("[1 Issues]");
		await t.send("R");
		await t.waitFor("Start an epic Run of win");
		await t.send(KEY.enter);
		await t.waitFor("No Run started:"); // past the checkout, the loop's own check: the Run was confirmed under loop run 171, and no loop runs now
		expect(dialog()).toContain("therepo'sloopchangedsince(yousawlooprun171;nolooprunsnow)");
		expect(dialog()).not.toContain("itscheckoutmovedorwasreplaced");
		expect(existsSync(join(w.state, "scopes"))).toBe(false);
		expect(w.kata.read().writes).toEqual([]);
		await close();
		await t.send("q");
		expect(await t.exited).toBe(0);
	}, 60_000);

	test("with no loop running and a saved tern host, R says why before anything is sent; with headless saved the Run dialog opens", async () => {
		const w = await world({ stopped: true });
		await w.member({ host: "tern" });
		const t = await w.open(140, 42);
		await t.waitFor("[1 Issues]");
		await t.send("R");
		await t.waitFor("its saved host is tern");
		shot(t, "wide-run-saved-tern");
		expect(t.screen()).not.toContain("Start an epic Run of win");
		expect(existsSync(join(w.state, "scopes"))).toBe(false);
		await w.member({ host: "headless" });
		let opened = false; // the view's next push carries the new host: R once it has arrived
		for (let i = 0; i < 10 && !opened; i++) { await t.send("R"); opened = await t.waitFor("Start an epic Run of win", 1_000).then(() => true, () => false); }
		expect(opened).toBe(true);
		await esc(t, (s) => !s.includes("Start an epic Run of win"));
		await t.send("q");
		expect(await t.exited).toBe(0);
		expect(w.kata.read().writes).toEqual([]);
	}, 60_000);

	for (const installed of ["none", "decoy"]) test(`installed, with ${installed === "none" ? "no" : "a decoy"} Bun on PATH: a read, an edit and a scoped Run run on the release's own Bun, and stay on that release after current switches`, async () => {
		const w = await world({ installed }), t = await w.open(140, 42), { release } = w;
		expect(Bun.which("bun", { PATH: w.env.PATH })).toBe(installed === "none" ? null : join(dirname(release.decoyRan), "bun"));
		await t.waitFor("Window restoration");
		await t.send(KEY.down);
		await t.waitFor(() => chosen(t).includes("Restore windows after a crash"));
		await t.send(KEY.tab);
		await t.waitFor("Which window wins?"); // the read: `roundhouse issue n601 --json`
		release.switchCurrent();
		expect((await runCommand([release.launcher, "--version"], { env: w.env })).code).toBe(1); // a new launch runs 2.0.0 now
		rmSync(release.otherRan);
		await t.send(RIGHT);
		await t.waitFor("No comments yet");
		await t.send("c");
		await t.send("Pinned");
		await t.send(KEY.tab);
		await t.send(KEY.enter);
		await t.waitFor("Posted your comment on n601."); // the edit
		expect(w.kata.read().writes).toContainEqual(["comment", "n601", "Pinned", null]);
		await t.send(KEY.tab); // back to the list
		await t.send(KEY.up);
		await t.waitFor(() => chosen(t).includes("Window restoration"));
		await t.send("R");
		await t.waitFor("Start an epic Run of win");
		await t.send(KEY.enter);
		await t.waitFor("No Run started:"); // the scoped Run reached the loop's own check of win (the fake kata answers no ready list)
		expect([existsSync(release.decoyRan), existsSync(release.otherRan)]).toEqual([false, false]);
		await esc(t, (s) => !s.includes("No Run started:"));
		await t.send("q");
		expect(await t.exited).toBe(0);
	}, 60_000);

	test("below 80×24 no key or paste reaches the hidden dialog; the draft and focus return at the floor, and one send follows", async () => {
		const w = await world(), t = await w.open(140, 42);
		await t.waitFor("Window restoration");
		await t.send(KEY.down);
		await t.waitFor(() => chosen(t).includes("Restore windows after a crash"));
		await t.send("c");
		await t.send("kept draft");
		await t.send(KEY.tab); // focus on Post
		await t.waitFor("▌[ Post ]");
		await t.resize(70, 20);
		await t.waitFor("needs at least 80×24 (now 70×20)");
		await t.send(KEY.enter); // the invisible Post
		await t.send("\x1b[200~pasted\x1b[201~", 150);
		await t.send("x");
		await t.send(KEY.esc);
		await t.settle(300);
		expect(w.kata.read().writes).toEqual([]);
		expect(t.screen()).not.toContain("Posted");
		await t.resize(140, 42);
		await t.waitFor("▌[ Post ]"); // the dialog, its draft and its focus as they were
		expect(t.screen()).toContain("kept draft");
		expect(t.screen()).not.toContain("pasted");
		await t.send(KEY.enter);
		await t.waitFor("Posted your comment on n601.");
		expect(w.kata.read().writes).toEqual([["comment", "n601", "kept draft", null]]);
		await t.resize(70, 20);
		await t.waitFor("needs at least 80×24");
		await t.send(KEY.ctrlC); // quit is kept below the floor
		expect(await t.exited).toBe(0);
	}, 60_000);

	test("a live agent question: an answer to the ask shown is sent once; one asked since is refused at the command with the draft kept; after a reread a repeated Enter sends nothing, and the old answer reaches the new ask only through Use your earlier answer, then Send", async () => {
		const w = await world({ work: true, guided: true }), t = await w.open(140, 42);
		await t.waitFor("Needs you 5");
		await t.send("3");
		await downTo(t, "Agent question · w2 · generator");
		await t.waitFor("Which token scheme?"); // its own words: the ask alone in its frame, no text before it
		await t.waitFor("○ Single-use tokens (preselected)");
		await t.waitFor("zz-option-end"); // the long option whole, wrapped
		expect(t.screen()).not.toContain("alert(1)");
		shot(t, "wide-live-question");
		await t.send("a");
		await t.waitFor("Answer w2's agent");
		await t.waitFor((s) => s.split("Answer w2's agent")[1]?.includes("Which token scheme?")); // the sheet shows the question it answers
		shot(t, "wide-live-sheet");
		await t.send("Use single-use tokens");
		w.ask("ask-2"); // the agent asks something else; the view still shows ask-1
		await t.send(KEY.tab);
		await t.send(KEY.enter);
		await t.waitFor("Nothing was sent."); // the command: w2's agent asks something else now
		expect(t.screen()).toContain("Use single-use tokens");
		expect(w.answers()).toEqual([]);
		shot(t, "wide-live-refused");
		await w.reread();
		await t.waitFor("Its agent asks something else now: Enter reads it again");
		await t.waitFor("Rotate the keys now or later?"); // the request pane reads the new ask
		await t.waitFor((s) => !s.includes("Which token scheme?")); // the replaced one is shown nowhere
		await t.send(KEY.enter);
		await t.waitFor("Its agent asks something else now than");
		await t.waitFor((s) => s.split("Answer w2's agent")[1]?.includes("Rotate the keys now or later?")); // the sheet shows the ask the answer goes to
		await t.waitFor("Use your earlier answer"); // the old answer kept apart; the field is the new ask's, empty
		await t.send(KEY.enter); // a second Enter: a new line in the empty field, nothing sent
		await t.send(KEY.tab);
		await t.send(KEY.enter);
		await t.waitFor("Type an answer first.");
		expect(w.answers()).toEqual([]);
		await t.send(KEY.tab);
		await t.waitFor("▌[ Use your earlier answer ]");
		await t.send(KEY.enter);
		await t.waitFor((s) => !s.includes("Use your earlier answer")); // moved into the field
		await t.send(KEY.tab);
		await t.send(KEY.enter);
		await t.waitFor("Answered w2's agent.");
		expect(w.answers()).toMatchObject([{ ask: "ask-2", text: "Use single-use tokens", generation: "g1" }]);
		await t.send("q");
		expect(await t.exited).toBe(0);
		expect(w.answers()).toHaveLength(1);
	}, 60_000);

	// 30 lines, every third a word too wide for the field and every line some double-width text: only a scroll box holds it at 80×24
	const LONG_DRAFT = Array.from({ length: 30 }, (_, i) => `draft-line-${String(i + 1).padStart(2, "0")} ${i % 3 ? "漢字テスト" : `${"字".repeat(40)}wide`}`).join("\n");
	const PGDN = "\x1b[6~", HOME = "\x1b[H", END = "\x1b[F";

	test("a long pasted comment at 80×24 keeps the caret, Post, Cancel and the way out on the sheet through scrolls and resizes; Cancel sends nothing, one Post sends it whole", async () => {
		const w = await world(), t = await w.open(80, 24);
		await t.waitFor("Window restoration");
		await downTo(t, "Restore windows after a crash");
		await t.send("c");
		await t.waitFor("Comment on n601");
		await t.send(`\x1b[200~${LONG_DRAFT}\x1b[201~`, 150);
		const controls = (s) => s.includes("[ Post ]") && s.includes("[ Cancel ]") && s.includes("Esc closes");
		await t.waitFor((s) => controls(s) && s.includes("draft-line-30 漢字テスト█"));
		expect(t.screen()).not.toContain("draft-line-01");
		shot(t, "narrow-comment-long");
		await t.send(HOME); // the draft's first line, the buttons still there
		await t.waitFor((s) => controls(s) && s.includes("draft-line-01") && !s.includes("draft-line-30"));
		await t.send(PGDN);
		await t.waitFor((s) => controls(s) && !s.includes("draft-line-01"));
		await t.send(END);
		await t.waitFor((s) => controls(s) && s.includes("draft-line-30 漢字テスト█"));
		await t.send(HOME);
		await t.waitFor((s) => s.includes("draft-line-01"));
		await t.resize(70, 20);
		await t.waitFor("needs at least 80×24 (now 70×20)");
		await t.send(KEY.enter, 300); // below the floor: heard by nothing
		await t.resize(80, 24);
		await t.waitFor((s) => controls(s) && s.includes("draft-line-30 漢字テスト█")); // a new size shows the caret again
		await t.resize(100, 30);
		await t.waitFor((s) => controls(s) && s.includes("draft-line-30 漢字テスト█"));
		await t.resize(80, 24);
		await t.send(KEY.tab);
		await t.send(KEY.tab);
		await t.waitFor("▌[ Cancel ]");
		await t.send(KEY.enter);
		await t.waitFor((s) => !s.includes("Comment on n601"));
		expect(w.kata.read().writes).toEqual([]);
		await t.send("c");
		await t.waitFor((s) => controls(s) && s.includes("draft-line-30")); // cancelled, not lost
		await t.send(KEY.tab);
		await t.waitFor("▌[ Post ]");
		await t.send(KEY.enter);
		await t.waitFor("Posted your comment on n601.");
		expect(w.kata.read().writes).toEqual([["comment", "n601", LONG_DRAFT, null]]);
	}, 60_000);

	test("a long pasted reply at 80×24: the request, Reply, a refusal and the way out stay on the sheet, the draft kept", async () => {
		const w = await world({ work: true }), t = await w.open(80, 24);
		await t.waitFor("Window restoration");
		await t.send("3");
		await t.waitFor("Restore windows after a crash");
		await t.send("a");
		await t.waitFor("Reply to n601");
		await t.send(`\x1b[200~${LONG_DRAFT}\x1b[201~`, 150);
		const controls = (s) => s.split("Reply to n601")[1]?.includes("Which window wins?") && s.includes("[ Reply ]") && s.includes("Esc closes");
		await t.waitFor((s) => controls(s) && s.includes("draft-line-30 漢字テスト█"));
		shot(t, "narrow-reply-long");
		await t.send(KEY.tab);
		await t.waitFor("▌[ Reply ]");
		await t.send(KEY.enter);
		await t.waitFor((s) => controls(s) && s.includes("asks something else now than what you replied to")); // the hold changed: refused, shown
		shot(t, "narrow-reply-long-refused");
		await t.send(HOME);
		await t.waitFor((s) => controls(s) && s.includes("draft-line-01"));
		await esc(t, (s) => !s.includes("Reply to n601"));
		await t.send("a");
		await t.waitFor((s) => controls(s) && s.includes("draft-line-30")); // the draft outlives the dialog
		expect(w.kata.read().writes).toEqual([]);
	}, 60_000);

	test("a long pasted live answer at 80×24: the question's start, Send, a refusal and the way out stay on the sheet; Esc sends nothing, one Send sends it whole", async () => {
		const w = await world({ work: true, guided: true }), t = await w.open(80, 24);
		await t.waitFor("Needs you 5");
		await t.send("3");
		await downTo(t, "Agent question · w2 · generator");
		await t.send("a");
		await t.waitFor("Answer w2's agent");
		await t.send(`\x1b[200~${LONG_DRAFT}\x1b[201~`, 150);
		const controls = (s) => s.split("Answer w2's agent")[1]?.includes("Which token scheme?") && s.includes("[ Send ]") && s.includes("Esc closes");
		await t.waitFor((s) => controls(s) && s.includes("draft-line-30 漢字テスト█"));
		shot(t, "narrow-live-long");
		await t.resize(70, 20);
		await t.waitFor("needs at least 80×24 (now 70×20)");
		await t.resize(80, 24);
		await t.waitFor((s) => controls(s) && s.includes("draft-line-30 漢字テスト█"));
		await esc(t, (s) => !s.includes("Answer w2's agent"));
		expect(w.answers()).toEqual([]);
		await t.send("a");
		await t.waitFor((s) => controls(s) && s.includes("draft-line-30"));
		w.ask("ask-2"); // asked since: the command refuses the answer, its refusal shown with the controls
		await t.send(KEY.tab);
		await t.waitFor("▌[ Send ]");
		await t.send(KEY.enter);
		await t.waitFor((s) => s.includes("Nothing was sent.") && s.includes("[ Send ]") && s.includes("Esc closes"));
		shot(t, "narrow-live-long-refused");
		expect(w.answers()).toEqual([]);
		w.ask("ask-1"); // asked back: the answer goes to the ask shown
		await t.send(KEY.enter);
		await t.waitFor("Answered w2's agent.");
		expect(w.answers()).toMatchObject([{ ask: "ask-1", text: LONG_DRAFT, generation: "g1" }]);
		await t.send("q");
		expect(await t.exited).toBe(0);
		expect(w.answers()).toHaveLength(1);
	}, 60_000);

	test("Unblock and Plan with agent hand the terminal to omp and take it back with the selection and drafts as they were, after an exit 0, an exit 1, Ctrl-C and a command that can't start", async () => {
		const w = await world({ work: true, guided: true }), t = await w.open(140, 42, { ctty: true }); // Ctrl-C reaches its job
		const handedOver = async (argv) => {
			await t.waitFor(`fake omp: ${argv}`);
			await t.waitFor("say> ");
			expect(t.screen()).toContain("terminal: cooked"); // omp's own stty: the renderer's raw mode is off
			expect(t.modes()).toMatchObject({ buffer: "normal", mouse: "none", cooked: true });
		};
		const back = async (notice, row) => {
			await t.waitFor(notice);
			expect(t.modes()).toMatchObject({ buffer: "alternate", cooked: false });
			expect(chosen(t)).toContain(row);
		};
		await t.waitFor("Needs you 5");
		await t.send("3");
		await downTo(t, "Question · Restore windows after a crash");
		await t.send("a");
		await t.waitFor("Reply to n601");
		await t.send("Half done");
		await esc(t, (s) => !s.includes("Reply to n601") && s.includes("u unblocks it with an agent"));
		await t.send("u");
		await handedOver("--tools read,bash,glob,grep,find /roundhouse-unblock n601");
		shot(t, "wide-unblock-handed");
		await t.send("go on\r");
		await back("Unblock with agent on n601 ended.", "Restore windows after a crash");
		shot(t, "wide-unblock-back");
		await t.send("a"); // keys work, and the draft typed before is still there
		await t.waitFor("Half done");
		await esc(t, (s) => !s.includes("Reply to n601"));
		await downTo(t, "Question · Approve the recovery email template");
		await t.waitFor("P plans it with an agent");
		await t.send("P");
		await handedOver("/roundhouse-plan appr");
		await t.send("fail\r");
		await back("Plan with agent on appr exited 1", "Approve the recovery email template");
		await t.send("U");
		await handedOver("--tools read,bash,glob,grep,find /roundhouse-unblock n601");
		await t.send(KEY.ctrlC);
		await back("Walk me through all was interrupted (Ctrl-C).", "Approve the recovery email template");
		await downTo(t, "Question · Restore windows after a crash", KEY.up);
		rmSync(w.repo, { recursive: true, force: true }); // the checkout the view names is gone: the command can't start there
		await t.send("u");
		await back("Unblock with agent on n601 couldn't start", "Restore windows after a crash");
		await t.send(KEY.down);
		await t.waitFor(() => !chosen(t).includes("Restore windows after a crash"));
		await t.send("q");
		expect(await t.exited).toBe(0);
		expect(t.modes()).toEqual({ buffer: "normal", mouse: "none", bracketedPaste: false, cursorHidden: false, cooked: true });
	}, 60_000);
});
