// Records of every kind (src/issues/kind.ts) as `kata list --json` rows: an epic, its issue and source mirror, a criterion,
// a task, and malformed records (missing metadata, conflicting markers). Every child row looks ready to the pipeline
// (intake.done, work.status ready, no owner), so only its kind keeps it out of dispatch.
const at = (n) => `2026-01-0${n}T00:00:00Z`;
const parent = (id) => ({ short_id: id, status: "open" });
const row = (id, n, { labels = [], metadata = {}, under = "ep1", ...o } = {}) => ({
	short_id: id, title: `Record ${id}`, status: "open", owner: null, priority: 0, created_at: at(n), labels,
	parent: under ? parent(under) : null, metadata: { "intake.done": "done", "work.status": "ready", ...metadata }, ...o,
});
export const task = { "roundhouse.kind": "task", "roundhouse.role": "generator", "roundhouse.version": "1" };

export const kinds = {
	epic: row("ep1", 1, { under: null, metadata: { "work.status": "ready" } }),
	issue: row("is1", 2, { priority: 1 }),
	mirror: row("sm1", 2, { labels: ["source"], metadata: { "source.key": "JIRA-1" } }),
	criterion: row("cr1", 3, { labels: ["acceptance"], under: "is1" }),
	task: row("tk1", 3, { labels: ["task"], metadata: task, under: "is1" }),
};
// each malformed record, with the words its problem names
export const malformed = {
	labelOnly: [row("ml1", 4, { labels: ["task"], under: "is1" }), "no roundhouse.kind"],
	metaOnly: [row("ml2", 4, { metadata: task, under: "is1" }), "no task label"],
	taskAndCriterion: [row("ml3", 4, { labels: ["task", "acceptance"], metadata: task, under: "is1" }), "both task and acceptance"],
	taskAndSource: [row("ml4", 4, { labels: ["task", "source"], metadata: task, under: "is1" }), "both task and source"],
	criterionAndSource: [row("ml5", 4, { labels: ["acceptance", "source"], under: "is1" }), "both acceptance and source"],
	wrongKind: [row("ml6", 4, { labels: ["task"], metadata: { ...task, "roundhouse.kind": "criterion" }, under: "is1" }), '"criterion"'],
	noRole: [row("ml7", 4, { labels: ["task"], metadata: { ...task, "roundhouse.role": undefined }, under: "is1" }), "roundhouse.role is missing"],
	badVersion: [row("ml8", 4, { labels: ["task"], metadata: { ...task, "roundhouse.version": "2" }, under: "is1" }), 'roundhouse.version is "2"'],
	orphanTask: [row("ml9", 4, { labels: ["task"], metadata: task, under: null }), "no parent"],
};
// every child row that must never be dispatched
export const children = [kinds.criterion, kinds.task, ...Object.values(malformed).map(([r]) => r)];
export const all = [...Object.values(kinds), ...Object.values(malformed).map(([r]) => r)];
