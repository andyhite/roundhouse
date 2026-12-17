// kata for omp: a port of the hooks `kata agent-hook install` writes for Claude Code and Pi.
// Adds kata's agent contract to the system prompt of every main-agent request, as one more entry of an array prompt or
// appended to a string one.
// The contract is read once per process (omp loads this factory once): a failed read is kept too, so a kata that is down
// costs one 10 s read, not one per prompt, and each prompt's notice says why it failed.
import type { OmpApi } from "../../src/integrations/omp-api.ts";

type Contract = { text: string; why?: undefined } | { text?: undefined; why: string };

async function readContract(pi: OmpApi, cwd: string): Promise<Contract> {
	let r;
	try { r = await pi.exec("kata", ["agent-contract-hook"], { cwd, timeout: 10_000 }); }
	catch (e) { return { why: `couldn't run kata: ${e instanceof Error ? e.message : String(e)}` }; }
	if (r.code !== 0) return { why: `kata agent-contract-hook exited ${r.code}: ${r.stderr?.trim() || "(no stderr)"}` };
	let out: unknown;
	try { out = JSON.parse(r.stdout); } catch { return { why: "kata agent-contract-hook printed no JSON" }; }
	const hook = typeof out === "object" && out !== null && "hookSpecificOutput" in out ? out.hookSpecificOutput : null;
	const text = typeof hook === "object" && hook !== null && "additionalContext" in hook ? hook.additionalContext : null;
	return typeof text === "string" && text ? { text } : { why: "kata agent-contract-hook gave no hookSpecificOutput.additionalContext" };
}

export default function kata(pi: OmpApi) {
	let contract: Promise<Contract> | undefined; // a promise of { text } or { why }, read on the first prompt
	pi.on("before_agent_start", async (event, ctx) => {
		if (event.reason !== "prompt" || ctx.agent?.kind === "sub") return;
		const { text, why } = await (contract ??= readContract(pi, ctx.cwd));
		if (!text) return ctx.ui?.notify(`kata contract unavailable (${why}); run kata quickstart --format contract and follow it`, "warning");
		const block = `<kata_contract>\n${text}\n</kata_contract>`;
		const prompt = event.systemPrompt;
		return { systemPrompt: Array.isArray(prompt) ? [...prompt, block] : `${prompt ?? ""}${prompt ? "\n\n" : ""}${block}` };
	});
}
