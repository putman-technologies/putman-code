import "../../index.css";
import { createMemoryHistory } from "@tanstack/react-router";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  ProjectId,
  USAGE_CONTRACT_VERSION,
  WS_METHODS,
  type UsageSummary,
  type UsageSummaryInput,
} from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The draft route loads ChatView lazily; importing it here keeps its first transform out of the test's timeout.
import "~/components/ChatView";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  PROJECT_ID,
  answerRpc,
  installFakeEnvironment,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { render } from "../../../test/render";

// The socket is the only fake layer.
vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);

it("switching modes restores the project draft and unsent chat text", async () => {
  const scratchProjectId = ProjectId.make("project-scratch");
  using _environment = installFakeEnvironment([], {
    extraProjects: [{ id: scratchProjectId, title: "scratch" }],
    scratchWorkspaceRoot: "/workspace/scratch",
  });
  using _scratchRpc = answerRpc(WS_METHODS.projectsEnsureScratch, () =>
    Effect.succeed({ projectId: scratchProjectId }),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });

  const emptyDraft = DraftId.make("draft-scratch-focus-empty");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), emptyDraft);

  const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${emptyDraft}`] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });

  await page.viewport(1240, 820);
  const startScratchButton = page.getByRole("button", { name: "Chat", exact: true });
  await expect.element(startScratchButton).toBeVisible();
  startScratchButton.element().focus();
  await userEvent.keyboard("{Enter}");

  await expect.element(page.getByRole("heading", { name: "What’s on your mind?" })).toBeVisible();
  expect(page.getByRole("combobox", { name: "No project" }).query()).toBeNull();
  await userEvent.click(page.getByRole("button", { name: "Brainstorm", exact: true }));
  await expect
    .element(page.getByTestId("composer-editor").getByText("Help me brainstorm ideas for"))
    .toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Code", exact: true }));
  await vi.waitFor(() => expect(router.state.location.pathname).toBe(`/draft/${emptyDraft}`));
  await userEvent.click(page.getByRole("button", { name: "Chat", exact: true }));
  await expect
    .element(page.getByTestId("composer-editor").getByText("Help me brainstorm ideas for"))
    .toBeVisible();
});

it("lays a right-to-left project name out right to left in the project tooltip", async () => {
  const rtlProjectId = ProjectId.make("project-rtl");
  const projectTitle = "مشروع لوحة التحكم الرئيسية (النسخة 2)";
  using _environment = installFakeEnvironment([], {
    extraProjects: [{ id: rtlProjectId, title: projectTitle }],
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });

  const draftId = DraftId.make("draft-rtl-project-tooltip");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, rtlProjectId), draftId);

  const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${draftId}`] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });

  const trigger = page.getByRole("combobox", { name: projectTitle });
  await expect.element(trigger).toBeVisible();
  await trigger.hover();

  const tooltip = page.getByText(projectTitle, { exact: true }).last();
  await vi.waitFor(() => {
    expect(tooltip.element().closest("[data-slot='tooltip-popup']")).not.toBeNull();
  });
  expect(tooltip.element().closest("[dir]")?.getAttribute("dir")).toBe("rtl");
});

it("opens historical usage from a new draft and includes tokens without a price", async () => {
  await page.viewport(1400, 900);
  using _environment = installFakeEnvironment([]);
  using _usage = answerRpc(WS_METHODS.serverGetUsageSummary, (input: UsageSummaryInput) =>
    Effect.succeed({
      contractVersion: USAGE_CONTRACT_VERSION,
      readAt: "2026-01-30T12:00:00Z",
      timeZone: input.timeZone,
      sinceDay: input.sinceDay,
      untilDay: input.untilDay,
      pricing: { status: "cached", source: "fixture", fetchedAt: null, knownModels: 1 },
      scanDurationMs: 1,
      sources: [
        {
          fingerprint: {
            hostId: "machine",
            provider: "codex",
            resolvedHomePath: "/codex",
            volumeId: "v",
          },
          status: "ok",
          scannedFiles: 1,
          skippedFiles: 0,
          malformedRecords: 0,
          distinctSessions: 1,
          message: null,
        },
      ],
      buckets: [
        {
          day: input.untilDay,
          provider: "codex",
          model: "fixture",
          totals: {
            uncachedInputTokens: 300,
            cachedInputTokens: 400,
            cacheCreationTokens: 100,
            outputTokens: 200,
            reasoningTokens: 75,
          },
          costUsd: 1.25,
          costSource: "modelPriced",
          cacheSavingsUsd: 0,
          records: 2,
          unpricedRecords: 1,
          unpricedTokens: 500,
          sessions: 1,
        },
      ],
    } satisfies UsageSummary),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const draftId = DraftId.make("draft-usage");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId);
  const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${draftId}`] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  await userEvent.click(
    page
      .getByRole("navigation", { name: "Threads" })
      .getByRole("button", { name: "Usage", exact: true }),
  );
  const dashboard = page.getByRole("main", { name: "Usage" });
  await expect.element(dashboard.getByText("100.0% of cost · 1K tokens")).toBeVisible();
  await expect.element(dashboard.getByText("$1.25", { exact: true }).first()).toBeVisible();
  await userEvent.hover(dashboard.getByRole("button", { name: "Unpriced usage details" }));
  await expect.element(page.getByText(/excludes 50\.0% unpriced records/)).toBeVisible();
});
