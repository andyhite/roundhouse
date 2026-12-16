// loop/intake.js: intake judgments and outcomes.
import { describe, expect } from "bun:test";
import { intakeOutcome, readIntake } from "../../../src/loop/intake.js";
import { concurrent as test } from "../../support/loop-fixture.js";

describe("intake judgments", () => {
	const questions = { priority: {}, duplicate: { criteria: { d1: "x", none: "y" } } };
	const answers = (over = {}) => ({ priority: { score: 1.4, probabilities: { 1: 0.6 } }, buildable: { noul: 0.9 }, size: { probabilities: { 2: 0.1 } }, duplicate: { choice: "d1", probabilities: { d1: 0.85 } }, ...over });
	test("readIntake reads each asked question and throws on an answer out of shape", () => {
		expect(readIntake(answers(), questions)).toEqual({ priority: { value: 1, p: 0.6 }, buildable: 0.9, oversized: 0.1, duplicate: { id: "d1", p: 0.85 } });
		expect(readIntake(answers(), {})).toEqual({ priority: null, buildable: 0.9, oversized: 0.1, duplicate: null }); // unasked: not read
		expect(readIntake(answers({ priority: { score: 4.4, probabilities: { 4: 1.2 } }, duplicate: { choice: "d1" } }), questions)).toMatchObject({ priority: { value: 4, p: null }, duplicate: { id: "d1", p: null } });
		expect(readIntake(answers({ duplicate: { choice: "none", probabilities: { none: 0.9 } } }), questions).duplicate).toBeNull();
		const bad = [
			[{ priority: { score: 5 } }, "no answers.priority.score from 0 to 4"],
			[{ priority: {} }, "no answers.priority.score from 0 to 4"],
			[{ buildable: { noul: 1.1 } }, "no answers.buildable.noul in 0..1"],
			[{ buildable: undefined }, "no answers.buildable.noul in 0..1"],
			[{ size: { probabilities: { 1: 0.5 } } }, 'no answers.size.probabilities["2"] in 0..1'],
			[{ duplicate: { choice: "zz" } }, "no answers.duplicate.choice among the candidates and none"],
		];
		for (const [over, why] of bad) expect(() => readIntake(answers(over), questions)).toThrow(`answered out of shape: ${why}`);
	});
	const judged = (buildable, oversized, dup) => ({ priority: { value: 0, p: 0.9 }, buildable, oversized, duplicate: dup });
	test("intakeOutcome thresholds: unbuildable below 0.5, a split at 0.7, a duplicate at 0.8", () => {
		const rows = [
			[judged(0.49, 0, null), { ask: true, related: null }, "held: no checkable criteria (0.49)"],
			[judged(0.5, 0, null), { ask: false, related: null }, null],
			[judged(0.9, 0.69, null), { ask: false }, null],
			[judged(0.9, 0.7, null), { ask: false }, "split suggested (0.70)"],
			[judged(0.9, 0, { id: "d1", p: 0.79 }), { related: null }, null],
			[judged(0.9, 0, { id: "d1", p: 0.8 }), { related: "d1" }, "related to d1"],
			[judged(0.9, 0, { id: "d1", p: null }), { related: null }, null],
		];
		for (const [j, outcome, line] of rows) {
			const out = intakeOutcome({ priority: 1 }, j, 2);
			expect(out).toMatchObject({ priority: null, source: null, ...outcome });
			expect(out.feed).toEqual(["priority 1 (kept)", ...(line ? [line] : [])]);
			expect(out.notes).toHaveLength(line ? 1 : 0);
		}
	});
	test("an issue without a priority takes the judge's, else intake.defaultPriority, and nothing else without a judge", () => {
		const byJudge = intakeOutcome({}, judged(0.9, 0, null), 2);
		expect(byJudge).toMatchObject({ priority: 0, source: "judge", ask: false, feed: ["priority 0 (judge 0.90)"] });
		expect(byJudge.notes[0]).toContain("the intake judge rates it urgent (0.90)");
		expect(intakeOutcome({}, null, 3)).toMatchObject({ priority: 3, source: "default", ask: false, related: null, feed: ["priority 3 (default)"] });
		expect(intakeOutcome({ priority: 2 }, null, 3)).toMatchObject({ priority: null, source: null, feed: ["priority 2 (kept)"], notes: [] });
	});
});
