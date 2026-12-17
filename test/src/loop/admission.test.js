// admission.ts: the dry-run skip reasons, makeFill's claiming passes, the file-overlap clash fallback and claimState.
import { describe, expect, spyOn } from "bun:test";
import { claimState, clashKey, clashReason, makeFill, projectAdmission, skipReason } from "../../../src/loop/admission.ts";
import { readIntake } from "../../../src/loop/intake.ts";
import { concurrent as test } from "../../support/loop-fixture.js";

describe("dry-run skip reasons", () => {
	const c = (over = {}) => ({ open: [], ready: new Set(["x"]), gate: null, limit: () => null, slots: 1, inUse: 1, ...over });
	const x = (more = {}) => ({ short_id: "x", labels: null, owner: null, metadata: { "intake.done": "done" }, ...more });
	test("not ready says why; the gate comes before limits; the evaluator's limit is asked for review", () => {
		expect(skipReason(x({ metadata: { someday: true, "intake.done": "done" } }), c({ ready: new Set() }))).toBe("not ready: someday");
		expect(skipReason(x({ metadata: {} }), c({ ready: new Set() }))).toBe("waiting for intake");
		expect(skipReason(x(), c({ ready: new Set() }))).toBe("not ready: blocked"); // the word roundhouse next --queue uses for the same state
		expect(skipReason(x(), c({ gate: { block: true }, limit: () => "over" }))).toBe("main fails the check and its repair issue isn't filed yet");
		expect(skipReason(x(), c({ gate: { only: "x" } }))).toBe("no free slot (1 slot, 1 in use)"); // the repair issue itself isn't gated
		expect(skipReason(x({ metadata: { "intake.done": "done", "work.status": "review" } }), c({ limit: (role) => role }))).toBe("evaluator");
		expect(skipReason(x({ metadata: { "intake.done": "done", "work.status": "rejected" } }), c({ limit: (role) => role }))).toBe("generator");
	});
	test("every branch, in order, with its wording", () => {
		const rows = [
			[x({ owner: "andy" }), {}, "owned by andy"],
			[x({ owner: "generator", metadata: { "work.status": "building" } }), {}, "owned by generator (building)"],
			[x({ metadata: { "work.status": "reviewing" } }), {}, "reviewing with no owner"],
			[x({ metadata: { "work.status": "building" } }), {}, "building with no owner"],
			[x({ metadata: { "intake.done": "done", "work.status": "blocked" } }), {}, "blocked: waiting on you"],
			[x({ metadata: { "intake.done": "done", "work.status": "review", "work.attention": "stuck" } }), {}, "waiting on you"],
			[x({ metadata: { "work.status": "approved" } }), { merging: new Map([["x", "pr#1"]]) }, "approved: pr#1; the loop follows it each round, in no slot"],
			[x({ labels: ["acceptance"] }), {}, "acceptance criterion: its parent's evaluator checks it"],
			[x({ metadata: {} }), {}, "waiting for intake"],
			[x(), { ready: new Set(), open: [{ short_id: "b", blocks: [{ short_id: "x" }] }, { short_id: "c", blocks: [] }] }, "not ready: blocked by b"],
			[x(), { ready: new Set() }, "not ready: blocked"],
			[x(), { gate: { block: true } }, "main fails the check and its repair issue isn't filed yet"],
			[x(), { gate: { only: "y" } }, "main fails the check: only its repair issue y is admitted"],
			[x(), { limit: () => "over its limit" }, "over its limit"],
			[x(), { paused: true }, "the running loop is paused (roundhouse --resume resumes it)"],
			[x(), { slots: 2, inUse: 2 }, "no free slot (2 slots, 2 in use)"],
		];
		for (const [issue, over, why] of rows) expect(skipReason(issue, c(over))).toBe(why);
	});
});

describe("the collision judge's kept answers", () => {
	const work = (over = {}) => ({ shown: { issue: { short_id: "a", title: "Issue a", body: "Make it fast.", ...over.issue }, children: over.children ?? [{ short_id: "a1", title: "p95 under 100 ms", body: "", status: "open" }],
		links: over.links ?? [{ type: "blocks", from: { short_id: "a" }, to: { short_id: "z" } }], comments: [], labels: [] }, files: over.files ?? ["src/a.ts"] });
	const g1 = work({ issue: { short_id: "g1", title: "Issue one" }, links: [], children: [], files: [] });
	const base = clashKey(g1, work(), "@smol");
	test("the same inputs give the same key, however kata orders the links and whatever else it carries", () => {
		const links = [{ type: "related", from: { short_id: "a" }, to: { short_id: "y" } }, { type: "blocks", from: { short_id: "a" }, to: { short_id: "z" } }];
		expect(clashKey(g1, work({ issue: { updated_at: "later", revision: 9 }, children: undefined }), "@smol")).toBe(base);
		expect(clashKey(g1, work({ links }), "@smol")).toBe(clashKey(g1, work({ links: [...links].reverse() }), "@smol"));
	});
	test("each input the judgment stands on gives a new key: ticket text, an acceptance entry, a link, a changed file, the judge's model, and which side is in progress", () => {
		const changed = [
			["the title", clashKey(g1, work({ issue: { title: "Issue a, renamed" } }), "@smol")],
			["the text", clashKey(g1, work({ issue: { body: "Make it fast and small." } }), "@smol")],
			["an entry's wording", clashKey(g1, work({ children: [{ short_id: "a1", title: "p95 under 50 ms", body: "", status: "open" }] }), "@smol")],
			["an entry's status", clashKey(g1, work({ children: [{ short_id: "a1", title: "p95 under 100 ms", body: "", status: "closed" }] }), "@smol")],
			["a new entry", clashKey(g1, work({ children: [{ short_id: "a1", title: "p95 under 100 ms", body: "", status: "open" }, { short_id: "a2", title: "no new deps", body: "", status: "open" }] }), "@smol")],
			["a dependency", clashKey(g1, work({ links: [{ type: "blocks", from: { short_id: "y" }, to: { short_id: "a" } }] }), "@smol")],
			["the files changed", clashKey(g1, work({ files: ["src/a.ts", "src/b.ts"] }), "@smol")],
			["the other side's text", clashKey({ ...g1, shown: { ...g1.shown, issue: { ...g1.shown.issue, body: "now with a body" } } }, work(), "@smol")],
			["the judge's model", clashKey(g1, work(), "anthropic/claude-haiku")],
			["the sides swapped", clashKey(work(), g1, "@smol")],
		];
		for (const [what, key] of changed) expect({ what, same: key === base }).toEqual({ what, same: false });
		expect(new Set(changed.map(([, k]) => k)).size).toBe(changed.length);
	});
});

describe("admission", () => {
	function deps(over = {}) {
		const log = [];
		const d = {
			log, slots: () => 2, occupied: () => (d.n ?? 0), busy: () => [], draining: () => false, gate: () => null,
			nextIssue: async () => "generator abcd", reserve: async (role, id) => (log.push(`reserve ${id}`), { id, role }),
			unreserve: async (rec) => void log.push(`unreserve ${rec.id}`), clash: async () => null, onClash: () => {},
			allowed: async () => true, onSkip: (id, e) => void d.log.push(`skip ${id}: ${e.message}`), launch: async (rec) => (log.push(`launch ${rec.id}`), d.n = (d.n ?? 0) + 1, true),
			...over,
		};
		return d;
	}
	test("fills to the slot limit and keeps the claims it launched", async () => {
		const d = deps();
		let i = 0;
		d.nextIssue = async () => `generator i${++i}`;
		await makeFill(d)();
		expect(d.log).toEqual(["reserve i1", "launch i1", "reserve i2", "launch i2"]);
	});
	test("drain after the pick or the clash check claims nothing; drain after the claim releases it", async () => {
		let drain = false;
		const d = deps({ draining: () => drain, nextIssue: async () => { drain = true; return "generator abcd"; } });
		await makeFill(d)();
		expect(d.log).toEqual([]); // selection is read-only: nothing to release
		const d2 = deps({ draining: () => drain, clash: async () => { drain = true; return null; } });
		drain = false;
		await makeFill(d2)();
		expect(d2.log).toEqual([]);
		const d3 = deps({ draining: () => drain, reserve: async (role, id) => { drain = true; d3.log.push(`reserve ${id}`); return { id, role }; } });
		drain = false;
		await makeFill(d3)();
		expect(d3.log).toEqual(["reserve abcd", "unreserve abcd"]);
	});
	test("a claim someone else won is skipped without launching or releasing, and not asked for again", async () => {
		const queue = ["generator a1", "generator a2", ""];
		const seen = [];
		const d = deps({ nextIssue: async ({ exclude }) => (seen.push(exclude.join(",")), queue.shift()), reserve: async (role, id) => (d.log.push(`reserve ${id}`), id === "a1" ? null : { id, role }) });
		await makeFill(d)();
		expect(d.log).toEqual(["reserve a1", "reserve a2", "launch a2"]);
		expect(seen[1]).toBe("a1");
	});
	test("a clash, a refusal or a hold claims nothing and moves on to the next issue; the plan allowed returns goes to reserve", async () => {
		const queue = ["generator a1", "generator a2", "generator a3", ""];
		const seen = [];
		const d = deps({
			nextIssue: async ({ exclude }) => (seen.push(exclude.join(",")), queue.shift()),
			clash: async (r, id) => (id === "a1" ? { with: "z", why: "w" } : null),
			allowed: async (r, id) => id !== "a2" && { model: "m" },
			reserve: async (role, id, plan) => (d.log.push(`reserve ${id} ${plan.model}`), { id, role }),
		});
		d.slots = () => 5;
		await makeFill(d)();
		expect(d.log).toEqual(["reserve a3 m", "launch a3"]);
		expect(seen[1]).toBe("a1");
		expect(seen[2]).toBe("a1,a2");
	});
	test("an issue whose reserve, clash or allowed throws is skipped for the pass, reported once, and the next issue launches", async () => {
		for (const where of ["reserve", "clash", "allowed"]) {
			const queue = ["generator a1", "generator a2", ""];
			const seen = [];
			const d = deps({ nextIssue: async ({ exclude }) => (seen.push(exclude.join(",")), queue.shift()) });
			const ok = d[where];
			d[where] = async (role, id) => { if (where === "reserve") d.log.push(`reserve ${id}`); if (id === "a1") throw new Error(`${where} failed`); return where === "reserve" ? { id, role } : ok(); };
			await makeFill(d)();
			expect(d.log.filter((l) => l.startsWith("skip"))).toEqual([`skip a1: ${where} failed`]);
			expect(d.log).toContain("launch a2");
			expect(seen[1]).toBe("a1"); // not picked again within the pass
			expect(d.log.includes("unreserve a1")).toBe(false); // reserve settles its own claim; clash and allowed run before any claim
		}
	});
	test("a failed launch releases and stops; \"keep\" holds the claim and continues", async () => {
		const d = deps({ launch: async () => false });
		await makeFill(d)();
		expect(d.log).toEqual(["reserve abcd", "unreserve abcd"]);
		const k = deps({ launch: async (rec) => (k.log.push("launch"), "keep"), nextIssue: async () => (k.calls = (k.calls ?? 0) + 1) < 3 ? `generator q${k.calls}` : "" });
		await makeFill(k)();
		expect(k.log.some((l) => l.startsWith("unreserve"))).toBe(false);
	});
	test("a release failure is not swallowed", async () => {
		const d = deps({ launch: async () => false, unreserve: async () => { throw new Error("kata down"); } });
		await expect(makeFill(d)()).rejects.toThrow("kata down");
	});
	test("one pass at a time; a request during a pass runs another after it", async () => {
		let passes = 0, release;
		const gate = new Promise((r) => (release = r));
		const d = deps({ nextIssue: async () => { passes++; if (passes === 1) await gate; return ""; } });
		const fill = makeFill(d);
		const p1 = fill(), p2 = fill();
		expect(p1).toBe(p2);
		release();
		await p1;
		expect(passes).toBe(2);
	});
	test("issues skipped in a pass pile up in its exclude list after what's busy; the next pass asks for them again", async () => {
		const seen = [], launched = [];
		let queue = ["generator a1", "generator a2", "generator a3", "generator a4", ""];
		const d = deps({
			nextIssue: async ({ exclude }) => (seen.push(exclude.join(",")), queue.shift() ?? ""),
			reserve: async (role, id) => (id === "a1" ? null : { id, role }), // someone else got a1
			clash: async (r, id) => (id === "a2" ? { with: "z", why: "w" } : null),
			allowed: async (r, id) => id !== "a3", // a3 waits (a budget, a limit)
			launch: async (rec) => (launched.push(rec.id), true),
			busy: () => launched,
		});
		d.slots = () => 5;
		await makeFill(d)();
		expect(seen).toEqual(["", "a1", "a1,a2", "a1,a2,a3", "a4,a1,a2,a3"]);
		expect(launched).toEqual(["a4"]);
		seen.length = 0; queue = [""];
		await makeFill(d)();
		expect(seen).toEqual(["a4"]);
	});
	test("a failing main admits only its repair issue; no repair issue yet admits nothing", async () => {
		const only = [];
		let gate = { only: "fix1" };
		const d = deps({ gate: () => gate, nextIssue: async ({ only: o }) => (only.push(o), "") });
		await makeFill(d)();
		gate = { block: true };
		await makeFill(d)();
		expect(only).toEqual(["fix1"]);
	});
	test("next-issue output is validated", async () => {
		await expect(makeFill(deps({ nextIssue: async () => "wizard abcd" }))()).rejects.toThrow("roundhouse next printed");
	});
});

describe("capacity boost projection", () => {
	const pick = (id, role = "generator") => ({ role, id, title: `Issue ${id}` });
	// b and c collide with each other (linked), nothing else does
	const linked = new Set(["b c", "c b"]);
	const clash = async (id, against) => { const t = against.find((x) => linked.has(`${id} ${x.id}`)); return t ? { with: t.id, why: "linked in kata" } : null; };
	test("four ready issues, two colliding with each other, project exactly three compatible starts in scheduler order", async () => {
		const r = await projectAdmission({ picks: ["a", "b", "c", "d"].map((id) => pick(id)), clash });
		expect(r.starts.map((s) => s.id)).toEqual(["a", "b", "d"]);
		expect(r.waits).toEqual([{ id: "c", title: "Issue c", why: "linked in kata", with: "b" }]);
	});
	test("a collision with a running worker, a busy issue, a limit, the main gate and the cap hold picks back the way the fill would", async () => {
		const r = await projectAdmission({ picks: ["b", "e", "f", "g", "h"].map((id) => pick(id)), clash, running: [{ id: "c", title: "Issue c" }], busy: ["e"],
			limit: (role, id) => (id === "f" ? "f's sessions spent $10.00 of its $10.00 budget" : null) });
		expect(r.starts.map((s) => s.id)).toEqual(["g", "h"]);
		expect(r.waits.map((w) => [w.id, w.why])).toEqual([["b", "linked in kata"], ["f", "f's sessions spent $10.00 of its $10.00 budget"]]);
		expect((await projectAdmission({ picks: ["a", "d"].map((id) => pick(id)), clash, gate: { block: true } })).starts).toEqual([]);
		expect((await projectAdmission({ picks: ["a", "d"].map((id) => pick(id)), clash, gate: { only: "d" } })).starts.map((s) => s.id)).toEqual(["d"]);
		expect((await projectAdmission({ picks: ["a", "b", "d"].map((id) => pick(id)), clash, max: 2 })).starts.map((s) => s.id)).toEqual(["a", "b"]);
	});
	test("an evaluator is never held for a collision; nothing to start is no gain; a failing check is a wait, not a throw", async () => {
		const r = await projectAdmission({ picks: [pick("b"), pick("c", "evaluator")], clash });
		expect(r.starts.map((s) => [s.role, s.id])).toEqual([["generator", "b"], ["evaluator", "c"]]);
		expect(await projectAdmission({ picks: [pick("a")], busy: ["a"], clash })).toEqual({ starts: [], waits: [] });
		const broke = await projectAdmission({ picks: [pick("a"), pick("d")], clash: async (id) => { if (id === "a") throw new Error("kata down"); return null; } });
		expect(broke).toEqual({ starts: [pick("d")], waits: [{ id: "a", title: "Issue a", why: "admission failed: kata down" }] });
	});
});

describe("overlap fallback is deterministic", () => {
	const base = { linked: false, mineFiles: ["App/A.swift"], theirFiles: ["Kit/B.swift"] };
	test("links and shared files always clash", () => {
		expect(clashReason({ ...base, linked: true })).toBe("linked in kata");
		expect(clashReason({ ...base, theirFiles: ["App/A.swift"], score: 0 })).toMatch(/both change/);
	});
	test("with a model score, it decides", () => {
		expect(clashReason({ ...base, score: 0.9 })).toMatch(/model expects/);
		expect(clashReason({ ...base, score: 0.1 })).toBeNull();
	});
	test("without one: no file evidence or same area waits, disjoint areas go", () => {
		expect(clashReason({ ...base })).toBeNull();
		expect(clashReason({ ...base, theirFiles: [] })).toMatch(/didn't answer/);
		expect(clashReason({ ...base, theirFiles: ["App/Other.swift"] })).toMatch(/same area/);
		expect(clashReason({ linked: false, mineFiles: ["README.md"], theirFiles: ["package.json"] })).toBeNull();
		expect(() => readIntake({ duplicate: { choice: "constructor", probabilities: { constructor: 0.9 } } }, { duplicate: { criteria: { a: 1, none: 1 } } })).toThrow();
	});
	test("without a score the verdict reads neither the clock nor random numbers", () => {
		const boom = () => { throw new Error("clashReason must not read the clock or random numbers"); };
		const spies = [spyOn(Date, "now").mockImplementation(boom), spyOn(Math, "random").mockImplementation(boom)];
		try {
			expect(clashReason({ ...base })).toBeNull();
			expect(clashReason({ ...base, theirFiles: ["App/Other.swift"] })).toMatch(/same area/);
			expect(clashReason({ ...base, theirFiles: [] })).toMatch(/didn't answer/);
		} finally { for (const s of spies) s.mockRestore(); }
	});
});

describe("claim tokens", () => {
	const issue = (run, owner) => ({ issue: { owner, metadata: run ? { "work.run": run } : {} } });
	test("claimState: only the same token may touch the claim; a newer run by the same actor is not ours", () => {
		expect(claimState(issue("t1", "generator"), "generator", "t1")).toBe("ours");
		expect(claimState(issue("t1", null), "generator", "t1")).toBe("ours"); // already released: still this record's
		expect(claimState(issue("t2", "generator"), "generator", "t1")).toBe("other-run"); // replay vs a new worker
		expect(claimState(issue("t1", "evaluator"), "generator", "t1")).toBe("other-owner");
		expect(claimState(issue("t1", "generator"), "generator", null)).toBe("other-run"); // tokenless record, tokened issue
		expect(claimState(issue(null, "generator"), "generator", null)).toBe("ours");
	});
});
