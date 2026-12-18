// The shared lifecycle suite (test/support/host-lifecycle.js) on each execution host there is: the reference memory host,
// and the Tern host (src/integrations/tern-host.ts) over a fake tern.
import { lifecycleSuite, memoryHostWorld } from "../../support/host-lifecycle.js";
import { ternHostWorld } from "../../support/tern-host-world.js";

lifecycleSuite("memory host", memoryHostWorld);
lifecycleSuite("Tern host", () => ternHostWorld());
