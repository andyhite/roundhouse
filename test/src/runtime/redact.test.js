import { expect, test } from "bun:test";
import { redact } from "../../../src/runtime/redact.ts";

// Synthetic credentials: the shapes redact knows, none of them real.
const GH = `ghp_${"a1B2c3D4e5".repeat(4)}`;
const ANT = `sk-ant-api03-${"Zy9".repeat(12)}`;
const JWT = `eyJ${"abcdefgh"}.${"ijklmnop"}.${"qrstuvwx"}`;
const AWS = `AKIA${"ABCDEFGHIJKLMNOP"}`;
const SLACK = ["xoxb", "1234567890", "abcdefghij"].join("-");
const PEM = `${["-----BEGIN", "RSA", "PRIVATE", "KEY-----"].join(" ")}\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\n${["-----END", "RSA", "PRIVATE", "KEY-----"].join(" ")}`;

test("redact removes terminal escapes, control characters and bidi overrides, and keeps the text and its lines", () => {
	const dirty = "\u001b[31mFAIL\u001b[0m a\u001b]0;title\u0007b\u001b]8;;http://x\u001b\\c\u0000d\u0008e\u009bf\u202eg\r\nline 2\tkept\rline 3";
	expect(redact(dirty)).toBe("FAIL abcdefg\nline 2\tkept\nline 3");
	expect(redact("\u001b[2")).toBe("");
});

test("redact replaces every credential shape and the value of a secret-named setting, and nothing around them", () => {
	const text = [
		`token ${GH} and ${ANT}`, `Authorization: Bearer ${["tok", "1234567890abcdef"].join("_")}`, `jwt ${JWT} aws ${AWS}`, `GITHUB_TOKEN=abc123`, `"password": "hunter2hunter2"`,
		"api_key: 'k-1234'", "postgres://admin:s3cr3tpw@db.internal/app", PEM, `slack ${SLACK}`,
	].join("\n");
	const out = redact(text);
	for (const secret of [GH, ANT, "tok_1234567890abcdef", JWT, AWS, SLACK, "abc123", "hunter2hunter2", "k-1234", "s3cr3tpw", "MIIEvQIBADANBgkqhkiG9w0BAQEFAASC", "BEGIN"]) expect(out).not.toContain(secret);
	expect(out).toContain("postgres://[redacted]@db.internal/app");
	expect(out).toContain("GITHUB_TOKEN=[redacted]");
});

test("redact keeps what is not a secret: a commit sha, an author, a path with a line, a URL", () => {
	const text = "commit c0ffee1234567890c0ffee1234567890c0ffee12 author: andyhite at /Users/zed/src/loop/loop.ts:42 see https://example.com/a/b and 2026/12/14 and/or";
	expect(redact(text)).toBe(text);
});
