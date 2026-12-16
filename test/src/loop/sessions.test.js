// loop/sessions.js: tabName.
import { expect } from "bun:test";
import { tabName } from "../../../src/loop/sessions.js";
import { concurrent as test } from "../../support/loop-fixture.js";

test("a tab with no title is named by its issue, never undefined", () => {
	expect(tabName("Fix it", "generator", "ab12")).toBe("Fix it · generator");
	expect(tabName(undefined, "generator", "ab12")).toBe("ab12 · generator");
	expect(tabName("", "evaluator", "ab12")).toBe("ab12 · evaluator");
});

// omp/prompts/roundhouse-next.md, as omp renders it for any role: a block outside every {% if … %} conditional is in each rendering.
