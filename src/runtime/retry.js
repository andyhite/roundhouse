// Retrying a flaky call a few times, with a pause between.


// usage/validation/not-found/conflict exits (2-5) won't change by asking again.
export async function retry(fn, { tries = 3, delay = 1000, sleep = Bun.sleep } = {}) {
	for (let i = 0; ; i++) {
		try { return await fn(); } catch (e) {
			if (e.timedOut || [2, 3, 4, 5].includes(e.status) || i >= tries - 1) throw e;
			await sleep(delay * 2 ** i);
		}
	}
}
