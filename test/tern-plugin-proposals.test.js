// The Roundhouse block's Needs you card for a proposed change to the guarded files (276f): its files and diff, Approve and Reject
// (`roundhouse approve`, here a fake that records its arguments), a failed one keeping the row. In a Tern of its own
// (test/tern-harness.js), beside the other plugin test files.
import { afterAll, beforeAll, expect } from "bun:test";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MAIN, board, cellOf, click, ctl, has, node, owner, plugin, polls, repo, setProjects, shellIn, shot, showView, start, stop, takenSoFar, test, texts, until } from "./tern-harness.js";

beforeAll(start);
afterAll(stop);

test("a pending proposal is a Needs you row whose card shows its files and diff; Approve and Reject (with its reason) run roundhouse approve and the row goes; a failed approve shows its message and leaves the row", async () => {
	const r = repo("sigma");
	owner(r, 1);
	board(r, {});
	const patch = "diff --git a/AGENTS.md b/AGENTS.md\n--- a/AGENTS.md\n+++ b/AGENTS.md\n@@ -1 +1 @@\n-old line\n+new line\n";
	const issue = (id) => ({ short_id: id, title: `Change ${id}`, status: "open", labels: [], created_at: "2026-01-01T00:00:00Z", metadata: {}, comments: [] });
	const ids = ["a1", "r1", "f1"];
	writeFileSync(join(r.dir, "fake-kata.json"), JSON.stringify({ issues: Object.fromEntries(ids.map((id) => [id, issue(id)])) }));
	for (const id of ids) r.put(`proposals/${id}.json`, { id, files: ["AGENTS.md"], patch, branch: `roundhouse/${id}`, by: "generator", at: new Date(Date.now() - 4 * 60_000).toISOString() });
	// roundhouse approve as a loop-less stand-in: it logs its arguments, fails with the message in approve-fails when that file
	// exists, else drops the proposal as the real one does once it has applied or rejected it
	const log = join(r.dir, "approve.log");
	writeFileSync(join(plugin, "src/approve.js"), `import { appendFileSync, existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
export async function main({ argv, cwd = process.cwd(), stdout = console.log, stderr = console.error }) {
	appendFileSync(join(cwd, "approve.log"), JSON.stringify(argv) + "\\n");
	if (existsSync(join(cwd, "approve-fails"))) { stderr(readFileSync(join(cwd, "approve-fails"), "utf8")); return 1; }
	rmSync(join(cwd, ".git/roundhouse/proposals", argv[1] + ".json"), { force: true });
	stdout(argv[2] === "--reject" ? "Rejected " + argv[1] : "Applied " + argv[1] + "'s proposal");
	return 0;
}
`);
	const calls = () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
	setProjects(r.dir);
	ctl("plugins", "fixtures"); // loads the plugin: this file's only test
	ctl("plugins", "run", "plugin.roundhouse.loops");
	const block = () => texts(MAIN), shown = () => block().join("\n");
	const label = (t) => node((n) => /\bsf-(btn|in)-label\b/.test(n.class ?? "") && n.text === t); // a disabled editor button draws as sf-in-label
	const draft = () => { const n = node((x) => /\bsf-ed-text\b/.test(x.class ?? "")); return n ? n.text ?? "" : null; };
	await showView("Needs you");
	await until("the proposals' rows", () => ids.every((id) => cellOf(id)), 15_000);
	for (const t of ["proposal", "proposes a change to AGENTS.md"]) expect(shown()).toContain(t);

	// the card: files, the diff as text, Approve and Reject (Reject needs its reason first)
	click(cellOf("a1"));
	await until("a1's card", () => draft() === "" && label("Approve"), 10_000);
	for (const t of ["Change a1", "AGENTS.md", "-old line", "+new line", "Reason for rejecting a1's proposal"]) expect(shown()).toContain(t);
	expect(label("Send")).toBeFalsy();
	expect(node((n) => /\bsf-in-seg\b/.test(n.class ?? "") && /\bdisabled\b/.test(n.class) && has(n.children ?? [], (c) => c.text === "Reject"))).toBeTruthy(); // Reject: no reason yet
	shot("proposal");
	click(label("Reject")); // disabled: nothing runs
	ctl("key", "Meta+Enter"); // and ⌘↵ sends nothing here
	await takenSoFar(); // the block took both (Tab and ⇧Tab back, drawn after them)
	await polls(1);
	expect(calls()).toEqual([]);

	// Approve: the command runs with the issue id, and the row goes
	click(label("Approve"));
	await until("a1 to leave the list", () => !cellOf("a1"), 15_000);
	expect(calls()).toEqual([["approve", "a1"]]);
	expect(cellOf("r1") && cellOf("f1")).toBeTruthy();

	// Reject with a reason: --reject and the typed reason, and the row goes
	click(cellOf("r1"));
	await until("r1's card", () => draft() === "" && label("Reject"), 10_000);
	ctl("type", JSON.stringify("Too broad"));
	await until("the typed reason", () => draft() === "Too broad", 5_000);
	click(label("Reject"));
	await until("r1 to leave the list", () => !cellOf("r1"), 15_000);
	expect(calls()).toEqual([["approve", "a1"], ["approve", "r1", "--reject", "-m", "Too broad"]]);

	// a failed approve: its message shows in the card, the row stays and can be tried again
	writeFileSync(join(r.dir, "approve-fails"), "f1's proposal doesn't apply to main (abc123): AGENTS.md, hunk @@ -1 +1 @@");
	click(cellOf("f1"));
	await until("f1's card", () => draft() === "" && label("Approve"), 10_000);
	click(label("Approve"));
	await until("the failure", () => shown().includes("doesn't apply to main (abc123)"), 10_000);
	expect(shown()).toContain("hunk @@ -1 +1 @@");
	expect(cellOf("f1")).toBeTruthy();
	expect(label("Approve")).toBeTruthy(); // still selectable, still decidable
	shot("proposal-failed");
	rmSync(join(r.dir, "approve-fails"));
	click(label("Approve"));
	await until("f1 to leave the list", () => !cellOf("f1"), 15_000);
	expect(calls().at(-1)).toEqual(["approve", "f1"]);
	expect(calls()).toHaveLength(4);
}, 120_000);
