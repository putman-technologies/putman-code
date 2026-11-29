"""Assemble the tested workspace packages in a private draft, then publish the beta feed."""
import base64
import hashlib
import json
import pathlib
import subprocess
import tempfile
from concurrent.futures import ThreadPoolExecutor

CONFIG = {
  "sha": "1ea3d6170a7343846c18bbee91e83c91b91994d8",
  "version": "1.0.0-beta.11",
  "old_id": 458887721,
  "old_sha": "826e07a0c6727b8dc32ece499d416fb621105942",
  "stage_id": 462721733,
  "mac_hashes": {
    "beta-mac.yml": "sha256:e9bd115e35dd8066ddf34b82abf0c2fd75d1c9fe87d04c4462b559f2835139fd",
    "Putman-Code-1.0.0-beta.11-arm64.zip": "sha256:2b9d6f6af39ca3cf519ea102cb624c59790e47b936d4a07f336397f3332e627e",
    "Putman-Code-1.0.0-beta.11-arm64.zip.blockmap": "sha256:0293bd4a90e457d93ea7bd24c6b425d9cda1519b35d693c029d7d5714a03f1c8"
  },
  "backup_hash": "sha256:16f1a0f3761583165330a5ae4be9804ff06ed1ebc615a71f6ec076f69db26b46",
  "runs": {
    "desktop": [
      46318362473,
      "1ea3d6170a7343846c18bbee91e83c91b91994d8",
      "putmancode-desktop-release-build.yml"
    ],
    "pages": [
      46318368046,
      "1ea3d6170a7343846c18bbee91e83c91b91994d8",
      "putmancode-workspace-pages.yml"
    ],
    "mac": [
      46319181096,
      "2d1c402340e8c2a37cda28f35fda50a9e78efcca",
      "verify-signed-lyd-mac.yml"
    ],
    "windows": [
      46319309143,
      "e3a9a50550b137f3c5ef161d87fbb13afbd9032b",
      "verify-lyd-windows.yml"
    ]
  }
}
REPO = "putman-technologies/putman-code"
VERSION = CONFIG["version"]
TAG = "v" + VERSION
SHA = CONFIG["sha"]
SHORT = SHA[:10]
STAGING = "staging-complete-workspace-" + SHORT
ARCHIVE = "staging-before-workspace-" + CONFIG["old_sha"][:10]
NOTES = "Second Brain, Usage and Lyd now open as full pages. Search saved project history in Second Brain, see costs, tokens and provider limits in Usage, and open Lyd from the chat bubble. The left sidebar now has a Linear board shortcut. Pin your board once on each device.\n\nIn New worktree mode, the branch picker opens immediately while your server loads branches. Pressing Send with no base opens the picker and preserves your message. The project’s advertised default branch is selected when available.\n\n**Updating from Beta 10.** In PutmanCode, choose Check for updates, Download, then Install. A fresh Mac installation uses the Apple silicon DMG. Windows uses the x64 installer. The Linux archives are the SSH server companions.\n\n**Mac Keychain on first launch.** macOS may ask PutmanCode to access its saved Keychain item. If you recognize PutmanCode and just installed this update, choose Allow. The app can wait for this dialog before showing your chats.\n"

def gh(*args):
    return subprocess.check_output(["gh", *map(str, args)], text=True).strip()

def api(path):
    return json.loads(gh("api", f"repos/{REPO}/{path}"))

def check_runs():
    for role, (run, commit, workflow) in CONFIG["runs"].items():
        actual = api(f"actions/runs/{run}")
        assert (actual["head_sha"], actual["path"], actual["conclusion"]) == (
            commit, ".github/workflows/" + workflow, "success"), role
        jobs = api(f"actions/runs/{run}/jobs?per_page=100")["jobs"]
        assert jobs and all(job["conclusion"] == "success" for job in jobs), role

def sha(path, algorithm):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, algorithm)

def assets(release):
    assert all(a["state"] == "uploaded" and a["digest"] for a in release["assets"])
    return {a["name"]: a["digest"] for a in release["assets"]}

def check_manifest(out, manifest, package):
    data = json.loads(subprocess.check_output([
        "ruby", "-ryaml", "-rjson", "-rtime", "-e",
        "puts YAML.safe_load(File.read(ARGV[0]), permitted_classes: [Time]).to_json", str(out/manifest)]))
    entry, = data["files"]
    expected = base64.b64encode(sha(out/package, "sha512").digest()).decode()
    assert data["version"] == VERSION and data["path"] == entry["url"] == package
    assert data["sha512"] == entry["sha512"] == expected
    assert entry["size"] == (out/package).stat().st_size

def release_named(tag):
    return next((r for r in api("releases?per_page=100") if r["tag_name"] == tag), None)

check_runs()
signed = api(f"releases/{CONFIG['stage_id']}")
assert signed["draft"] and signed["target_commitish"] == SHA
assert assets(signed) == CONFIG["mac_hashes"]
old = api(f"releases/{CONFIG['old_id']}")
assert old["draft"] and old["target_commitish"] == CONFIG["old_sha"]
assert old["tag_name"] in (TAG, ARCHIVE)
backup = "backup-putmancode-mac.command"
assert assets(old)[backup] == CONFIG["backup_hash"]
with tempfile.TemporaryDirectory() as tmp:
    root = pathlib.Path(tmp)
    out = root / "packages"
    out.mkdir()
    gh("release", "download", signed["tag_name"], "-R", REPO, "-D", out)
    for name, digest in CONFIG["mac_hashes"].items():
        assert "sha256:" + sha(out/name, "sha256").hexdigest() == digest
    gh("release", "download", old["tag_name"], "-R", REPO, "-p", backup, "-D", out)
    assert "sha256:" + sha(out/backup, "sha256").hexdigest() == CONFIG["backup_hash"]
    win = f"Putman-Code-{VERSION}-x64.exe"
    dmg = f"PutmanCode-{VERSION}-macOS-arm64.dmg"
    items = [
        ("mac", "verified-beta11-mac-dmg", [dmg]),
        ("desktop", f"PutmanCode-{VERSION}-Windows-x64", [win, win+".blockmap", "beta.yml"]),
        *(("desktop", "ssh-linux-"+arch, [f"t3-{VERSION}-linux-{arch}.tar.gz"]) for arch in ("x64","arm64")),
    ]
    def collect(item):
        kind, artifact, names = item
        directory = root/artifact
        gh("run", "download", CONFIG["runs"][kind][0], "-R", REPO, "-n", artifact, "-D", directory)
        for name in names:
            found, = list(directory.rglob(name))
            assert found.is_file() and found.stat().st_size > 0
            found.rename(out/name)
    with ThreadPoolExecutor(max_workers=4) as pool:
        list(pool.map(collect, items))
    check_manifest(out, "beta-mac.yml", f"Putman-Code-{VERSION}-arm64.zip")
    check_manifest(out, "beta.yml", win)
    expected = {p.name: "sha256:"+sha(p, "sha256").hexdigest() for p in out.iterdir()}
    assert len(expected) == 10
    sums = out/"SHA256SUMS"
    sums.write_text("".join(f"{value[7:]}  {name}\n" for name, value in sorted(expected.items())))
    expected[sums.name] = "sha256:" + sha(sums, "sha256").hexdigest()
    already = release_named(TAG)
    if already and already["target_commitish"] == SHA:
        current = already
    else:
        current = release_named(STAGING)
        if current is None:
            notes = root/"notes.md"
            notes.write_text(NOTES)
            gh("release", "create", STAGING, "-R", REPO, "--draft", "--prerelease", "--latest=false",
               "--target", SHA, "--title", f"PutmanCode {VERSION}", "--notes-file", notes)
            current = release_named(STAGING)
    assert current and current["target_commitish"] == SHA and current["prerelease"]
    managed_id = current["id"]
    uploaded = assets(current)
    assert all(expected.get(k) == v for k, v in uploaded.items())
    if current["draft"]:
        for name in sorted(expected.keys() - uploaded.keys()):
            gh("release", "upload", current["tag_name"], out/name, "-R", REPO)
        assert assets(api(f"releases/{managed_id}")) == expected
        if current["tag_name"] == STAGING:
            assert not api("git/matching-refs/tags/"+TAG)
            before = api(f"releases/{CONFIG['old_id']}")
            assert before["draft"] and before["target_commitish"] == CONFIG["old_sha"]
            if before["tag_name"] == TAG:
                gh("api", "--method", "PATCH", f"repos/{REPO}/releases/{before['id']}",
                   "-f", "tag_name="+ARCHIVE, "-f", "name=Archived Beta 11 before workspace pages (draft)", "--jq", ".id")
            assert api(f"releases/{before['id']}")["tag_name"] == ARCHIVE
            gh("api", "--method", "PATCH", f"repos/{REPO}/releases/{managed_id}", "-f", "tag_name="+TAG, "--jq", ".id")
        draft = api(f"releases/{managed_id}")
        assert draft["draft"] and draft["tag_name"] == TAG and draft["target_commitish"] == SHA
        assert assets(draft) == expected
        gh("release", "edit", TAG, "-R", REPO, "--draft=false", "--prerelease", "--latest=false")
    live = api(f"releases/{managed_id}")
    assert not live["draft"] and live["prerelease"] and live["tag_name"] == TAG
    assert assets(live) == expected and api("git/ref/tags/"+TAG)["object"]["sha"] == SHA
    print(f"Published {live['html_url']} with {len(expected)} verified assets.")
