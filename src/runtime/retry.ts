// Retrying a flaky call a few times, with a pause between.


// usage/validation/not-found/conflict exits (2-5) won't change by asking again.
export async function retry<T>(fn: () => Promise<T> | T, { tries = 3, delay = 1000, sleep = Bun.sleep }: { tries?: number; delay?: number; sleep?: (ms: number) => unknown } = {}): Promise<T> {
	for (let i = 0; ; i++) {
		try { return await fn(); } catch (e) {
			const status = typeof e === "object" && e !== null && "status" in e ? e.status : undefined; // errors from commandOut carry status and timedOut
			const timedOut = typeof e === "object" && e !== null && "timedOut" in e && e.timedOut;
			if (timedOut || (typeof status === "number" && [2, 3, 4, 5].includes(status)) || i >= tries - 1) throw e;
			await sleep(delay * 2 ** i);
		}
	}
}
