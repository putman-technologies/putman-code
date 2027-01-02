// Runs only on a fresh hosted desktop runner. Exercise the packaged updater on a loopback release feed.
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTimersPromises from "node:timers/promises";
import { load as parseYaml } from "js-yaml";
import { chromium } from "playwright-core";

// Routes: "github" (flat release files), "downloads" (root manifest naming v<version>/<file>, offering
// the same signed build under a higher version), "live" (the address sealed into the app, no mock).
const [executable, assetDir, expectedVersion, installedVersion, route] = process.argv.slice(2);
const live = route === "live";
const sameBuild = route === "downloads";
NodeAssert.ok(
  executable &&
    assetDir &&
    expectedVersion &&
    installedVersion &&
    ["github", "downloads", "live"].includes(route) &&
    (live || expectedVersion !== installedVersion),
);
const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "putmancode-upgrade-"));
const STEP_TIMEOUT_MS = 90000;
// oxlint-disable-next-line t3code/no-global-process-runtime -- This standalone installer test runs directly on the native CI host.
const mac = NodeOS.platform() === "darwin";
const feedName = mac ? "latest-mac.yml" : "latest.yml";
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
const installedFile = () => {
  const stat = NodeFS.statSync(NodePath.join(resources, "app.asar"), { bigint: true });
  return `${stat.ino}:${stat.birthtimeNs}`;
};
console.log(
  "Sealed feed:",
  NodeFS.readFileSync(NodePath.join(resources, "app-update.yml"), "utf8"),
);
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
  console.log("feed request:", req.method, name, req.headers.range ?? "");
  const folder = `v${expectedVersion}/`;
  const base = sameBuild && name.startsWith(folder) ? name.slice(folder.length) : name;
  if (!base || base !== NodePath.basename(base)) return res.writeHead(404).end();
  // As on the downloads site: release files exist only in the release's folder.
  if (sameBuild && base === name && name !== feedName) return res.writeHead(404).end();
  const file = NodePath.join(assetDir, base);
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
  if (sameBuild && name === feedName) {
    const manifest = parseYaml(NodeFS.readFileSync(file, "utf8"));
    return res.end(
      JSON.stringify({
        ...manifest,
        version: expectedVersion,
        path: folder + manifest.path,
        files: manifest.files.map((entry) => ({ ...entry, url: folder + entry.url })),
      }),
    );
  }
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
      ...(live
        ? {}
        : {
            T3CODE_DESKTOP_MOCK_UPDATES: "true",
            T3CODE_DESKTOP_MOCK_UPDATE_SERVER_PORT: String(server.address().port),
          }),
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
  const initial = { version: installedAsarVersion(), pid: child.pid, file: installedFile() };
  NodeAssert.equal(initial.version, installedVersion);
  const bridgeState = () => page.evaluate(() => window.desktopBridge.getUpdateState());
  const thread = page.getByText("Release launch check", { exact: true }).first();
  const skipSetup = page.getByRole("button", { name: "Skip setup", exact: true });
  // From 2.1.0 on, Stoke opens to a sign-in page. A saved session opens it offline; this made-up one
  // must never reach the real service, which would refuse it and sign the app out.
  const gate = page.getByRole("heading", { name: "Sign in to Stoke", exact: true });
  await thread.or(skipSetup).or(gate).first().waitFor({ timeout: 90000 });
  if (await gate.isVisible()) {
    await context.route(
      (url) => /\.(amazonaws\.com|on\.aws)$/.test(url.hostname),
      (route) => route.abort(),
    );
    await page.evaluate(async () => {
      const session = JSON.stringify({ email: "smoke@example.com", refreshToken: "smoke" });
      await window.desktopBridge.putmanPlusSession({ kind: "write", session });
      location.reload();
    });
  }
  await thread.or(skipSetup).first().waitFor({ timeout: 90000 });
  if (await skipSetup.isVisible()) await skipSetup.click();
  await thread.waitFor({ timeout: 90000 });
  const check = page.getByRole("button", { name: "Check for updates", exact: true });
  if (!live) {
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
  }
  offerUpdate = true;
  if (live) {
    // The app may already have checked by itself, so ask the updater rather than the button.
    const result = await page.evaluate(() => window.desktopBridge.checkForUpdate());
    console.log("Live check:", JSON.stringify(result));
  } else {
    await check.click({ timeout: 30000 });
  }
  if (live && expectedVersion === installedVersion) {
    const deadline = Date.now() + 60000;
    let state = await bridgeState();
    while (state.status === "checking" && Date.now() < deadline) {
      await NodeTimersPromises.setTimeout(250);
      state = await bridgeState();
    }
    console.log("Live state:", JSON.stringify(state));
    NodeAssert.equal(state.status, "up-to-date");
    NodeAssert.ok(state.checkedAt);
    NodeAssert.equal(state.errorContext, null);
    console.log(`The app's own feed address answered; ${installedVersion} is up to date.`);
    await browser.close().catch(() => {});
    child.kill();
    server.closeAllConnections();
    server.close();
    process.exit(0);
  }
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
    live || requests.has(feedName),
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
  NodeAssert.ok(live || [...requests].some((name) => name.endsWith(mac ? ".zip" : ".exe")));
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
      if (sameBuild ? installedFile() !== initial.file : installed === expectedVersion) break;
    } catch {
      /* The native installer is swapping the app. */
    }
    await NodeTimersPromises.setTimeout(1000);
  }
  if (sameBuild) NodeAssert.notEqual(installedFile(), initial.file, "The app's files must be new");
  NodeAssert.equal(
    installed,
    sameBuild ? installedVersion : expectedVersion,
    "Native update must replace the installed app",
  );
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
    `[${route}] Update button checked ${feedName} for ${expectedVersion}, downloaded, installed and relaunched ${initial.version} → ${installed}.`,
  );
} finally {
  await browser?.close().catch(() => {});
  if (child && child.exitCode === null) child.kill();
  server.closeAllConnections();
  server.close();
}
