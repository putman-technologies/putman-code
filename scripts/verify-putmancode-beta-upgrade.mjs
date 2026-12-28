// Runs only on a fresh hosted desktop runner. Exercise the packaged updater on a loopback release feed.
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTimersPromises from "node:timers/promises";
import { chromium } from "playwright-core";

const [executable, assetDir, expectedVersion, installedVersion] = process.argv.slice(2);
NodeAssert.ok(
  executable &&
    assetDir &&
    expectedVersion &&
    installedVersion &&
    expectedVersion !== installedVersion,
);
const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "putmancode-upgrade-"));
const STEP_TIMEOUT_MS = 90000;
// oxlint-disable-next-line t3code/no-global-process-runtime -- This standalone installer test runs directly on the native CI host.
const mac = NodeOS.platform() === "darwin";
const feedName = mac ? "beta-mac.yml" : "beta.yml";
const resources = mac
  ? NodePath.resolve(NodePath.dirname(executable), "../Resources")
  : NodePath.join(NodePath.dirname(executable), "resources");
// A separate process avoids caching the original ASAR header across replacement.
const installedAsarVersion = () =>
  NodeChildProcess.execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      'import {extractFile} from "@electron/asar";console.log(JSON.parse(extractFile(process.argv[1],"package.json")).version)',
      NodePath.join(resources, "app.asar"),
    ],
    { encoding: "utf8", cwd: import.meta.dirname, stdio: ["ignore", "pipe", "ignore"] },
  ).trim();
// Packaged builds turn off Electron's Node inspector fuse, which Playwright's _electron.launch
// needs, so the app is started with a DevTools port and driven over CDP instead.
const waitForDevToolsEndpoint = (child) =>
  new Promise((resolve, reject) => {
    let output = "";
    const onExit = (code, signal) => {
      clearTimeout(timer);
      reject(new Error(`The app exited (code ${code}, signal ${signal}) before DevTools opened.`));
    };
    const timer = setTimeout(() => {
      child.off("exit", onExit);
      reject(new Error(`DevTools did not open within ${STEP_TIMEOUT_MS}ms.`));
    }, STEP_TIMEOUT_MS);
    child.stderr.on("data", (chunk) => {
      process.stderr.write(chunk);
      output += chunk.toString();
      const match = /DevTools listening on (ws:\/\/\S+)/.exec(output);
      if (match) {
        clearTimeout(timer);
        child.off("exit", onExit);
        resolve(match[1]);
      }
    });
    child.once("exit", onExit);
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
NodeFS.mkdirSync(NodePath.join(home, "userdata"));
NodeFS.copyFileSync(
  NodePath.resolve("scripts/fixtures/desktop-launch/statev2.sqlite"),
  NodePath.join(home, "userdata", "statev2.sqlite"),
);
const requests = new Set();
let offerUpdate = false;
const server = NodeHttp.createServer((req, res) => {
  const name = new URL(req.url, "http://localhost").pathname.slice(1);
  if (!name || name !== NodePath.basename(name)) return res.writeHead(404).end();
  const file = NodePath.join(assetDir, name);
  let size;
  try {
    size = NodeFS.statSync(file).size;
  } catch {
    return res.writeHead(404).end();
  }
  if (name === feedName && !offerUpdate) {
    return res.end(JSON.stringify({ version: installedVersion, path: "older", sha512: "older" }));
  }
  requests.add(name);
  res.writeHead(200, { "Content-Length": size });
  NodeFS.createReadStream(file)
    .on("error", () => res.destroy())
    .pipe(res);
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
let child;
let browser;
try {
  child = NodeChildProcess.spawn(executable, ["--remote-debugging-port=0"], {
    stdio: ["ignore", "inherit", "pipe"],
    env: {
      ...process.env,
      PUTMANCODE_HOME: home,
      T3CODE_DISABLE_AUTO_UPDATE: "false",
      T3CODE_DESKTOP_MOCK_UPDATES: "true",
      T3CODE_DESKTOP_MOCK_UPDATE_SERVER_PORT: String(server.address().port),
      T3CODE_TELEMETRY_ENABLED: "false",
    },
  });
  const exited = new Promise((resolve) => child.once("exit", resolve));
  browser = await chromium.connectOverCDP(await waitForDevToolsEndpoint(child), {
    timeout: STEP_TIMEOUT_MS,
  });
  const context = browser.contexts()[0];
  NodeAssert.ok(context, "The app exposed no browser context over DevTools.");
  const page =
    context.pages()[0] ?? (await context.waitForEvent("page", { timeout: STEP_TIMEOUT_MS }));
  const initial = { version: installedAsarVersion(), pid: child.pid };
  NodeAssert.equal(initial.version, installedVersion);
  const bridgeState = () => page.evaluate(() => window.desktopBridge.getUpdateState());
  const thread = page.getByText("Release launch check", { exact: true }).first();
  const skipSetup = page.getByRole("button", { name: "Skip setup", exact: true });
  await thread.or(skipSetup).first().waitFor({ timeout: 90000 });
  if (await skipSetup.isVisible()) await skipSetup.click();
  await thread.waitFor({ timeout: 90000 });
  const check = page.getByRole("button", { name: "Check for updates", exact: true });
  try {
    await check.waitFor({ timeout: 30000 });
  } catch (error) {
    console.error("Updater state:", JSON.stringify(await bridgeState()));
    console.error(
      "Buttons:",
      await page.getByRole("button").evaluateAll((nodes) =>
        nodes
          .map((n) => n.getAttribute("aria-label") || n.textContent)
          .filter(Boolean)
          .slice(-60),
      ),
    );
    throw error;
  }
  offerUpdate = true;
  await check.click({ timeout: 30000 });
  const offerDeadline = Date.now() + 90000;
  let offer = await bridgeState();
  while (
    offer.availableVersion !== expectedVersion &&
    offer.status !== "error" &&
    Date.now() < offerDeadline
  ) {
    await NodeTimersPromises.setTimeout(250);
    offer = await bridgeState();
  }
  NodeAssert.equal(offer.availableVersion, expectedVersion, JSON.stringify(offer));
  NodeAssert.ok(
    requests.has(feedName),
    `The Update button requested ${[...requests].join(", ")}; expected ${feedName}`,
  );
  // The sidebar can already be downloading when the bridge receives a second request.
  // Wait for the updater's confirmed version before asking the native installer to run.
  let download = (await page.evaluate(() => window.desktopBridge.downloadUpdate())).state;
  const downloadDeadline = Date.now() + 120000;
  while (
    download.status === "downloading" &&
    download.downloadedVersion !== expectedVersion &&
    Date.now() < downloadDeadline
  ) {
    await NodeTimersPromises.setTimeout(250);
    download = await bridgeState();
  }
  NodeAssert.equal(download.downloadedVersion, expectedVersion, JSON.stringify(download));
  NodeAssert.ok([...requests].some((name) => name.endsWith(mac ? ".zip" : ".exe")));
  const closed = new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("The app did not quit to install the update")),
      STEP_TIMEOUT_MS,
    );
    void exited.then(() => {
      clearTimeout(timer);
      resolve();
    });
  });
  await page
    .evaluate((version) => window.desktopBridge.installUpdate(version), expectedVersion)
    .catch((error) => {
      if (!/closed|destroyed/i.test(String(error))) throw error;
    });
  await closed;
  child = undefined;
  await browser.close().catch(() => {});
  const deadline = Date.now() + 150000;
  let installed;
  while (Date.now() < deadline) {
    try {
      installed = installedAsarVersion();
      if (installed === expectedVersion) break;
    } catch {
      /* The native installer is swapping the app. */
    }
    await NodeTimersPromises.setTimeout(1000);
  }
  NodeAssert.equal(installed, expectedVersion, "Native update must replace the installed app");
  // A Mac update keeps the bundle's path. Read the executable from the new bundle anyway.
  const relaunched = mac
    ? NodePath.join(
        NodePath.dirname(executable),
        NodeChildProcess.execFileSync(
          "/usr/libexec/PlistBuddy",
          ["-c", "Print :CFBundleExecutable", NodePath.resolve(resources, "../Info.plist")],
          { encoding: "utf8" },
        ).trim(),
      )
    : executable;
  const processQuery = mac
    ? () =>
        NodeChildProcess.execFileSync("ps", ["-ax", "-o", "pid=,command="], { encoding: "utf8" })
          .split("\n")
          .some((line) => {
            const match = /^\s*(\d+)\s+(.+)$/.exec(line);
            return (
              match &&
              Number(match[1]) !== initial.pid &&
              (match[2] === relaunched || match[2].startsWith(relaunched + " "))
            );
          })
    : () =>
        NodeChildProcess.execFileSync(
          "powershell",
          [
            "-NoProfile",
            "-Command",
            "Get-Process PutmanCode -ErrorAction SilentlyContinue | Select-Object Id,Path | ConvertTo-Json -Compress",
          ],
          { encoding: "utf8" },
        ).trim();
  let running = false;
  while (!running && Date.now() < deadline) {
    try {
      const found = processQuery();
      running = mac
        ? found
        : []
            .concat(JSON.parse(found))
            .some(
              (p) => p.Id !== initial.pid && p.Path?.toLowerCase() === relaunched.toLowerCase(),
            );
    } catch {
      /* Waiting for the replacement process. */
    }
    if (!running) await NodeTimersPromises.setTimeout(1000);
  }
  NodeAssert.ok(running, "The new app must relaunch at the installed path");
  console.log(
    `Update button checked ${feedName}, downloaded, installed and relaunched ${initial.version} → ${installed}.`,
  );
} finally {
  await browser?.close().catch(() => {});
  if (child && child.exitCode === null) child.kill();
  server.closeAllConnections();
  server.close();
}
