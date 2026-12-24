import type { WorkerEnv } from "../../alchemy.run.ts";

declare global {
  // Derived from the bindings declared in alchemy.run.ts.
  interface CloudflareBindings extends WorkerEnv {}
}
