// The shared views (src/views/client.ts) one terminal page follows: the Dashboard's, or one Project's. A feed keeps the
// last state read and why it may be stale (down: the daemon doesn't answer and the watch is reconnecting; ended: the
// watch gave up, as a refusal a retry can't change ends it; generation: the daemon was replaced since the page opened,
// so it was read afresh). retry() cuts the wait before the next reconnect short (the Dashboard's Reconnect): it tries at
// once. Following is all a feed does: nothing in it sends an action, so closing the terminal views or reconnecting
// leaves every loop and session as it was.
import type { Connection } from "../../src/daemon/client.ts";
import { watchViews, type ScopeParams, type State } from "../../src/views/client.ts";

export interface Feed { state: State | null; down: string | null; ended: string | null; generation: boolean; first: Promise<void>; stop: () => void; retry: () => void }

export function follow(connect: () => Promise<Connection>, scope: ScopeParams, changed: () => void, sleep: (ms: number) => Promise<unknown> = Bun.sleep): Feed {
	const ac = new AbortController(), { promise: first, resolve } = Promise.withResolvers<void>();
	let wake: (() => void) | null = null;
	const feed: Feed = { state: null, down: null, ended: null, generation: false, first, stop: () => ac.abort(), retry: () => wake?.() };
	const told = () => { resolve(); changed(); };
	watchViews({ connect, scope, signal: ac.signal,
		sleep: (ms) => { const nap = Promise.withResolvers<void>(); wake = nap.resolve; void sleep(ms).then(() => nap.resolve()); return nap.promise.finally(() => { wake = null; }); },
		onState: (s, why) => { Object.assign(feed, { state: s, down: null, generation: feed.generation || why === "generation" }); told(); },
		onDown: (e) => { feed.down = `${e.message}${e.next ? `. ${e.next}` : ""}`; told(); },
	}).catch((e: unknown) => { feed.ended = e instanceof Error ? e.message : String(e); told(); });
	return feed;
}
