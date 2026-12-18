// roundhouse evidence prune's main() in-process, with a fake kata and docbank answering in memory (no process starts): what a
// dry run reads and prints, what --run unlinks and trashes, and what it leaves (a person's attachment, a newer issue, an
// open one), and a failed unlink that a second run finishes.
import { expect, test } from "bun:test";
import { main } from "../../../src/issues/evidence-prune.ts";

const NOW = Date.parse("2026-12-03T00:00:00Z");
const DAY = 86_400_000;
const att = (name, size, n) => ({ name, media_type: "image/png", size, docbank_version: `v-${n}` });

function world() {
	// issues: old1 (closed 200d ago: recorded a1 and a2, and p1, which a person attached), new1 (closed 10d ago) and
	// open1 (open, with a record); docs are Docbank's documents by version
	const issues = {
		old1: { short_id: "old1", status: "closed", closed_at: new Date(NOW - 200 * DAY).toISOString(), metadata: { "evidence.attachments": JSON.stringify(["a1", "a2"]), "attachment.a1": att("shot.png", 1000, 1), "attachment.a2": att("run.txt", 2000, 2), "attachment.p1": att("mine.png", 500, 3) } },
		new1: { short_id: "new1", status: "closed", closed_at: new Date(NOW - 10 * DAY).toISOString(), metadata: { "evidence.attachments": JSON.stringify(["n1"]), "attachment.n1": att("new.png", 300, 4) } },
		open1: { short_id: "open1", status: "open", closed_at: null, metadata: { "evidence.attachments": JSON.stringify(["o1"]), "attachment.o1": att("open.png", 100, 5) } },
	};
	const docs = Object.fromEntries([1, 2, 3, 4, 5].map((n) => [`v-${n}`, { node: 10 + n, trashed: false }]));
	const calls = [], failRm = new Set();
	const res = (code, out = "", err = "") => ({ code, out, err, signal: null, timedOut: false });
	const run = async (cmd) => {
		calls.push(cmd.join(" "));
		const [tool, ...a] = cmd;
		if (tool === "kata" && a[0] === "list") {
			const keep = Object.values(issues).filter((i) => i.status === "closed" && i.metadata["evidence.attachments"] !== undefined);
			return res(0, JSON.stringify({ issues: keep }));
		}
		if (tool === "kata" && a.slice(0, 3).join(" ") === "docbank attachments rm") {
			if (failRm.has(a[4])) return res(1, "", "kata: attachment rm failed");
			delete issues[a[3]].metadata[`attachment.${a[4]}`];
			return res(0);
		}
		if (tool === "kata" && a[0] === "meta" && a[1] === "set") { issues[a[2]].metadata[a[3]] = a[4]; return res(0); }
		if (tool === "kata" && a[0] === "meta" && a[1] === "unset") { delete issues[a[2]].metadata[a[3]]; return res(0); }
		if (tool === "docbank" && a.slice(0, 3).join(" ") === "document versions show") {
			const d = docs[a[3]];
			return d ? res(0, JSON.stringify({ id: a[3], node_id: d.node })) : res(3, "", '{"error":{"code":"not_found"}}');
		}
		if (tool === "docbank" && a.slice(0, 2).join(" ") === "document remove") {
			const d = Object.values(docs).find((x) => `id:${x.node}` === a[2]);
			if (d.trashed) return res(3, "", '{"error":{"message":"resolving \\"id:1\\": node is trashed: not found","code":"not_found"}}');
			d.trashed = true;
			return res(0, "{}");
		}
		return res(2, "", `fake: ${cmd.join(" ")} is not faked`);
	};
	const prune = async (...flags) => {
		const out = [], err = [];
		const code = await main({ argv: ["evidence", "prune", ...flags], run, now: () => NOW, env: {}, stdout: (t) => out.push(t), stderr: (t) => err.push(t) });
		return { code, out: out.join("\n"), err: err.join("\n") };
	};
	const changing = () => calls.filter((c) => !c.startsWith("kata list") && !c.startsWith("docbank document versions show"));
	return { issues, docs, calls, failRm, prune, changing };
}

test("without --run nothing that changes anything runs and the two recorded files are listed with their size", async () => {
	const w = world();
	const r = await w.prune("--older-than", "90d");
	expect(r.code).toBe(0);
	expect(w.changing()).toEqual([]);
	expect(r.out).toContain("would remove 2 files (2.9 KiB) of 1 issue");
	expect(r.out).toContain("old1  shot.png");
	expect(r.out).toContain("old1  run.txt");
	expect(r.out).not.toContain("mine.png");
	expect(r.out).not.toContain("new1");
	for (const c of ["docbank trash empty", "docbank vault gc --run", "docbank storage repack"]) expect(r.out).toContain(c);
	const j = JSON.parse((await w.prune("--older-than", "90d", "--json")).out);
	expect(j).toMatchObject({ ok: true, run: false, files: 2, bytes: 3000, failed: 0, reclaim: ["docbank trash empty", "docbank vault gc --run", "docbank storage repack"] });
	expect(j.issues).toEqual([{ issue: "old1", closedAt: expect.any(String), files: [{ id: "a1", name: "shot.png", size: 1000, outcome: "would" }, { id: "a2", name: "run.txt", size: 2000, outcome: "would" }] }]);
	expect(w.changing()).toEqual([]);
});

test("--run unlinks and trashes the two recorded files, leaves a person's file, a newer issue and an open one, and empties the record", async () => {
	const w = world();
	const r = await w.prune("--older-than", "90d", "--run");
	expect(r.code).toBe(0);
	expect(w.changing()).toEqual([
		"docbank document remove id:11 --json", "kata docbank attachments rm old1 a1",
		"docbank document remove id:12 --json", "kata docbank attachments rm old1 a2",
		"kata meta unset old1 evidence.attachments",
	]);
	expect(Object.keys(w.issues.old1.metadata)).toEqual(["attachment.p1"]); // the record is empty; the person's file stays
	expect(w.docs["v-3"].trashed).toBe(false);
	expect(w.issues.new1.metadata["evidence.attachments"]).toBe('["n1"]');
	expect(w.issues.open1.metadata["evidence.attachments"]).toBe('["o1"]');
	expect(w.docs["v-4"].trashed || w.docs["v-5"].trashed).toBe(false);
	expect(r.out).toContain("removed");
});

test("an attachment a verification finding cites stays in place and in the record; an unreadable ledger keeps every file", async () => {
	const w = world();
	const receipt = { kind: "attachment", owner: "UID-old1", ownerId: "old1", attachment: "a2", version: "v-2", sha256: "sha256:x", name: "run.txt", size: 2000 };
	w.issues.old1.metadata["roundhouse.evidence"] = JSON.stringify({ version: 1, receipts: [receipt], pending: null });
	const r = await w.prune("--older-than", "90d", "--run");
	expect(r.code).toBe(0);
	expect(w.changing()).toEqual(["docbank document remove id:11 --json", "kata docbank attachments rm old1 a1", 'kata meta set old1 evidence.attachments ["a2"] --json-value']);
	expect(w.issues.old1.metadata["attachment.a2"]).toBeDefined();
	expect(w.docs["v-2"].trashed).toBe(false);
	const again = world();
	again.issues.old1.metadata["roundhouse.evidence"] = "{not json";
	expect((await again.prune("--older-than", "90d", "--run")).out).toContain("No kept evidence");
	expect(again.changing()).toEqual([]);
});

test("an open issue with recorded attachments is skipped even when kata lists it", async () => {
	const w = world();
	w.issues.old1.status = "open"; // the fake's list filters on status, so make kata answer it anyway
	const run = (cmd) => (cmd[1] === "list" ? Promise.resolve({ code: 0, out: JSON.stringify({ issues: [w.issues.old1, w.issues.open1] }), err: "" }) : Promise.reject(new Error(`ran ${cmd.join(" ")}`)));
	const out = [];
	const code = await main({ argv: ["evidence", "prune", "--older-than", "1d", "--run"], run, now: () => NOW, env: {}, stdout: (t) => out.push(t), stderr: () => {} });
	expect(code).toBe(0);
	expect(out.join("\n")).toContain("No kept evidence");
});

test("one failed unlink is reported, the other file is still pruned, the exit is nonzero, and a second run prunes the one left", async () => {
	const w = world();
	w.failRm.add("a1");
	const first = await w.prune("--older-than", "90d", "--run");
	expect(first.code).toBe(1);
	expect(first.out).toContain("FAILED: kata docbank attachments rm old1 a1");
	expect(first.err).toContain("1 file failed");
	expect(w.issues.old1.metadata["attachment.a2"]).toBeUndefined(); // a2 went
	expect(w.docs["v-2"].trashed).toBe(true);
	expect(w.issues.old1.metadata["evidence.attachments"]).toBe('["a1"]'); // the record keeps what is left
	w.failRm.clear();
	const second = await w.prune("--older-than", "90d", "--run");
	expect(second.code).toBe(0);
	expect(w.issues.old1.metadata["attachment.a1"]).toBeUndefined();
	expect(w.docs["v-1"].trashed).toBe(true);
	expect(w.issues.old1.metadata["evidence.attachments"]).toBeUndefined();
	expect(Object.keys(w.issues.old1.metadata)).toEqual(["attachment.p1"]);
});

test("a bad duration is a usage error, and a loop's session refuses", async () => {
	const w = world();
	for (const flags of [[], ["--older-than", "soon"], ["--older-than", "0d"], ["--older-than", "90d", "--bogus"]]) expect((await w.prune(...flags)).code).toBe(2);
	const err = [];
	expect(await main({ argv: ["evidence", "prune", "--older-than", "90d", "--run"], run: w.prune, now: () => NOW, env: { ROUNDHOUSE_MANAGED: "1" }, stdout: () => {}, stderr: (t) => err.push(t) })).toBe(1);
	expect(err.join("")).toContain("refuses in a loop's session");
	expect(w.calls).toEqual([]);
});
