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

export const TASKS_PARTITION = "persist:putmancode-tasks";

export function isTasksNavigationUrl(input: string): boolean {
  try {
    const url = new URL(input);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
}
