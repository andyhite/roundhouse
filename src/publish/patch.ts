// Reading a proposed patch (the handoff tool's proposal, src/publish/guarded.ts proposalsDir) for display: its sha256, its files
//   with what happened to each, and a copy of its text bounded to PATCH_LIMIT. Pure: it reads nothing and changes nothing.
//   roundhouse waiting bounds the diff it lists with previewPatch; towerView splits what it got into one section per
//   file with patchSections, which the block draws as one diff each.
import { createHash } from "node:crypto";

// What `roundhouse waiting` lists of a patch's text: the first lines up to either limit, cut at a line.
export const PATCH_LIMIT = { bytes: 64 * 1024, lines: 1500 };

export const patchDigest = (patch: string) => createHash("sha256").update(patch).digest("hex");

// The files of a `git diff` patch, in order: { path (the new one), from (a rename's old path, else null), status (modified |
// added | deleted | renamed), binary (git printed no text for it), adds, dels (lines counted after its first hunk), text
// (its section of the patch) }. Text with no `diff --git` header is one section named "patch". Paths come from git's
// headers as printed: a quoted name (spaces or non-ASCII in it) keeps git's quoting. shortcut: mode-only changes show as
// modified with no lines, upgrade when a proposal needs them told apart.
export interface PatchSection { path: string; from: string | null; status: "modified" | "added" | "deleted" | "renamed"; binary: boolean; adds: number; dels: number; text: string }
type Building = Omit<PatchSection, "text"> & { lines: string[] };
export function patchSections(patch: string): PatchSection[] {
	const out: Building[] = [];
	let cur: Building | null = null, inHunk = false;
	const lines = patch.split("\n");
	if (lines.at(-1) === "") lines.pop();
	for (const line of lines) {
		if (line.startsWith("diff --git ")) {
			const m = /^diff --git a\/(.*) b\/(.*)$/.exec(line);
			cur = { path: m?.[2] ?? line.slice(11), from: null, status: "modified", binary: false, adds: 0, dels: 0, lines: [] };
			out.push(cur);
			inHunk = false;
		} else if (!cur) {
			cur = { path: "patch", from: null, status: "modified", binary: false, adds: 0, dels: 0, lines: [] };
			out.push(cur);
		}
		cur.lines.push(line);
		if (inHunk) {
			if (line.startsWith("+")) cur.adds++;
			else if (line.startsWith("-")) cur.dels++;
		} else if (line.startsWith("@@")) inHunk = true;
		else if (line.startsWith("new file mode")) cur.status = "added";
		else if (line.startsWith("deleted file mode")) cur.status = "deleted";
		else if (line.startsWith("rename from ")) { cur.status = "renamed"; cur.from = line.slice(12); }
		else if (line.startsWith("rename to ")) cur.path = line.slice(10);
		else if (line.startsWith("Binary files ") || line === "GIT binary patch") cur.binary = true;
	}
	return out.map(({ lines, ...s }) => ({ ...s, text: `${lines.join("\n")}\n` }));
}

// A patch as `roundhouse waiting` lists it: { diff (its text up to the limit, cut at a line; one line longer than the
// byte limit is cut within it), truncated, bytes, lines (the whole patch's), digest, stats (every file's patchSections
// entry without its text, so a file past the cut is still named) }.
export function previewPatch(patch: string, limit = PATCH_LIMIT) {
	const lines = patch.split("\n");
	if (lines.at(-1) === "") lines.pop();
	const shown: string[] = [];
	let used = 0, cut = false;
	for (const l of lines) {
		const b = Buffer.byteLength(l) + 1;
		if (shown.length >= limit.lines || used + b > limit.bytes) {
			cut = true;
			if (!shown.length) shown.push(l.slice(0, limit.bytes));
			break;
		}
		shown.push(l);
		used += b;
	}
	return { diff: shown.length ? `${shown.join("\n")}\n` : "", truncated: cut, bytes: Buffer.byteLength(patch), lines: lines.length, digest: patchDigest(patch),
		stats: patchSections(patch).map(({ text, ...s }) => s) };
}
