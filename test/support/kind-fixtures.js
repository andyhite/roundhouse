// Records of every kind (src/issues/kind.ts) as `kata list --json` rows: an epic, its issue and source mirror, a criterion,
// and a malformed record (acceptance and source together). Every child row looks ready to the pipeline
// (intake.done, work.status ready, no owner), so only its kind keeps it out of dispatch.
const at = (n) => `2026-01-0${n}T00:00:00Z`;
const parent = (id) => ({ short_id: id, status: "open" });
const row = (id, n, { labels = [], metadata = {}, under = "ep1", ...o } = {}) => ({
	short_id: id, title: `Record ${id}`, status: "open", owner: null, priority: 0, created_at: at(n), labels,
	parent: under ? parent(under) : null, metadata: { "intake.done": "done", "work.status": "ready", ...metadata }, ...o,
});
// labels and metadata no longer reserved: a record carrying them is an ordinary issue
export const lookalike = row("lk1", 5, { labels: ["task"], metadata: { "roundhouse.kind": "task", "roundhouse.role": "generator", "roundhouse.version": "1" }, under: "is1" });

export const kinds = {
	epic: row("ep1", 1, { under: null, metadata: { "work.status": "ready" } }),
	issue: row("is1", 2, { priority: 1 }),
	mirror: row("sm1", 2, { labels: ["source"], metadata: { "source.key": "JIRA-1" } }),
	criterion: row("cr1", 3, { labels: ["acceptance"], under: "is1" }),
};
// each malformed record, with the words its problem names
export const malformed = {
	criterionAndSource: [row("ml1", 4, { labels: ["acceptance", "source"], under: "is1" }), "both acceptance and source"],
};
// every child row that must never be dispatched
export const children = [kinds.criterion, ...Object.values(malformed).map(([r]) => r)];
export const all = [...Object.values(kinds), ...Object.values(malformed).map(([r]) => r)];
