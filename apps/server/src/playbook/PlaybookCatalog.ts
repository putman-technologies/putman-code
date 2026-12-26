import {
  PLAYBOOK_LIMITS,
  PLAYBOOK_PROMPT_PATH_PATTERN,
  PlaybookSemver,
  PlaybookSlug,
  PlaybookSuitePhaseExecution,
  PlaybookWorkflowId,
  PlaybookWorkflowMode,
  PlaybookWorkflowStatus,
  type PlaybookCategory,
  type PlaybookWorkflow,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

/**
 * The repository's `catalog.json`. Extra fields are ignored; every field that is read is checked,
 * and a catalog with any problem is refused whole so a half-valid library never replaces a good one.
 */
const Title = (max: number) =>
  Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(max), Schema.isTrimmed());
const Text = (max: number) => Schema.String.check(Schema.isMaxLength(max));

const SuitePhaseFile = Schema.Struct({
  id: PlaybookSlug,
  title: Title(200),
  workflowIds: Schema.Array(PlaybookWorkflowId).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(PLAYBOOK_LIMITS.workflowsPerAssessment),
  ),
  execution: PlaybookSuitePhaseExecution,
  dependsOn: Schema.Array(PlaybookSlug).check(Schema.isMaxLength(PLAYBOOK_LIMITS.suitePhases)),
});

const SuiteFile = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  defaultConcurrency: Schema.Int.check(
    Schema.isBetween({ minimum: 1, maximum: PLAYBOOK_LIMITS.maxConcurrency }),
  ),
  phases: Schema.Array(SuitePhaseFile).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(PLAYBOOK_LIMITS.suitePhases),
  ),
  synthesis: Text(8_000),
});

const WorkflowFile = Schema.Struct({
  id: PlaybookWorkflowId,
  title: Title(200),
  category: PlaybookSlug,
  path: Schema.String.check(Schema.isPattern(PLAYBOOK_PROMPT_PATH_PATTERN)),
  version: PlaybookSemver,
  status: PlaybookWorkflowStatus,
  mode: PlaybookWorkflowMode,
  description: Text(2_000),
  replacedBy: Schema.optional(PlaybookWorkflowId),
  kind: Schema.optional(Schema.Literal("multi-workflow")),
  suite: Schema.optional(SuiteFile),
});

const CategoryFile = Schema.Struct({
  id: PlaybookSlug,
  title: Title(120),
  description: Schema.optional(Text(1_000)),
});

const CatalogFile = Schema.Struct({
  name: Title(200),
  version: PlaybookSemver,
  workflows: Schema.Array(WorkflowFile).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(PLAYBOOK_LIMITS.workflows),
  ),
  categories: Schema.optional(
    Schema.Array(CategoryFile).check(Schema.isMaxLength(PLAYBOOK_LIMITS.categories)),
  ),
});
type CatalogFile = typeof CatalogFile.Type;

const decodeCatalog = Schema.decodeUnknownExit(CatalogFile);
const decodeWorkflow = Schema.decodeUnknownExit(WorkflowFile);
const isWorkflowId = Schema.is(PlaybookWorkflowId);

export interface PlaybookCatalog {
  readonly name: string;
  readonly version: string;
  readonly workflows: ReadonlyArray<PlaybookWorkflow>;
  readonly categories: ReadonlyArray<PlaybookCategory>;
}

export type CatalogValidation =
  | { readonly ok: true; readonly catalog: PlaybookCatalog }
  | { readonly ok: false; readonly problem: string };

const refuse = (problem: string): CatalogValidation => ({ ok: false, problem });

const ACRONYMS = new Set([
  "ai",
  "api",
  "aws",
  "ci",
  "edi",
  "hipaa",
  "phi",
  "qa",
  "rcm",
  "soc",
  "sql",
  "ui",
  "ux",
]);
const titleFromSlug = (slug: string) =>
  slug
    .split("-")
    .map((word) =>
      ACRONYMS.has(word) ? word.toUpperCase() : word[0]!.toUpperCase() + word.slice(1),
    )
    .join(" ");

/** Names the first problem by entry id and field only: catalog text never reaches the message. */
export function validatePlaybookCatalog(text: string): CatalogValidation {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return refuse("catalog.json is not valid JSON.");
  }
  const decoded = decodeCatalog(json);
  if (decoded._tag === "Failure") return refuse(describeSchemaProblem(json));
  return checkCatalog(decoded.value);
}

function describeSchemaProblem(json: unknown): string {
  if (
    typeof json !== "object" ||
    json === null ||
    !Array.isArray((json as CatalogFile).workflows)
  ) {
    return "catalog.json needs a name, a semantic version and a workflows list.";
  }
  const workflows = (json as { workflows: ReadonlyArray<unknown> }).workflows;
  if (workflows.length > PLAYBOOK_LIMITS.workflows) {
    return `catalog.json lists more than ${PLAYBOOK_LIMITS.workflows} workflows.`;
  }
  for (const [index, entry] of workflows.entries()) {
    if (decodeWorkflow(entry)._tag === "Success") continue;
    const id =
      typeof (entry as { id?: unknown })?.id === "string" ? (entry as { id: string }).id : null;
    const label = id !== null && isWorkflowId(id) ? `Workflow ${id}` : `Workflow #${index + 1}`;
    const path = (entry as { path?: unknown })?.path;
    if (typeof path === "string" && !PLAYBOOK_PROMPT_PATH_PATTERN.test(path)) {
      return `${label} has a path outside prompts/<category>/<name>.md.`;
    }
    return `${label} has a missing or invalid field (id, title, category, path, version, status, mode, description or suite).`;
  }
  return "catalog.json has an invalid name, version or categories list.";
}

function checkCatalog(file: CatalogFile): CatalogValidation {
  const byId = new Map<string, (typeof file.workflows)[number]>();
  const paths = new Set<string>();
  for (const entry of file.workflows) {
    if (byId.has(entry.id)) return refuse(`Workflow ${entry.id} is listed twice.`);
    if (paths.has(entry.path)) return refuse(`Workflow ${entry.id} shares its path with another.`);
    if ((entry.kind === undefined) !== (entry.suite === undefined)) {
      return refuse(`Workflow ${entry.id} needs both kind "multi-workflow" and suite, or neither.`);
    }
    byId.set(entry.id, entry);
    paths.add(entry.path);
  }
  const categoryIds = new Set(file.workflows.map((entry) => entry.category));
  if (categoryIds.size > PLAYBOOK_LIMITS.categories) {
    return refuse(`catalog.json uses more than ${PLAYBOOK_LIMITS.categories} categories.`);
  }
  for (const entry of file.workflows) {
    if (entry.replacedBy !== undefined && !byId.has(entry.replacedBy)) {
      return refuse(
        `Workflow ${entry.id} is replaced by ${entry.replacedBy}, which is not listed.`,
      );
    }
    if (entry.suite === undefined) continue;
    const problem = checkSuite(entry.id, entry.suite, byId);
    if (problem !== undefined) return refuse(problem);
  }

  const declared = new Map((file.categories ?? []).map((category) => [category.id, category]));
  const counts = new Map<string, number>();
  for (const entry of file.workflows)
    counts.set(entry.category, (counts.get(entry.category) ?? 0) + 1);
  const categories: ReadonlyArray<PlaybookCategory> = [...counts]
    .map(([id, count]) => ({
      id,
      title: declared.get(id)?.title ?? titleFromSlug(id),
      description: declared.get(id)?.description ?? null,
      count,
    }))
    .toSorted((a, b) => a.title.localeCompare(b.title));

  return {
    ok: true,
    catalog: {
      name: file.name,
      version: file.version,
      categories,
      workflows: file.workflows.map((entry) => ({
        id: entry.id,
        kind: entry.suite === undefined ? "workflow" : "suite",
        title: entry.title,
        category: entry.category,
        version: entry.version,
        status: entry.status,
        mode: entry.mode,
        description: entry.description,
        path: entry.path,
        replacedBy: entry.replacedBy ?? null,
        suite:
          entry.suite === undefined
            ? null
            : {
                defaultConcurrency: entry.suite.defaultConcurrency,
                synthesis: entry.suite.synthesis,
                phases: entry.suite.phases.map((phase) => ({
                  id: phase.id,
                  title: phase.title,
                  workflowIds: phase.workflowIds,
                  execution: phase.execution,
                  dependsOn: phase.dependsOn,
                })),
              },
      })),
    },
  };
}

function checkSuite(
  suiteId: string,
  suite: NonNullable<CatalogFile["workflows"][number]["suite"]>,
  byId: ReadonlyMap<string, CatalogFile["workflows"][number]>,
): string | undefined {
  const seenPhases = new Set<string>();
  const members = new Set<string>();
  for (const phase of suite.phases) {
    if (seenPhases.has(phase.id)) return `Suite ${suiteId} lists phase ${phase.id} twice.`;
    // Phases run in the order listed, so a phase may only wait on ones above it: no cycles.
    for (const dependency of phase.dependsOn) {
      if (!seenPhases.has(dependency)) {
        return `Suite ${suiteId} phase ${phase.id} depends on ${dependency}, which is not an earlier phase.`;
      }
    }
    seenPhases.add(phase.id);
    for (const workflowId of phase.workflowIds) {
      const member = byId.get(workflowId);
      if (member === undefined) return `Suite ${suiteId} names ${workflowId}, which is not listed.`;
      if (member.suite !== undefined)
        return `Suite ${suiteId} names suite ${workflowId}; suites cannot nest.`;
      if (members.has(workflowId)) return `Suite ${suiteId} names ${workflowId} more than once.`;
      members.add(workflowId);
    }
  }
  if (members.size > PLAYBOOK_LIMITS.workflowsPerAssessment) {
    return `Suite ${suiteId} has more than ${PLAYBOOK_LIMITS.workflowsPerAssessment} workflows.`;
  }
  return undefined;
}

const METADATA_ROW = /^\|\s*(ID|Version|Status)\s*\|\s*([^|]*?)\s*\|\s*$/gim;

/** Disagreements between a prompt file's own table and its catalog entry, which governance asks to keep in step. */
export function promptMetadataWarnings(
  workflow: Pick<PlaybookWorkflow, "id" | "version" | "status">,
  markdown: string,
): ReadonlyArray<string> {
  const warnings: Array<string> = [];
  for (const match of markdown.matchAll(METADATA_ROW)) {
    const field = match[1]!.toLowerCase();
    const value = match[2]!.trim();
    if (field === "id" && value !== workflow.id) {
      warnings.push(`${workflow.id}: the prompt file names a different ID.`);
    }
    if (field === "version" && value !== workflow.version) {
      warnings.push(
        `${workflow.id}: the prompt file says version ${value.slice(0, 20)}, the catalog ${workflow.version}.`,
      );
    }
    if (field === "status") {
      const approvedInFile = /^approved\b/i.test(value);
      if (approvedInFile !== (workflow.status === "approved")) {
        warnings.push(`${workflow.id}: the prompt file and the catalog disagree on approval.`);
      }
    }
  }
  return warnings;
}

/** A suite is approved only when it and every workflow it runs are. */
export function suiteIsApproved(
  suite: PlaybookWorkflow,
  byId: ReadonlyMap<string, PlaybookWorkflow>,
): boolean {
  if (suite.status !== "approved") return false;
  return (suite.suite?.phases ?? []).every((phase) =>
    phase.workflowIds.every((id) => byId.get(id)?.status === "approved"),
  );
}
