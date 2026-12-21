import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { __setClientSettingsForTests, getClientSettings } from "../../hooks/useSettings";
import { PutmanPlusDisplayName } from "./PutmanPlusDisplayName";

describe("PutmanPlusDisplayName", () => {
  it("saves the trimmed name when the field loses focus", async () => {
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, accountDisplayName: "" });
    await using _screen = await render(<PutmanPlusDisplayName saved="" />);
    const field = page.getByRole("textbox", { name: "Your name" });
    await userEvent.fill(field, "  Ada Lovelace  ");
    await userEvent.tab();
    await vi.waitFor(() => expect(getClientSettings().accountDisplayName).toBe("Ada Lovelace"));
    await expect.element(field).toHaveValue("Ada Lovelace");
  });

  it("clears the name when the field is emptied", async () => {
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, accountDisplayName: "Ada" });
    await using _screen = await render(<PutmanPlusDisplayName saved="Ada" />);
    const field = page.getByRole("textbox", { name: "Your name" });
    await userEvent.clear(field);
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(getClientSettings().accountDisplayName).toBe(""));
  });
});
