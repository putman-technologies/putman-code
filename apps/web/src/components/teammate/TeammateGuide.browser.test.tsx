import { EnvironmentId, PersonId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, render } from "../../../test/render";
import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import { openTeammateGuide, TeammateGuideHost } from "./TeammateGuide";

describe("TeammateGuideHost", () => {
  it("walks a teammate through the five steps and remembers it was shown", async () => {
    localStorage.clear();
    await using _screen = await render(
      <AppAtomRegistryProvider>
        <TeammateGuideHost />
      </AppAtomRegistryProvider>,
    );
    await act(() => {
      openTeammateGuide(EnvironmentId.make("env-putman-01"), PersonId.make("person-joelene"));
    });

    const guide = page.getByTestId("teammate-guide");
    await expect.element(guide.getByText("Step 1 of 5")).toBeVisible();
    await expect
      .element(page.getByRole("heading", { name: "Welcome to this server" }))
      .toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Next" }));
    await expect
      .element(page.getByRole("heading", { name: "Your agents, your accounts" }))
      .toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Next" }));
    await expect.element(page.getByRole("heading", { name: "Who sees what" })).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Back" }));
    await expect
      .element(page.getByRole("heading", { name: "Your agents, your accounts" }))
      .toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Next" }));
    await userEvent.click(page.getByRole("button", { name: "Next" }));
    await expect
      .element(page.getByRole("heading", { name: "Keep secrets out of chats" }))
      .toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Next" }));
    await expect
      .element(page.getByRole("heading", { name: "Share with the project" }))
      .toBeVisible();
    await expect.element(guide.getByText("Step 5 of 5")).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Done" }));

    await expect.element(page.getByTestId("teammate-guide")).not.toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem("stoke:teammate-guide:seen") ?? "[]")).toEqual([
      "env-putman-01 person-joelene",
    ]);
  });
});
