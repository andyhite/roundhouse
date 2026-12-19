// roundhouse waiting and roundhouse reply (src/issues/reply.ts) in-process on test/support/repo-world.js: the exit codes (0, 1 a failure,
// 2 a bad invocation or refusal), what each refusal says and what a success prints and writes. kata is the world's fake: its
// state is fake-kata.json in the repo, its log fake-kata.log beside it. What a running loop does with a reply (it wakes, launches
// the issue again) is test/src/loop/loop-*.test.js's.
import { describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { main } from "../../../src/issues/reply.ts";
import { concurrent as test } from "../../support/loop-fixture.js";
import { answer, repoWorld } from "../../support/repo-world.js";

// An issue waiting on you: its work.attention is needs-human (what holds nothing back by itself); metadata merges over that.
const asked = (id, comments, { metadata, ...more } = {}) => ({ short_id: id, title: `Issue ${id}`, status: "open", labels: [], owner: null, priority: 1, created_at: "2026-01-02T00:00:00Z", metadata: { "work.attention": "needs-human", ...metadata }, comments, ...more });
const c = (author, body, at) => ({ author, body, created_at: `2026-01-0${at}T00:00:00Z` });

function fixture(...issues) {
	const w = repoWorld({ prefix: "reply-" });
	const r = w.identified(join(w.base, "repo"));
	const kata = join(r.dir, "fake-kata.json"), state = r.state;
	writeFileSync(kata, JSON.stringify({ issues: Object.fromEntries(issues.map((i) => [i.short_id, i])) }));
	const logFile = join(r.dir, "fake-kata.log");
	return {
		w, dir: r.dir, state,
		issues: () => JSON.parse(readFileSync(kata, "utf8")).issues,
		// a writer other than this reply (an agent asking again) changing kata's state between calls
		edit: (fn) => { const s = JSON.parse(readFileSync(kata, "utf8")); fn(s.issues); writeFileSync(kata, JSON.stringify(s)); },
		log: () => (existsSync(logFile) ? readFileSync(logFile, "utf8").split("\n").filter(Boolean) : []),
		// a terminal's stdin unless a test gives one: reading it would only sit there
		cli: (args, deps = {}) => w.main(main, args, { cwd: r.dir, stdin: { isTTY: true, text: () => { throw new Error("read a terminal"); } }, ...deps }),
	};
}

test("on a source mirror, --budget is refused with exit 2 and nothing posted: a mirror is never built", async () => {
	const f = fixture(asked("m1", [], { labels: ["source"] }));
	const r = await f.cli(["reply", "m1", "--budget", "5"]);
	expect([r.code, r.err.trim()]).toEqual([2, "m1 is a tracker ticket's mirror, which is never built: no budget to set, nothing posted."]);
	expect(f.issues().m1).toMatchObject({ labels: ["source"], comments: [] });
	expect(existsSync(join(f.state, "replied"))).toBe(false);
});

test("Drop it on a child holding sync's left-the-filter question closes it as wontfix, with no clear asked; another answer or another question's Drop it queues it as usual", async () => {
	const gone = (by) => ({ "work.question": JSON.stringify({ decision: "T-2 left your tracker filter. Keep building this?", options: [], recommended: "Drop it", why: "", by, at: "2026-01-02T00:00:00Z" }) });
	const f = fixture(asked("c1", [c("roundhouse", "Decision: …", 2)], { metadata: { ...gone("roundhouse"), "work.status": "blocked", "work.status_before": "ready" } }), asked("c2", [c("roundhouse", "Decision: …", 2)], { metadata: gone("roundhouse") }),
		asked("c3", [c("generator", "Drop it or keep it?", 2)], { metadata: gone("generator") }));
	let r = await f.cli(["reply", "c1", "-m", "drop it."]);
	expect([r.code, r.out, r.err]).toEqual([0, "Posted your reply on c1; back to ready. Closed c1 as wontfix: its tracker ticket left your filter. Its mirror closes at the next sync once nothing planned from it is open.\n", ""]);
	expect(f.issues().c1).toMatchObject({ status: "closed", closed_reason: "wontfix", labels: [] });
	expect(existsSync(join(f.state, "replied/c1"))).toBe(false);
	for (const [id, text] of [["c2", "Keep building"], ["c3", "Drop it"]]) {
		r = await f.cli(["reply", id, "-m", text]);
		expect([r.code, f.issues()[id].status, existsSync(join(f.state, `replied/${id}`))]).toEqual([0, "open", true]);
	}
});

test("Drop it on a child kata won't close (it has an open child of its own) says the reply was posted but closing it failed, and the retry posts nothing twice", async () => {
	const gone = { "work.question": JSON.stringify({ decision: "T-2 left your tracker filter. Keep building this?", options: [], recommended: "Drop it", why: "", by: "roundhouse", at: "2026-01-02T00:00:00Z" }) };
	const f = fixture(asked("c1", [c("roundhouse", "Decision: …", 2)], { metadata: gone }), { short_id: "c9", title: "Under c1", status: "open", labels: [], parent: { short_id: "c1" }, metadata: {}, comments: [] });
	let r = await f.cli(["reply", "c1", "-m", "Drop it"]);
	expect(r.code).toBe(1);
	expect(r.err).toStartWith("Posted your reply on c1, but closing it failed: kata close c1: ");
	expect(r.err).toContain("open child issue(s): c9");
	expect(r.err).toContain("Run the same command again to retry; the reply isn't posted twice.");
	expect(f.issues().c1).toMatchObject({ status: "open", comments: [{ author: "roundhouse" }, { author: "human", body: "Drop it" }] });
	r = await f.cli(["reply", "c1", "-m", "Drop it"]);
	expect([r.code, r.err.split(":")[0]]).toEqual([1, "Your reply was already posted, so nothing was posted on c1, but closing it failed"]);
	expect(f.issues().c1.comments).toHaveLength(2);
});

test("waiting lists every issue waiting on you, oldest first, with its question: the newest comment that isn't yours", async () => {
	const f = fixture(
		asked("h2", [c("roundhouse", "roundhouse: 3 generator sessions in a row left h2 where it was. Read their comments, then reply.", 4)], { created_at: "2026-01-03T00:00:00Z" }),
		asked("h1", [c("generator", "old question", 2), c("evaluator", "which one?", 3), c("human", "a note of mine", 4)], { metadata: { "work.attention_msg": "pick a name" } }),
	);
	const r = await f.cli(["waiting"]);
	expect(r.code).toBe(0);
	expect(JSON.parse(r.out)).toEqual([
		{ id: "h1", uid: null, title: "Issue h1", why: "pick a name", question: { author: "evaluator", at: "2026-01-03T00:00:00Z", body: "which one?" }, reason: null, ask: null, hold: expect.stringMatching(/^[0-9a-f]{16}$/) },
		{ id: "h2", uid: null, title: "Issue h2", why: null, question: { author: "roundhouse", at: "2026-01-04T00:00:00Z", body: "roundhouse: 3 generator sessions in a row left h2 where it was. Read their comments, then reply." }, reason: null, ask: null, hold: expect.stringMatching(/^[0-9a-f]{16}$/) },
	]);
});

test("waiting with nothing waiting prints an empty list", async () => {
	const f = fixture(asked("g1", [], { metadata: { "work.attention": "ok" } }));
	const r = await f.cli(["waiting"]);
	expect([r.code, JSON.parse(r.out)]).toEqual([0, []]);
});

// wqh7: a loop escalation after a session's question never hides it; a question you answered is no longer the one asked.
test("after a loop escalation, waiting's question is still the session's, its structured form with it, and roundhouse's comment is its reason", async () => {
	const q = { decision: "Keep the old flag?", options: [{ answer: "Keep it", consequence: "old scripts still work" }, { answer: "Drop it", consequence: "one way to say it" }], recommended: "Drop it", why: "nothing in the repo uses it", context: null };
	const escalation = "roundhouse: 3 generator sessions in a row left h1 where it was, so it isn't launched again; read their comments, then reply with what to do next and it runs again.";
	const f = fixture(
		asked("h1", [c("generator", "Decision: Keep the old flag? …", 3), c("roundhouse", escalation, 4)], { metadata: { "work.question": JSON.stringify({ ...q, by: "generator", at: "2026-01-03T00:00:00Z" }) } }),
		// h2's session question was answered; the escalation after your reply is what's asked now, and the stored question is stale
		asked("h2", [c("generator", "Decision: Keep the old flag? …", 2), c("human", "Keep it", 3), c("roundhouse", escalation, 4)], { created_at: "2026-01-03T00:00:00Z", metadata: { "work.question": JSON.stringify({ ...q, by: "generator", at: "2026-01-02T00:00:00Z" }) } }),
	);
	const out = JSON.parse((await f.cli(["waiting"])).out);
	expect(out[0]).toMatchObject({ id: "h1", question: { author: "generator", body: "Decision: Keep the old flag? …" }, reason: { at: "2026-01-04T00:00:00Z", body: escalation }, ask: q });
	expect(out[1]).toMatchObject({ id: "h2", question: { author: "roundhouse", body: escalation }, reason: null, ask: null });
});

// g0xz: one kata show per waiting issue, never more than 8 at a time. A fake run counts the shows in flight; each
// yields to the event loop (no real time) before it answers, so the next ones start while it is out.
test("waiting looks up at most 8 issues at once, however many wait", async () => {
	const ids = Array.from({ length: 50 }, (_, i) => `w${i}`);
	let inFlight = 0, peak = 0, shows = 0;
	const run = async (cmd) => {
		if (cmd[0] === "git") return { code: 1, out: "", err: "not a git repository" }; // no proposals to read
		if (cmd[1] === "whoami") return { code: 0, out: JSON.stringify({ actor: "human" }) };
		if (cmd[1] === "list") return { code: 0, out: JSON.stringify({ issues: ids.map((id, i) => asked(id, [], { created_at: `2026-01-02T00:00:${String(i).padStart(2, "0")}Z` })) }) };
		const id = cmd[2];
		inFlight++; shows++;
		peak = Math.max(peak, inFlight);
		for (let i = 0; i < 3; i++) await new Promise((r) => setImmediate(r));
		inFlight--;
		return { code: 0, out: JSON.stringify({ issue: asked(id, []), comments: [c("generator", `about ${id}`, 2)] }) };
	};
	const out = [];
	expect(await main({ argv: ["waiting"], cwd: "/", env: {}, run, stdout: (t) => out.push(t), stderr: (t) => out.push(t) })).toBe(0);
	expect([shows, peak]).toEqual([50, 8]);
	expect(JSON.parse(out[0]).map((e) => e.question.body)).toEqual(ids.map((id) => `about ${id}`));
});

test("a bad invocation exits 2 with the usage, before kata is asked anything", async () => {
	const f = fixture(asked("h1", [c("generator", "which one?", 2)]));
	const reply = "usage: roundhouse reply <id> [--budget <usd>] [--hold <hold>] [--accept <key>]… [--checkout <uuid>] [-m <text>]";
	for (const [args, usage] of [
		[["waiting", "h1"], "usage: roundhouse waiting"], // takes no argument
		[["reply"], reply], // no id
		[["reply", "-m", "hi"], reply], // an option where the id goes
		[["reply", "h1", "-m"], reply], // -m with no text
		[["reply", "h1", "--budget"], reply],
		[["reply", "h1", "-m", "a", "-m", "b"], reply], // twice
		[["reply", "h1", "--budget", "3", "--budget", "4"], reply],
		[["reply", "h1", "--bogus", "x"], reply],
		[["reply", "h1", "--checkout", "not-a-uuid"], reply],
		[["reply", "h1", "-m", "a", "b"], reply], // an argument no option owns
		[["reply", "h1"], reply], // no text and a terminal for stdin
	]) {
		const r = await f.cli(args);
		expect([args, r.code, r.err.trim(), r.out]).toEqual([args, 2, usage, ""]);
	}
	expect(f.log()).toEqual([]);
});

test("--budget needs a number of USD above 0, and above what the issue's finished sessions already cost; nothing is posted otherwise", async () => {
	const f = fixture(asked("h1", [c("generator", "which one?", 2)]));
	for (const bad of ["0", "-1", "abc", "1e3", "2."]) {
		const r = await f.cli(["reply", "h1", "--budget", bad]);
		expect([bad, r.code, r.err.trim()]).toEqual([bad, 2, `--budget needs a number of USD above 0, not ${JSON.stringify(bad)}: nothing posted.`]);
	}
	mkdirSync(f.state, { recursive: true });
	writeFileSync(join(f.state, "log.jsonl"), `${JSON.stringify({ id: "h1", omp: { cost: 2.5 } })}\n`);
	const low = await f.cli(["reply", "h1", "--budget", "2"]);
	expect([low.code, low.err.trim()]).toEqual([2, "--budget $2 is not more than the $2.50 h1's finished sessions already cost: nothing posted."]);
	expect(f.log().filter((l) => /^(comment|meta)/.test(l))).toEqual([]);
	expect(existsSync(join(f.state, "budgets.json"))).toBe(false);

	const r = await f.cli(["reply", "h1", "--budget", "3"]);
	expect(r.code).toBe(0);
	expect(r.out).toContain("Posted your reply on h1; answered. Its own budget is now $3. It's back in the queue: no loop is running, so the next loop picks it up.");
	expect(f.issues().h1.comments.at(-1)).toMatchObject({ author: "human", body: "Budget for this issue raised to $3." });
	expect(JSON.parse(readFileSync(join(f.state, "budgets.json"), "utf8"))).toEqual({ h1: 3 });
});

test("a reply is the text from -m, else stdin; it is posted as yours, work.attention goes back to ok and the loop is asked to clear the issue's counters", async () => {
	const f = fixture(asked("h1", [c("generator", "which one?", 2)]), asked("h2", [c("generator", "red or blue?", 2)]));
	let r = await f.cli(["reply", "h1", "-m", "the first"]);
	expect([r.code, r.err]).toEqual([0, ""]);
	expect(r.out).toBe("Posted your reply on h1; answered. It's back in the queue: no loop is running, so the next loop picks it up.\n");
	expect(f.issues().h1).toMatchObject({ metadata: { "work.attention": "ok" }, comments: [expect.anything(), { author: "human", body: "the first" }] });
	expect(existsSync(join(f.state, "replied/h1"))).toBe(true);

	r = await f.cli(["reply", "h2"], { stdin: { isTTY: false, text: async () => "from stdin\n\n" } });
	expect(r.code).toBe(0);
	expect(f.issues().h2.comments.at(-1).body).toBe("from stdin"); // trimmed at its end
});

test("a reply is posted when the newest comment is yours but says something else", async () => {
	const f = fixture(asked("h1", [c("human", "which one?", 2)]));
	const r = await f.cli(["reply", "h1", "-m", "the second"]);
	expect(r.code).toBe(0);
	expect(r.out).toContain("Posted your reply on h1;");
	expect(f.issues().h1.comments.map((x) => x.body)).toEqual(["which one?", "the second"]);
	expect(f.issues().h1.metadata["work.attention"]).toBe("ok");
});

test("a reply finishes in linear time on a newest comment of 100,000 spaces, comparing both ends trimmed by trimEnd", async () => {
	// a run of spaces before a last non-space is what /\s+$/ backtracks over from every start: quadratic, so 10x the
	// spaces take 100x the time; linear, 10x at most. Timed against the same reply on 10,000 spaces, not a fixed bound.
	const timed = async (n) => {
		const spaces = " ".repeat(n);
		const f = fixture(asked("h1", [c("human", `${spaces}x`, 2)]), asked("h2", [c("human", `${spaces}same${spaces}`, 2)]));
		let start = performance.now();
		const r = await f.cli(["reply", "h1", "-m", `${spaces}y${spaces}`]);
		const posted = performance.now() - start;
		expect(r.code).toBe(0);
		expect(r.out).toContain("Posted your reply on h1;");
		expect(f.issues().h1.comments.map((x) => x.body)).toEqual([`${spaces}x`, `${spaces}y`]); // trimmed at its end only
		// the newest comment, trimmed at its end, is this reply trimmed at its end: a retry, posted no second time
		start = performance.now();
		const again = await f.cli(["reply", "h2", "-m", `${spaces}same\n`]);
		const retried = performance.now() - start;
		expect(again.code).toBe(0);
		expect(f.issues().h2.comments).toHaveLength(1);
		expect(f.issues().h2.metadata["work.attention"]).toBe("ok");
		return [posted, retried];
	};
	const small = await timed(10_000), big = await timed(100_000);
	// 30x: a third of the quadratic 100x; the 20 ms floor keeps a run whose small case took ~0 ms from failing on noise
	for (const i of [0, 1]) expect(big[i]).toBeLessThan(30 * Math.max(small[i], 20));
});

test("a retried reply whose answer failed posts nothing again, says so, and has already asked for the clear", async () => {
	const f = fixture(asked("h1", [c("generator", "which one?", 2)]));
	let failing = true;
	f.w.override((cmd) => (failing && cmd[0] === "kata" && cmd.includes("meta") && cmd.includes("set") ? answer(1, "", "kata: meta set failed") : undefined));
	let r = await f.cli(["reply", "h1", "-m", "an answer"]);
	expect(r.code).toBe(1);
	expect(r.err).toContain("Posted your reply on h1, but answering it failed:");
	expect(r.err).toContain("meta set failed");
	expect(r.err).toContain("Run the same command again to retry; the reply isn't posted twice.");
	expect(existsSync(join(f.state, "replied/h1"))).toBe(true); // before the answer, so the loop never re-checks the old counters
	expect(f.issues().h1.metadata["work.attention"]).toBe("needs-human");
	failing = false;
	r = await f.cli(["reply", "h1", "-m", "an answer"]);
	expect(r.code).toBe(0);
	expect(r.out).toContain("Your reply on h1 was already the newest comment, so nothing was posted again; answered. It's back in the queue: no loop is running, so the next loop picks it up.");
	expect(f.log().filter((l) => /^comment h1 -m/.test(l))).toHaveLength(1);
	expect(f.issues().h1.metadata["work.attention"]).toBe("ok");
	expect(f.issues().h1.comments.map((x) => x.body)).toEqual(["which one?", "an answer"]);
});

test("a reply signals the lock's pid only while its command line is a loop's: a live pid owner.json outlived (reused after a reboot) gets nothing", async () => {
	const f = fixture(asked("h1", [c("generator", "which one?", 2)]), asked("h2", [c("generator", "red or blue?", 2)]));
	mkdirSync(join(f.state, "loop.lock"), { recursive: true });
	writeFileSync(join(f.state, "loop.lock/owner.json"), JSON.stringify({ pid: process.pid, protocol: 2, token: "t" })); // alive
	let command = "/usr/sbin/cupsd -l";
	f.w.override((cmd) => (cmd[0] === "ps" ? answer(0, command) : undefined));
	const sent = [];
	const kill = (pid, signal) => sent.push([pid, signal]);
	let r = await f.cli(["reply", "h1", "-m", "the first"], { kill, platform: "darwin" });
	expect([r.code, r.out]).toEqual([0, "Posted your reply on h1; answered. It's back in the queue: no loop is running, so the next loop picks it up.\n"]);
	expect(sent).toEqual([]);
	command = "/opt/bun /x/roundhouse/src/loop/loop.js run --session s";
	r = await f.cli(["reply", "h2", "-m", "red"], { kill, platform: "darwin" });
	expect(r.out).toBe("Posted your reply on h2; answered. It's back in the queue: the running loop picks it up now.\n");
	expect(sent).toEqual([[process.pid, "SIGUSR2"]]);
});

test("reply refuses an issue that isn't waiting on you (1) and an empty reply (2), posting nothing", async () => {
	const f = fixture(asked("g1", [], { metadata: { "work.attention": "ok" } }), asked("h1", [c("generator", "which one?", 2)]));
	let r = await f.cli(["reply", "g1", "-m", "hi"]);
	expect([r.code, r.err.trim()]).toEqual([1, "g1 isn't waiting on you (its work.attention is ok): nothing posted."]);
	r = await f.cli(["reply", "h1", "-m", "  "]);
	expect([r.code, r.err.trim()]).toEqual([2, "Empty reply: nothing posted."]);
	r = await f.cli(["reply", "h1"], { stdin: { isTTY: false, text: async () => "\n" } });
	expect([r.code, r.err.trim()]).toEqual([2, "Empty reply: nothing posted."]);
	expect(f.log().filter((l) => /^(comment|meta)/.test(l))).toEqual([]);
});

test("a kata that can't be reached, an unknown issue, and a repo that isn't one each exit 1 with kata's or git's own message, posting nothing", async () => {
	const f = fixture(asked("h1", [c("generator", "which one?", 2)]));
	let r = await f.cli(["reply", "nope", "-m", "hi"]);
	expect(r.code).toBe(1);
	expect(r.err).toContain("kata show");

	// outside the project's repository: checked before anything is posted
	f.w.override((cmd) => (cmd[0] === "git" && cmd.includes("--git-common-dir") ? answer(128, "", "fatal: not a git repository") : undefined));
	r = await f.cli(["reply", "h1", "-m", "hi"]);
	expect(r.code).toBe(1);
	expect(r.err).toContain("isn't in a git repo");
	expect(r.err).toContain("Nothing posted.");
	expect(f.log().filter((l) => /^(comment|meta)/.test(l))).toEqual([]);

	writeFileSync(join(f.dir, "fail-kata"), "");
	for (const args of [["waiting"], ["reply", "h1", "-m", "hi"]]) {
		r = await f.cli(args);
		expect([args, r.code, r.err.includes("can't reach the kata daemon")]).toEqual([args, 1, true]);
	}
});

// feen: a reply answers the hold it was typed against, never one that replaced it. The block passes the hold roundhouse
// waiting listed (--hold); the command checks it against kata now, and again after posting before it releases anything.
describe("a reply bound to its hold", () => {
	const q = { decision: "Which name?", options: [{ answer: "sync", consequence: "like the others" }, { answer: "pull", consequence: "like git" }], recommended: "sync", why: "the README says sync", context: null };
	const held = (more = {}) => asked("h1", [{ uid: "C1", ...c("generator", "Which name?", 2) }], { status: "open", revision: 7,
		metadata: { "work.status": "blocked", "work.status_before": "building", "work.run": "run-1", "work.question": JSON.stringify({ ...q, by: "generator", at: "2026-01-02T00:00:00Z" }) }, ...more });
	const holdOf = async (f) => JSON.parse((await f.cli(["waiting"])).out).find((e) => e.id === "h1").hold;
	// the same question asked again by the next attempt: the same words, a new comment, work.question and work.run
	const askedAgain = (issues) => {
		issues.h1.comments.push({ uid: "C2", ...c("generator", "Which name?", 4) });
		issues.h1.metadata["work.question"] = JSON.stringify({ ...q, by: "generator", at: "2026-01-04T00:00:00Z" });
		issues.h1.metadata["work.run"] = "run-2";
	};
	const writes = (f) => f.log().filter((l) => /^(comment|meta|close)/.test(l));

	test("one valid answer posts once and releases on the revision read after posting; the same answer sent again is refused, nothing posted twice", async () => {
		const f = fixture(held());
		const hold = await holdOf(f);
		expect(hold).toMatch(/^[0-9a-f]{16}$/);
		let r = await f.cli(["reply", "h1", "--hold", hold, "-m", "sync"]);
		expect([r.code, r.err, r.out]).toEqual([0, "", "Posted your reply on h1; back to building. It's back in the queue: no loop is running, so the next loop picks it up.\n"]);
		expect(writes(f)[0]).toBe("comment h1 -m sync");
		expect(writes(f)[1]).toBe("meta set h1 work.status building --if-value blocked --if-match 7"); // a comment doesn't move the revision
		expect(f.issues().h1.metadata).toMatchObject({ "work.status": "building", "work.attention": "ok" });
		r = await f.cli(["reply", "h1", "--hold", hold, "-m", "sync"]);
		expect([r.code, r.err.trim()]).toEqual([1, "h1 isn't waiting on you (its work.attention is ok): nothing posted."]);
		expect(writes(f).filter((l) => l.startsWith("comment"))).toHaveLength(1);
	});

	test("a hold that changed since the block's last read (a new question, or the same words asked again) refuses the reply: exit 2, nothing posted, still held", async () => {
		for (const change of [askedAgain, (issues) => { issues.h1.comments.push(c("evaluator", "Something else entirely?", 5)); }]) {
			const f = fixture(held());
			const hold = await holdOf(f);
			f.edit(change);
			const r = await f.cli(["reply", "h1", "--hold", hold, "-m", "sync"]);
			expect([r.code, r.err.trim()]).toEqual([2, "h1 asks something else now than what you replied to (a new question, or the same one asked again): nothing posted. Read what it asks now, then reply."]);
			expect(writes(f)).toEqual([]);
			// what waiting lists now is another hold, and a reply typed against it goes through
			const now = await holdOf(f);
			expect(now).not.toBe(hold);
			expect((await f.cli(["reply", "h1", "--hold", now, "-m", "sync"])).code).toBe(0);
		}
	});

	test("a hold replaced after the reply posted but before its release stays held: the reply posted, nothing answered (exit 1); without --hold too", async () => {
		for (const flags of [["--hold", null], []]) {
			const f = fixture(held());
			const hold = await holdOf(f);
			f.w.override((cmd) => { if (cmd[1] === "comment") f.edit(askedAgain); }); // the next attempt asks as the reply goes out
			const r = await f.cli(["reply", "h1", ...flags.map((x) => x ?? hold), "-m", "sync"]);
			expect([r.code, r.err.trim()]).toEqual([1, "Posted your reply on h1, but a new question replaced the one you replied to while it went out: nothing answered, it still waits on you. Read what it asks now, then reply to it."]);
			expect(writes(f)).toEqual(["comment h1 -m sync"]);
			expect(f.issues().h1.metadata).toMatchObject({ "work.status": "blocked", "work.attention": "needs-human" });
		}
	});

	test("a write to the issue between that read and the release refuses the release (kata's --if-match): the reply posted, nothing answered", async () => {
		const f = fixture(held());
		const hold = await holdOf(f);
		let first = true;
		f.w.override((cmd) => {
			if (cmd[1] === "meta" && first) { first = false; f.edit((issues) => { askedAgain(issues); issues.h1.revision++; }); }
		});
		const r = await f.cli(["reply", "h1", "--hold", hold, "-m", "sync"]);
		expect([r.code, r.err.trim()]).toEqual([1, "Posted your reply on h1, but its hold changed as it was answered: nothing answered, it still waits on you. Read what it asks now, then reply to it."]);
		expect(f.issues().h1.metadata).toMatchObject({ "work.status": "blocked", "work.attention": "needs-human", "work.run": "run-2" });
	});

	// s00a: kata edits a comment in place under the same uid, so the hold binds the question's and the reason's text too
	const escalated = () => held({ metadata: { "work.status": "blocked", "work.status_before": "building", "work.run": "run-1", "work.attention_msg": "limit of 3 attempts reached",
		"work.question": JSON.stringify({ ...q, by: "generator", at: "2026-01-02T00:00:00Z" }) },
	comments: [{ uid: "C1", ...c("generator", "Which name?", 2) }, { uid: "R1", ...c("roundhouse", "roundhouse: limit of 3 attempts reached", 3) }] });
	const edits = {
		"the question edited in place": (issues) => { issues.h1.comments[0].body = "Which name, sync or fetch?"; },
		"the question edited beneath a later escalation": (issues) => { issues.h1.comments[0].body = "Which name, sync or fetch?"; },
		"the escalation's reason edited in place": (issues) => { issues.h1.comments[1].body = "roundhouse: budget of $5 reached"; },
		"work.attention_msg changed": (issues) => { issues.h1.metadata["work.attention_msg"] = "budget of $5 reached"; },
	};

	test("a question or reason edited in place since the block's read, with no poll between, refuses the reply: exit 2, nothing posted", async () => {
		for (const [name, edit] of Object.entries(edits)) {
			const f = fixture(name === "the question edited in place" ? held() : escalated());
			const hold = await holdOf(f);
			f.edit(edit);
			const r = await f.cli(["reply", "h1", "--hold", hold, "-m", "sync"]);
			expect([name, r.code, writes(f)]).toEqual([name, 2, []]);
			expect(await holdOf(f)).not.toBe(hold);
		}
	});

	test("a question edited in place while the reply posts is left held: the reply posted, nothing answered (exit 1)", async () => {
		for (const [name, edit] of Object.entries(edits)) {
			const f = fixture(name === "the question edited in place" ? held() : escalated());
			const hold = await holdOf(f);
			f.w.override((cmd) => { if (cmd[1] === "comment") f.edit(edit); });
			const r = await f.cli(["reply", "h1", "--hold", hold, "-m", "sync"]);
			expect([name, r.code, writes(f)]).toEqual([name, 1, ["comment h1 -m sync"]]);
			expect(f.issues().h1.metadata).toMatchObject({ "work.status": "blocked", "work.attention": "needs-human" });
		}
	});

	test("an unchanged retry (the reply went out, its answer didn't) keeps the hold: it answers without posting twice", async () => {
		const f = fixture(escalated());
		const hold = await holdOf(f);
		f.edit((issues) => { issues.h1.comments.push({ uid: "H1", ...c("human", "sync", 4) }); }); // the earlier reply, posted
		expect(await holdOf(f)).toBe(hold);
		const r = await f.cli(["reply", "h1", "--hold", hold, "-m", "sync"]);
		expect([r.code, r.err]).toEqual([0, ""]);
		expect(r.out).toStartWith("Your reply on h1 was already the newest comment, so nothing was posted again; back to building.");
		expect(writes(f).filter((l) => l.startsWith("comment"))).toEqual([]);
	});

	test("--hold takes waiting's 16 hex digits, else the usage (exit 2) before kata is asked", async () => {
		const f = fixture(held());
		for (const bad of [["--hold"], ["--hold", "nope"], ["--hold", "0123456789abcdef", "--hold", "0123456789abcdef"]]) {
			const r = await f.cli(["reply", "h1", ...bad, "-m", "sync"]);
			expect([r.code, r.err.trim()]).toEqual([2, "usage: roundhouse reply <id> [--budget <usd>] [--hold <hold>] [--accept <key>]… [--checkout <uuid>] [-m <text>]"]);
		}
		expect(f.log()).toEqual([]);
	});

	test("--checkout binds the reply to the checkout's identity: another project at this path is refused (exit 1) before kata is asked; its own posts", async () => {
		const f = fixture(held());
		const own = JSON.parse(readFileSync(join(f.dir, ".roundhouse/state.json"), "utf8")).id, other = "33333333-3333-4333-8333-333333333333";
		let r = await f.cli(["reply", "h1", "--checkout", other, "-m", "sync"]);
		expect(r.code).toBe(1);
		expect(r.err.trim()).toEndWith(` is project ${own} now, not ${other}: its checkout moved or was replaced. Point ${other} at where its checkout is now (roundhouse projects set <project> --path <dir>), then try again. Nothing was posted.`);
		expect(f.log()).toEqual([]);
		expect(existsSync(join(f.state, "replied"))).toBe(false);
		r = await f.cli(["reply", "h1", "--checkout", own, "-m", "sync"]);
		expect(r.code).toBe(0);
		expect(writes(f)[0]).toBe("comment h1 -m sync");
	});
});
