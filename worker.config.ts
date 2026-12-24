// Shared by alchemy.run.ts (dev and deploy) and vite.config.ts (standalone builds).
export const worker = {
  main: "./src/worker/index.ts",
  compatibilityDate: "2026-09-10",
  compatibilityFlags: ["nodejs_compat"],
};
