import { describe, expect, it } from "vite-plus/test";
import { initialsOf } from "./accountInitials.ts";

describe("initialsOf", () => {
  it("uses the first and last words of the name", () => {
    expect(initialsOf("Austin Putman", "someone@example.com")).toBe("AP");
    expect(initialsOf("  mary  jane   watson ", "someone@example.com")).toBe("MW");
  });

  it("uses the first two letters of a one-word name", () => {
    expect(initialsOf("Cher", "someone@example.com")).toBe("CH");
  });

  it("keeps letters outside the basic plane whole", () => {
    expect(initialsOf("\u{1D49C}da Lovelace", "someone@example.com")).toBe("\u{1D49C}L");
  });

  it("falls back to the email without a name", () => {
    expect(initialsOf("", "first.last@example.com")).toBe("FL");
    expect(initialsOf("   ", "someone@example.com")).toBe("SO");
  });
});
