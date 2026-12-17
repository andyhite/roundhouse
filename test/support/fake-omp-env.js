// For the fixture's omp (test/support/loop-fixture.js), a shell script that loads no extension: what omp/extensions/roundhouse.ts does as it
// loads in an omp Tern restarted. Prints the env restoredEnv reads back for these arguments as sh exports, nothing when none.
import { restoredEnv } from "../../omp/extensions/roundhouse.ts";

for (const [k, v] of Object.entries(restoredEnv(process.argv.slice(2), process.env) ?? {})) console.log(`export ${k}='${String(v).replaceAll("'", "'\\''")}'`);
