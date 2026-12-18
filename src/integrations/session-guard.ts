// The session guard (omp/extensions/roundhouse.ts): a session's issue and run, and the bash commands it refuses.
import { KIND_KEY, RESERVED_LABELS, TASK_LABEL } from "../issues/kind.ts";

// A managed session's ROUNDHOUSE_SESSION is <issue>-<run uuid>.
export const sessionIssue = (session: string | null | undefined) => session?.replace(/-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, "") || null;

// The run uuid in a managed session's ROUNDHOUSE_SESSION (the run record's runId), or null. It names a file, so only a uuid passes.
export const sessionRunId = (session: string | null | undefined) => /-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/.exec(session ?? "")?.[1] ?? null;

// The simple commands of a shell line, each its words with quotes removed, redirections and leading NAME=value
// assignments and wrappers (env, command, exec, nohup, time) dropped. Quoted text never splits or starts a command,
// so a commit message or comment naming one isn't one.
// ponytail: text inside sh -c '…', eval or "$(…)" isn't parsed; a guard against forgetting, not evasion. A heredoc's body is skipped, up to its delimiter line.
export function shellCommands(line: string): string[][] {
	const cmds: string[][] = [];
	let words: string[] = [], word: string | null = null, q: string | null = null, target = false; // target: the next word is a redirection's file or fd
	const heredocs: { delim: string; strip: boolean }[] = []; // bodies that start after the current line
	const endWord = () => { if (word !== null && !target) words.push(word); else if (word !== null) target = false; word = null; };
	const endCmd = () => { endWord(); target = false; if (words.length) cmds.push(words); words = []; };
	for (let i = 0; i < line.length; i++) {
		const c = line[i];
		if (q === "'") { if (c === "'") q = null; else word = (word ?? "") + c; continue; }
		if (q === '"') { if (c === '"') q = null; else word = (word ?? "") + (c === "\\" && /["\\$`]/.test(line[i + 1]) ? line[++i] : c); continue; }
		if (c === "\\") { if (line[i + 1] !== "\n") word = (word ?? "") + (line[i + 1] ?? ""); i++; continue; }
		if (c === "'" || c === '"') { q = c; word ??= ""; continue; }
		if (c === "#" && word === null) { while (i + 1 < line.length && line[i + 1] !== "\n") i++; continue; }
		if (c === "<" && line[i + 1] === "<" && line[i + 2] !== "<") { // heredoc (<<<, a here-string, falls through)
			endWord();
			let j = i + 2, strip = false, delim = "";
			if (line[j] === "-") { strip = true; j++; }
			while (line[j] === " " || line[j] === "\t") j++;
			for (let dq: string | null = null; j < line.length && (dq || !/[\s;&|()<>]/.test(line[j])); j++) {
				const d = line[j];
				if (dq) { if (d === dq) dq = null; else delim += d; } else if (d === "'" || d === '"') dq = d; else if (d === "\\") delim += line[++j] ?? ""; else delim += d;
			}
			heredocs.push({ delim, strip });
			i = j - 1;
			continue;
		}
		if (c === "\n" && heredocs.length) {
			endCmd();
			for (const { delim, strip } of heredocs.splice(0)) {
				for (i++; i < line.length; i = line.indexOf("\n", i) < 0 ? line.length : line.indexOf("\n", i) + 1) {
					const nl = line.indexOf("\n", i), text = line.slice(i, nl < 0 ? line.length : nl);
					if ((strip ? text.replace(/^\t+/, "") : text) === delim) { i = nl < 0 ? line.length : nl; break; }
				}
			}
			continue;
		}
		if (c === ">" || c === "<" || (c === "&" && line[i + 1] === ">")) {
			if (word !== null && /^\d+$/.test(word)) word = null; // 2>…: the fd belongs to the operator
			endWord();
			while (/[<>&]/.test(line[i + 1] ?? "")) i++;
			target = true;
			continue;
		}
		if (/[;&|()\n`]/.test(c)) { endCmd(); continue; }
		if (/\s/.test(c)) { endWord(); continue; }
		word = (word ?? "") + c;
	}
	endCmd();
	const wrappers = ["env", "command", "exec", "nohup", "time", "sudo", "!", "{", "if", "then", "elif", "else", "while", "until", "do"];
	return cmds.map((w) => { let k = 0; while (k < w.length && (/^[A-Za-z_]\w*=/.test(w[k]) || wrappers.includes(w[k]))) k++; return w.slice(k); }).filter((w) => w.length);
}

// kata's global flags that take a value, so the word after one is no subcommand.
const KATA_VALUED = ["--as", "--daemon", "--format", "--project", "--teammate", "--workspace"];
// Why a typed kata command (its words after `kata`) must not run in a managed session, or null: kata protects no kind
// marker (src/issues/kind.ts), so a session may not attach or detach a reserved label, set or clear roundhouse.*
// metadata, or create a task (no live Tasks yet). Creating an acceptance child stays allowed: planning writes those.
function markerRefusal(args: string[]): string | null {
	let k = 0;
	while (k < args.length && args[k].startsWith("-")) k += KATA_VALUED.includes(args[k]) ? 2 : 1;
	const [sub, verb, ...rest] = args.slice(k), positional = rest.filter((w) => !w.startsWith("-"));
	const flagValues = (flag: string) => args.flatMap((w, i) => (w === flag ? [args[i + 1] ?? ""] : w.startsWith(`${flag}=`) ? [w.slice(flag.length + 1)] : []));
	const why = "kata doesn't protect what kind a record is, so the loop relies on its markers as they were created. It did not run.";
	if (sub === "label" && (verb === "add" || verb === "rm")) {
		const hit = positional.slice(1).find((l) => RESERVED_LABELS.includes(l));
		if (hit) return `roundhouse: a session never adds or removes the reserved label \`${hit}\`: ${why} If a record's kind is wrong, say so in your handoff for a human to repair.`;
	}
	// set's key is the word after the id (its value may name anything); unset may take several keys
	if (sub === "meta" && (verb === "set" || verb === "unset") && positional.slice(1, verb === "set" ? 2 : undefined).some((w) => w.startsWith("roundhouse."))) {
		return `roundhouse: a session never sets or clears roundhouse.* metadata (such as \`${KIND_KEY}\`): ${why}`;
	}
	if (sub === "create" && (flagValues("--label").includes(TASK_LABEL) || flagValues("--meta").some((m) => m.startsWith("roundhouse.")))) {
		return `roundhouse: a session never creates a task record (label \`${TASK_LABEL}\` or roundhouse.* metadata): agent plans aren't stored in kata yet. It did not run. Keep your plan with the todo tool.`;
	}
	return null;
}

// Why a managed session's bash command must not run, or null. role is KATA_AUTHOR, check (and precheck) the
// .roundhouse/config.json commands: each is refused only as typed (its own simple commands, in order, word for word, wherever
// they appear), so the same command with test files appended still runs. The precheck only for a generator: it runs
// through `roundhouse verify --pre`, its own line; an evaluator may run it among the tests it exercises.
export function bashRefusal(command: string, { role, check, precheck, id }: { role?: string | null; check?: unknown; precheck?: unknown; id?: string | null }): string | null {
	const cmds = shellCommands(command);
	for (const words of cmds) {
		if (/(^|\/)kata$/.test(words[0])) { const why = markerRefusal(words.slice(1)); if (why) return why; continue; }
		// `bun bin/roundhouse …` runs roundhouse too: the interpreter is a wrapper here.
		const [bin, sub, ...rest] = /(^|\/)(bun|node)$/.test(words[0]) ? words.slice(1) : words;
		if (!bin || (bin !== "roundhouse" && !bin.endsWith("/roundhouse"))) continue;
		if (sub === "handoff") return "roundhouse: a session records its handoff with the handoff tool, in the main session only, never from a shell. It did not run.";
		if (sub === "next" && rest.includes("--claim")) return `roundhouse: this session already holds its issue${id ? ` (${id})` : ""}; \`roundhouse next --claim\` would claim another one. It did not run. Work only on this session's issue.`;
		if (sub === "merge" && role === "generator") return "roundhouse: a generator never runs `roundhouse merge`: only a passing evaluator publishes. It did not run. Finish instead: commit, then call the handoff tool, which hands the issue over for review.";
		if (sub === "approve") return "roundhouse: a session never runs `roundhouse approve`: applying or rejecting a proposed change is the human's. It did not run. Propose the change with the handoff tool's `proposal` instead.";
		if (sub === "config" && (rest[0] === "set" || rest[0] === "unset")) return "roundhouse: a session never runs `roundhouse config set` or `unset`: the settings are the human's. It did not run. Propose a change to .roundhouse/config.json with the handoff tool's `proposal` instead.";
		if (sub === "verify" && role === "evaluator") return "roundhouse: an evaluator never runs `roundhouse verify` (the full check): `roundhouse merge <branch> --verified <full-sha>` runs it. It did not run. Verify the acceptance criteria by exercising them, running only the tests that cover them.";
	}
	const same = (a: string[], b: string[]) => a.length === b.length && a.every((w, k) => w === b[k]);
	const typed = (line: unknown) => {
		const own = typeof line === "string" ? shellCommands(line) : [];
		return own.length > 0 && cmds.some((_, i) => own.every((w, j) => cmds[i + j] && same(cmds[i + j], w)));
	};
	if (typed(check)) {
		return role === "evaluator"
			? `roundhouse: an evaluator never runs the full check (\`${check}\`) itself: \`roundhouse merge <branch> --verified <full-sha>\` runs it. It did not run. To run single test files, append them to the command.`
			: `roundhouse: the full check (\`${check}\`) runs through \`roundhouse verify\`, which waits its turn behind this repo's other checks. It did not run: run \`roundhouse verify\` instead. To run single test files, append them to the command.`;
	}
	if (role !== "evaluator" && typed(precheck)) return `roundhouse: the precheck (\`${precheck}\`) runs through \`roundhouse verify --pre\` (the verify tool), which waits its turn behind this repo's other prechecks. It did not run. To run single test files, append them to the command.`;
	return null;
}
