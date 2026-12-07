// @effect-diagnostics nodeBuiltinImport:off globalConsole:off
// Launches a packaged desktop app against a seeded T3 home, opens a thread, and checks its
// messages render. Release jobs run it so a build whose backend or bundle cannot start fails
// before it is published.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTimersPromises from "node:timers/promises";
import * as NodeUtil from "node:util";
import { _electron, type ElectronApplication } from "playwright-core";

// A snapshot from an older build on purpose: the packaged server must migrate it forward, as it
// does for every upgrading user. It holds one project and two threads, nothing else.
const FIXTURE_DB = NodePath.join(import.meta.dirname, "fixtures/desktop-launch/statev2.sqlite");
const THREAD_TITLE = "Release launch check";
const THREAD_MESSAGE = "The release opens and shows this thread.";
const STEP_TIMEOUT_MS = 60_000;

type BoardGuest = HTMLElement & {
  getTitle(): string;
  executeJavaScript(script: string): Promise<unknown>;
};

const { values } = NodeUtil.parseArgs({
  options: {
    executable: { type: "string" },
    "check-sidebar": { type: "boolean", default: false },
    // An unpackaged app directory for a plain Electron executable, as PR CI runs it.
    app: { type: "string" },
    "artifacts-dir": { type: "string" },
  },
});
const executable = values.executable;
if (!executable)
  throw new Error(
    "Usage: smoke-desktop-app.ts --executable <app> [--app <dir>] [--artifacts-dir <dir>]",
  );
const artifactsDir = NodePath.resolve(values["artifacts-dir"] ?? "desktop-launch-check");

const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-desktop-launch-"));
const t3Home = NodePath.join(home, "t3");
NodeFS.mkdirSync(NodePath.join(t3Home, "userdata"), { recursive: true });
NodeFS.copyFileSync(FIXTURE_DB, NodePath.join(t3Home, "userdata/statev2.sqlite"));

let step = "launching the app";
let app: ElectronApplication | undefined;
try {
  app = await _electron.launch({
    executablePath: executable,
    // Linux CI runners do not allow the Chromium sandbox's user namespaces.
    args: [
      ...(values.app ? [NodePath.resolve(values.app)] : []),
      `--user-data-dir=${NodePath.join(home, "electron")}`,
      "--no-sandbox",
    ],
    // HOME stays real: on macOS a fake HOME has no login keychain, and safeStorage blocks the
    // main process on a keychain dialog. macOS keeps its Electron profile in the runner's HOME.
    env: {
      ...process.env,
      XDG_CONFIG_HOME: NodePath.join(home, ".config"),
      XDG_DATA_HOME: NodePath.join(home, ".local/share"),
      PUTMANCODE_HOME: t3Home,
      T3CODE_TELEMETRY_ENABLED: "false",
      T3CODE_DISABLE_AUTO_UPDATE: "true",
    },
    timeout: STEP_TIMEOUT_MS,
  });
  // A backend that never starts leaves no window, or only the "could not start" window, so the
  // thread wait below fails either way and its screenshot shows the startup error.
  step = "waiting for the first window";
  const page = await app.firstWindow({ timeout: STEP_TIMEOUT_MS });
  try {
    step = "entering the workspace on first launch";
    const thread = page.locator("li[data-thread-item]", { hasText: THREAD_TITLE });
    const skipSetup = page.getByRole("button", { name: "Skip setup", exact: true });
    await thread.or(skipSetup).first().waitFor({ timeout: STEP_TIMEOUT_MS });
    if (await skipSetup.isVisible()) await skipSetup.click();
    step = `finding "${THREAD_TITLE}" in the sidebar`;
    await thread.waitFor({ timeout: STEP_TIMEOUT_MS });
    step = "opening the thread";
    await thread.click();
    await page.getByText(THREAD_MESSAGE).waitFor({ timeout: STEP_TIMEOUT_MS });
    if (values["check-sidebar"]) {
      step = "checking the packaged Linux worker";
      const resources = await app.evaluate(() => process.resourcesPath);
      const worker = NodePath.join(resources, "assistant", "worker.py");
      if (!NodeFS.statSync(worker).isFile()) throw new Error("Assistant worker missing");
      step = "opening Second Brain from the workspace rail";
      await page.getByRole("button", { name: "Second Brain", exact: true }).click();
      await page.getByRole("heading", { name: "Second Brain", exact: true }).waitFor();
      step = "opening a saved board and a task inside the workspace";
      const tasks = page.getByRole("button", { name: "Tasks", exact: true });
      const board = "https://linear.app/example/view/release-check";
      await app.evaluate(({ session }) => {
        session.fromPartition("persist:putmancode-tasks").protocol.handle("https", (request) => {
          const issue = new URL(request.url).pathname.includes("/issue/");
          return new Response(
            issue
              ? "<title>Task details</title>"
              : '<title>Task board</title><a href="/example/issue/QA-1" target="_blank">QA-1</a>',
            {
              headers: { "Content-Type": "text/html" },
            },
          );
        });
      });
      await tasks.click();
      await page.getByRole("textbox", { name: "Linear board URL" }).fill(board);
      await page.getByRole("button", { name: "Save and open" }).click();
      const waitForBoardTitle = (title: string) =>
        page.waitForFunction((expected) => {
          const guest = document.querySelector<BoardGuest>("webview");
          try {
            return guest?.getTitle() === expected;
          } catch {
            return false;
          }
        }, title);
      await waitForBoardTitle("Task board");
      await page
        .locator("webview")
        .evaluate((guest) =>
          (guest as BoardGuest).executeJavaScript('document.querySelector("a").click()'),
        );
      await waitForBoardTitle("Task details");
      await thread.click();
      await tasks.click();
      await waitForBoardTitle("Task board");
      step = "opening Lyd from the workspace rail";
      await page.getByRole("button", { name: "Open Lyd", exact: true }).click();
      await page.getByRole("button", { name: "Connect and install worker" }).waitFor();
      await page.getByRole("main", { name: "Lyd", exact: true }).waitFor();
      step = "opening the full Usage page beside search";
      await page.getByRole("button", { name: "Usage", exact: true }).click();
      await page
        .getByRole("main", { name: "Usage", exact: true })
        .getByRole("heading", { name: "Usage", exact: true })
        .waitFor();
      await thread.click();
      await page.getByText(THREAD_MESSAGE).waitFor({ timeout: STEP_TIMEOUT_MS });
      step = "checking the usage bar and sidebar controls";
      const footer = page.locator('[data-sidebar="footer"]:visible');
      await footer.getByRole("button", { name: "Settings", exact: true }).waitFor();
      // A clean install has no provider set up, so the usage bar stays hidden.
      if (await footer.getByRole("link", { name: /^Open Usage\./ }).count()) {
        throw new Error("The usage bar shows meters for providers that are not set up");
      }
      if (await footer.getByRole("button", { name: /^(Issues|Pull requests|Usage)$/ }).count()) {
        throw new Error("The old sidebar shortcuts are still present");
      }
      const projects = page.getByRole("navigation", { name: "Projects" });
      await projects.waitFor();
      if (await projects.getByRole("link", { name: /GitHub/ }).count()) {
        throw new Error("The project row still shows a GitHub badge");
      }
      step = "opening and hiding settled chats through the filter";
      const filter = page.getByLabel("Filter threads by project", { exact: true });
      await filter.click();
      await page.getByRole("option", { name: /Show settled chats/ }).click();
      const settled = page.getByTestId("sidebar-settled-header").getByRole("heading");
      await settled.waitFor();
      await filter.click();
      await page.getByRole("option", { name: /Hide settled chats/ }).click();
      await settled.waitFor({ state: "hidden" });
      step = "opening Microsoft 365 settings in the installed app";
      await footer.getByRole("button", { name: "Settings", exact: true }).click();
      await page.getByRole("button", { name: "Sign in with Microsoft 365", exact: true }).waitFor();
    }
  } catch (error) {
    NodeFS.mkdirSync(artifactsDir, { recursive: true });
    await page
      .screenshot({ path: NodePath.join(artifactsDir, "window.png"), timeout: 10_000 })
      .catch(() => {});
    throw error;
  }
  console.log("Desktop launch check passed: the app opened and showed the seeded thread.");
} catch (error) {
  console.error(`Desktop launch check failed while ${step}.`);
  NodeFS.mkdirSync(artifactsDir, { recursive: true });
  console.error(error instanceof Error ? error.message : error);
  const logs = NodePath.join(t3Home, "userdata/logs");
  if (NodeFS.existsSync(logs)) {
    NodeFS.cpSync(logs, NodePath.join(artifactsDir, "logs"), { recursive: true });
    const serverLog = NodePath.join(logs, "server-child.log");
    if (NodeFS.existsSync(serverLog)) {
      console.error("\nLast backend output (server-child.log):");
      console.error(NodeFS.readFileSync(serverLog, "utf8").split("\n").slice(-20).join("\n"));
    }
  }
  process.exitCode = 1;
} finally {
  if (app) {
    // A hung app never finishes closing; kill it so the job does not wait for its timeout.
    // Playwright drops the process handle once the app closes, so read it first.
    const child = app.process();
    const closed = app.close().catch(() => {});
    await Promise.race([closed, NodeTimersPromises.setTimeout(10_000, undefined, { ref: false })]);
    child.kill("SIGKILL");
  }
  NodeFS.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
}
