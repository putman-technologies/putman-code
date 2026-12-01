// Runs only on a fresh hosted desktop runner. Exercise the packaged updater on a loopback release feed.
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTimersPromises from "node:timers/promises";
import { _electron } from "playwright-core";

const [executable, assetDir, expectedVersion, installedVersion] = process.argv.slice(2);
NodeAssert.ok(
  executable &&
    assetDir &&
    expectedVersion &&
    installedVersion &&
    expectedVersion !== installedVersion,
);
const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "putmancode-upgrade-"));
// oxlint-disable-next-line t3code/no-global-process-runtime -- This standalone installer test runs directly on the native CI host.
const mac = NodeOS.platform() === "darwin";
const feedName = mac ? "beta-mac.yml" : "beta.yml";
NodeFS.mkdirSync(NodePath.join(home, "userdata"));
NodeFS.copyFileSync(
  NodePath.resolve("scripts/fixtures/desktop-launch/statev2.sqlite"),
  NodePath.join(home, "userdata", "statev2.sqlite"),
);
let stage;
function progress(name) {
  stage = name;
  console.log(`[upgrade] ${name}`);
}
const requests = new Set();
const watchdog = setTimeout(() => {
  console.error(`[upgrade] Timed out while ${stage}. Requested assets: ${[...requests].join(", ")}`);
  process.exit(1);
}, 7 * 60_000);
progress("starting the local update feed");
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
  if (!requests.has(name)) console.log(`[feed] ${req.method} ${name} (${size} bytes)`);
  requests.add(name);
  res.writeHead(200, { "Content-Length": size });
  NodeFS.createReadStream(file)
    .on("error", () => res.destroy())
    .pipe(res);
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
let app;
try {
  progress("launching the installed previous version");
  app = await _electron.launch({
    executablePath: executable,
    args: [`--user-data-dir=${NodePath.join(home, "electron")}`],
    env: {
      ...process.env,
      PUTMANCODE_HOME: home,
      T3CODE_DISABLE_AUTO_UPDATE: "false",
      T3CODE_DESKTOP_MOCK_UPDATES: "true",
      T3CODE_DESKTOP_MOCK_UPDATE_SERVER_PORT: String(server.address().port),
      T3CODE_TELEMETRY_ENABLED: "false",
    },
    timeout: 90000,
  });
  progress("waiting for the previous version's workspace");
  const page = await app.firstWindow({ timeout: 90000 });
  const initial = await app.evaluate(({ app }) => ({
    version: app.getVersion(),
    resources: process.resourcesPath,
    pid: process.pid,
  }));
  NodeAssert.equal(initial.version, installedVersion);
  const bridgeState = () => page.evaluate(() => window.desktopBridge.getUpdateState());
  const thread = page.getByText("Release launch check", { exact: true }).first();
  const skipSetup = page.getByRole("button", { name: "Skip setup", exact: true });
  await thread.or(skipSetup).first().waitFor({ timeout: 90000 });
  if (await skipSetup.isVisible()) await skipSetup.click();
  await thread.waitFor({ timeout: 90000 });
  progress("finding Check for updates");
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
  progress("checking the local release feed");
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
  progress("downloading the signed update");
  let download = await bridgeState();
  if (download.downloadedVersion !== expectedVersion && download.status !== "downloading") {
    download = (await page.evaluate(() => window.desktopBridge.downloadUpdate())).state;
  }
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
  progress("requesting install and waiting for native replacement");
  // Restart can tear down the renderer before it can acknowledge the IPC. Observe the
  // actual install directory and the replacement process independently of that connection.
  let installError;
  void page.evaluate((version) => window.desktopBridge.installUpdate(version), expectedVersion)
    .then((result) => {
      if (result && result.accepted === false) installError = new Error(JSON.stringify(result));
    }, (error) => {
      if (!/closed|destroyed|disconnected/i.test(String(error))) installError = error;
    });
  const deadline = Date.now() + 150000;
  const asar = NodePath.join(initial.resources, "app.asar");
  let installed;
  while (Date.now() < deadline) {
    if (installError) throw installError;
    try {
      // A separate process avoids caching the original ASAR header across replacement.
      installed = NodeChildProcess.execFileSync(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          'import {extractFile} from "@electron/asar";console.log(JSON.parse(extractFile(process.argv[1],"package.json")).version)',
          asar,
        ],
        { encoding: "utf8", cwd: import.meta.dirname, stdio: ["ignore", "pipe", "ignore"] },
      ).trim();
      if (installed === expectedVersion) break;
    } catch {
      /* The native installer is swapping the app. */
    }
    await NodeTimersPromises.setTimeout(1000);
  }
  NodeAssert.equal(installed, expectedVersion, "Native update must replace the installed app");
  progress("confirming the new process at the installed path");
  let replacementPid;
  const processQuery = mac
    ? () => {
        const paths = [executable, NodeFS.realpathSync(executable)];
        const rows = NodeChildProcess.execFileSync("ps", ["-ax", "-o", "pid=,command="], { encoding: "utf8" })
          .split("\n").map((line) => /^\s*(\d+)\s+(.+)$/.exec(line)).filter(Boolean);
        if (rows.some((r) => Number(r[1]) === initial.pid)) return false;
        const row = rows.find((r) => paths.some((path) => r[2] === path || r[2].startsWith(path + " ")));
        replacementPid = row && Number(row[1]);
        return Boolean(replacementPid);
      }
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
              (p) => p.Id !== initial.pid && p.Path?.toLowerCase() === executable.toLowerCase(),
            );
    } catch {
      /* Waiting for the replacement process. */
    }
    if (!running) await NodeTimersPromises.setTimeout(1000);
  }
  NodeAssert.ok(running, "The new app must relaunch at the installed path");
  if (mac) {
    NodeChildProcess.execFileSync("codesign", ["--verify", "--deep", "--strict",
      '-R=identifier "com.putmantechnologies.putmancode" and certificate leaf = H"DE4A601661E79463F683ED16FC08DDEA6AF8294C"',
      NodePath.resolve(initial.resources, "../..")]);
  }
  if (replacementPid) process.kill(replacementPid, "SIGTERM");
  app = undefined;
  console.log(
    `Update button checked ${feedName}, downloaded, installed and relaunched ${initial.version} → ${installed}.`,
  );
} catch (error) {
  console.error(`[upgrade] Failed while ${stage}`, error);
  throw error;
} finally {
  if (app) {
    const child = app.process();
    await Promise.race([app.close().catch(() => {}), NodeTimersPromises.setTimeout(5_000)]);
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  }
  clearTimeout(watchdog);
  server.closeAllConnections();
  server.close();
}

// The restarted Electron process may inherit transport pipes. The native checks above
// have finished and failures have already thrown before this standalone runner exits.
process.exit(0);
