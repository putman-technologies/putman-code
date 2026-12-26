import {
  PLAYBOOK_PROMPT_PATH_PATTERN,
  type PlaybookProposeChangeInput,
  type PlaybookVersionBump,
  type PlaybookWorkflowStatus,
} from "@t3tools/contracts";

import { validatePlaybookCatalog } from "./PlaybookCatalog.ts";

export interface ProposalPlan {
  readonly files: ReadonlyArray<{ readonly path: string; readonly content: string }>;
  readonly title: string;
  readonly changes: ReadonlyArray<string>;
  readonly branchSlug: string;
}

export type ProposalPlanning =
  | { readonly ok: true; readonly plan: ProposalPlan }
  | { readonly ok: false; readonly problem: string };

// The repository's own wording for the Status row of a prompt file, kept as its files spell it.
const STATUS_LABELS: Record<PlaybookWorkflowStatus, string> = {
  draft: "Draft",
  // oxlint-disable-next-line t3code/no-em-dash-copy -- Matches the playbook repository's prompt files, not app copy.
  "draft-review": "Draft — maintainer review required",
  approved: "Approved",
  rejected: "Rejected",
  deprecated: "Retired",
};

export function bumpVersion(version: string, bump: PlaybookVersionBump): string {
  const [major = 0, minor = 0, patch = 0] = version.split(".").map(Number);
  switch (bump) {
    case "major":
      return `${major + 1}.0.0`;
    case "minor":
      return `${major}.${minor + 1}.0`;
    case "patch":
      return `${major}.${minor}.${patch + 1}`;
    case "none":
      return version;
  }
}

const setTableRow = (markdown: string, field: string, value: string) =>
  markdown.replace(
    new RegExp(`^(\\|\\s*${field}\\s*\\|\\s*)([^|]*?)(\\s*\\|\\s*)$`, "im"),
    (_whole, start: string, _old: string, end: string) => `${start}${value}${end}`,
  );

const titleFromSlug = (slug: string) =>
  slug
    .split("-")
    .map((word) => (word.length === 0 ? word : word[0]!.toUpperCase() + word.slice(1)))
    .join(" ");

const fileSlug = (title: string) =>
  title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 100)
    .replace(/-+$/g, "");

type JsonRecord = Record<string, unknown>;
const isRecord = (value: unknown): value is JsonRecord =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The files a proposal changes, computed from the raw catalog text so fields PutmanCode does not
 * know survive. The edited catalog must pass the same validation a sync applies.
 */
export function planPlaybookProposal(input: {
  readonly rawCatalog: string;
  readonly promptAt: (path: string) => string | undefined;
  readonly change: PlaybookProposeChangeInput;
}): ProposalPlanning {
  let catalog: unknown;
  try {
    catalog = JSON.parse(input.rawCatalog);
  } catch {
    return { ok: false, problem: "The synced catalog could not be read." };
  }
  if (!isRecord(catalog) || !Array.isArray(catalog.workflows)) {
    return { ok: false, problem: "The synced catalog has no workflows list." };
  }
  const workflows = catalog.workflows as Array<unknown>;
  const indent = /\n( +)"/.exec(input.rawCatalog)?.[1]?.length ?? 2;
  const files: Array<{ path: string; content: string }> = [];
  const changes: Array<string> = [];
  const change = input.change;
  let title: string;
  let branchSlug: string;

  if (change.kind === "category") {
    const categories = Array.isArray(catalog.categories) ? [...catalog.categories] : [];
    const index = categories.findIndex(
      (entry) => isRecord(entry) && entry.id === change.categoryId,
    );
    const entry = {
      ...(index >= 0 && isRecord(categories[index]) ? categories[index] : {}),
      id: change.categoryId,
      title: change.title,
      ...(change.description === undefined ? {} : { description: change.description }),
    };
    if (index >= 0) categories[index] = entry;
    else categories.push(entry);
    catalog.categories = categories;
    changes.push(`Category ${change.categoryId}: title "${change.title}"`);
    title = `Update category ${change.categoryId}`;
    branchSlug = `category-${change.categoryId}`;
  } else if (change.kind === "create") {
    if (workflows.some((entry) => isRecord(entry) && entry.id === change.workflowId)) {
      return { ok: false, problem: `${change.workflowId} is already in the catalog.` };
    }
    const path = `prompts/${change.category}/${fileSlug(change.title)}.md`;
    if (!PLAYBOOK_PROMPT_PATH_PATTERN.test(path)) {
      return { ok: false, problem: "The title does not make a valid file name." };
    }
    if (
      input.promptAt(path) !== undefined ||
      workflows.some((entry) => isRecord(entry) && entry.path === path)
    ) {
      return { ok: false, problem: `${path} already exists.` };
    }
    workflows.push({
      id: change.workflowId,
      title: change.title,
      category: change.category,
      path,
      version: "1.0.0",
      status: "draft-review",
      mode: change.mode,
      description: change.description,
    });
    const metadata = /^\|\s*ID\s*\|/im.test(change.body)
      ? change.body
      : [
          `# ${change.title}`,
          "",
          "| Field | Value |",
          "|---|---|",
          `| ID | ${change.workflowId} |`,
          "| Version | 1.0.0 |",
          `| Status | ${STATUS_LABELS["draft-review"]} |`,
          `| Mode | ${change.mode === "read-only" ? "Read-only assessment" : "Read-write"} |`,
          `| Category | ${titleFromSlug(change.category)} |`,
          "",
          change.body.trim(),
        ].join("\n");
    files.push({ path, content: `${metadata.trimEnd()}\n` });
    changes.push(
      `New workflow ${change.workflowId} at ${path}, status draft-review, version 1.0.0`,
    );
    title = `Add workflow ${change.workflowId}: ${change.title}`;
    branchSlug = `add-${change.workflowId.toLowerCase()}`;
  } else {
    const index = workflows.findIndex((entry) => isRecord(entry) && entry.id === change.workflowId);
    const current = workflows[index];
    if (index < 0 || !isRecord(current) || typeof current.path !== "string") {
      return { ok: false, problem: `${change.workflowId} is not in the synced catalog.` };
    }
    const next: JsonRecord = { ...current };
    const oldVersion = typeof current.version === "string" ? current.version : "1.0.0";
    const version = bumpVersion(oldVersion, change.bump);
    if (version !== oldVersion) {
      next.version = version;
      changes.push(`Version ${oldVersion} → ${version}`);
    }
    if (change.status !== undefined && change.status !== current.status) {
      next.status = change.status;
      changes.push(`Status ${String(current.status)} → ${change.status}`);
    }
    if (change.replacedBy !== undefined) {
      next.replacedBy = change.replacedBy;
      changes.push(`Replaced by ${change.replacedBy}`);
    }
    for (const field of ["title", "description", "category"] as const) {
      const value = change[field];
      if (value !== undefined && value !== current[field]) {
        next[field] = value;
        changes.push(`${field[0]!.toUpperCase()}${field.slice(1)} changed`);
      }
    }
    workflows[index] = next;
    const original = input.promptAt(current.path);
    const body = change.body ?? original;
    if (body === undefined) {
      return {
        ok: false,
        problem: `${change.workflowId}'s prompt file is missing from the snapshot.`,
      };
    }
    if (change.body !== undefined && change.body !== original) changes.push("Prompt text edited");
    let prompt = setTableRow(body, "Version", version);
    const status = (next.status as PlaybookWorkflowStatus | undefined) ?? "draft-review";
    const replacedBy =
      typeof next.replacedBy === "string" ? `. Replaced by ${next.replacedBy}` : "";
    prompt = setTableRow(
      prompt,
      "Status",
      status === "deprecated" ? `${STATUS_LABELS.deprecated}${replacedBy}` : STATUS_LABELS[status],
    );
    if (change.title !== undefined && typeof current.title === "string") {
      prompt = prompt.replace(
        new RegExp(`^# ${escapeRegExp(current.title)}\\s*$`, "m"),
        `# ${change.title}`,
      );
    }
    if (prompt !== original) files.push({ path: current.path, content: prompt });
    if (changes.length === 0) return { ok: false, problem: "The proposal changes nothing." };
    const verb =
      change.status === "approved"
        ? "Approve"
        : change.status === "rejected"
          ? "Reject"
          : change.status === "deprecated"
            ? "Retire"
            : "Update";
    title = `${verb} ${change.workflowId}${version !== oldVersion ? ` (v${oldVersion} → v${version})` : ""}`;
    branchSlug = `${verb.toLowerCase()}-${change.workflowId.toLowerCase()}`;
  }

  const catalogText = `${JSON.stringify(catalog, null, indent)}\n`;
  const validation = validatePlaybookCatalog(catalogText);
  if (!validation.ok) return { ok: false, problem: validation.problem };
  files.unshift({ path: "catalog.json", content: catalogText });
  return { ok: true, plan: { files, title, changes, branchSlug } };
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
