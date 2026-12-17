// What the loop decides, run in-process: Evidence: a landed issue's cited .evidence/ files become its kata attachments before its
// worktree goes (src/loop/evidence.ts). The loop cases run on test/support/loop-harness.js (startLoop with the fixture's fake commands and a
// fake clock; no process starts), the fake kata's `docbank attachments add` answering as the daemon does (test/support/fake-loop-kata.js);
// the module's own cases (what is cited, the flat names, a rerun after a crash) run keep() on a real folder and a small fake kata.
// A merged pull request's landing is test/src/loop/loop-checks.test.js's.
import { afterAll, describe, expect } from "bun:test";
import { mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { citedFiles, flatNames, makeEvidence, META_KEY } from "../../../src/loop/evidence.ts";
import { fixture, startLoop } from "../../support/loop-harness.js";
import { feed } from "../../support/loop-helpers.js";
import { cleanup, exited, concurrent as test, scratchDir, setKata, waitFor } from "../../support/loop-fixture.js";

afterAll(() => cleanup());

const put = (wt, files) => { for (const [p, text] of Object.entries(files)) { mkdirSync(join(wt, p, ".."), { recursive: true }); writeFileSync(join(wt, p), text); } };
const handoff = (...evidence) => JSON.stringify({ commit: "a".repeat(40), acceptance: [], evidence, blocker: null });
const attachments = (fx) => Object.entries(fx.issue().metadata).filter(([k]) => k.startsWith("attachment.")).map(([k, v]) => ({ id: k.slice("attachment.".length), ...v }));

// ── a landing, through the loop ─────────────────────────────────────────────────────────────
describe("a landed issue's evidence", () => {
	// A generator, then an evaluator that closes g1 (evaluate-g1): each session's handoff is what the issue holds as it ends.
	const session = async (fx, role, wt, files, ...cited) => {
		await waitFor(fx, `a ${role} on g1`, () => new RegExp(`/roundhouse-next ${role} g1( |$)`).test(fx.lines("omp-g1.argv").at(-1) ?? ""));
		put(wt(), files);
		setKata(fx, (s) => { s.issues.g1.metadata["work.handoff"] = handoff(...cited); });
		fx.release();
	};
	const worktree = (fx) => () => fx.lines("omp-g1.env")[0].split(" ")[0];
	const reopened = (fx) => setKata(fx, (s) => Object.assign(s.issues.g1, { status: "open", closed_reason: null, owner: null, metadata: { ...s.issues.g1.metadata, "work.status": "review" } }));
	const landed = async (fx, loop, n) => { await waitFor(fx, `${n} finished sessions`, () => fx.jsonl().length === n); return fx.jsonl().at(-1); };
	const evaluatorStarts = (fx) => fx.count("tern.log", /^tern new /);

	test("two files cited by the generator's and the evaluator's handoffs are attached in one command, one under its flattened name, before the worktree goes; the uncited third goes with it", async () => {
		const fx = await fixture();
		writeFileSync(fx.f("evaluate-g1"), "close");
		const loop = startLoop(fx);
		const wt = worktree(fx);
		await session(fx, "generator", wt, { ".evidence/g1/run.txt": "5 passed\n", ".evidence/g1/narrow/list.png": "png bytes", ".evidence/g1/notes.txt": "mine" }, ".evidence/g1/run.txt", "ran the tests");
		await session(fx, "evaluator", wt, {}, ".evidence/g1/narrow/list.png", ".evidence/nothing-here.png");
		await landed(fx, loop, 2);
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		const adds = fx.lines("kata.log").filter((l) => l.startsWith("docbank attachments add"));
		expect(adds).toHaveLength(1);
		expect(adds[0]).toMatch(/^docbank attachments add g1 \S+\/narrow-list\.png \S+\/run\.txt --reuse-existing --json$/);
		const made = attachments(fx);
		expect(made.map((a) => [a.name, a.size]).sort()).toEqual([["narrow-list.png", 9], ["run.txt", 9]]); // the bytes of the files that were in the worktree
		expect(JSON.parse(fx.issue().metadata[META_KEY]).sort()).toEqual(made.map((a) => a.id).sort());
		expect(fx.issue().status).toBe("closed");
		expect(readdirSync(join(fx.repo, ".worktrees"))).not.toContain("g1"); // the worktree is gone, its cited files kept
	}, 60_000);

	test("a failed upload keeps the worktree and the run's notes name why; the next cleanup uploads and removes it", async () => {
		const fx = await fixture();
		writeFileSync(fx.f("evaluate-g1"), "close");
		writeFileSync(fx.f("fail-docbank"), "");
		const loop = startLoop(fx);
		const wt = worktree(fx);
		await session(fx, "generator", wt, { ".evidence/g1/run.txt": "5 passed\n" }, ".evidence/g1/run.txt");
		await session(fx, "evaluator", wt, {}, "ran the tests");
		const first = await landed(fx, loop, 2);
		expect(first.notes).toEqual([expect.stringContaining(`kept ${wt()}: couldn't keep its evidence as attachments: kata docbank attachments: {"error":{"kind":"internal","message":"docbank: connection refused"`)]);
		expect(readdirSync(join(fx.repo, ".worktrees"))).toContain("g1");
		expect(attachments(fx)).toEqual([]);
		expect(fx.issue().metadata[META_KEY]).toBeUndefined();

		rmSync(fx.f("fail-docbank"));
		reopened(fx); // another evaluation of g1: its cleanup tries again
		await waitFor(fx, "a second evaluator", () => evaluatorStarts(fx) === 3);
		fx.release();
		const second = await landed(fx, loop, 3);
		expect(second.notes).toEqual([]);
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		expect(attachments(fx).map((a) => a.name)).toEqual(["run.txt"]);
		expect(JSON.parse(fx.issue().metadata[META_KEY])).toEqual(attachments(fx).map((a) => a.id));
		expect(readdirSync(join(fx.repo, ".worktrees"))).not.toContain("g1");
	}, 90_000);

	test("a kata with no Docbank: the worktree goes as before and the feed says once that evidence is not kept, however many landings follow", async () => {
		const fx = await fixture();
		writeFileSync(fx.f("evaluate-g1"), "close");
		writeFileSync(fx.f("docbank-off"), "");
		const loop = startLoop(fx);
		const wt = worktree(fx);
		await session(fx, "generator", wt, { ".evidence/g1/run.txt": "5 passed\n" }, ".evidence/g1/run.txt");
		await session(fx, "evaluator", wt, {}, "ran the tests");
		const first = await landed(fx, loop, 2);
		expect(first.notes).toEqual([]);
		expect(readdirSync(join(fx.repo, ".worktrees"))).not.toContain("g1");
		const notices = () => feed(fx).filter((e) => e.text.includes("Evidence is not kept"));
		expect(notices()).toHaveLength(1);
		expect(notices()[0].text).toContain("kata has no Docbank (docbank_not_configured)");
		expect(attachments(fx)).toEqual([]);

		reopened(fx); // a second landing, with the same file cited again
		await waitFor(fx, "a second evaluator", () => evaluatorStarts(fx) === 3);
		put(wt(), { ".evidence/g1/run.txt": "again\n" });
		fx.release();
		await landed(fx, loop, 3);
		expect(fx.count("kata.log", /^docbank attachments add/)).toBe(2); // asked again, said once
		expect(notices()).toHaveLength(1);
		expect(readdirSync(join(fx.repo, ".worktrees"))).not.toContain("g1");
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 90_000);

	test("handoffs that cite no .evidence/ path run no attachment command, and the worktree goes with its files", async () => {
		const fx = await fixture();
		writeFileSync(fx.f("evaluate-g1"), "close");
		const loop = startLoop(fx);
		const wt = worktree(fx);
		await session(fx, "generator", wt, { ".evidence/g1/run.txt": "5 passed\n" }, "bun test: 5 passed");
		await session(fx, "evaluator", wt, {}, "ran the loop again", "docs/loop.md");
		await landed(fx, loop, 2);
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		expect(fx.lines("kata.log").filter((l) => l.includes("docbank"))).toEqual([]);
		expect(readdirSync(join(fx.repo, ".worktrees"))).not.toContain("g1");
		expect(fx.issue().metadata[META_KEY]).toBeUndefined();
	}, 60_000);
});

// ── what is cited, what it is called, what a rerun does ─────────────────────────────────────
describe("keep", () => {
	const worktree = (files) => { const wt = scratchDir("evidence-wt-"); put(wt, files); return wt; };
	// kata as the daemon answers: attachments with reuse, a meta write that can fail once, a Docbank that can be missing.
	const world = ({ metaFailsOnce = false, off = false } = {}) => {
		const w = { refs: [], meta: {}, calls: [], notes: [], metaFailsOnce, off };
		const kata = async (args) => {
			w.calls.push(args);
			if (args[1] === "attachments") {
				if (w.off) throw new Error('kata docbank attachments: {"error":{"kind":"internal","code":"docbank_not_configured","message":"docbank not configured"}}');
				const files = args.slice(4, args.indexOf("--reuse-existing"));
				return JSON.stringify({ results: files.map((file) => {
					const name = file.split("/").pop(), bytes = Bun.file(file).size;
					const same = w.refs.find((r) => r.name === name && r.size === bytes);
					if (same) return { file, attachment_id: same.id };
					w.refs.push({ id: `a${w.refs.length + 1}`, name, size: bytes });
					return { file, attachment_id: w.refs.at(-1).id };
				}) });
			}
			if (w.metaFailsOnce) { w.metaFailsOnce = false; throw new Error("kata meta set: daemon went away"); }
			w.meta[args[3]] = JSON.parse(args[4]);
			return "";
		};
		w.keep = makeEvidence({ logFile: join(scratchDir("evidence-log-"), "log.jsonl"), show: async () => ({ issue: { metadata: { ...w.meta } } }), kata, say: (t) => w.notes.push(t), clock: () => "t", yellow: (t) => t }).keep;
		return w;
	};

	test("a cited folder is every file in it, a file under two entries is attached once, and nothing else in .evidence is read", () => {
		const wt = worktree({ ".evidence/g1/a.txt": "a", ".evidence/g1/deep/b.txt": "b", ".evidence/g2/c.txt": "c", ".evidence/loose.txt": "l" });
		const files = citedFiles([".evidence/g1", ".evidence/g1/a.txt", ".evidence/gone.txt"], wt);
		expect(files.map(([rel]) => rel)).toEqual(["g1/a.txt", "g1/deep/b.txt"]);
		expect(flatNames(files, "g1")).toEqual(["a.txt", "deep-b.txt"]);
		expect(flatNames(citedFiles([".evidence/loose.txt", ".evidence/g2"], wt), "g1")).toEqual(["g2-c.txt", "loose.txt"]); // no folder of its own to drop: its path below .evidence
	});

	test("two cited files that flatten to the same name both get attached, told apart by name", () => {
		const wt = worktree({ ".evidence/g1/a-b.png": "dash", ".evidence/g1/a/b.png": "folder", ".evidence/g1/a/b-2.png": "third" });
		const files = citedFiles([".evidence/g1"], wt);
		const names = flatNames(files, "g1");
		expect(new Set(names).size).toBe(3);
		expect(names).toEqual(["a-b.png", "a-b-2.png", "a-b-3.png"]); // a-b.png; a/b-2.png is a-b-2.png as it is; a/b.png flattens to the taken a-b.png, so -2 (taken), then -3
		expect(files.map(([, real]) => real.split("/").slice(-2).join("/"))).toEqual(["g1/a-b.png", "a/b-2.png", "a/b.png"]);
	});

	test("a link leading out of .evidence is never followed, cited or inside a cited folder, nor is a path that climbs out", async () => {
		const outside = scratchDir("evidence-outside-");
		writeFileSync(join(outside, "secret.txt"), "key");
		const wt = worktree({ ".evidence/g1/ok.txt": "ok", "secret-copy.txt": "s" });
		symlinkSync(join(outside, "secret.txt"), join(wt, ".evidence/g1/leak.txt"));
		symlinkSync(outside, join(wt, ".evidence/g1/leakdir"));
		const w = world();
		expect(await w.keep("g1", wt, JSON.stringify({ commit: "b".repeat(40), acceptance: [], evidence: [".evidence/g1", ".evidence/g1/leak.txt", ".evidence/g1/leakdir/secret.txt", ".evidence/../secret-copy.txt"], blocker: null }))).toBeNull();
		expect(w.refs.map((r) => r.name)).toEqual(["ok.txt"]);
	});

	test("a rerun after a crash between the upload and the id record attaches nothing twice and records the same ids; a file a person attached is not claimed", async () => {
		const wt = worktree({ ".evidence/g1/one.txt": "1", ".evidence/g1/sub/two.txt": "22" });
		const w = world({ metaFailsOnce: true });
		w.refs.push({ id: "p1", name: "person.png", size: 3 });
		const h = handoff(".evidence/g1");
		expect(await w.keep("g1", wt, h)).toContain("couldn't keep its evidence as attachments: kata meta set: daemon went away");
		expect(w.refs.map((r) => r.name)).toEqual(["person.png", "one.txt", "sub-two.txt"]);
		expect(w.meta[META_KEY]).toBeUndefined();
		expect(await w.keep("g1", wt, h)).toBeNull();
		expect(w.refs).toHaveLength(3); // nothing twice
		expect(w.meta[META_KEY]).toEqual(["a2", "a3"]);
		const metaWrites = w.calls.filter((c) => c[0] === "meta").length;
		expect(await w.keep("g1", wt, h)).toBeNull(); // a third time changes nothing
		expect(w.refs).toHaveLength(3);
		expect(w.calls.filter((c) => c[0] === "meta")).toHaveLength(metaWrites);
	});

	test("a kata with no Docbank lets the worktree go and says so once; nothing cited means no command at all", async () => {
		const wt = worktree({ ".evidence/g1/run.txt": "x" });
		const w = world({ off: true });
		expect(await w.keep("g1", wt, handoff(".evidence/g1/run.txt"))).toBeNull();
		expect(await w.keep("g1", wt, handoff(".evidence/g1/run.txt"))).toBeNull();
		expect(w.notes).toHaveLength(1);
		const none = world();
		expect(await none.keep("g1", wt, handoff("ran it", ".evidence/missing.txt"))).toBeNull();
		expect(none.calls).toEqual([]);
	});
});
