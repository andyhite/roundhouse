// Each agent has its own tools and usage limit, but an approval in ANY agent blocks a live answer.
export const pendingApprovals = new Set<unknown>();
export interface UsageLimit { resetsAt: string; model: string | undefined; error: string }

export interface Live {
	tools: Map<unknown, { name: string | undefined; since: string }>; // the main agent's running tools by call id, oldest first
	usageLimit: UsageLimit | null;
	rewrite: () => void; // rewrites the state file; a no-op without ROUNDHOUSE_STATE
}

export const newLive = (): Live => ({ tools: new Map(), usageLimit: null, rewrite: () => {} });

// The main agent's oldest running `ask` tool call.
export const openAsk = (live: Live) => { for (const [id, t] of live.tools) if (t.name === "ask") return { id, since: t.since }; return null; };
