// A tracker ticket from the source command to landed work, end to end, on the real bin/roundhouse: a running loop, its
// sessions (the fixture's fake omp, which lands its issue through the real `roundhouse merge`), and hand-run
// `roundhouse sync`, `waiting` and `reply`, in a scratch repo with fake kata, tern and omp (test/support/loop-fixture.js). The
// source command is `cat` of a file the test rewrites: no tracker is called. Each step of docs/sources.md is checked as a
// user sees it. With SOURCE_FLOW_EVIDENCE=<dir>, the loop's feed.jsonl, the final `status --json` and a transcript of the
// hand-run commands are kept there.
import { afterAll, expect } from "bun:test";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, cli, concurrent as test, exited, fixture, setKata, startLoop, status, waitFor } from "../support/loop-fixture.js";
import { gitIn } from "../support/git.js";
import { runCommand } from "../../src/runtime/command.js";
import { signalLoop } from "../../src/loop/signals.js";
import { lockOwner } from "../../src/runtime/owner-lock.js";

afterAll(() => cleanup());

const ticket = (key, title) => ({ key, url: `https://tracker.example/browse/${key}`, title, body: `As a user I want ${title.toLowerCase()}.` });

// process: a real loop's startup sync pass, sessions it launches as tab programs landing through the real roundhouse merge,
// and hand-run roundhouse sync, waiting and reply processes beside it, sharing the sync lock and kata
test("a ticket is mirrored, planned into two children that land, and closed done; a second ticket that leaves the filter holds its child, and Drop it closes child then mirror", async () => {
	const fx = await fixture({ source: { command: `cat "$FAKE_DIR/tickets.json"` } });
	setKata(fx, (s) => { delete s.issues.g1; }); // only the tracker's work
	const log = [];
	const tickets = (...list) => writeFileSync(fx.f("tickets.json"), JSON.stringify(list));
	const issues = () => JSON.parse(readFileSync(fx.f("kata.json"), "utf8")).issues;
	const run = async (args) => {
		const r = await cli(fx, args);
		log.push(`$ roundhouse ${args.join(" ")}\n${r.out}${r.err}(exit ${r.code})`);
		expect(r.code).toBe(0);
		return r.out.trim();
	};
	const sync = async () => JSON.parse(await run(["sync", "--json"]));
	// a child filed as you plan a mirror: as the human (no KATA_AUTHOR), under the mirror
	const plan = async (mirror, title) => {
		const r = await runCommand(["kata", "create", "--parent", mirror, "--json", "--", title], { cwd: fx.repo, env: fx.env });
		log.push(`$ kata create --parent ${mirror} -- ${title}\n${r.out}`);
		expect(r.code).toBe(0);
		return JSON.parse(r.out).issue.short_id;
	};
	const T1 = ticket("T-1", "Export to CSV"), T2 = ticket("T-2", "Import from CSV");

	// 1. A ticket appears: the loop's startup pass mirrors it; it waits on you; nothing is launched for it.
	tickets(T1);
	const loop = startLoop(fx);
	await waitFor(fx, "T-1 mirrored", () => loop.out.includes("sync T-1: mirrored as s1"));
	expect(issues().s1).toMatchObject({ title: "T-1: Export to CSV", status: "open", labels: ["source"], metadata: { "work.attention": "needs-human", "source.key": "T-1", "source.url": T1.url } });
	expect(loop.out).toContain("T-1 was assigned to you: plan it");
	expect(JSON.parse(await run(["waiting"]))).toMatchObject([{ id: "s1", source: "T-1" }]);
	await fx.rounds("pause", 3); // the loop's own rounds go on, launching nothing
	expect(fx.count("tern.log", /^tern new /)).toBe(0);

	// 2. Two children filed under it as you: the loop builds and lands both; the mirror itself is never built.
	for (const id of ["s2", "s3"]) { writeFileSync(fx.f(`land-${id}`), ""); fx.release(id); }
	expect(await plan("s1", "Header row for T-1")).toBe("s2");
	expect(await plan("s1", "Quoted fields for T-1")).toBe("s3");
	await run(["reply", "s1", "-m", "Planned as s2, s3."]);
	// A reply to a mirror doesn't wake the loop. Trigger its next admission without waiting for the minute tick.
	signalLoop(join(fx.repo, ".git/roundhouse"), lockOwner(fx.lockDir), "SIGUSR2");
	await waitFor(fx, "both children landed and closed", () => issues().s2.status === "closed" && issues().s3.status === "closed", 90_000);
	await waitFor(fx, "both evaluators finalized", () => fx.jsonl().filter((r) => r.role === "evaluator").length === 2);
	expect(fx.jsonl().map((r) => [r.id, r.role, r.exit]).sort()).toEqual([["s2", "evaluator", 0], ["s2", "generator", 0], ["s3", "evaluator", 0], ["s3", "generator", 0]]);
	for (const id of ["s2", "s3"]) expect(await gitIn(fx, "show", `main:landed-${id}.txt`)).toBe(id);
	expect(fx.lines("tern.log").some((l) => /^tern new .*\bs1\b/.test(l))).toBe(false);
	expect(issues().s1.status).toBe("open");

	// 3. The next sync closes the mirror done: all its work is closed.
	expect(await sync()).toMatchObject({ closed: ["s1"], created: [] });
	expect(issues().s1).toMatchObject({ status: "closed", closed_reason: "done" });

	// 4. A second ticket, one child, then it leaves the filter: the unstarted child is held with its question.
	expect((await cli(fx, ["--pause"])).code).toBe(0); // the child stays unstarted while you answer
	await waitFor(fx, "paused", async () => (await status(fx)).paused === true);
	await fx.rounds("pause", 2);
	tickets(T1, T2);
	expect(await sync()).toMatchObject({ created: ["s4"], unchanged: ["s1"] });
	expect(await plan("s4", "Parse rows for T-2")).toBe("s5");
	tickets(T1);
	expect(await sync()).toMatchObject({ held: ["s4"] });
	expect(issues().s4).toMatchObject({ status: "open", metadata: { "source.gone": "true" } });
	expect(issues().s5.metadata).toMatchObject({ "work.status": "blocked", "work.attention": "needs-human" });
	expect(JSON.parse(await run(["waiting"])).find((w) => w.id === "s5")).toMatchObject({ question: { author: "roundhouse", body: expect.stringContaining("Decision: T-2 left your tracker filter. Keep building this?\n\n1. Keep building: the issue stays in the queue and is built as planned\n2. Drop it: close the issue as wontfix") } });

	// 5. Replying Drop it closes the child; the next sync closes the mirror.
	expect(await run(["reply", "s5", "-m", "Drop it"])).toContain("Closed s5 as wontfix");
	expect(issues().s5).toMatchObject({ status: "closed", closed_reason: "wontfix" });
	expect(issues().s5.metadata["work.attention"]).not.toBe("needs-human");
	expect(await sync()).toMatchObject({ closed: ["s4"] });
	expect(issues().s4.status).toBe("closed");
	expect(existsSync(fx.f("omp-s5.started"))).toBe(false); // s5 was never launched

	expect((await cli(fx, ["--stop"])).code).toBe(0);
	expect(await exited(fx, loop, "the loop to drain and exit")).toBe(0);
	const final = await status(fx);
	expect(final.source).toMatchObject({ ok: true, mirrors: 0 });
	const keep = process.env.SOURCE_FLOW_EVIDENCE;
	if (keep) {
		mkdirSync(keep, { recursive: true });
		copyFileSync(join(fx.repo, ".git/roundhouse/feed.jsonl"), join(keep, "feed.jsonl"));
		writeFileSync(join(keep, "status.json"), `${JSON.stringify(final, null, 2)}\n`);
		writeFileSync(join(keep, "transcript.txt"), `${log.join("\n\n")}\n`);
	}
}, 180_000);
