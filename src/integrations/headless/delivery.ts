// The headless owner's delivery of a client's frame to omp (owner.ts, docs/standalone/worker-safety.md#ownership): the one
// boundary where a permission decision or an abort is revalidated, written, and what became of it told apart.
// - Revalidated as it is written: the launch and the generation the client looked at (its `launch` and `generation`, when
//   given) must still be omp's now, then the owner's frame gate (rpcFrameRefusal) decides.
// - An approval's response reserves its request: a competing response is refused while the first is written, and after.
// - Outcomes: written (flushed into omp's stdin while that launch still ran; omp hasn't confirmed reading or applying it),
//   failed (the write threw, so none of it was taken: the request is pending again), unknown (the write was taken but its
//   flush failed, or omp exited before it finished: some of it may have reached omp). An unknown one keeps its request
//   reserved and is never written again: a blind replay could decide it twice.
import { isRecord } from "../../runtime/files.ts";
import { rpcFrameRefusal } from "../omp-rpc.ts";

// A dialog omp asked for and nobody has answered: an approval's title and options, which a response must be one of.
export interface PendingUi { approval: boolean; method: string; title?: string; options?: string[] }
// omp's stdin (Bun's FileSink): write throws when the pipe is closed, flush may reject later.
export interface Sink { write(s: string): unknown; flush(): unknown }
export type Forwarded = { ok: true; delivery: "written" } | { ok: false; delivery: "refused" | "stale" | "failed" | "unknown"; why: string };

export interface Gate {
	pending: Map<string, PendingUi>;
	reserved: Map<string, PendingUi>; // approvals a response was (or is being) written to; omp's cancel or exit drops them
	launch: () => { index: number; sink: Sink } | null; // the running launch (its index in the record), null when omp isn't running
	generation: () => string | null; // the generation the session's state file names now
}

async function write(sink: Sink, frame: unknown): Promise<"written" | "failed" | "unknown"> {
	try { sink.write(`${JSON.stringify(frame)}\n`); } catch { return "failed"; }
	try { await sink.flush(); return "written"; } catch { return "unknown"; }
}

export async function forward(g: Gate, m: Record<string, unknown>): Promise<Forwarded> {
	const f = isRecord(m.frame) ? m.frame : {};
	const at = g.launch();
	if (typeof m.launch === "number" && m.launch !== at?.index) return { ok: false, delivery: "stale", why: at ? `omp was relaunched (launch ${at.index} now, not ${m.launch})` : "omp isn't running now" };
	if (typeof m.generation === "string") {
		const now = g.generation();
		if (now !== m.generation) return { ok: false, delivery: "stale", why: `the session's generation is ${now ?? "unknown"} now, not ${m.generation}` };
	}
	const id = f.type === "extension_ui_response" ? String(f.id) : null;
	if (id !== null && g.reserved.has(id)) return { ok: false, delivery: "refused", why: "another response to that approval was already sent" };
	const why = rpcFrameRefusal(f, [...g.pending].map(([d, u]) => ({ id: d, approval: u.approval, ...(u.approval && u.options && { options: u.options }) })), at !== null);
	if (why || !at) return { ok: false, delivery: "refused", why: why ?? "omp isn't running" };
	const held = id === null ? undefined : g.pending.get(id);
	if (id !== null && held) { g.pending.delete(id); g.reserved.set(id, held); }
	let d = await write(at.sink, f);
	if (d === "written" && g.launch()?.index !== at.index) d = "unknown"; // omp ended before it could have read it
	// Only a write none of which was taken gives the request back, and only to the launch that asked it, if it still waits.
	if (id !== null && held && d !== "unknown" && g.reserved.delete(id) && d === "failed" && g.launch()?.index === at.index) g.pending.set(id, held);
	if (d === "written") return { ok: true, delivery: d };
	return d === "failed"
		? { ok: false, delivery: d, why: "omp's input refused the write, so nothing reached omp" }
		: { ok: false, delivery: d, why: "the write to omp's input didn't finish (it failed or omp exited): whether omp got it is unknown, and it isn't sent again" };
}
