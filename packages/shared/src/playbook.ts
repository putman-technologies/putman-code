import {
  PLAYBOOK_LIMITS,
  PlaybookFindingConfidence,
  PlaybookFindingSeverity,
  type PlaybookExecutionFindings,
  type PlaybookFinding,
  type PlaybookParameterValues,
  type PlaybookRevision,
  type PlaybookWorkflow,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

/** The info string of the fenced block a playbook prompt asks the agent to report findings in. */
const PLAYBOOK_FINDINGS_FENCE = "playbook-findings";

// "Copyable prompt", or a suite's "Copyable coordinator prompt".
const COPYABLE_HEADING = /^#{2,3}\s+copyable(?:\s+[a-z]+)?\s+prompt\s*$/im;

/** The "Copyable prompt" section of a workflow file, else the whole file. */
export function extractCopyablePrompt(markdown: string): string {
  const match = COPYABLE_HEADING.exec(markdown);
  if (match === null) return markdown.trim();
  const rest = markdown.slice(match.index + match[0].length);
  const next = /^##\s+\S/m.exec(rest);
  const section = (next === null ? rest : rest.slice(0, next.index)).trim();
  return section.length > 0 ? section : markdown.trim();
}

export interface PlaybookParameter {
  /** The placeholder text between the brackets, which is also its label. */
  readonly key: string;
  readonly occurrences: number;
}

// `[scope]` but not a Markdown link `[text](url)`, a checkbox `[ ]`/`[x]`, or a footnote `[^1]`.
const PLACEHOLDER = /\[([A-Za-z][A-Za-z0-9 /_.,&-]{0,62})\](?!\()/g;

/** Bracketed placeholders a person fills in before sending, in the order they first appear. */
export function extractPromptParameters(prompt: string): ReadonlyArray<PlaybookParameter> {
  const counts = new Map<string, number>();
  for (const match of prompt.matchAll(PLACEHOLDER)) {
    const key = match[1]!.trim();
    if (key.length === 0 || /^x$/i.test(key)) continue;
    counts.set(key, (counts.get(key) ?? 0) + 1);
    if (counts.size > PLAYBOOK_LIMITS.parameters) break;
  }
  return [...counts]
    .slice(0, PLAYBOOK_LIMITS.parameters)
    .map(([key, occurrences]) => ({ key, occurrences }));
}

/** Replaces each filled placeholder as plain text; blank values leave the placeholder for later. */
export function fillPromptParameters(prompt: string, values: PlaybookParameterValues): string {
  return prompt.replace(PLACEHOLDER, (whole, raw: string) => {
    const value = values[raw.trim()]?.trim();
    return value === undefined || value.length === 0 ? whole : value;
  });
}

const FINDINGS_INSTRUCTIONS = [
  "When the report is done, end with one fenced code block whose info string is",
  `\`${PLAYBOOK_FINDINGS_FENCE}\`, holding JSON of this shape:`,
  '{"findings":[{"title":"","severity":"critical|high|medium|low|info","confidence":"high|medium|low","evidence":"","impact":"","recommendation":"","acceptanceTest":""}]}',
  "Use an empty array when nothing is confirmed. Redact evidence: never put secrets, credentials, tokens or patient data in it.",
].join(" ");

export interface ComposePlaybookPromptInput {
  readonly workflow: Pick<PlaybookWorkflow, "id" | "title" | "version" | "status">;
  readonly revision: Pick<PlaybookRevision, "repository" | "commit">;
  readonly prompt: string;
  readonly values: PlaybookParameterValues;
}

/**
 * The text that goes into the composer: a provenance line, the filled prompt, and the findings
 * format. It is an ordinary message: the person reviews it and nothing runs until they send it.
 */
export function composePlaybookPrompt(input: ComposePlaybookPromptInput): string {
  const { workflow, revision } = input;
  const draft = workflow.status === "approved" ? "" : ` (${workflow.status})`;
  const provenance = `Engineering Playbook ${workflow.id} v${workflow.version}${draft} · ${revision.repository}@${revision.commit.slice(0, 12)}`;
  return [
    provenance,
    "",
    fillPromptParameters(input.prompt, input.values).trim(),
    "",
    FINDINGS_INSTRUCTIONS,
  ].join("\n");
}

const RawFinding = Schema.Struct({
  title: Schema.String,
  severity: Schema.optional(Schema.String),
  confidence: Schema.optional(Schema.String),
  evidence: Schema.optional(Schema.String),
  impact: Schema.optional(Schema.String),
  recommendation: Schema.optional(Schema.String),
  acceptanceTest: Schema.optional(Schema.String),
});
const RawFindings = Schema.Struct({ findings: Schema.Array(RawFinding) });
const decodeRawFindings = Schema.decodeUnknownExit(RawFindings);

const severities = new Set<string>(PlaybookFindingSeverity.literals);
const confidences = new Set<string>(PlaybookFindingConfidence.literals);
const clip = (value: string | undefined) =>
  (value ?? "").trim().slice(0, PLAYBOOK_LIMITS.findingFieldChars);

export type ParsedPlaybookFindings =
  | { readonly state: "none" }
  | { readonly state: "parsed"; readonly findings: ReadonlyArray<PlaybookFinding> }
  | { readonly state: "invalid"; readonly problem: string };

/**
 * Reads the last findings block in an agent's reply. The reply is untrusted: fields are clipped,
 * unknown severities fall back to `info`, and nothing in it is ever run or rendered as markup.
 */
export function parsePlaybookFindings(reply: string, keyPrefix: string): ParsedPlaybookFindings {
  const fence = new RegExp("```" + PLAYBOOK_FINDINGS_FENCE + "[^\\n]*\\n([\\s\\S]*?)\\n?```", "g");
  let body: string | undefined;
  for (const match of reply.matchAll(fence)) body = match[1];
  if (body === undefined) return { state: "none" };
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return { state: "invalid", problem: "The findings block is not valid JSON." };
  }
  const decoded = decodeRawFindings(json);
  if (decoded._tag === "Failure") {
    return {
      state: "invalid",
      problem: 'The findings block does not match the expected {"findings": [...]} shape.',
    };
  }
  const findings = decoded.value.findings
    .slice(0, PLAYBOOK_LIMITS.findingsPerExecution)
    .flatMap((raw, index): ReadonlyArray<PlaybookFinding> => {
      const title = clip(raw.title);
      if (title.length === 0) return [];
      const severity = raw.severity?.trim().toLowerCase() ?? "";
      const confidence = raw.confidence?.trim().toLowerCase() ?? "";
      return [
        {
          key: `${keyPrefix}:${index}`,
          title,
          severity: (severities.has(severity) ? severity : "info") as PlaybookFinding["severity"],
          confidence: (confidences.has(confidence)
            ? confidence
            : "low") as PlaybookFinding["confidence"],
          evidence: clip(raw.evidence),
          impact: clip(raw.impact),
          recommendation: clip(raw.recommendation),
          acceptanceTest: clip(raw.acceptanceTest),
        },
      ];
    });
  return { state: "parsed", findings };
}

const SEVERITY_RANK: Record<PlaybookFinding["severity"], number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
  info: 4,
};

/** Every finding of an assessment's runs, most severe first, each with the run it came from. */
export function consolidatePlaybookFindings(
  reports: ReadonlyArray<PlaybookExecutionFindings>,
): ReadonlyArray<PlaybookFinding & { readonly report: PlaybookExecutionFindings }> {
  const findings = reports.flatMap((report) =>
    report.findings.map((finding) => ({ ...finding, report })),
  );
  return findings.sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]);
}

export function countFindingsBySeverity(
  findings: ReadonlyArray<Pick<PlaybookFinding, "severity">>,
): Record<PlaybookFinding["severity"], number> {
  const counts = { critical: 0, high: 0, medium: 0, low: 0, info: 0 };
  for (const finding of findings) counts[finding.severity] += 1;
  return counts;
}

/** Title and body for an issue made from a finding, after the person has reviewed it. */
export function playbookFindingIssue(
  finding: PlaybookFinding,
  workflow: Pick<PlaybookExecutionFindings, "workflowId" | "workflowTitle">,
): { readonly title: string; readonly body: string } {
  const section = (heading: string, text: string) =>
    text.length === 0 ? [] : [`### ${heading}`, "", text, ""];
  return {
    title: `[${finding.severity}] ${finding.title}`.slice(0, 250),
    body: [
      `Found by Engineering Playbook workflow ${workflow.workflowId} (${workflow.workflowTitle}). Severity: ${finding.severity}. Confidence: ${finding.confidence}.`,
      "",
      ...section("Evidence", finding.evidence),
      ...section("Impact", finding.impact),
      ...section("Recommendation", finding.recommendation),
      ...section("Acceptance test", finding.acceptanceTest),
      "_AI findings are advisory and need human review. They are not a compliance certification._",
    ].join("\n"),
  };
}

export interface PlaybookFilter {
  readonly query: string;
  readonly category: string | null;
  readonly statuses: ReadonlySet<PlaybookWorkflow["status"]> | null;
}

/** Retired and rejected workflows stay out of the default view. */
export const PLAYBOOK_DEFAULT_STATUSES: ReadonlySet<PlaybookWorkflow["status"]> = new Set([
  "draft",
  "draft-review",
  "approved",
]);

/** Workflows matching every word of the query in id, title, description or category. */
export function filterPlaybookWorkflows<W extends PlaybookWorkflow>(
  workflows: ReadonlyArray<W>,
  filter: PlaybookFilter,
): ReadonlyArray<W> {
  const words = filter.query.toLowerCase().split(/\s+/).filter(Boolean);
  return workflows.filter((workflow) => {
    if (filter.category !== null && workflow.category !== filter.category) return false;
    if (filter.statuses !== null && !filter.statuses.has(workflow.status)) return false;
    if (words.length === 0) return true;
    const haystack =
      `${workflow.id} ${workflow.title} ${workflow.description} ${workflow.category}`.toLowerCase();
    return words.every((word) => haystack.includes(word));
  });
}

/** Whether a workflow may be started by someone with this access. */
export function canRunPlaybookWorkflow(
  workflow: Pick<PlaybookWorkflow, "status">,
  access: { readonly canRun: boolean; readonly canRunDrafts: boolean },
): boolean {
  if (!access.canRun) return false;
  if (workflow.status === "approved") return true;
  if (workflow.status === "rejected" || workflow.status === "deprecated") return false;
  return access.canRunDrafts;
}
