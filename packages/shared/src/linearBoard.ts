/** Board links open in the user's signed-in Linear account. */
export function linearBoardUrl(input: string): string | null {
  try {
    const url = new URL(input.trim());
    if (
      url.protocol !== "https:" ||
      url.hostname !== "linear.app" ||
      url.username ||
      url.password ||
      url.port ||
      url.pathname.split("/").filter(Boolean).length < 2
    )
      return null;
    return url.href;
  } catch {
    return null;
  }
}

// Pages inside a Linear workspace, as opposed to sign-in, OAuth consent, or marketing pages.
const LINEAR_WORKSPACE_SECTIONS = new Set([
  "issue",
  "project",
  "projects",
  "team",
  "view",
  "views",
  "inbox",
  "my-issues",
  "cycle",
  "initiative",
  "initiatives",
  "roadmap",
  "document",
  "customer",
  "customers",
  "search",
]);

/** A Linear workspace page that can open in Tasks, or null for anything else. */
export function linearWorkspaceLinkUrl(input: string): string | null {
  const url = linearBoardUrl(input);
  if (url === null) return null;
  const section = new URL(url).pathname.split("/").filter(Boolean)[1];
  return section !== undefined && LINEAR_WORKSPACE_SECTIONS.has(section) ? url : null;
}

export const TASKS_PARTITION = "persist:putmancode-tasks";

export function isTasksNavigationUrl(input: string): boolean {
  try {
    const url = new URL(input);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
}
