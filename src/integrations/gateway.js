// omp's stdio gateway: the judge models the loop asks, served by one long-lived omp child.
import { resolve } from "node:path";
import { selectorRole } from "../config/models.js";

// The SystemOne gateway: one `omp auth-gateway stdio` child serves every judgment, so omp resolves the
// selector and holds the credentials and roundhouse never reads a key. It prints {"ready":true,"version"}
// once, then reads one JSON line per request, {id, method, path, body}, and writes one {id, status, body} per
// reply, in any order. When it exits, requests fail at once (their callers fall back) until it is started
// again, after a backoff that doubles from 1 s to 60 s and resets once one is ready. spawn has Bun.spawn's
// shape; after(fn, ms) schedules the restart (the loop's timers, so none outlives it). request() times out
// on real time, as the fetch it replaced did, counted from when the gateway is up: its start is readyMs's
// (a loaded machine's omp can take most of 30 s to start, which used to leave a judgment none of its own).
const OMP_JUDGE_MIN = "18.18.8"; // the first omp whose stdio gateway serves judge models (can1357/oh-my-pi#18740)

export function makeGateway({ spawn, env, cwd, after = setTimeout, readyMs = 30_000 }) {
	const pending = new Map(); // id → settle(reply | Error)
	let child = null, ready = null, down = null, seq = 0, backoff = 1000, closed = false;
	const gw = { version: null };
	const retry = () => { if (!closed) { after(start, backoff); backoff = Math.min(backoff * 2, 60_000); } };
	function start() {
		if (closed) return;
		let p;
		try { p = child = spawn(["omp", "auth-gateway", "stdio"], { cwd, env, stdin: "pipe", stdout: "pipe", stderr: "pipe" }); }
		catch (e) { down = `omp auth-gateway didn't start: ${e.message}`; return retry(); }
		let up, quiet = false;
		ready = new Promise((resolve, reject) => { up = { resolve, reject }; });
		ready.catch(() => {});
		// An omp that starts and says nothing would hold each request to its own timeout and never restart: kill it, and its exit
		// starts another. Real time (like request()), not after(), which is the loop's.
		const timer = setTimeout(() => { quiet = true; p.kill(); }, readyMs);
		ready.then(() => clearTimeout(timer), () => clearTimeout(timer));
		const stderr = new Response(p.stderr).text().catch(() => "");
		(async () => {
			const dec = new TextDecoder();
			let buf = "";
			for await (const chunk of p.stdout) {
				buf += dec.decode(chunk, { stream: true });
				for (let nl; (nl = buf.indexOf("\n")) >= 0; buf = buf.slice(nl + 1)) {
					let m;
					try { m = JSON.parse(buf.slice(0, nl)); } catch { continue; }
					if (m?.ready) { gw.version = m.version ?? null; backoff = 1000; up.resolve(); }
					else pending.get(m?.id)?.(m);
				}
			}
		})().catch(() => {});
		p.exited.then(async (code) => {
			const said = (await stderr).split("\n").map((l) => l.trim()).find(Boolean);
			down = quiet ? `omp auth-gateway said nothing within ${readyMs / 1000} s and was killed` : `omp auth-gateway exited ${code}${said ? `: ${said}` : ""}`;
			if (child === p) child = null;
			up.reject(new Error(down));
			for (const settle of [...pending.values()]) settle(new Error(down));
			retry();
		});
	}
	gw.request = (path, body, { method = "POST", timeoutMs = 30_000 } = {}) => {
		if (!child) return Promise.reject(new Error(`${down}; it is being started again`));
		const p = child, id = ++seq;
		return new Promise((resolve, reject) => {
			let timer;
			const settle = (m) => { clearTimeout(timer); pending.delete(id); (m instanceof Error ? reject : resolve)(m); };
			pending.set(id, settle);
			ready.then(() => {
				if (!pending.has(id)) return; // settled while it started (it exited)
				timer = setTimeout(() => settle(new Error(`no answer within ${timeoutMs / 1000} s`)), timeoutMs);
				try { p.stdin.write(`${JSON.stringify({ id, method, path, body })}\n`); p.stdin.flush(); } catch (e) { settle(e); }
			}, settle);
		});
	};
	gw.close = () => { closed = true; child?.kill(); };
	start();
	return gw;
}

export const failure = (r) => `HTTP ${r.status}${r.body?.error?.message ?? r.body?.detail ? `: ${r.body.error?.message ?? JSON.stringify(r.body.detail)}` : ""}`;

// The models the gateway's omp serves (GET /v1/models): reading the list is no model call. Throws why it can't.
export async function gatewayModels(gateway, opts) {
	const r = await gateway.request("/v1/models", undefined, { ...opts, method: "GET" });
	if (r.status !== 200) throw new Error(`/v1/models: ${failure(r)}`);
	return r.body?.data ?? [];
}

// Throws, saying why, unless the gateway's omp serves judge models (the list has one of kind "judge"); models: its list, read now if not given.
export async function checkJudges(gateway, opts, models) {
	models ??= await gatewayModels(gateway, opts);
	if (!models.some((m) => m.kind === "judge"))
		throw new Error(`omp ${gateway.version ?? "(version unknown)"} serves no judge models: routing needs omp ${OMP_JUDGE_MIN} or newer`);
}

// Does the gateway's list have this selector? true or false; null when the list can't say: a role (@smol), a comma
// fallback list, or a name without a provider, which omp resolves itself (the chat probe says). A thinking suffix (:low)
// isn't part of a model's id.
export function selectorListed(models, selector) {
	if (selector.includes(",") || !selector.includes("/") || selectorRole(selector) !== null) return null;
	const ids = new Set(models.map((m) => m.id));
	return ids.has(selector) || ids.has(selector.replace(/:[\w-]+$/, ""));
}

// One SystemOne request through the gateway: body (state and questions; the judge is added as its model) →
// the response's answers, or throws why.
export async function systemOne(gateway, judge, body, opts) {
	const r = await gateway.request("/v1/systemone", { model: judge, ...body }, opts);
	if (r.status < 200 || r.status > 299) throw new Error(failure(r));
	return r.body?.answers;
}
