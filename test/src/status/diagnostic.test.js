import { expect, test } from "bun:test";
import { diagnosticReport, REPORTED, sanitize } from "../../../src/status/diagnostic.js";
import { towerView } from "../../../src/tower/tower-view.js";

const HOME = "/Users/zed";
// Synthetic credentials: the shapes the sanitizer knows, none of them real.
const GH = `ghp_${"a1B2c3D4e5".repeat(4)}`;
const ANT = `sk-ant-api03-${"Zy9".repeat(12)}`;
const JWT = `eyJ${"abcdefgh"}.${"ijklmnop"}.${"qrstuvwx"}`;
const AWS = `AKIA${"ABCDEFGHIJKLMNOP"}`;
const SLACK = ["xoxb", "1234567890", "abcdefghij"].join("-");
const PEM = `${["-----BEGIN", "RSA", "PRIVATE", "KEY-----"].join(" ")}\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\n${["-----END", "RSA", "PRIVATE", "KEY-----"].join(" ")}`;
const clean = (text) => sanitize(text, HOME);

test("sanitize removes terminal escapes, control characters and bidi overrides, and keeps the text and its lines", () => {
	const dirty = "\u001b[31mFAIL\u001b[0m a\u001b]0;title\u0007b\u001b]8;;http://x\u001b\\c\u0000d\u0008e\u009bf\u202eg\r\nline 2\tkept\rline 3";
	expect(clean(dirty)).toBe("FAIL abcdefg\nline 2\tkept\nline 3");
	expect(clean("\u001b[2")).toBe("");
});

test("sanitize replaces every credential shape and the value of a secret-named setting, and nothing around them", () => {
	const text = [
		`token ${GH} and ${ANT}`, `Authorization: Bearer ${["tok", "1234567890abcdef"].join("_")}`, `jwt ${JWT} aws ${AWS}`, `GITHUB_TOKEN=abc123`, `"password": "hunter2hunter2"`,
		"api_key: 'k-1234'", "postgres://admin:s3cr3tpw@db.internal/app", PEM, `slack ${SLACK}`,
	].join("\n");
	const out = clean(text);
	for (const secret of [GH, ANT, "tok_1234567890abcdef", JWT, AWS, SLACK, "abc123", "hunter2hunter2", "k-1234", "s3cr3tpw", "MIIEvQIBADANBgkqhkiG9w0BAQEFAASC", "BEGIN"]) expect(out).not.toContain(secret);
	expect(out).toContain("postgres://[redacted]@db.internal/app");
	expect(out).toContain("GITHUB_TOKEN=[redacted]");
});

test("sanitize keeps what is not a secret: a commit sha, an author, a relative path with a line, a URL", () => {
	const text = "commit c0ffee1234567890c0ffee1234567890c0ffee12 author: andyhite at src/loop/loop.js:42 see https://example.com/a/b and 2026/12/14 and/or";
	expect(clean(text)).toBe(text);
});

test("sanitize cuts every absolute path to its last part, the home folder with it, and leaves a URL's path alone", () => {
	expect(clean(`kept ${HOME}/Code/gamma/.worktrees/f1 for you and ~/.ssh/id_rsa, (/var/tmp/x/y.log:12) C:\\Users\\zed\\proj\\a.txt`))
		.toBe("kept …/f1 for you and …/id_rsa, (…/y.log:12) …/a.txt");
	expect(clean(`home ${HOME} and ${HOME}/x`)).toBe("home ~ and ~/x");
	expect(clean("https://host.example/a/b/c")).toBe("https://host.example/a/b/c");
});

test("sanitize reads at most the end of a huge text, quickly, and still redacts what is there", () => {
	const big = `${"x".repeat(5_000_000)}\n${PEM.slice(0, 60)}\nend ${GH}`; // an unterminated key block, then a token
	const started = performance.now();
	const out = clean(big);
	expect(performance.now() - started).toBeLessThan(2000);
	expect(out.length).toBeLessThanOrEqual(65_536);
	expect(out).not.toContain(GH);
	expect(out).not.toContain("BEGIN");
});

const record = (over = {}) => ({ runId: "r1", id: "a9", role: "generator", title: "Crash", model: "openai-codex/gpt-6-astra:high", start: "2026-12-14T10:00:00.000Z", end: "2026-12-14T10:07:05.000Z",
	exit: 1, status: "open", labels: [], landed: false, notes: [], omp: { session: "0f2a9a53-7d2c-4c43-9d4e-1b5b6f6f0a11", cost: 0.4 }, ...over });

test("a report is offered for a failed, blocked or tab-closed session only", () => {
	expect([...REPORTED].sort()).toEqual(["blocked", "failed", "tab closed"]);
	for (const [over, want] of [[{}, true], [{ exit: -1 }, true], [{ exit: 0, work: "review", handoff: { reported: { blocker: "no key" } } }, true],
		[{ exit: 0, status: "closed", landed: true }, false], [{ exit: 0, work: "review" }, false], [{ exit: 0, work: "blocked" }, false], [{ interrupted: true }, false]]) {
		expect(diagnosticReport(record(over), { project: "p", home: HOME } ) !== null).toBe(want);
	}
});

test("a report names the allowlisted fields, and none of the record's others", () => {
	const text = diagnosticReport(record({ env: { SECRET_THING: "nope" }, wt: "/Users/zed/Code/p/.worktrees/a9", token: "claim-token", stateFile: "/x/y.state.json", resolved: "openai-codex/gpt-6-astra:high",
		handoff: { reported: null, message: "precheck failed", unverified: { lastComment: { author: "generator", body: "bun test failed\n1 fail" } } }, notes: ["exited 1"] }), { project: "gamma", home: HOME });
	expect(text).toBe([
		"Roundhouse diagnostic report", "",
		"Project: gamma", "Issue: a9 · Crash", "Role: generator", "Run: r1", "omp session: 0f2a9a53-7d2c-4c43-9d4e-1b5b6f6f0a11", "Model: openai-codex/gpt-6-astra:high",
		"Started: 2026-12-14T10:00:00.000Z", "Ended: 2026-12-14T10:07:05.000Z", "Ran: 7m05s", "Outcome: failed",
		"Failure reason:", "  exit code 1", "  note: exited 1",
		"Handoff message: precheck failed",
		"Last comment on the issue when it ended (the loop keeps no check output of its own):", "  bun test failed", "  1 fail",
		"", "Not included: the environment, the session's transcript and any credential; paths are cut to their last part.",
	].join("\n"));
});

test("what the record lacks reads unavailable, never a guess", () => {
	const text = diagnosticReport({ runId: "r2", id: "a8", exit: 3, end: "not a date" }, { project: "gamma", home: HOME });
	for (const line of ["Role: unavailable", "omp session: unavailable", "Model: unavailable", "Started: unavailable", "Ended: unavailable", "Ran: unavailable", "Handoff message: unavailable",
		"Last comment on the issue when it ended: unavailable", "  exit code 3"]) expect(text).toContain(line);
});

test("a long field, many notes and an oversized last comment are cut and marked, and the cut text is sanitized", () => {
	const lines = Array.from({ length: 50_000 }, (_, i) => `noise ${i}`);
	const text = diagnosticReport(record({ title: `T ${"x".repeat(400)}`, notes: Array.from({ length: 9 }, (_, i) => `note ${i} ${GH}`),
		handoff: { reported: null, message: "m".repeat(500), unverified: { lastComment: { body: `${lines.join("\n")}\nthe end ${ANT}` } } } }), { project: "gamma", home: HOME });
	expect(text).toContain("… [truncated]");
	expect(text).toContain("3 more notes left out [truncated]");
	expect(text).toContain("(the loop keeps no check output of its own; the start is left out [truncated])");
	expect(text).toContain("the end [redacted]");
	expect(text).not.toContain("noise 0\n");
	expect(text).not.toContain(GH);
	expect(text).not.toContain(ANT);
	expect(text.length).toBeLessThan(4000);
});

test("a long comment in few lines keeps its end, within the character bound", () => {
	const text = diagnosticReport(record({ handoff: { reported: null, unverified: { lastComment: { body: `${"a".repeat(3000)}TAIL` } } } }), { project: "gamma", home: HOME });
	expect(text).toContain("TAIL");
	expect(text).toContain("[truncated]");
	expect(text.length).toBeLessThan(2500);
});

test("towerView gives a failed finished session's target its report and a session that landed none", () => {
	const status = { running: false, slots: null, main: {}, pending: [], active: [], recent: [record(), record({ runId: "r9", id: "a7", exit: 0, status: "closed", landed: true })] };
	const view = towerView([{ dir: "/r/gamma", name: "gamma", listed: true, last: null, error: null, waiting: [], feed: [], status }], Date.parse("2026-12-14T11:00:00Z"), {}, {});
	expect(view.targets["done r1"].report).toBe(diagnosticReport(record(), { project: "gamma" }));
	expect("report" in view.targets["done r9"]).toBe(false);
});
