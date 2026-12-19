// Each agent has its own tools and usage limit, but an approval in ANY agent blocks a live answer.
export const pendingApprovals = new Set<unknown>();
export interface UsageLimit { resetsAt: string; model: string | undefined; error: string }

export interface Live {
	tools: Map<unknown, { name: string | undefined; since: string }>; // the main agent's running tools by call id, oldest first
	usageLimit: UsageLimit | null;
	rewrite: () => void; // rewrites the state file; a no-op without ROUNDHOUSE_STATE
	unread: () => boolean; // the inbox has a complete line not yet taken; false without ROUNDHOUSE_INBOX
	closing: boolean; // the idle rule asked omp to end: the inbox takes nothing more, so a later line stays unread, never half-delivered
	generation: string; // this run of the session's omp (one per process): the state file names it, and the inbox delivers only lines for it
}

export const newLive = (): Live => ({ tools: new Map(), usageLimit: null, rewrite: () => {}, unread: () => false, closing: false, generation: crypto.randomUUID().slice(0, 8) });

// The main agent's oldest running `ask` tool call.
export const openAsk = (live: Live) => { for (const [id, t] of live.tools) if (t.name === "ask") return { id, since: t.since }; return null; };
