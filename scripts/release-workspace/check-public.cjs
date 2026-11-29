const assert = require("node:assert/strict");
const { createRequire } = require("node:module");
const { resolve } = require("node:path");
const dependencies = createRequire(resolve(process.env.RUNNER_TEMP, "updater-check/package.json"));
const { GitHubProvider } = dependencies("electron-updater/out/providers/GitHubProvider.js");
const semver = createRequire(dependencies.resolve("electron-updater"))("semver");
const owner = "putman-technologies";
const repo = "putman-code";
async function request(options) {
  const url = new URL("https://" + (options.hostname || options.host) + options.path);
  assert.ok(["github.com", "api.github.com"].includes(url.hostname));
  const response = await fetch(url);
  assert.equal(response.status, 200);
  return response.text();
}
async function verify() {
  for (const [platform, target] of [["darwin", "-arm64.zip"], ["win32", "-x64.exe"]]) {
    const updater = { allowPrerelease: true, channel: "beta", currentVersion: semver.parse("1.0.0-beta.10"), fullChangelog: false };
    const provider = new GitHubProvider({provider:"github",owner,repo,channel:"beta"}, updater, {platform, executor:{request}, isUseMultipleRangeRequest:false});
    const info = await provider.getLatestVersion();
    assert.equal(info.version, "1.0.0-beta.11");
    const file = provider.resolveFiles(info).find(item => item.url.pathname.endsWith(target));
    assert.ok(file && file.url.hostname === "github.com");
    assert.ok(file.url.pathname.startsWith("/"+owner+"/"+repo+"/releases/download/v1.0.0-beta.11/"));
    console.log(platform, info.version, file.url.pathname);
  }
}
(async () => {
  for (let attempt = 0; ; attempt++) {
    try { await verify(); return; } catch (error) {
      if (attempt === 9) throw error;
      await new Promise(done => setTimeout(done, 10000));
    }
  }
})().catch(error => { console.error(error.message); process.exitCode = 1; });
