// omp itself: is it there and signed in, one-shot prompts to a small model, and probing that a model answers.
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { CONFIG } from "../config/load.js";
import { failure, systemOne } from "./gateway.js";
import { runCommand } from "../runtime/command.js";

// A failure's text that says the omp executable isn't there: node's spawn ("spawn omp ENOENT") or Bun's ("Executable
// not found in $PATH"). Its start error says so, whatever the command that found out.
export const ompMissing = (text) => /\bENOENT\b|Executable not found in \$PATH/.test(text ?? "");

export const OMP_MISSING = "omp isn't on PATH: install it (https://github.com/can1357/oh-my-pi), or link it into ~/.local/bin if your shell finds it and the block doesn't.";

// A probe failure that says omp has no provider login: the start error then points at `omp login`.
export const ompSignedOut = (text) => /no credentials|no api key|not (logged|signed) in|omp login/i.test(text ?? "");

export const OMP_LOGIN = "If omp isn't signed in to a model provider yet, run omp login.";

// A probe failure that may pass on its own: no answer in time, no connection (the network not up yet after a reboot) or the
// provider's 5xx. A start that failed only on these is retryable: supervision starts it again with its backoff.
export const probeTransient = (text) => /no answer within|timed? ?out|ETIMEDOUT|ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|socket hang up|fetch failed|unable to connect|connection (refused|reset|error|closed)|network|(^|[^\w.-])5\d\d([^\w.-]|$)|internal server error|bad gateway|service unavailable|gateway timeout|overloaded/i.test(text ?? "");

// Why the installed omp can't make the loop's worktrees (it isn't there, or has no `omp worktree add`), or null. `omp worktree --help`
// only prints: it starts no session or daemon.
export async function ompWorktreeProblem(run) {
	const r = await run(["omp", "worktree", "--help"], { timeout: 15_000 });
	if (/\bworktree add\b/.test(`${r.out}\n${r.err}`)) return null;
	if (r.code && ompMissing(r.err)) return OMP_MISSING;
	return `The installed omp has no \`omp worktree add\`${r.code ? ` (omp worktree --help: ${(r.err || r.out || `status ${r.code}`).split("\n")[0]})` : ""}: roundhouse makes its worktrees with it. Update omp, or set "clone": false in ${CONFIG} for plain checkouts.`;
}

// The oldest omp with mcp.allowedServers and --only-mcp. Why the loop can't limit sessions to mcpServers with the omp
// that printed version (omp --version's output, or null when it couldn't be run), or null: a limit omp would ignore
// is refused, never run without it.
export const MIN_OMP_MCP = "19.4.3";

export function ompMcpProblem(version) {
	const v = /\bomp\/(\d+\.\d+\.\d+)/.exec(version ?? "")?.[1];
	if (!v) return `mcpServers is set, but omp's version couldn't be read${version ? ` (omp --version said ${JSON.stringify(version.trim().slice(0, 200))})` : ""}: sessions would load every MCP server, so none is started. Check that omp runs, or remove mcpServers from ${CONFIG}.`;
	if (Bun.semver.order(v, MIN_OMP_MCP) < 0) return `mcpServers is set, but omp ${v} is older than ${MIN_OMP_MCP}, the first that limits a session's MCP servers: sessions would load every one, so none is started. Upgrade omp (omp update), or remove mcpServers from ${CONFIG}.`;
	return null;
}

// The loop starts each run's omp with `--session-id <rec.ompSession>` (a UUID saved before the spawn), so the run's
// session id is known before omp reports anything. omp/extensions/one-shot.js then writes {id, file} of its session to the run's
// sidecar (rec.ompFile); a sidecar counts only when its id is the run's (one from another omp is ignored: an unknown
// cost). A record from before ompSession takes the sidecar's id, as it always did. cost (USD) includes its subagents,
// whose transcripts live under <file minus .jsonl>/; turns are the main agent's. A transcript that
// can't be read leaves only the session id: an unknown cost, never a low one. Any session writes the sidecar,
// so a file outside omp's session directory (ompSessionsDir) isn't read or scanned: an unknown cost too.
// omp's agent folder (user-level prompts, sessions): $PI_CODING_AGENT_DIR when absolute (omp ignores a relative one), else ~/.omp/agent.
export const ompAgentDir = (env = process.env) => isAbsolute(env.PI_CODING_AGENT_DIR ?? "") ? env.PI_CODING_AGENT_DIR : join(env.HOME || homedir(), ".omp/agent");

export const ompSessionsDir = (env = process.env) => resolve(env.PI_CODING_AGENT_SESSION_DIR || join(ompAgentDir(env), "sessions"));

// Yes/no questions about some text, as a probability each: { id: question } → { id: p }, or null when it
// fails or answers out of shape. With systemOne ({ gateway, judge }: model.judge with judgeType systemone, through makeGateway) they go as one
// SystemOne request of noul questions, which answer the probability natively; otherwise the judge model
// (@smol unless configured) is asked through omp -p --output-schema for a strict JSON object of them: exec(prompt, ms, model, schema).
// Either way the answer is checked here too: exactly the question ids, each a finite number in 0..1.
// onExec(error | null) hears whether the call itself failed, so a broken judge isn't silent; a request over maxRequest
// is such a failure (it is never sent), and so is an answer missing a question, extra, or out of 0..1, whatever its source.
const tooLarge = (size, max) => new Error(`request too large (${size} > ${max})`);

const questionSchema = (ids) => ({ type: "object", properties: Object.fromEntries(ids.map((k) => [k, { type: "number", minimum: 0, maximum: 1 }])), required: ids, additionalProperties: false });

function checkAnswers(answers, ids, how) {
	const ok = answers && typeof answers === "object" && !Array.isArray(answers) && Object.keys(answers).length === ids.length
		&& ids.every((k) => Number.isFinite(answers[k]) && answers[k] >= 0 && answers[k] <= 1);
	if (!ok) throw new Error(`answered out of shape: ${how}`);
	return Object.fromEntries(ids.map((k) => [k, answers[k]]));
}

export async function askModel(state, questions, { model = "@smol", exec = ompPrint, systemOne: s1, timeoutMs = 60_000, maxRequest = 100_000, onExec = () => {} } = {}) {
	const ids = Object.keys(questions);
	if (s1) {
		const body = { state, questions: Object.fromEntries(Object.entries(questions).map(([k, q]) => [k, { type: "noul", instructions: q }])) };
		const size = JSON.stringify(body).length; // Jev takes about 33k tokens
		if (size > maxRequest) return onExec(tooLarge(size, maxRequest)), null;
		try {
			const got = await systemOne(s1.gateway, s1.judge, body, { timeoutMs });
			const answers = checkAnswers(Object.fromEntries(ids.map((k) => [k, got?.[k]?.noul])), ids, `each of ${ids.join(", ")} needs answers.<id>.noul in 0..1`);
			onExec(null);
			return answers;
		} catch (e) {
			onExec(e);
			return null;
		}
	}
	const prompt = "Answer each question about the state below with the probability, from 0 to 1, that the answer is yes. "
		+ "Reply with only a JSON object mapping each question id to its number.\n\n"
		+ `QUESTIONS:\n${JSON.stringify(questions, null, 1)}\n\nSTATE:\n${JSON.stringify(state, null, 1)}`;
	if (prompt.length > maxRequest) return onExec(tooLarge(prompt.length, maxRequest)), null;
	try {
		let out;
		try { out = JSON.parse(await exec(prompt, timeoutMs, model, questionSchema(ids))); } catch (e) { throw e instanceof SyntaxError ? new Error(`answered out of shape: not a JSON object (${e.message})`) : e; }
		const answers = checkAnswers(out, ids, `needs exactly ${ids.join(", ")}, each a number in 0..1`);
		onExec(null);
		return answers;
	} catch (e) {
		onExec(e);
		return null;
	}
}

// The loop's judge: askModel with the model (or the SystemOne judge, through systemOne) fixed, warning once when
// it starts failing and again only after a call has succeeded in between, not on every call of an outage.
// An omp without --output-schema (the error's noSchema, ompPrint) is told once, and from then on this judge asks it
// unstructured: the first JSON object in what it prints, checked as strictly as a structured answer.
export function makeJudge(model, warn, exec, systemOne) {
	let failing = false, structured = true;
	const onExec = (e) => {
		if (e && !failing) warn(`The judge model ${systemOne?.judge ?? model} failed (${e.message}); plain rules decide until it answers.`);
		failing = !!e;
	};
	const ask = async (prompt, ms, m, schema) => {
		if (structured) try { return await exec(prompt, ms, m, schema); } catch (e) {
			if (!e.noSchema) throw e;
			structured = false;
			warn(`${e.message}; the judge's answers are read from free text until omp is upgraded.`);
		}
		const out = await exec(prompt, ms, m);
		return out.slice(out.indexOf("{"), out.lastIndexOf("}") + 1);
	};
	return (state, questions) => askModel(state, questions, { model, exec: ask, systemOne, onExec });
}

// One `omp -p` call through run (runCommand, or src/loop/loop.js's): the judge's, the startup probe's and the loop's landing
// request. A call past its deadline reads as the timeout (the error's timedOut set) even when omp printed a warning
// first or caught the kill; else a failure reads as its first output line (stderr, then stdout). cwd: a temp dir, so
// the project's agent context isn't loaded into every call. model null: omp's default. The prompt goes on stdin, which
// `omp -p` reads when it has no prompt argument: an argument is capped by the OS (128 KiB on Linux, 32,767 characters
// for a whole Windows command line), a landing's prompt can be 400,000 characters. schema (a JSON Schema object): omp
// ends the run with data matching it, printed alone on stdout (exit 4: it didn't); an omp too old for --output-schema
// (19.5.1) fails with the noSchema flag set, so the caller can say so.
export async function ompPrint(prompt, timeoutMs, model, run = runCommand, schema = null) {
	const r = await run(["omp", "-p", "--no-session", "--no-tools", ...(model ? ["--model", model] : []), ...(schema ? ["--output-schema", JSON.stringify(schema)] : [])], { cwd: tmpdir(), timeout: timeoutMs, input: prompt });
	if (r.timedOut) throw Object.assign(new Error(`no answer within ${timeoutMs / 1000} s`), { timedOut: true });
	const first = `${r.err}\n${r.out}`.split("\n").map((l) => l.trim()).find(Boolean);
	if (schema && r.code && /unknown flag: --output-schema/.test(`${r.err}\n${r.out}`)) throw Object.assign(new Error("this omp has no --output-schema (it needs omp 19.5.1 or newer)"), { noSchema: true });
	if (r.code === 4 && schema) throw new Error("omp's answer broke the schema (exit 4)");
	if (r.code) throw new Error(first ?? `omp exited ${r.code}`);
	return r.out;
}

// Each distinct selector the loop will run with is tried once before anything is claimed: a typo
// would otherwise fail every session it launches until limits.infra stops the loop.
// roles: { role: selector | null } (null: omp's default, nothing to check) → [{ selector, roles, why }]
export async function probeModels(roles, { exec = ompProbe } = {}) {
	const bySelector = new Map();
	for (const [role, sel] of Object.entries(roles)) if (sel) bySelector.set(sel, [...(bySelector.get(sel) ?? []), role]);
	const failed = await Promise.all([...bySelector].map(async ([selector, rs]) => {
		try { await exec(selector); return null; } catch (e) { return { selector, roles: rs, why: e.message, ...(e.notListed && { notListed: true }) }; }
	}));
	return failed.filter(Boolean);
}

export const ompProbe = async (model, timeoutMs = 60_000, run = runCommand) => { await ompPrint("Reply with OK.", timeoutMs, model, run); };

// The same probe through a loop's gateway (model.judgeType systemone's): one tiny chat completion, so a loop's startup starts one omp
// (the gateway) rather than one more per selector. A selector omp can't resolve answers 404 at once, its message as why.
export async function gatewayProbe(gateway, model, opts) {
	const r = await gateway.request("/v1/chat/completions", { model, max_tokens: 8, messages: [{ role: "user", content: "Reply with OK." }] }, opts);
	if (r.status < 200 || r.status > 299) throw new Error(r.body?.error?.message ?? failure(r));
}
