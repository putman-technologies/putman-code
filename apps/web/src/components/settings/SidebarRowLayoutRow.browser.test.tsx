import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import {
  __setClientSettingsForTests,
  getClientSettings,
  updateClientSettings,
} from "../../hooks/useSettings";
import { SidebarRowLayoutRow } from "./SidebarRowLayoutRow";

function setup() {
  const previous = getClientSettings();
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
  return { [Symbol.dispose]: () => __setClientSettingsForTests(previous) };
}

describe("SidebarRowLayoutRow style picker", () => {
  it("starts on Compact, switches styles, and shows Custom for an edited layout", async () => {
    using _settings = setup();
    await using screen = await render(<SidebarRowLayoutRow />);
    const picker = screen.getByRole("combobox", { name: "Sidebar thread row style" });
    await expect.element(picker).toHaveTextContent("Compact");
    await expect
      .element(screen.getByRole("button", { name: "Reset sidebar thread rows to default" }))
      .not.toBeInTheDocument();

    await userEvent.click(picker);
    await userEvent.click(screen.getByRole("option", { name: /Classic/ }));
    await expect.element(picker).toHaveTextContent("Classic");
    expect(getClientSettings().sidebarRowLayout.middle).toEqual(["title:truncate"]);

    await userEvent.click(picker);
    await userEvent.click(screen.getByRole("option", { name: /Dense/ }));
    await expect.element(picker).toHaveTextContent("Dense");
    expect(getClientSettings().sidebarRowLayout.top).toEqual([
      "projectIcon",
      "title:truncate",
      "time",
    ]);

    // Back to the default saves nothing, so a later default still reaches this sidebar.
    await userEvent.click(picker);
    await userEvent.click(screen.getByRole("option", { name: /Compact/ }));
    await expect.element(picker).toHaveTextContent("Compact");
    expect(getClientSettings().sidebarRowLayout).toEqual({});

    await updateClientSettings({ sidebarRowLayout: { top: ["title", "branch", "time"] } });
    await expect.element(picker).toHaveTextContent("Custom");
    await expect
      .element(screen.getByRole("button", { name: "Reset sidebar thread rows to default" }))
      .toBeVisible();
  });
});
