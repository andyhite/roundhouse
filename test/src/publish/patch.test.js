// A proposed patch read for display (src/publish/patch.js) and drawn by towerView's proposal target (src/tower/tower-view.js proposalOf):
// what each file of it did, the bound on its text, and what the inbox says when the preview is not the whole patch.
import { expect, test } from "bun:test";
import { patchDigest, patchSections, previewPatch } from "../../../src/publish/patch.js";
import { towerView } from "../../../src/tower/tower-view.js";

const NOW = 1_800_000_000_000;
const modify = "diff --git a/AGENTS.md b/AGENTS.md\nindex 1..2 100644\n--- a/AGENTS.md\n+++ b/AGENTS.md\n@@ -1,2 +1,2 @@\n-old\n+new\n same\n";
const added = "diff --git a/.omp/x.md b/.omp/x.md\nnew file mode 100644\n--- /dev/null\n+++ b/.omp/x.md\n@@ -0,0 +1,2 @@\n+a\n+b\n";
const deleted = "diff --git a/.omp/y.md b/.omp/y.md\ndeleted file mode 100644\n--- a/.omp/y.md\n+++ /dev/null\n@@ -1 +0,0 @@\n-gone\n";
const renamed = "diff --git a/.omp/old.md b/.omp/new.md\nsimilarity index 100%\nrename from .omp/old.md\nrename to .omp/new.md\n";
const binary = "diff --git a/.omp/img.png b/.omp/img.png\nindex 1..2 100644\nBinary files a/.omp/img.png and b/.omp/img.png differ\n";

test("patchSections names each file with what happened to it and counts only hunk lines", () => {
	const s = patchSections(modify + added + deleted + renamed + binary);
	expect(s.map(({ text, ...rest }) => rest)).toEqual([
		{ path: "AGENTS.md", from: null, status: "modified", binary: false, adds: 1, dels: 1 },
		{ path: ".omp/x.md", from: null, status: "added", binary: false, adds: 2, dels: 0 },
		{ path: ".omp/y.md", from: null, status: "deleted", binary: false, adds: 0, dels: 1 },
		{ path: ".omp/new.md", from: ".omp/old.md", status: "renamed", binary: false, adds: 0, dels: 0 },
		{ path: ".omp/img.png", from: null, status: "modified", binary: true, adds: 0, dels: 0 },
	]);
	expect(s.map((x) => x.text).join("")).toBe(modify + added + deleted + renamed + binary);
	expect(patchSections("-just text\n+not a git diff\n")).toMatchObject([{ path: "patch", adds: 0, dels: 0 }]);
});

test("previewPatch cuts at a line, or inside a single line longer than the byte limit, and still counts every file", () => {
	const big = modify + `diff --git a/b b/b\n--- a/b\n+++ b/b\n@@ -1 +1 @@\n${"+z\n".repeat(50)}`;
	const lines = previewPatch(big, { bytes: 1 << 20, lines: 10 });
	expect(lines).toMatchObject({ truncated: true, lines: big.split("\n").length - 1, bytes: big.length, digest: patchDigest(big) });
	expect(lines.diff).toBe(big.split("\n").slice(0, 10).join("\n") + "\n");
	expect(lines.stats.map((s) => [s.path, s.adds])).toEqual([["AGENTS.md", 1], ["b", 50]]);
	const bytes = previewPatch(big, { bytes: 100, lines: 1000 });
	expect(bytes.truncated).toBe(true);
	expect(Buffer.byteLength(bytes.diff)).toBeLessThanOrEqual(100);
	expect(big.startsWith(bytes.diff)).toBe(true);
	expect(previewPatch(`+${"x".repeat(500)}\n`, { bytes: 100, lines: 10 }).diff.length).toBeLessThanOrEqual(101);
	expect(previewPatch(modify)).toMatchObject({ truncated: false, diff: modify });
});

// towerView's target for a proposal listed as `roundhouse waiting` lists it
const target = (proposal, id = "a1") => {
	const v = towerView([{ dir: "/r/x", name: "x", listed: true, last: null, error: null, feed: [], status: { running: true, slots: 1, main: { status: "ok" }, pending: [], recent: [], active: [] },
		waiting: [{ id, title: "Change", question: null, ask: null, reason: null, proposal: { files: ["AGENTS.md"], branch: "b", by: "generator", at: new Date(NOW - 60_000).toISOString(), ...proposal } }] }], NOW, {}, {}, null, null);
	return v.targets[`ask /r/x#${id}`];
};
const listed = (patch, over = {}, limit) => {
	const v = previewPatch(patch, limit);
	return { diff: v.diff, digest: v.digest, path: "/r/x/.git/roundhouse/proposals/a1.json", bytes: v.bytes, lines: v.lines, truncated: v.truncated, stats: v.stats, commit: "0123456789abcdef", ...over };
};

test("a proposal of several files draws one part each: statuses, counts, a binary file with no text, and its facts", () => {
	const t = target(listed(modify + added + deleted + renamed + binary));
	expect(t.proposal.parts.map((p) => [p.path, p.label, p.adds, p.dels, p.text !== null, p.note !== null])).toEqual([
		["AGENTS.md", "modified", 1, 1, true, false], [".omp/x.md", "added", 2, 0, true, false], [".omp/y.md", "deleted", 0, 1, true, false],
		[".omp/new.md", "renamed from .omp/old.md", 0, 0, true, false], [".omp/img.png", "modified · binary", null, null, false, true],
	]);
	expect(t.proposal).toMatchObject({ digest: patchDigest(modify + added + deleted + renamed + binary), patch: expect.stringMatching(/^sha256 [0-9a-f]{12} · commit 012345678$/), notice: null, full: false });
	expect(t.inbox.buttons.find((b) => b.key === "approve")).not.toHaveProperty("off");
});

test("a cut preview says how much of the patch it shows, marks the file it ends in, lists a file past the cut without text and offers the stored proposal", () => {
	const patch = modify + added + deleted;
	const t = target(listed(patch, {}, { bytes: 1 << 20, lines: 12 }), "a2");
	expect(t.proposal.notice.tone).toBe("warning");
	expect(t.proposal.notice.text).toContain(`Showing the first 12 of ${patch.split("\n").length - 1} lines`);
	expect(t.proposal.notice.text).toContain("Approve applies the whole patch");
	expect(t.proposal.notice.text).toContain("roundhouse approve a2 --show");
	expect(t.proposal.full).toBe(true);
	expect(t.proposal.parts.map((p) => [p.path, p.text !== null, p.note])).toEqual([
		["AGENTS.md", true, null], [".omp/x.md", true, "The preview ends inside this file."], [".omp/y.md", false, "Past the preview's cut: not shown here."],
	]);
	expect(t.proposal.parts[2]).toMatchObject({ adds: 0, dels: 1 }); // counted from the whole patch
});

test("a proposal with no patch text says so and turns Approve off, while Reject keeps its reason rule", () => {
	const t = target({ diff: "", digest: null, path: "/r/x/.git/roundhouse/proposals/a1.json", bytes: 0, lines: 0, truncated: false, stats: [] });
	expect(t.proposal).toMatchObject({ digest: null, parts: [], notice: { tone: "error" }, full: false });
	expect(t.proposal.notice.text).toContain("holds no patch text");
	expect(t.inbox.buttons.find((b) => b.key === "approve")).toMatchObject({ off: "There is no patch to apply" });
	expect(t.inbox.buttons.find((b) => b.key === "reject")).toMatchObject({ needs: "Type the reason first" });
});
