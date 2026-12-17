// kata for omp (optional, user-level; stands alone, imports nothing from roundhouse): a port of the hooks
// `kata agent-hook install` writes for Claude Code and Pi. Adds kata's agent contract to the system prompt of every
// main-agent request in a kata project (a .kata.toml in the folder or above it), as one more entry of an array prompt or
// appended to a string one. Elsewhere it does nothing and says nothing.
// Managed sessions have their own workflow. Check at prompt time, after the managed extension restores its env.
// The contract is read once per project per process: a failed read is kept too, so a kata that is down costs one 10 s
// read, not one per prompt, and the notice saying why is shown once.
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import type { OmpApi } from "../internal/api.ts";

type Contract = { text: string; why?: undefined } | { text?: undefined; why: string };
const TAG = "<kata_contract>";

const projectRoot = (cwd: string): string | null => {
	for (let dir = cwd; ; dir = dirname(dir)) {
		if (existsSync(join(dir, ".kata.toml"))) return dir;
		if (dirname(dir) === dir) return null;
	}
};

async function readContract(pi: OmpApi, cwd: string): Promise<Contract> {
	let r;
	try { r = await pi.exec("kata", ["agent-contract-hook"], { cwd, timeout: 10_000 }); }
	catch (e) { return { why: `couldn't run kata: ${e instanceof Error ? e.message : String(e)}` }; }
	if (r.code !== 0) return { why: `kata agent-contract-hook exited ${r.code}: ${r.stderr?.trim() || "(no stderr)"}` };
	let out: unknown;
	try { out = JSON.parse(r.stdout); } catch { return { why: "kata agent-contract-hook printed no JSON" }; }
	const hook = typeof out === "object" && out !== null && "hookSpecificOutput" in out ? out.hookSpecificOutput : null;
	const text = typeof hook === "object" && hook !== null && "additionalContext" in hook ? hook.additionalContext : null;
	return typeof text === "string" ? { text } : { why: "kata agent-contract-hook gave no hookSpecificOutput.additionalContext" };
}

export default function kata(pi: OmpApi) {
	const contracts = new Map<string, Promise<Contract>>(); // by project root: { text } or { why }
	const told = new Set<string>();
	pi.on("before_agent_start", async (event, ctx) => {
		if (process.env.ROUNDHOUSE_MANAGED === "1" || event.reason !== "prompt" || ctx.agent?.kind === "sub") return;
		const root = projectRoot(ctx.cwd);
		if (!root) return;
		const prompt = event.systemPrompt;
		if (Array.isArray(prompt) ? prompt.some((s) => s.includes(TAG)) : prompt?.includes(TAG)) return;
		let pending = contracts.get(root);
		if (!pending) contracts.set(root, (pending = readContract(pi, root)));
		const { text, why } = await pending;
		if (text !== undefined && !text.trim()) return;
		if (!text) {
			if (!told.has(root)) { told.add(root); ctx.ui?.notify(`kata contract unavailable (${why}); run kata quickstart --format contract and follow it`, "warning"); }
			return;
		}
		const block = `${TAG}\n${text}\n</kata_contract>`;
		return { systemPrompt: Array.isArray(prompt) ? [...prompt, block] : `${prompt ?? ""}${prompt ? "\n\n" : ""}${block}` };
	});
}
