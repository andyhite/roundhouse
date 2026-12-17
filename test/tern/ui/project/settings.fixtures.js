// The tower answers and settings pages the settings cases draw (test/tern/ui/project/settings.cases.luau): the dashboard's
// Global page and a Project pane's page are one shared module's (tern/ui/shared/settings.luau), so both surfaces run here.
// Fixtures are shared by every case file, so each key is prefixed `set-`:
//   set-form:     forms.fixtures.js's `form`: alpha listed, set up and stopped; beta listed, not set up; gamma a loop not listed
//   set-sync-bad: its `form-synced-bad`, a later answer for a model update
//   set-view:     `roundhouse config view` of the user config and alpha (forms.fixtures.js's `view`)
//   set-dup:      two listed projects sharing the display name "app" in different checkouts (/r/app-a, /r/app-b)
//   set-dup-view: config view of the user config and both: app-a's file sets check "make a", app-b's "make b"
//   set-view-beta-off: set-view with beta's page disabled (not set up), as settingsView reports a project with an error
import { fixtures as forms } from "../dashboard/forms.fixtures.js";
import { reportKeys } from "../../../../src/config/config.ts";
import { settingsView } from "../../../../src/config/settings.ts";
import { towerView } from "../../../../src/tower/tower-view.ts";

const NOW = 1_800_000_000_000;
const repo = (dir, name) => ({ dir, name, listed: true, last: null, error: null, waiting: [], feed: [], status: { running: false, slots: null, main: {}, pending: [], active: [], recent: [] } });
const user = { keepAwake: "hibernate" };
const page = (dir, check) => ({ dir, name: "app", report: { keys: reportKeys(user, { check }, { ...user, check }, false), tasks: [], running: false } });

export function fixtures() {
	const base = forms();
	const off = JSON.parse(base.view);
	off.pages.push({ id: "/r/beta", label: "beta", group: "Projects", icon: "folder", disabled: "not set up: run roundhouse init" });
	return {
		"set-form": base.form,
		"set-sync-bad": base["form-synced-bad"],
		"set-view": base.view,
		"set-dup": JSON.stringify(towerView([repo("/r/app-a", "app"), repo("/r/app-b", "app")], NOW, {}, {})),
		"set-dup-view": JSON.stringify(settingsView({ keys: reportKeys(user, {}, user, true) }, [page("/r/app-a", "make a"), page("/r/app-b", "make b")])),
		"set-view-beta-off": JSON.stringify(off),
	};
}
