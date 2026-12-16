// roundhouse issue <id> --json (src/issues/issue.js), in-process on a fake kata: what the block's issue sheet reads.
import { expect, test } from "bun:test";
import { main } from "../../../src/issues/issue.js";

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
// kata docbank attachments ls --json: an object keyed by attachment id (kid has two files, in kata's order, one with no media type)
const FILES = { kid: { "01B": { name: "shot.png", media_type: "image/png", size: 2048 }, "01A": { name: "notes", size: 12 } } };
const kata = (cmd) => {
	if (cmd[1] === "docbank") return { code: 0, out: JSON.stringify({ attachments: FILES[cmd[4]] ?? {} }), err: "" };
	const shown = cmd[1] === "show" ? SHOWN[cmd[2]] : null;
	return shown ? { code: 0, out: JSON.stringify(shown), err: "" } : { code: 4, out: "", err: JSON.stringify({ error: { kind: "not_found", message: `issue ${cmd[2]} not found` } }) };
};
const issue = async (argv, run = kata, env = {}) => {
	const out = [], err = [];
	const code = await main({ argv: ["issue", ...argv], env, run: async (cmd, opts) => run(cmd, opts), stdout: (s) => out.push(s), stderr: (s) => err.push(s) });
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
		attachments: [{ id: "01B", name: "shot.png", size: 2048 }, { id: "01A", name: "notes", size: 12 }],
		body: "Do it.\n\n```sh\nrm -rf /\n```",
		comments: [{ author: "generator", at: "2026-01-01T01:00:00Z", body: "first" }, { author: "human", at: "2026-01-01T02:00:00Z", body: "second" }, { author: "evaluator", at: "2026-01-01T03:00:00Z", body: "third" }],
	});
});

test("issue --json gives no attachments, and no error, where kata has no Docbank; any other failure of the list fails the read", async () => {
	const run = (code) => (cmd) => (cmd[1] === "docbank"
		? { code: 1, out: JSON.stringify({ error: { kind: "validation", code, message: "x" } }), err: "" } : kata(cmd));
	const none = await issue(["kid", "--json"], run("docbank_not_configured"));
	expect([none.code, none.err, JSON.parse(none.out.join("")).attachments]).toEqual([0, [], []]);
	const down = await issue(["kid", "--json"], run("docbank_unreachable"));
	expect([down.code, down.out, down.err.length]).toEqual([1, [], 1]);
});

test("issue on an unknown id, or a failed kata, exits 1 with one line on stderr and nothing on stdout", async () => {
	const unknown = await issue(["zz9", "--json"]);
	expect([unknown.code, unknown.out, unknown.err.length, unknown.err[0].includes("\n")]).toEqual([1, [], 1, false]);
	expect(unknown.err[0]).toContain("zz9");
	const down = await issue(["kid", "--json"], () => ({ code: 1, out: "", err: "kata: can't reach the kata daemon\nretry later\n" }));
	expect([down.code, down.out, down.err]).toEqual([1, [], ["roundhouse issue: kata show kid: kata: can't reach the kata daemon"]]);
});

// What the sheet's comment field and label chips run: kata as you, never a loop role's author.
test("issue comment posts the text with kata comment as you, whatever KATA_AUTHOR and KATA_TEAMMATE say", async () => {
	const runs = [];
	const run = (cmd, opts) => { runs.push({ cmd, env: opts.env }); return { code: 0, out: "", err: "" }; };
	const r = await issue(["kid", "comment", "-m", "Looks good\n\n"], run, { PATH: "/bin", KATA_AUTHOR: "generator", KATA_TEAMMATE: "gen-1" });
	expect([r.code, r.err, r.out]).toEqual([0, [], ["Posted your comment on kid."]]);
	expect(runs).toEqual([{ cmd: ["kata", "comment", "kid", "-m", "Looks good"], env: { PATH: "/bin" } }]);
	const down = await issue(["kid", "comment", "-m", "hi"], () => ({ code: 1, out: "", err: "kata: can't reach the kata daemon\n" }));
	expect([down.code, down.out, down.err]).toEqual([1, [], ["roundhouse issue: kata comment kid: kata: can't reach the kata daemon"]]);
	const empty = await issue(["kid", "comment", "-m", "  \n"], () => { throw new Error("ran"); });
	expect([empty.code, empty.out, empty.err]).toEqual([2, [], ["Empty comment: nothing posted."]]);
});

test("issue label adds and removes a label, refuses acceptance and source with nothing run, and --labels lists the project's", async () => {
	const runs = [];
	const run = (cmd) => { runs.push(cmd); return { code: 0, out: JSON.stringify({ labels: [{ label: "bug", count: 3 }, { label: "enhancement", count: 1 }] }), err: "" }; };
	expect((await issue(["kid", "label", "add", " bug "], run)).out).toEqual(["Added label bug to kid."]);
	expect((await issue(["kid", "label", "rm", "bug"], run)).out).toEqual(["Removed label bug from kid."]);
	expect(runs).toEqual([["kata", "label", "add", "kid", "bug"], ["kata", "label", "rm", "kid", "bug"]]);
	for (const locked of ["acceptance", "source"]) {
		for (const verb of ["add", "rm"]) {
			const r = await issue(["kid", "label", verb, locked], () => { throw new Error("ran"); });
			expect([r.code, r.out, r.err[0].startsWith(locked)]).toEqual([2, [], true]);
		}
	}
	const labels = await issue(["--labels"], run);
	expect([labels.code, JSON.parse(labels.out[0])]).toEqual([0, ["bug", "enhancement"]]);
	expect((await issue(["kid", "label", "toggle", "bug"], run)).code).toBe(2);
});
