// An Issue's verification findings and the evidence they cite.
// Ordinary TypeScript on an injected kata; `roundhouse issue <id> findings|finding` (src/issues/issue.ts) is its CLI.
// - A finding belongs to its owner: an active Criterion, or the Issue itself for cross-cutting proof (the full check).
//   Each owner keeps its rounds in metadata roundhouse.findings ({ version, rounds }), append-only and compare-and-swapped:
//   a round is never overwritten, a later round takes a higher number, and a retried --op answers what it wrote.
// - A finding names what it reviewed (the owner's digest and kata revisions, the Issue's requirements digest, the commit,
//   the round and the evaluator's attempt) so it stays intelligible, and reads as stale, after an edit.
// - Evidence is an attachment reference (owner, attachment id, Docbank version, sha256) or a command and its exit code,
//   never a bare local path. An artifact is a regular file under the checkout's .evidence/ (links never lead out); text
//   in it that has a credential's shape is refused, and a finding's own words are redacted.
// - The Issue's ledger, metadata roundhouse.evidence ({ version, receipts, pending }), holds one receipt per uploaded
//   content (sha256): the same bytes cited again, by any owner, are referenced, never uploaded twice. pending names the
//   operation whose uploads are outstanding, set before the upload and cleared once its finding is written: while it is
//   set the loop keeps the worktree (src/loop/evidence.ts). Uploads go with --reuse-existing, so a retry after a crash
//   gets the attachment ids the first try made.
// - No Docbank: an artifact is refused with nothing written; command evidence still records.
// Only the Issue's evaluator lead writes (owner "evaluator", work.run === --attempt). The caller (src/issues/issue.ts) checks
// the managed-session env before calling; recordFinding takes no part in that.
import { createHash } from "node:crypto";
import { writeFileSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, extname, join, resolve, sep } from "node:path";
import { criteriaView } from "./criteria.ts";
import { isDeliverable, isObj, metaOf } from "./kind.ts";
import { normalizeShow } from "./status.ts";
import type { KataShow } from "./status.ts";
import { messageOf, statusOf } from "./failure.ts";
import { holdsCredential, redact } from "../runtime/redact.ts";

export type Kata = (...args: string[]) => Promise<unknown>;
const OP_ID = /^[\w.:-]{1,100}$/;
// Why a write didn't happen. conflict: another write moved a record on (reload); refused: not allowed or invalid (nothing
// written); interrupted: kata failed mid-operation (retry the same op to finish it).
export class FindingError extends Error {
	constructor(readonly code: "conflict" | "refused" | "interrupted", message: string) { super(message); }
}

export const FINDINGS_KEY = "roundhouse.findings", LEDGER_KEY = "roundhouse.evidence";
const NOT_CONFIGURED = "docbank_not_configured";

export interface AttachmentRef { kind: "attachment"; owner: string; ownerId: string; attachment: string; version: string | null; sha256: string; name: string; size: number }
export type Ref = AttachmentRef | { kind: "command"; command: string; exit: number };
export interface Subject { kind: "criterion" | "issue"; uid: string; id: string; digest: string; revision: number | null; contentRevision: number | null }
export interface Finding {
	op: string; round: number; attempt: string; commit: string; result: "passed" | "failed"; reason: string;
	subject: Subject; requirementsDigest: string; evidence: Ref[]; at: string;
}
interface Findings { version: 1; rounds: Finding[] }
export interface Ledger { version: 1; receipts: AttachmentRef[]; pending: { op: string; attempt: string; files: string[] } | null }

const refuse = (m: string) => new FindingError("refused", m), conflict = (m: string) => new FindingError("conflict", m);

// A stored record as { value, raw } (raw: the exact string to compare-and-swap; undefined when absent). One that can't be
// read stops writes, as a plan record does: never guessed over.
function stored<T>(meta: Record<string, unknown>, key: string, ok: (v: Record<string, unknown>) => boolean): { value: T | null; raw: string | undefined } {
	const raw = meta[key];
	if (raw === undefined) return { value: null, raw: undefined };
	let v: unknown;
	try { v = typeof raw === "string" ? JSON.parse(raw) : undefined; } catch { /* unreadable below */ }
	if (!isObj(v) || v.version !== 1 || !ok(v)) throw refuse(`${key} can't be read: writes stop until a person repairs it`);
	return { value: v as T, raw: String(raw) };
}
const attachment = (r: unknown) => isObj(r) && r.kind === "attachment" && typeof r.attachment === "string" && typeof r.name === "string" && typeof r.sha256 === "string";
const findingsOf = (meta: Record<string, unknown>) => stored<Findings>(meta, FINDINGS_KEY, (v) => Array.isArray(v.rounds) && v.rounds.every((f: unknown) =>
	isObj(f) && Number.isSafeInteger(f.round) && typeof f.attempt === "string" && typeof f.op === "string" && typeof f.at === "string" && typeof f.commit === "string"
	&& (f.result === "passed" || f.result === "failed") && typeof f.reason === "string" && isObj(f.subject) && typeof f.subject.digest === "string"
	&& Array.isArray(f.evidence) && f.evidence.every((r: unknown) => attachment(r) || (isObj(r) && r.kind === "command" && typeof r.command === "string" && !!r.command.trim() && Number.isSafeInteger(r.exit)))));
const ledgerOf = (meta: Record<string, unknown>) => stored<Ledger>(meta, LEDGER_KEY, (v) => Array.isArray(v.receipts) && v.receipts.every(attachment)
	&& (v.pending === null || (isObj(v.pending) && typeof v.pending.op === "string" && typeof v.pending.attempt === "string" && Array.isArray(v.pending.files))));

// The ledger an Issue's metadata holds, or null (none, or unreadable): what the loop and prune read.
export function ledgerIn(meta: Record<string, unknown>): Ledger | null {
	try { return ledgerOf(meta).value; } catch { return null; }
}

export interface OwnerFindings { id: string; uid: string; kind: "criterion" | "issue"; state: string; digest: string; rounds: (Finding & { stale: boolean })[]; error?: string }
export interface FindingsView { issue: string; ledger: Ledger | { error: string } | null; owners: OwnerFindings[] }

// Every owner's rounds, oldest first (the Issue's own, then each acceptance child's, retired ones too: history stays), each
// marked stale when its owner's digest has moved on since it was recorded.
export function findingsView(shown: KataShow, view = criteriaView(shown)): FindingsView {
	const i = shown.issue;
	const owner = (kind: "criterion" | "issue", id: string, uid: string, state: string, digest: string, meta: Record<string, unknown>): OwnerFindings => {
		try {
			const rounds = (findingsOf(meta).value?.rounds ?? []).map((f) => ({ ...f, stale: f.subject.uid !== uid || f.subject.kind !== kind || f.subject.digest !== digest }));
			return { id, uid, kind, state, digest, rounds };
		} catch (e) { return { id, uid, kind, state, digest, rounds: [], error: messageOf(e) }; }
	};
	const byUid = new Map(shown.children.map((c) => [c.uid, c]));
	let ledger: FindingsView["ledger"];
	try { ledger = ledgerOf(metaOf(i)).value; } catch (e) { ledger = { error: messageOf(e) }; }
	return {
		issue: i.short_id ?? "", ledger,
		owners: [owner("issue", i.short_id ?? "", i.uid ?? "", i.status === "closed" ? "closed" : "open", view.requirementsDigest, metaOf(i)),
			...view.criteria.map((c) => owner("criterion", c.id ?? "", c.uid ?? "", c.state, c.digest, metaOf(byUid.get(c.uid ?? undefined))))],
	};
}

export interface FindingRequest {
	attempt: string; op: string; round: number; criterion: string | null; // null: the Issue's own finding
	result: string; reason: string; commit: string; artifacts: string[]; commands: { command: string; exit: number }[];
}
export interface FindingResult { applied: boolean; owner: string; round: number; evidence: Ref[] }

interface Artifact { name: string; bytes: Buffer; sha256: string; size: number }
// The artifacts, each a regular file under root's .evidence/ (by its real path: a link never leads out), with a credential
// shape nowhere in its text. A refusal names the first that isn't.
function artifactsOf(paths: string[], root: string): Artifact[] {
	if (!paths.length) return [];
	let base: string;
	try { base = realpathSync(join(root, ".evidence")); } catch { throw refuse(`${root} has no .evidence/ folder: an artifact must be a file under it`); }
	if (base !== join(realpathSync(root), ".evidence")) throw refuse(".evidence must be a directory in the checkout, not a symbolic link");
	return paths.map((p) => {
		let real: string;
		try { real = realpathSync(resolve(root, p)); } catch { throw refuse(`artifact ${p} doesn't exist`); }
		if (!real.startsWith(base + sep)) throw refuse(`artifact ${p} isn't under .evidence/: only a file there can be evidence`);
		const st = statSync(real);
		if (!st.isFile()) throw refuse(`artifact ${p} isn't a file`);
		const bytes = readFileSync(real), head = bytes.subarray(0, 8192);
		if (!head.includes(0) && holdsCredential(bytes.toString("utf8"))) throw refuse(`artifact ${p} holds what looks like a credential: it is never uploaded`);
		return { name: basename(real), bytes, sha256: `sha256:${createHash("sha256").update(bytes).digest("hex")}`, size: bytes.length };
	});
}

// Distinct upload names (kata names an attachment by its file name): a repeated one gets a counter before its extension.
function uniqueNames(names: string[]): string[] {
	const used = new Set<string>();
	return names.map((whole) => {
		const ext = extname(whole), stem = whole.slice(0, whole.length - ext.length);
		let name = whole;
		for (let n = 2; used.has(name); n++) name = `${stem}-${n}${ext}`;
		used.add(name);
		return name;
	});
}

// One finding by the Issue's evaluator lead (see the file header); root is the checkout whose .evidence/ the artifacts are
// in. Throws FindingError: refused (nothing written), conflict (another write moved a record on: reload), interrupted
// (retry the same op to finish it).
export async function recordFinding(kata: Kata, id: string, req: FindingRequest, { root, now = () => new Date() }: { root: string; now?: () => Date }): Promise<FindingResult> {
	const { attempt, op, round } = req;
	if (!OP_ID.test(op)) throw refuse("an operation id is 1 to 100 letters, digits, '.', ':', '_' or '-'");
	if (!Number.isSafeInteger(round) || round < 1) throw refuse("a round is a whole number from 1");
	if (req.result !== "passed" && req.result !== "failed") throw refuse("a result is passed or failed");
	const result: "passed" | "failed" = req.result;
	if (!req.reason.trim()) throw refuse("a finding needs its reason (-m)");
	if (!/^[0-9a-f]{40}$/.test(req.commit)) throw refuse("--commit takes the reviewed commit's full sha");
	if (!req.artifacts.length && !req.commands.length) throw refuse("a finding needs evidence: an --artifact, or a --command with its --exit");
	if (req.commands.some((c) => !c.command.trim() || !Number.isSafeInteger(c.exit))) throw refuse("each --command needs its text and a whole-number --exit");

	const shown = normalizeShow(await kata("show", id)), i = shown.issue, view = criteriaView(shown);
	if (!i.uid || !i.short_id) throw new Error(`kata gave no uid for ${id}`);
	const issueId = i.short_id;
	if (!isDeliverable(i)) throw refuse(`${issueId} is no issue: only an issue has findings`);
	if (i.status === "closed") throw refuse(`${issueId} is closed`);
	const run = metaOf(i)["work.run"];
	if (i.owner !== "evaluator" || run !== attempt) throw refuse(`${attempt} isn't ${issueId}'s evaluator (owner ${i.owner ?? "none"}, run ${typeof run === "string" ? run : "none"}): only the active evaluator records findings`);

	let subject: Subject, ownerMeta: Record<string, unknown>;
	if (req.criterion === null) {
		subject = { kind: "issue", uid: i.uid, id: issueId, digest: view.requirementsDigest, revision: view.issue.revision, contentRevision: view.issue.contentRevision };
		ownerMeta = metaOf(i);
	} else {
		const ref = req.criterion, c = view.criteria.find((x) => x.id === ref || x.uid === ref);
		if (!c || !c.uid || !c.id) throw refuse(`${ref} isn't an acceptance criterion of ${issueId}`);
		if (c.state !== "active") throw refuse(`${ref} is ${c.state}: only an active criterion takes a finding`);
		subject = { kind: "criterion", uid: c.uid, id: c.id, digest: c.digest, revision: c.revision, contentRevision: c.contentRevision };
		ownerMeta = metaOf(shown.children.find((x) => x.uid === c.uid));
	}

	// compare-and-swap one record; a failed guard is a lost race
	const cas = async (on: string, key: string, from: string | undefined, to: unknown): Promise<string> => {
		const value = JSON.stringify(to);
		try { await kata("meta", "set", on, key, value, ...(from === undefined ? ["--if-absent"] : ["--if-value", from])); } catch (e) {
			if (statusOf(e) === 5 && messageOf(e).includes("metadata_guard_failed")) throw conflict(`${on}'s ${key} changed under this write: reload it`);
			throw e;
		}
		return value;
	};
	let { value: ledger, raw: ledgerRaw } = ledgerOf(metaOf(i));
	const clearPending = async () => {
		if (ledger?.pending?.op !== op) return;
		ledger = { ...ledger, pending: null };
		ledgerRaw = await cas(issueId, LEDGER_KEY, ledgerRaw, ledger);
	};

	try {
		const { value: findings, raw } = findingsOf(ownerMeta);
		const rounds = findings?.rounds ?? [];
		const done = rounds.find((f) => f.op === op);
		if (done) {
			if (done.attempt !== attempt || done.round !== round || done.commit !== req.commit || done.result !== result) throw conflict(`operation ${op} already recorded a different finding`);
			await clearPending();
			return { applied: false, owner: subject.id, round: done.round, evidence: done.evidence };
		}
		const last = Math.max(0, ...rounds.map((f) => f.round));
		if (round <= last) throw refuse(`${subject.id} already has round ${last}: a new finding takes a later round, and a recorded one is never replaced`);

		const files = artifactsOf(req.artifacts, root);
		const known = new Map((ledger?.receipts ?? []).map((r) => [r.sha256, r]));
		const fresh = [...new Map(files.filter((f) => !known.has(f.sha256)).map((f) => [f.sha256, f])).values()];
		if (fresh.length) {
			const names = uniqueNames(fresh.map((f) => f.name));
			if (ledger?.pending?.op !== op) {
				ledger = { version: 1, receipts: ledger?.receipts ?? [], pending: { op, attempt, files: names } };
				ledgerRaw = await cas(issueId, LEDGER_KEY, ledgerRaw, ledger);
			}
			const stage = mkdtempSync(join(tmpdir(), "roundhouse-findings-"));
			let out: unknown;
			try {
				fresh.forEach((f, n) => writeFileSync(join(stage, names[n] ?? ""), f.bytes));
				out = await kata("docbank", "attachments", "add", subject.id, ...names.map((n) => join(stage, n)), "--reuse-existing");
			} catch (e) {
				if (!messageOf(e).includes(NOT_CONFIGURED)) throw e;
				await clearPending();
				throw refuse(`this kata has no Docbank (${NOT_CONFIGURED}), so an artifact can't be kept: record the command and its exit code (--command, --exit) instead, or turn Docbank on (kata docbank setup)`);
			} finally { rmSync(stage, { recursive: true, force: true }); }
			const made: unknown[] = isObj(out) && Array.isArray(out.results) ? out.results : [];
			// each new attachment's Docbank version is on its owner's attachment.<id> reference
			const after = normalizeShow(await kata("show", issueId)), ownerAfter = subject.kind === "issue" ? after.issue : after.children.find((c) => c.uid === subject.uid);
			const receipts = fresh.map((f, n): AttachmentRef => {
				const r = made.find((m) => isObj(m) && m.file === join(stage, names[n] ?? "")), att = isObj(r) && typeof r.attachment_id === "string" && r.attachment_id ? r.attachment_id : null;
				if (!att) throw new Error(`kata gave no attachment for ${names[n]}`);
				const ref = metaOf(ownerAfter)[`attachment.${att}`], v = isObj(ref) && typeof ref.docbank_version === "string" ? ref.docbank_version : null;
				return { kind: "attachment", owner: subject.uid, ownerId: subject.id, attachment: att, version: v, sha256: f.sha256, name: names[n] ?? f.name, size: f.size };
			});
			for (const r of receipts) known.set(r.sha256, r);
			ledger = { version: 1, receipts: [...(ledger?.receipts ?? []), ...receipts], pending: ledger?.pending ?? null };
			ledgerRaw = await cas(issueId, LEDGER_KEY, ledgerRaw, ledger);
		}

		const evidence: Ref[] = [
			...[...new Set(files.map((f) => f.sha256))].map((h): Ref => known.get(h) as AttachmentRef),
			...req.commands.map((c): Ref => ({ kind: "command", command: redact(c.command).trim(), exit: c.exit })),
		];
		const finding: Finding = { op, round, attempt, commit: req.commit, result, reason: redact(req.reason).trim(), subject, requirementsDigest: view.requirementsDigest, evidence, at: now().toISOString() };
		await cas(subject.id, FINDINGS_KEY, raw, { version: 1, rounds: [...rounds, finding] } satisfies Findings);
		await clearPending();
		return { applied: true, owner: subject.id, round, evidence };
	} catch (e) {
		if (e instanceof FindingError) throw e;
		throw new FindingError("interrupted", `${op} was interrupted (${messageOf(e)}): retry it with the same --op to finish it`);
	}
}
