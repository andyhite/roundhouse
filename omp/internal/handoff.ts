// The omp `handoff` tool: how a managed session records its outcome (src/issues/record-handoff.ts does the work) and how it
// proposes a change to the guarded files its branch may not make (saved under <project state dir>/proposals/, outside every branch,
// for the human to approve). Refused in a subagent. onSuccess runs once a handoff has been written.
import { recordHandoff } from "../../src/issues/record-handoff.ts";
import type { HandoffInput } from "../../src/issues/handoff.ts";
import type { OmpApi } from "./api.ts";

export function registerHandoff(pi: OmpApi, id: string, role: string | undefined, onSuccess: () => void): void {
	const z = pi.zod;
	pi.registerTool<HandoffInput>({
		name: "handoff",
		label: "Handoff",
		description: `Record this session's outcome on ${id}: work.handoff, work.attention and work.attention_msg, and the issue's work.status for your role (generator: review; evaluator: approved on a pass, which roundhouse merge needs before it publishes, rejected on a fail); with a question, also work.question, the question as a comment and work.status blocked, returning there once answered. Call it after committing (an evaluator whose merge then fails calls it again, with verdict fail). Refused, with nothing written, if the issue's work.status isn't this session's (building for a generator, reviewing or approved for an evaluator), the commit is not the head of work.branch, an evidence path under .evidence/ does not exist, an acceptance id is not an active criterion of the issue, message is blank, evidence is empty while acceptance ids or a pass are claimed, an evaluator pass does not list every active acceptance criterion (retired ones excepted) or its verification records do not prove the candidate, (generator) the branch changes a guarded path (AGENTS.md, .roundhouse/ (the whole folder), CLAUDE.md, mcp.json, .mcp.json, opencode.json or anything under .omp, .claude, .agents, .agent or .codex, any case), the proposal is not a patch to those files alone that applies to this branch's copies, (generator) a commit on the branch that main lacks is outside the commit shape (a Conventional Commits subject, the trailer Refs: <project>#${id}), attention is needs-human without a question, or the question does not fit its shape.`,
		parameters: z.object({
			commit: z.string().describe("The commit handed off (a sha); it must be the head of work.branch"),
			acceptance: z.array(z.string()).describe("Ids of the acceptance children this session covered"),
			evidence: z.array(z.string()).describe("What actually ran or was captured: a command, or a path under .evidence/ (which must exist)"),
			blocker: z.string().nullable().describe("What stops the work. Pass JSON null, not the word \"null\" or \"none\", when nothing blocks"),
			message: z.string().describe("work.attention_msg: the handoff in one line"),
			attention: z.enum(["ok", "stuck", "needs-human"]).optional().describe("work.attention; default ok, stuck when blocker is set, needs-human when question is set (needs-human needs a question; stuck needs a blocker)"),
			verdict: z.enum(["pass", "fail"]).optional().describe("Evaluator only: whether every acceptance criterion passed"),
			cause: z.enum(["review", "verification", "conflict"]).optional().describe("Evaluator's fail only: why it goes back. review (default): the work doesn't meet its criteria; verification: the check failed on it; conflict: its branch can't merge onto main. The next generator revises, fixes or rebases accordingly"),
			proposal: z.string().optional().describe("A change to a guarded path (AGENTS.md, .roundhouse/ (the whole folder), CLAUDE.md, mcp.json, .mcp.json, opencode.json or paths under .omp, .claude, .agents, .agent or .codex), which no branch may make: the path to a patch (what `git diff -- <files>` prints after editing them in place; restore them with `git checkout -- <files>` before committing). It is saved outside the branch for the human to apply to main with `roundhouse approve`, once the branch is in main; it replaces this issue's earlier proposal"),
			question: z.object({
				decision: z.string().describe("The decision, in one sentence a person who has not read the issue understands"),
				options: z.array(z.object({
					answer: z.string().describe("The option as the person would answer it, one line: the reply the block sends when they pick it"),
					consequence: z.string().describe("What happens if they pick it, one line"),
				})).describe("2 to 4 options; after a timed-out ask, the same options its form offered"),
				recommended: z.string().describe("The answer of the option you recommend, exactly"),
				why: z.string().describe("Why you recommend it, one line"),
				context: z.string().optional().describe("At most 5 lines a person needs to decide"),
			}).optional().describe("A question only a person can answer (the decision rule's kinds), left on the issue: stored as work.question, posted as a comment, the issue blocked until it's answered; attention becomes needs-human"),
		}),
		async execute(_callId, input, _signal, _update, ctx) {
			if (ctx.agent?.kind === "sub") throw new Error("handoff is for the main session, not a subagent");
			const { text, writes } = await recordHandoff({ exec: (c, a, o) => pi.exec(c, a, o), cwd: ctx.cwd, env: process.env, id, role, input });
			onSuccess();
			return { content: [{ type: "text", text }], details: { writes } };
		},
	});
}
