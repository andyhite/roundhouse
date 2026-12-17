// A test repo's roundhouse identity, as roundhouse init leaves it (src/runtime/project-state.ts): .roundhouse/.gitignore
// (ignoreFile: committed with the repo's first commit), .roundhouse/state.json and its state dir under env's state home
// with project.json naming the checkout. identify returns that state dir; stateDirOf finds it again.
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { projectsDir } from "../../src/runtime/project-state.ts";

export const ignoreFile = (repo) => { mkdirSync(join(repo, ".roundhouse"), { recursive: true }); writeFileSync(join(repo, ".roundhouse/.gitignore"), "/state.json\n"); };

export function identify(repo, env, id = randomUUID()) {
	ignoreFile(repo);
	const checkout = realpathSync(repo), dir = join(projectsDir(env), id);
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	writeFileSync(join(dir, "project.json"), JSON.stringify({ id, checkout }));
	writeFileSync(join(repo, ".roundhouse/state.json"), JSON.stringify({ id }));
	return dir;
}

export const stateDirOf = (repo, env) => join(projectsDir(env), JSON.parse(readFileSync(join(repo, ".roundhouse/state.json"), "utf8")).id);
