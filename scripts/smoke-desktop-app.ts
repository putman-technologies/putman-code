// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console, effecttsgo/global-timers -- standalone script with no Effect runtime: spawns the packaged app, prints progress, uses plain deadlines
// Launches a packaged desktop app against a seeded T3 home, opens a thread, and checks its
// messages render. Release jobs run it so a build whose backend or bundle cannot start fails
// before it is published.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTimersPromises from "node:timers/promises";
import * as NodeUtil from "node:util";
import { chromium, type Browser } from "playwright-core";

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
    "check-error-reports": { type: "boolean", default: false },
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

// Packaged builds turn off Electron's Node inspector fuse, so Playwright's `_electron.launch`
// (which attaches through `--inspect`) never connects. Chromium's DevTools port still works.
const waitForDevToolsEndpoint = (child: NodeChildProcess.ChildProcess) =>
  new Promise<string>((resolve, reject) => {
    let output = "";
    const onData = (chunk: Buffer) => {
      process.stderr.write(chunk);
      output += chunk.toString();
      const match = /DevTools listening on (ws:\/\/\S+)/.exec(output);
      if (match?.[1]) {
        clearTimeout(timer);
        child.off("exit", onExit);
        resolve(match[1]);
      }
    };
    const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
      clearTimeout(timer);
      reject(new Error(`The app exited (code ${code}, signal ${signal}) before DevTools opened.`));
    };
    const onError = (error: Error) => {
      clearTimeout(timer);
      child.off("exit", onExit);
      reject(error);
    };
    const timer = setTimeout(() => {
      child.off("exit", onExit);
      reject(new Error(`DevTools did not open within ${STEP_TIMEOUT_MS}ms.`));
    }, STEP_TIMEOUT_MS);
    child.stderr?.on("data", onData);
    child.once("exit", onExit);
    child.once("error", onError);
  });

// Playwright detaches from <webview> guests, so the Tasks check serves the guest's https requests
// through a second DevTools client, as the main-process protocol handler did under `_electron`.
const serveWebviewRequests = async (endpoint: string, respond: (url: string) => string) => {
  const socket = new WebSocket(endpoint);
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener(
      "error",
      () => reject(new Error("Could not open a second DevTools connection.")),
      { once: true },
    );
  });
  let nextId = 0;
  const send = (method: string, params: object, sessionId?: string) => {
    socket.send(JSON.stringify({ id: ++nextId, method, params, sessionId }));
    return nextId;
  };
  let attachId = 0;
  const attached = Promise.withResolvers<void>();
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data));
    if (message.id === attachId) {
      attached.resolve();
    } else if (message.method === "Target.attachedToTarget") {
      const { sessionId, targetInfo, waitingForDebugger } = message.params;
      // Electron 44 reports a <webview> guest as a "page" target; the app's own window is t3code://.
      const guest =
        targetInfo.type === "webview" ||
        (targetInfo.type === "page" && !targetInfo.url.startsWith("t3code:"));
      if (guest) {
        send("Fetch.enable", { patterns: [{ urlPattern: "https://*" }] }, sessionId);
      }
      if (waitingForDebugger) send("Runtime.runIfWaitingForDebugger", {}, sessionId);
    } else if (message.method === "Fetch.requestPaused") {
      send(
        "Fetch.fulfillRequest",
        {
          requestId: message.params.requestId,
          responseCode: 200,
          responseHeaders: [{ name: "Content-Type", value: "text/html" }],
          body: Buffer.from(respond(message.params.request.url)).toString("base64"),
        },
        message.sessionId,
      );
    }
  });
  attachId = send("Target.setAutoAttach", {
    autoAttach: true,
    waitForDebuggerOnStart: true,
    flatten: true,
  });
  await attached.promise;
  return socket;
};

let step = "launching the app";
let child: NodeChildProcess.ChildProcess | undefined;
let browser: Browser | undefined;
let webviewRequests: WebSocket | undefined;
try {
  child = NodeChildProcess.spawn(
    executable,
    [
      ...(values.app ? [NodePath.resolve(values.app)] : []),
      `--user-data-dir=${NodePath.join(home, "electron")}`,
      // Linux CI runners do not allow the Chromium sandbox's user namespaces.
      "--no-sandbox",
      "--remote-debugging-port=0",
    ],
    {
      stdio: ["ignore", "inherit", "pipe"],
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
    },
  );
  const endpoint = await waitForDevToolsEndpoint(child);
  browser = await chromium.connectOverCDP(endpoint, { timeout: STEP_TIMEOUT_MS });
  // A backend that never starts leaves no window, or only the "could not start" window, so the
  // thread wait below fails either way and its screenshot shows the startup error.
  step = "waiting for the first window";
  const context = browser.contexts()[0];
  if (!context) throw new Error("The app exposed no browser context over DevTools.");
  const page =
    context.pages()[0] ?? (await context.waitForEvent("page", { timeout: STEP_TIMEOUT_MS }));
  try {
    step = "asking for a Stoke account on first launch";
    await page
      .getByRole("heading", { name: "Sign in to Stoke", exact: true })
      .waitFor({ timeout: STEP_TIMEOUT_MS });
    // A saved session opens the app offline. This made-up one must never reach the real service,
    // which would refuse it and sign the app out.
    await context.route(
      (url) => /\.(amazonaws\.com|on\.aws)$/.test(url.hostname),
      (route) => route.abort(),
    );
    await page.evaluate(async () => {
      const session = JSON.stringify({ email: "smoke@example.com", refreshToken: "smoke" });
      const bridge = (
        window as unknown as {
          desktopBridge: { putmanPlusSession(action: object): Promise<unknown> };
        }
      ).desktopBridge;
      await bridge
        .putmanPlusSession({ kind: "write", session })
        .catch(() =>
          localStorage.setItem("putmancode:putmanplus:session", JSON.stringify(session)),
        );
      location.reload();
    });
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
      // The sidebar has no Tasks or Server Status rows; the workspace card's menu
      // holds Server Status, and Linear links open Tasks. The pages stay, hidden.
      step = "checking the sidebar rows";
      const sidebarNav = page.getByRole("navigation", { name: "Workspace navigation" });
      await sidebarNav.getByRole("button", { name: "New chat", exact: true }).waitFor();
      // Approvals opens a list of what waits on the user, named by how many there are.
      await sidebarNav.getByRole("button", { name: /^Approvals, / }).waitFor();
      // Projects live in the workspace tiles and their menu, and Lyd is gone.
      if (
        await sidebarNav
          .getByRole("button", { name: /^(Tasks|Server Status|Projects|Lyd)$/ })
          .count()
      ) {
        throw new Error("The sidebar still shows Tasks, Server Status, Projects or Lyd");
      }
      const openPage = (path: string) =>
        page.evaluate((hash) => {
          window.location.hash = hash;
        }, path);
      step = "opening a saved board and a task inside the workspace";
      const board = "https://linear.app/example/view/release-check";
      webviewRequests = await serveWebviewRequests(endpoint, (url) =>
        new URL(url).pathname.includes("/issue/")
          ? "<title>Task details</title>"
          : '<title>Task board</title><a href="/example/issue/QA-1" target="_blank">QA-1</a>',
      );
      await openPage("/tasks");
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
      await openPage("/tasks");
      await waitForBoardTitle("Task board");
      step = "opening the full Usage page from the sidebar footer";
      const footer = page.locator('[data-sidebar="footer"]:visible');
      await footer.getByRole("button", { name: "Usage", exact: true }).click();
      await page
        .getByRole("main", { name: "Usage", exact: true })
        .getByRole("heading", { name: "Usage", exact: true })
        .waitFor();
      await thread.click();
      await page.getByText(THREAD_MESSAGE).waitFor({ timeout: STEP_TIMEOUT_MS });
      step = "checking the sidebar footer and workspace tiles";
      // The footer is one row: the account, then Usage and Settings as icon buttons.
      await footer.getByRole("button", { name: "Settings", exact: true }).waitFor();
      await footer.getByRole("button", { name: /^Account: / }).waitFor();
      // Usage meters left the sidebar for the Usage page.
      if (await footer.getByRole("link", { name: /^Open Usage\./ }).count()) {
        throw new Error("The sidebar footer still shows the usage bar");
      }
      if (await footer.getByRole("button", { name: /^(Issues|Pull requests)$/ }).count()) {
        throw new Error("The old sidebar shortcuts are still present");
      }
      // The flat list picks projects with a row of workspace tiles, starting with All.
      const workspaceTiles = page.getByRole("navigation", { name: "Projects", exact: true });
      await workspaceTiles.getByRole("button", { name: /^All projects/ }).waitFor();
      if (await workspaceTiles.getByRole("link", { name: /GitHub/ }).count()) {
        throw new Error("A workspace tile still shows a GitHub badge");
      }
      step = "opening and hiding settled chats through the filter";
      // The projects menu (a combobox named "Projects", or "Projects: <name>" when scoped) holds the toggle.
      const filter = page.getByRole("combobox", { name: /^Projects(?::|$)/ });
      await filter.click();
      await page.getByRole("option", { name: /Show settled chats/ }).click();
      const settled = page.getByTestId("sidebar-settled-header").getByRole("heading");
      await settled.waitFor();
      await filter.click();
      await page.getByRole("option", { name: /Hide settled chats/ }).click();
      await settled.waitFor({ state: "hidden" });
      step = "opening Stoke account settings in the installed app";
      await footer.getByRole("button", { name: "Settings", exact: true }).click();
      await page.getByRole("button", { name: "Sync now", exact: true }).waitFor();
    }
    if (values["check-error-reports"]) {
      step = "checking opt-in error reporting in the installed app";
      await page.evaluate(() => {
        window.location.hash = "/settings/diagnostics";
      });
      const toggle = page.getByRole("switch", { name: "Send desktop error reports" });
      await toggle.waitFor();
      if (await toggle.isChecked()) throw new Error("Error reporting must start disabled");
      await toggle.click();
      await page.getByRole("button", { name: "Send test report" }).click();
      await page
        .getByText("The error tracker accepted the test report.", { exact: true })
        .waitFor();
      await toggle.click();
      if (await toggle.isChecked()) throw new Error("Could not disable error reporting");
    }
  } catch (error) {
    try {
      NodeFS.mkdirSync(artifactsDir, { recursive: true });
      await page.screenshot({ path: NodePath.join(artifactsDir, "window.png"), timeout: 10_000 });
    } catch (artifactError) {
      console.error("Could not save the smoke check screenshot.", artifactError);
    }
    throw error;
  }
  console.log("Desktop launch check passed: the app opened and showed the seeded thread.");
} catch (error) {
  console.error(`Desktop launch check failed while ${step}.`);
  console.error(error instanceof Error ? error.message : error);
  try {
    NodeFS.mkdirSync(artifactsDir, { recursive: true });
    const logs = NodePath.join(t3Home, "userdata/logs");
    if (NodeFS.existsSync(logs)) {
      NodeFS.cpSync(logs, NodePath.join(artifactsDir, "logs"), { recursive: true });
      const serverLog = NodePath.join(logs, "server-child.log");
      if (NodeFS.existsSync(serverLog)) {
        console.error("\nLast backend output (server-child.log):");
        console.error(NodeFS.readFileSync(serverLog, "utf8").split("\n").slice(-20).join("\n"));
      }
    }
  } catch (artifactError) {
    console.error("Could not save smoke check artifacts.", artifactError);
  }
  process.exitCode = 1;
} finally {
  webviewRequests?.close();
  await browser?.close().catch(() => {});
  if (child?.pid !== undefined && child.exitCode === null && child.signalCode === null) {
    // Let the app quit cleanly, but a hung app never does; kill it so the job does not wait.
    const exited = new Promise((resolve) => child?.once("exit", resolve));
    child.kill("SIGTERM");
    await Promise.race([exited, NodeTimersPromises.setTimeout(10_000, undefined, { ref: false })]);
    child.kill("SIGKILL");
  }
  NodeFS.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
}
