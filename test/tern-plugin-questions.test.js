// The Roundhouse block's Needs you card for a question in its fixed shape (wqh7): its decision, one button per option (the
// recommended one marked) that replies with that option's answer through the real `roundhouse reply` (a fake kata on PATH),
// roundhouse's escalation after it shown beside it, never in its place; an older free-prose question still answered by
// text. In a Tern of its own (test/tern-harness.js), beside the other plugin test files.
import { afterAll, beforeAll, expect } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MAIN, cellOf, click, ctl, node, repo, setProjects, shellIn, shot, showView, start, stop, test, texts, until } from "./tern-harness.js";

beforeAll(start);
afterAll(stop);

test("a structured question shows its decision and option buttons; a click replies with that answer, takes needs-human off and wakes the loop; a prose question is still answered by text", async () => {
	const r = repo("kappa"), now = Date.now();
	const woke = join(r.dir, "woke.log");
	const fakeLoop = Bun.spawn(["sh", "-c", `trap 'echo usr2 >> "$0"' USR2; while [ -d "\${0%/*}" ]; do sleep 0.1; done`, woke]); // ends with its repo
	try {
		r.put("loop.lock/owner.json", { pid: fakeLoop.pid, protocol: 2, token: "t", slots: 1 });
		const at = (mins) => new Date(now - mins * 60_000).toISOString();
		const q = { decision: "Should the new command be called sync or pull?", options: [{ answer: "sync", consequence: "matches the other tools' verb" }, { answer: "pull", consequence: "matches git's verb" }], recommended: "sync", why: "the README already says sync", context: "Both names are free." };
		const escalation = "roundhouse: 3 generator sessions in a row left q1 where it was, so it isn't launched again; read their comments, then reply with what to do next and it runs again.";
		const issue = (id, title, comments, metadata = {}) => ({ short_id: id, title, status: "open", labels: ["needs-human"], created_at: "2026-01-01T00:00:00Z", metadata, comments });
		const kataFile = join(r.dir, "fake-kata.json");
		writeFileSync(kataFile, JSON.stringify({ issues: {
			q1: issue("q1", "Name the command", [{ author: "generator", body: "Decision: Should the new command be called sync or pull? …", created_at: at(6) }, { author: "roundhouse", body: escalation, created_at: at(2) }], { "work.question": JSON.stringify({ ...q, by: "generator", at: at(6) }) }),
			p1: issue("p1", "Old prose question", [{ author: "evaluator", body: "Keep the old flag?", created_at: at(3) }]),
		} }));
		const kata = () => JSON.parse(readFileSync(kataFile, "utf8")).issues;
		setProjects(r.dir);
		await shellIn(r.dir);
		ctl("plugins", "fixtures"); // loads the plugin: this file's only test
		ctl("plugins", "run", "plugin.roundhouse.loops");
		const shown = () => texts(MAIN).join("\n");
		const button = (t) => node((n) => /\bsf-btn-label\b/.test(n.class ?? "") && n.text === t);
		const draft = () => { const n = node((x) => /\bsf-ed-text\b/.test(x.class ?? "")); return n ? n.text ?? "" : null; };
		await showView("Needs you");
		await until("both questions' rows", () => cellOf("q1") && cellOf("p1"), 15_000);
		expect(shown()).toContain(q.decision); // q1's row's reason is its decision, not roundhouse's escalation

		// q1's card: the decision, an option button each (sync marked recommended) with its consequence, why, the context,
		// and roundhouse's escalation under it; the reply field stays
		click(cellOf("q1"));
		await until("q1's card", () => draft() === "" && button("pull"), 10_000);
		for (const t of [q.decision, "matches the other tools' verb", "matches git's verb", "Recommended", ": the README already says sync", "Both names are free.", escalation, "Reply to q1"]) expect(shown()).toContain(t);
		expect(button("sync · recommended")).toBeTruthy();
		shot("question-options");
		click(button("pull"));
		await until("q1 to leave the list", () => !cellOf("q1"), 15_000);
		expect(kata().q1.comments.at(-1)).toMatchObject({ author: "human", body: "pull" });
		expect(kata().q1.labels).toEqual([]);
		expect(existsSync(r.state("replied/q1"))).toBe(true); // the loop clears its counters from this
		await until("the loop woken", () => existsSync(woke) && readFileSync(woke, "utf8").includes("usr2"));

		// p1's old free-prose question: its text and the reply field, no option buttons; a typed reply answers it
		click(cellOf("p1"));
		await until("p1's card", () => draft() === "" && shown().includes("Reply to p1"), 10_000);
		expect(shown()).toContain("Keep the old flag?");
		expect(button("pull")).toBeFalsy();
		ctl("type", JSON.stringify("Drop it"));
		await until("the typed draft", () => draft() === "Drop it", 5_000);
		ctl("key", "Meta+Enter");
		await until("p1 to leave the list", () => !cellOf("p1"), 15_000);
		expect(kata().p1.comments.at(-1)).toMatchObject({ author: "human", body: "Drop it" });
		expect(kata().p1.labels).toEqual([]);
	} finally {
		fakeLoop.kill();
	}
}, 120_000);
