// status/reported.js: session alerts and the block's reported texts (retryLabel, reportedText, usageResetAt).
import { describe, expect } from "bun:test";
import { localTime } from "../../../src/runtime/time.js";
import { reportedText, retryLabel, sessionAlert, usageLimitOf, usageResetAt } from "../../../src/status/reported.js";
import { concurrent as test } from "../../support/loop-fixture.js";

describe("session alerts", () => {
	test("an alert about a running or waiting bash command names only the tool", () => {
		const now = Date.parse("2026-01-01T01:00:00Z"), at = "2026-01-01T00:00:00Z";
		const tool = { name: "bash", command: "curl -H 'Authorization: Bearer abc123' https://example.test", since: at };
		const stuck = sessionAlert({ state: "working", since: at, activity: at, tool }, now);
		expect(stuck).toEqual({ kind: "stuck", why: "has run bash for 60 min: it looks stuck" });
		const approval = sessionAlert({ state: "waiting_approval", since: at, activity: at, tool }, now);
		expect(approval).toEqual({ kind: "approval", why: "is waiting for you to approve bash in its tab" });
	});
	test("a session held at its provider's usage limit is never stuck or provider-failing, however long it waits; without a reset time it is judged as any other", () => {
		const now = Date.parse("2026-01-02T00:00:00Z"), since = "2026-01-01T00:00:00Z";
		const held = { state: "usage_limit", since, activity: since, tool: null, usageLimit: { resetsAt: "2026-01-02T05:00:00Z" } };
		expect(sessionAlert(held, now)).toBeNull();
		expect(usageLimitOf(held)).toBe(Date.parse("2026-01-02T05:00:00Z"));
		const noReset = { ...held, usageLimit: { error: "usage limit reached" } };
		expect([usageLimitOf(noReset), usageLimitOf({ ...held, state: "idle" }), usageLimitOf(null)]).toEqual([null, null, null]);
		expect(sessionAlert(noReset, now)).toMatchObject({ kind: "stuck" });
	});
});

describe("the block's small texts", () => {
	const now = Date.parse("2026-01-01T01:00:00Z"), at = (min) => new Date(now - min * 60_000).toISOString();
	test("retryLabel: the model and the first line of its error, cut at 120 characters; its model when none is named", () => {
		expect(retryLabel({ model: "stub/m1", error: "429 rate limited\nretry-after: 30" })).toBe("stub/m1 (429 rate limited)");
		expect(retryLabel({ model: "stub/m1", error: "x".repeat(200) })).toBe(`stub/m1 (${"x".repeat(120)})`);
		expect([retryLabel({ model: "stub/m1" }), retryLabel({ error: "down" }), retryLabel(null)]).toEqual(["stub/m1", "its model (down)", "its model"]);
	});
	test("reportedText: approval, an answer, retrying with its model and minutes, a running tool's name (never its command) and minutes, else the state", () => {
		expect(reportedText({ state: "waiting_approval", tool: { name: "bash", since: at(9) } }, now)).toBe("waiting for approval");
		expect(reportedText({ state: "waiting_input" }, now)).toBe("waiting for an answer");
		expect(reportedText({ state: "retrying", since: at(3), retry: { model: "stub/m1", error: "503" } }, now)).toBe("retrying stub/m1 (503) · 3 min");
		expect(reportedText({ state: "working", tool: { name: "bash", command: "  GH_TOKEN=ghp_synthetic0123456789abcdefghij bun test\n--watch", since: at(4) } }, now)).toBe("running bash · 4 min");
		expect(reportedText({ state: "working", tool: { name: "read", since: at(61) } }, now)).toBe("running read · 61 min");
		expect(reportedText({ state: "working", tool: { name: "read", since: new Date(now + 60_000).toISOString() } }, now)).toBe("running read · 0 min"); // a clock ahead is never negative
		expect(reportedText({ state: "idle" }, now)).toBe("idle");
	});
	test("reportedText: a session held at its provider's usage limit says when it resumes", () => {
		const resetsAt = Date.parse("2026-01-02T05:30:00Z");
		expect(reportedText({ state: "usage_limit", since: at(3), usageLimit: { resetsAt: new Date(resetsAt).toISOString() } }, now)).toBe(`usage limit, resumes at ${localTime(resetsAt)}`);
		expect(localTime(new Date(2026, 0, 2, 5, 3).getTime())).toBe("2026-01-02 05:03");
	});
	test("usageResetAt: the soonest an account of the provider is back, the latest of its exhausted limits; null unless every account is out with a reset to come", () => {
		const now = 1_000_000, limit = (id, resetsAt, left) => ({ id, status: left > 0 ? "ok" : "exhausted", window: { resetsAt }, amount: { remainingFraction: left } });
		const account = (provider, ...limits) => ({ provider, limits });
		// both windows are out: back when the later one resets; another provider's report is none of its business
		expect(usageResetAt([account("anthropic", limit("5h", now + 60_000, 0), limit("7d", now + 600_000, 0)), account("openai-codex", limit("x", now + 1, 0))], "anthropic", now)).toBe(now + 600_000);
		// a window with room left doesn't count; an exhausted one is read from status as well as the fraction
		expect(usageResetAt([account("anthropic", limit("5h", now + 60_000, 0), limit("7d", now + 600_000, 0.4))], "anthropic", now)).toBe(now + 60_000);
		expect(usageResetAt([account("anthropic", { status: "exhausted", window: { resetsAt: now + 5 } })], "anthropic", now)).toBe(now + 5);
		// two accounts: the first to come back
		expect(usageResetAt([account("anthropic", limit("a", now + 900_000, 0)), account("anthropic", limit("b", now + 300_000, 0))], "anthropic", now)).toBe(now + 300_000);
		// an account that can still serve, no report, nothing exhausted, a reset already past or unknown: not a usage limit omp can wait out
		expect(usageResetAt([account("anthropic", limit("a", now + 900_000, 0)), account("anthropic", limit("b", now + 300_000, 0.2))], "anthropic", now)).toBeNull();
		expect(usageResetAt([account("openai-codex", limit("x", now + 1, 0))], "anthropic", now)).toBeNull();
		expect(usageResetAt([account("anthropic", limit("a", now + 1, 0.5))], "anthropic", now)).toBeNull();
		expect(usageResetAt([account("anthropic", limit("a", now - 1, 0))], "anthropic", now)).toBeNull();
		expect(usageResetAt([account("anthropic", limit("a", undefined, 0))], "anthropic", now)).toBeNull();
		expect([usageResetAt(undefined, "anthropic", now), usageResetAt([], "anthropic", now)]).toEqual([null, null]);
	});
});
