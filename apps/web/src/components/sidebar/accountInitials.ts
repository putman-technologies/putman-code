/** Two letters for the account card: from the name when one is set, otherwise from the email. */
export function initialsOf(displayName: string, email: string): string {
  const words = displayName.split(/\s+/).filter((word) => word.length > 0);
  if (words.length > 0) {
    const first = Array.from(words[0]!);
    const letters =
      words.length > 1 ? `${first[0]}${Array.from(words.at(-1)!)[0]}` : first.slice(0, 2).join("");
    return letters.toUpperCase();
  }
  const name = email.split("@")[0] ?? "";
  const parts = name.split(/[._+-]+/).filter((part) => part.length > 0);
  const letters =
    parts.length > 1
      ? `${parts[0]![0]}${parts[1]![0]}`
      : name.replace(/[^a-z0-9]/gi, "").slice(0, 2);
  return letters.toUpperCase();
}
