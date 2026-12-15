// The tower answers (towerView, src/tower-view.js) cases-report.luau draws, every answer computed:
//   report: /r/gamma, stopped, with six finished sessions: f1 a crash whose notes, handoff and last comment hold synthetic
//           secrets, paths and terminal escapes; f2 a crash the log kept almost nothing of; f3 a crash with a huge last comment;
//           f4 a closed tab; f5 a session that landed; f6 one that handed off with a blocker
//   changed: the same with f1's notes changed (its report differs); gone: without f1
//   secrets: the synthetic credentials and paths (JSON list) no report may hold
import { towerView } from "../../src/tower-view.js";

const NOW = 1_800_000_000_000, MIN = 60_000;
const iso = (ago) => new Date(NOW - ago * MIN).toISOString();
const SECRETS = {
	github: `ghp_${"a1B2c3D4e5".repeat(4)}`,
	anthropic: `sk-ant-api03-${"Zy9".repeat(12)}`,
	bearer: "tok_1234567890abcdefXYZ",
	password: "hunter2hunter2",
	url: "s3cr3tpw",
	key: "MIIEvQIBADANBgkqhkiG9w0BAQEFAASC",
	home: "/Users/zed",
};
const PEM = `${["-----BEGIN", "PRIVATE", "KEY-----"].join(" ")}\n${SECRETS.key}\n${["-----END", "PRIVATE", "KEY-----"].join(" ")}`;
export const SECRET_TEXTS = [SECRETS.github, SECRETS.anthropic, SECRETS.bearer, SECRETS.password, SECRETS.url, SECRETS.key, SECRETS.home, "\u001b", "\u0007"];

const logged = (id, over) => ({ runId: `${id}r`, id, role: "generator", title: `Session ${id}`, start: iso(60), end: iso(50), exit: 0, status: "open", labels: [], landed: false, notes: [], omp: null, ...over });
const records = (notes) => [
	logged("f1", {
		title: "Crash with secrets", model: "openai-codex/gpt-6-astra:high", exit: 1, omp: { session: "0f2a9a53-7d2c-4c43-9d4e-1b5b6f6f0a11", cost: 0.4 },
		notes: ["exited 1", ...notes, `its tab and ${SECRETS.home}/Code/gamma/.worktrees/f1 stay for you to read`, `GITHUB_TOKEN=${SECRETS.github}`],
		handoff: { reported: null, commit: "c".repeat(40), message: `precheck failed; used ${SECRETS.anthropic}`, acceptance: { closed: 0, total: 0 },
			unverified: { lastComment: { author: "generator", at: iso(51), body: [
				"bun test failed", `Authorization: Bearer ${SECRETS.bearer}`, "\u001b[31mFAIL\u001b[0m test/x.test.js \u001b]0;pwned\u0007",
				`password=${SECRETS.password}`, `postgres://admin:${SECRETS.url}@db.internal/app`,
				PEM,
				`open ${SECRETS.home}/.ssh/id_rsa`, "1 fail",
			].join("\n") } } },
	}),
	logged("f2", { title: undefined, exit: 2, start: undefined }),
	logged("f3", { exit: 1, handoff: { reported: null, commit: "d".repeat(40), message: null, acceptance: { closed: 0, total: 0 },
		unverified: { lastComment: { author: "generator", at: iso(51), body: `${Array.from({ length: 60_000 }, (_, i) => `noise line ${i}`).join("\n")}\nthe last line ${SECRETS.github}` } } } }),
	logged("f4", { exit: -1 }),
	logged("f5", { status: "closed", landed: true, work: "approved", handoff: { reported: null, commit: "e".repeat(40) } }),
	logged("f6", { work: "review", handoff: { reported: { commit: "f".repeat(40), acceptance: [], evidence: [], blocker: "needs the staging key" }, commit: "f".repeat(40) } }),
];
const gamma = (recent) => ({ dir: "/r/gamma", name: "gamma", listed: true, last: null, error: null, waiting: [], feed: [], evidence: () => false,
	status: { running: false, slots: null, main: {}, pending: [], active: [], recent } });

export function fixtures() {
	const tower = (recent) => JSON.stringify(towerView([gamma(recent)], NOW, {}, {}));
	return {
		report: tower(records([])),
		changed: tower(records(["a later note"])),
		gone: tower(records([]).filter((r) => r.id !== "f1")),
		secrets: JSON.stringify(SECRET_TEXTS),
	};
}
