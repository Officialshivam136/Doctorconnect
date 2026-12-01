/** Architecture rules (docs/SYSTEM_DESIGN.md §3). Run: pnpm --filter @doctorconnect/api deps:check */
module.exports = {
  forbidden: [
    {
      name: "no-circular",
      severity: "error",
      comment: "Modules and layers must not form import cycles.",
      from: {},
      to: { circular: true },
    },
    {
      name: "no-cross-module-repository",
      severity: "error",
      comment: "A module's repository is private to that module. Other modules go through its service.",
      from: { path: "^src/modules/([^/]+)/" },
      to: { path: "^src/modules/([^/]+)/.+\.repository\.ts$", pathNot: "^src/modules/$1/" },
    },
    {
      name: "no-cross-module-http-layer",
      severity: "error",
      comment: "Controllers and routes are HTTP-only and are wired together in app.ts, never imported by other modules.",
      from: { path: "^src/modules/([^/]+)/" },
      to: { path: "^src/modules/([^/]+)/.+\.(controller|routes)\.ts$", pathNot: "^src/modules/$1/" },
    },
    {
      name: "adapters-do-not-know-modules",
      severity: "error",
      comment: "Provider adapters must be replaceable without touching business logic, so they cannot depend on modules.",
      from: { path: "^src/adapters/" },
      to: { path: "^src/modules/" },
    },
    {
      name: "services-do-not-reach-into-http",
      severity: "error",
      comment: "Business logic must not import controllers/routes of its own or another module.",
      from: { path: "^src/modules/[^/]+/.+\.service\.ts$" },
      to: { path: "\.(controller|routes)\.ts$" },
    },
  ],
  options: {
    tsConfig: { fileName: "tsconfig.json" },
    doNotFollow: { path: "node_modules" },
    exclude: { path: "\.test\.ts$" },
    tsPreCompilationDeps: true,
    enhancedResolveOptions: { exportsFields: ["exports"], conditionNames: ["import", "require", "node", "default", "types"], extensions: [".ts", ".js"] },
  },
};
