// The daemon's projects.* methods (src/daemon/server.ts serves them): the registry (./registry.ts) for its clients.
// Every param is validated here (the socket's input is untrusted); a write needs a writer on the daemon's release.
// A RegistryError answers as its kind (refused, stale; unreadable as refused), a bad param as params.
//   projects.list {}                                     → { revision, projects }
//   projects.add { path, name?, slots?, host?, revision? } → { member, added }
//   projects.remove { id, revision? }                    → { removed }
//   projects.move { id, to, revision? }                  → { order }
//   projects.set { id, name?, slots?, host?, path?, revision? } → { member, path? }   (null clears a field; path: as
//     projects.relocate, in the same update, so a refused field or a stale revision moves nothing)
//   projects.relocate { id, path, revision? }            → { id, path }
//   projects.import { entries, source, digest }          → the applied preview (previewImport's, run by the client)
import { isAbsolute } from "node:path";
import type { Method } from "../daemon/server.ts";
import { MethodError, rpcError } from "../daemon/protocol.ts";
import { isUuid } from "../runtime/project-state.ts";
import { RegistryError, addProject, applyImport, listProjects, moveProject, relocateProject, removeProject, setProject, validName, validSlots, type RegistryDeps } from "./registry.ts";
import { validHost, type Host } from "../daemon/loops-store.ts";

const bad = (why: string) => new MethodError(rpcError("params", why));
const opt = <T>(p: Record<string, unknown>, key: string, ok: (v: unknown) => v is T, what: string): T | null | undefined => {
	const v = p[key];
	if (v === undefined || v === null) return v;
	if (!ok(v)) throw bad(`${key} must be ${what} or null`);
	return v;
};
const req = (p: Record<string, unknown>) => ({
	id: (): string => { if (!isUuid(p.id)) throw bad("id must be a project's uuid"); return p.id; },
	path: (): string => { if (typeof p.path !== "string" || !isAbsolute(p.path) || p.path.length > 4096) throw bad("path must be an absolute path"); return p.path; },
	optPath: (): string | undefined => (p.path === undefined ? undefined : req(p).path()),
	revision: (): number | undefined => { if (p.revision === undefined) return undefined; if (typeof p.revision !== "number" || !Number.isSafeInteger(p.revision) || p.revision < 0) throw bad("revision must be a whole number"); return p.revision; },
	name: () => opt(p, "name", validName, "a name of 1 to 64 characters without control characters or outer spaces"),
	slots: () => opt(p, "slots", validSlots, "a whole number from 1 to 1000"),
	host: () => opt<Host>(p, "host", validHost, "tern or headless"),
});

// RegistryError → its protocol kind; anything else stays internal.
async function answer<T>(work: () => Promise<T>): Promise<T> {
	try { return await work(); } catch (e) {
		if (e instanceof RegistryError) throw new MethodError(rpcError(e.kind === "stale" ? "stale" : "refused", e.message, e.next));
		throw e;
	}
}

export function registryMethods(deps: RegistryDeps): Record<string, Method> {
	return {
		"projects.list": { access: "read", run: () => answer(() => listProjects(deps)) },
		"projects.add": { access: "write", run: (p) => { const r = req(p); return answer(() => addProject(deps, { path: r.path(), name: r.name(), slots: r.slots(), host: r.host(), revision: r.revision() })); } },
		"projects.remove": { access: "write", run: (p) => { const r = req(p); return answer(() => removeProject(deps, { id: r.id(), revision: r.revision() })); } },
		"projects.move": { access: "write", run: (p) => {
			const r = req(p), to = p.to;
			if (typeof to !== "number" || !Number.isSafeInteger(to) || to < 0) throw bad("to must be a place, 0 or more");
			return answer(() => moveProject(deps, { id: r.id(), to, revision: r.revision() }));
		} },
		"projects.set": { access: "write", run: (p) => { const r = req(p); return answer(() => setProject(deps, { id: r.id(), name: r.name(), slots: r.slots(), host: r.host(), path: r.optPath(), revision: r.revision() })); } },
		"projects.relocate": { access: "write", run: (p) => { const r = req(p); return answer(() => relocateProject(deps, { id: r.id(), path: r.path(), revision: r.revision() })); } },
		"projects.import": { access: "write", run: (p) => {
			const { entries, source, digest } = p;
			if (!Array.isArray(entries) || entries.length > 1000) throw bad("entries must be the Tern list's projects (at most 1000)");
			if (typeof source !== "string" || source.length > 4096) throw bad("source must name where the list came from");
			if (typeof digest !== "string" || !/^[0-9a-f]{64}$/.test(digest)) throw bad("digest must be the preview's");
			return answer(() => applyImport(deps, entries, source, digest));
		} },
	};
}
