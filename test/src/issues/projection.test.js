// verificationOf (src/issues/projection.ts): the stored pass is current while a rebuild from live kata matches, stale with why
// once a Criterion moves, unreadable when its record is broken, none when absent.
import { expect, test } from "bun:test";
import { normalizeShow } from "../../../src/issues/status.ts";
import { verificationOf } from "../../../src/issues/projection.ts";
import { MANIFEST_KEY } from "../../../src/issues/verification.ts";
import { passRecords } from "../../support/verification-fixture.js";

const SHA = "b".repeat(40);
const raw = () => ({ issue: { short_id: "a1", uid: "u-a1", title: "Support login", body: "", status: "open", metadata: {} },
	children: [{ short_id: "c1", uid: "u-c1", title: "Links sign in", body: "", labels: ["acceptance"], status: "open", metadata: {} }] });
const withPass = () => {
	const r = raw(), rec = passRecords(r, { candidate: SHA, attempt: "e1" });
	Object.assign(r.issue.metadata, rec.issue);
	Object.assign(r.children[0].metadata, rec.children.c1);
	return r;
};

test("current, then stale once a Criterion changes", () => {
	const r = withPass();
	expect(verificationOf(normalizeShow(r))).toMatchObject({ state: "current", problems: [], archived: [], manifest: { candidate: SHA, attempt: "e1", round: 1 } });
	r.children[0].title = "Links sign in within a minute";
	const v = verificationOf(normalizeShow(r));
	expect(v.state).toBe("stale");
	expect(v.problems.length).toBeGreaterThan(0);
});

test("a broken manifest is unreadable; none is none", () => {
	const r = raw();
	expect(verificationOf(normalizeShow(r))).toMatchObject({ state: "none", manifest: null, problems: [] });
	r.issue.metadata[MANIFEST_KEY] = "{nope";
	expect(verificationOf(normalizeShow(r))).toMatchObject({ state: "unreadable", manifest: null });
});
