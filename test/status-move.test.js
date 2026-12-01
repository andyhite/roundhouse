// moveStatus and statusWrites (src/core.js): each transition the loop makes writes the kata calls its caller made
// before they went through one function, as the same actor; an expected status the issue doesn't show writes nothing.
import { expect, test } from "bun:test";
import { moveStatus } from "../src/core.js";

const row = (labels) => ({ short_id: "a1", status: "open", labels, metadata: { "intake.done": "done" } });
const shown = (labels) => ({ issue: { short_id: "a1", status: "open", metadata: { "intake.done": "done" } }, labels: labels.map((label) => ({ label, author: "x" })) });
async function calls(r, from, to, opts) {
	const made = [];
	await moveStatus(async (args, as) => void made.push([...args, as ?? null]), "a1", r, from, to, opts);
	return made;
}

test("claim as generator and as evaluator", async () => {
	expect(await calls(row([]), ["ready", "rejected"], "building")).toEqual([["label", "add", "a1", "generating", null]]);
	expect(await calls(row(["needs-work"]), ["ready", "rejected"], "building")).toEqual([["label", "add", "a1", "generating", null]]);
	expect(await calls(row(["needs-review"]), "review", "reviewing")).toEqual([["label", "add", "a1", "evaluating", null]]);
});

test("generator handoff and evaluator fail flip the lane under the claim, old lane off first", async () => {
	const lanes = ["triage", "ready", "review", "rejected"];
	expect(await calls({ labels: ["generating", "needs-work"] }, lanes, "review")).toEqual([["label", "rm", "a1", "needs-work", null], ["label", "add", "a1", "needs-review", null]]);
	expect(await calls({ labels: ["generating"] }, lanes, "review")).toEqual([["label", "add", "a1", "needs-review", null]]);
	expect(await calls({ labels: ["evaluating", "needs-review"] }, lanes, "rejected")).toEqual([["label", "rm", "a1", "needs-review", null], ["label", "add", "a1", "needs-work", null]]);
});

test("evaluator pass with publish pr: merging on before the review lane comes off", async () => {
	expect(await calls({ labels: ["needs-review"] }, ["review", "rejected"], "approved", { as: "roundhouse" }))
		.toEqual([["label", "add", "a1", "merging", "roundhouse"], ["label", "rm", "a1", "needs-review", "roundhouse"]]);
});

test("release takes the claim off, back to the lane under it", async () => {
	expect(await calls(shown(["generating", "needs-review"]), "building", undefined)).toEqual([["label", "rm", "a1", "generating", null]]);
	expect(await calls(row(["evaluating", "needs-work"]), "reviewing", undefined)).toEqual([["label", "rm", "a1", "evaluating", null]]);
});

test("escalate puts a hold on with its comment; reply takes it off", async () => {
	expect(await calls(null, undefined, "blocked", { comment: "why", as: "roundhouse" })).toEqual([["label", "add", "a1", "needs-human", "--comment", "why", "roundhouse"]]);
	expect(await calls(shown(["needs-human", "needs-review"]), "blocked", undefined)).toEqual([["label", "rm", "a1", "needs-human", null]]);
	expect(await calls(row(["needs-human"]), undefined, "blocked")).toEqual([]); // already held: not added again
});

test("a closed issue loses every lane it shows, in the caller's order", async () => {
	expect(await calls(shown(["merging", "needs-review"]), ["approved", "review", "rejected"], null)).toEqual([["label", "rm", "a1", "merging", null], ["label", "rm", "a1", "needs-review", null]]);
});

test("a wrong expected status writes nothing and reports the lost race", async () => {
	const made = [];
	const err = await moveStatus(async (a) => void made.push(a), "a1", row(["needs-review"]), ["ready", "rejected"], "building").catch((e) => e);
	expect(made).toEqual([]);
	expect(err).toMatchObject({ lost: true, status: 5 });
	expect(err.message).toContain("a1 is review, not ready or rejected");
	expect(await moveStatus(async (a) => void made.push(a), "a1", row([]), "blocked", undefined).catch((e) => e.lost)).toBe(true);
	expect(made).toEqual([]);
});
