// Made-up catalogs for tests. Nothing here comes from a real playbook.
export interface FixtureWorkflow {
  readonly id: string;
  readonly title?: string;
  readonly category?: string;
  readonly path?: string;
  readonly version?: string;
  readonly status?: string;
  readonly mode?: string;
  readonly description?: string;
  readonly replacedBy?: string;
  readonly kind?: string;
  readonly suite?: unknown;
}

export const fixtureWorkflow = (entry: FixtureWorkflow) => ({
  title: `Workflow ${entry.id}`,
  category: "security",
  path: `prompts/${entry.category ?? "security"}/${entry.id.toLowerCase()}.md`,
  version: "1.0.0",
  status: "approved",
  mode: "read-only",
  description: `Checks ${entry.id}.`,
  ...entry,
});

export const fixtureSuite = (
  id: string,
  phases: ReadonlyArray<{
    id: string;
    workflowIds: ReadonlyArray<string>;
    dependsOn?: ReadonlyArray<string>;
  }>,
  status = "approved",
) =>
  fixtureWorkflow({
    id,
    category: "audits",
    status,
    kind: "multi-workflow",
    suite: {
      schemaVersion: 1,
      defaultConcurrency: 1,
      phases: phases.map((phase) => ({
        id: phase.id,
        title: `Phase ${phase.id}`,
        workflowIds: phase.workflowIds,
        execution: "sequential-by-default",
        dependsOn: phase.dependsOn ?? [],
      })),
      synthesis: "Combine the findings.",
    },
  });

export const fixtureCatalog = (workflows: ReadonlyArray<unknown>, extra: object = {}) =>
  JSON.stringify({ name: "Example playbook", version: "1.0.0", workflows, ...extra }, null, 2);

export const fixturePrompt = (
  id: string,
  options: { readonly version?: string; readonly status?: string; readonly body?: string } = {},
) =>
  [
    `# Workflow ${id}`,
    "",
    "| Field | Value |",
    "|---|---|",
    `| ID | ${id} |`,
    `| Version | ${options.version ?? "1.0.0"} |`,
    `| Status | ${options.status ?? "Approved"} |`,
    "",
    "## Copyable prompt",
    "",
    options.body ?? `Review [repository] for ${id}.`,
    "",
    "## Notes",
    "",
    "Background for maintainers.",
    "",
  ].join("\n");
