// roundhouse issue <id> --json (src/issue.js), in-process on a fake kata: what the block's issue sheet reads.
import { expect, test } from "bun:test";
import { main } from "../src/issue.js";

const ref = (id, status = "open") => ({ short_id: id, status });
// kata show --json as kata 0.24 gives it: the issue, its children, its links (blocks: from blocks to) and comments
const SHOWN = {
	kid: {
		issue: { short_id: "kid", title: "Split the lexer", status: "open", owner: "generator", priority: 1, body: "Do it.\n\n```sh\nrm -rf /\n```", created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-02T00:00:00Z",
			metadata: { "work.status": "building", "work.attention": "needs-human", "work.attention_msg": "which lexer?" }, parent: ref("par") },
		labels: [{ label: "enhancement" }],
		children: [{ short_id: "c1", title: "Tokens", status: "open", metadata: { "work.status": "ready" } }, { short_id: "c2", title: "Spans", status: "closed", metadata: { "work.status": "approved" } }],
		links: [{ type: "blocks", from: ref("blk"), to: ref("kid") }, { type: "blocks", from: ref("kid"), to: ref("later") }],
		// kata's order isn't relied on: oldest first after sorting
		comments: [{ author: "evaluator", created_at: "2026-01-01T03:00:00Z", body: "third" }, { author: "generator", created_at: "2026-01-01T01:00:00Z", body: "first" }, { author: "human", created_at: "2026-01-01T02:00:00Z", body: "second" }],
	},
	par: { issue: { short_id: "par", title: "Rework the parser", status: "open" } },
	blk: { issue: { short_id: "blk", title: "Fix the grammar", status: "open" } },
	later: { issue: { short_id: "later", title: "Ship it", status: "open" } },
};
const kata = (cmd) => {
	const shown = cmd[1] === "show" ? SHOWN[cmd[2]] : null;
	return shown ? { code: 0, out: JSON.stringify(shown), err: "" } : { code: 4, out: "", err: JSON.stringify({ error: { kind: "not_found", message: `issue ${cmd[2]} not found` } }) };
};
const issue = async (argv, run = kata) => {
	const out = [], err = [];
	const code = await main({ argv: ["issue", ...argv], run: async (cmd) => run(cmd), stdout: (s) => out.push(s), stderr: (s) => err.push(s) });
	return { code, out, err };
};

test("issue --json prints the issue with its parent, children, blockers and comments oldest first", async () => {
	const r = await issue(["kid", "--json"]);
	expect([r.code, r.err]).toEqual([0, []]);
	expect(JSON.parse(r.out.join(""))).toEqual({
		id: "kid", title: "Split the lexer", status: "building", attention: { state: "needs-human", message: "which lexer?" }, owner: "generator", priority: 1, labels: ["enhancement"],
		created: "2026-01-01T00:00:00Z", updated: "2026-01-02T00:00:00Z", closed: null,
		parent: { id: "par", title: "Rework the parser" },
		children: [{ id: "c1", title: "Tokens", status: "ready" }, { id: "c2", title: "Spans", status: "closed" }],
		blockedBy: [{ id: "blk", title: "Fix the grammar", open: true }], blocks: [{ id: "later", title: "Ship it", open: true }],
		body: "Do it.\n\n```sh\nrm -rf /\n```",
		comments: [{ author: "generator", at: "2026-01-01T01:00:00Z", body: "first" }, { author: "human", at: "2026-01-01T02:00:00Z", body: "second" }, { author: "evaluator", at: "2026-01-01T03:00:00Z", body: "third" }],
	});
});

test("issue on an unknown id, or a failed kata, exits 1 with one line on stderr and nothing on stdout", async () => {
	const unknown = await issue(["zz9", "--json"]);
	expect([unknown.code, unknown.out, unknown.err.length, unknown.err[0].includes("\n")]).toEqual([1, [], 1, false]);
	expect(unknown.err[0]).toContain("zz9");
	const down = await issue(["kid", "--json"], () => ({ code: 1, out: "", err: "kata: can't reach the kata daemon\nretry later\n" }));
	expect([down.code, down.out, down.err]).toEqual([1, [], ["roundhouse issue: kata show kid: kata: can't reach the kata daemon"]]);
});
