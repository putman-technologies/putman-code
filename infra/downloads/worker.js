// Serves https://downloads.putmantech.com from the private R2 bucket `putman-downloads`.
// See README.md for the layout.

const APPS = { stoke: "Stoke", putmansmooth: "PutmanSmooth" };
const TYPES = {
  json: "application/json; charset=utf-8",
  sig: "application/octet-stream",
  yml: "text/yaml; charset=utf-8",
  apk: "application/vnd.android.package-archive",
  dmg: "application/x-apple-diskimage",
  zip: "application/zip",
  gz: "application/gzip",
};

const escapeHtml = (text) =>
  String(text).replace(
    /[&<>"]/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c],
  );

const plain = (status, text, headers = {}) =>
  new Response(text, {
    status,
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
      ...headers,
    },
  });

/** One byte range of a `size`-byte file: null for the whole file, or "unsatisfiable". */
export function parseRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header?.trim() ?? "");
  if (!match || (match[1] === "" && match[2] === "")) return null;
  if (match[1] === "") {
    const length = Math.min(Number(match[2]), size);
    return length === 0 ? "unsatisfiable" : { offset: size - length, length };
  }
  const offset = Number(match[1]);
  const end = match[2] === "" ? size - 1 : Math.min(Number(match[2]), size - 1);
  if (match[2] !== "" && Number(match[2]) < offset) return null;
  return offset >= size ? "unsatisfiable" : { offset, length: end - offset + 1 };
}

async function serveFile(request, env, key) {
  const head = await env.DOWNLOADS.head(key);
  if (!head) return plain(404, "Not found\n");
  const name = key.slice(key.lastIndexOf("/") + 1);
  const type = TYPES[name.slice(name.lastIndexOf(".") + 1)];
  const text = /\.(json|yml)$|^SHA256SUMS$/.test(name);
  const headers = {
    "accept-ranges": "bytes",
    "access-control-allow-origin": "*",
    // A release's own folder never changes; the files beside it name the newest release.
    "cache-control":
      key.split("/").length > 2 ? "public, max-age=31536000, immutable" : "public, max-age=60",
    "content-type": type ?? (text ? "text/plain; charset=utf-8" : "application/octet-stream"),
    etag: head.httpEtag,
    "last-modified": head.uploaded.toUTCString(),
    "x-content-type-options": "nosniff",
    ...(text ? {} : { "content-disposition": `attachment; filename="${name}"` }),
  };
  const known = request.headers.get("if-none-match");
  if (known?.split(",").some((tag) => tag.trim().replace(/^W\//, "") === head.httpEtag)) {
    return new Response(null, { status: 304, headers });
  }
  const ifRange = request.headers.get("if-range");
  const range =
    ifRange && ifRange !== head.httpEtag
      ? null
      : parseRange(request.headers.get("range"), head.size);
  if (range === "unsatisfiable") {
    return plain(416, "Range not satisfiable\n", { "content-range": `bytes */${head.size}` });
  }
  headers["content-length"] = String(range ? range.length : head.size);
  if (range) {
    headers["content-range"] =
      `bytes ${range.offset}-${range.offset + range.length - 1}/${head.size}`;
  }
  const status = range ? 206 : 200;
  if (request.method === "HEAD") return new Response(null, { status, headers });
  // The size and tag above must describe the bytes sent, so a file replaced in between is refused.
  const object = await env.DOWNLOADS.get(key, {
    onlyIf: { etagMatches: head.etag },
    ...(range ? { range } : {}),
  });
  if (!object?.body) return plain(503, "The file changed. Try again.\n", { "retry-after": "1" });
  return new Response(object.body, { status, headers });
}

// The steps in docs/user/install.md.
const LINUX_SERVER = `<h2 id="linux-server">Stoke on a Linux server</h2>
<p>The easiest way is the desktop app: <b>Settings → Environments → Add environment → SSH</b>. To install by hand, use a version listed below. Update later with <code>t3 update</code>.</p>
<pre>version="&lt;version without the leading v&gt;"
arch=x64 # or arm64
dir="$HOME/.putman-code/runtime/versions/$version"
mkdir -p "$dir"
curl -fsSL "https://downloads.putmantech.com/stoke/v$version/t3-$version-linux-$arch.tar.gz" \\
  | tar -xz -C "$dir" --strip-components=1
"$dir/t3" install</pre>`;

const sizeText = (bytes) =>
  bytes >= 1e6 ? `${(bytes / 1e6).toFixed(0)} MB` : `${Math.ceil(bytes / 1e3)} KB`;

function releaseHtml(release, heading) {
  const files = (release.assets ?? [])
    .map(
      (asset) =>
        `<li><a href="${escapeHtml(asset.browser_download_url)}">${escapeHtml(asset.name)}</a> <small>${sizeText(asset.size)}</small></li>`,
    )
    .join("");
  const notes = release.body ? `<pre>${escapeHtml(release.body)}</pre>` : "";
  return `${heading}<p><small>${escapeHtml(release.published_at.slice(0, 10))}${release.prerelease ? " · beta" : ""}</small></p><ul>${files}</ul>${notes}`;
}

const page = (title, body) =>
  new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title><style>:root{color-scheme:light dark}body{font:16px/1.5 system-ui,sans-serif;max-width:46rem;margin:2rem auto;padding:0 1rem}pre{white-space:pre-wrap;overflow-wrap:anywhere;font:14px/1.5 ui-monospace,monospace}li{overflow-wrap:anywhere}</style><main>${body}</main></html>`,
    {
      headers: {
        "cache-control": "public, max-age=60",
        "content-security-policy":
          "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
        "content-type": "text/html; charset=utf-8",
        "x-content-type-options": "nosniff",
      },
    },
  );

async function servePage(env, app, tag) {
  const index = await env.DOWNLOADS.get(`${app}/releases.json`);
  const releases = index ? await index.json() : [];
  if (tag) {
    const release = releases.find((candidate) => candidate.tag_name === tag);
    if (!release) return plain(404, "Not found\n");
    return page(
      release.name,
      `<p><a href="/${app}/">All ${APPS[app]} downloads</a></p>${releaseHtml(release, `<h1>${escapeHtml(release.name)}</h1>`)}`,
    );
  }
  const list = releases
    .map((release) =>
      releaseHtml(
        release,
        `<h2><a href="/${app}/${encodeURIComponent(release.tag_name)}/">${escapeHtml(release.name)}</a></h2>`,
      ),
    )
    .join("");
  return page(
    `${APPS[app]} downloads`,
    `<h1>${APPS[app]} downloads</h1>${app === "stoke" ? LINUX_SERVER : ""}${list || "<p>Nothing is published yet.</p>"}`,
  );
}

export default {
  async fetch(request, env) {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return plain(405, "Method not allowed\n", { allow: "GET, HEAD" });
    }
    const url = new URL(request.url);
    let path;
    try {
      path = decodeURIComponent(url.pathname);
    } catch {
      return plain(400, "Bad request\n");
    }
    const [, app, ...rest] = path.split("/");
    if (!Object.hasOwn(APPS, app)) return plain(404, "Not found\n");
    if (rest.length === 0) return Response.redirect(`${url.origin}/${app}/`, 301);
    if (rest.at(-1) === "" && rest.length <= 2)
      return servePage(env, app, rest.length === 2 ? rest[0] : "");
    return serveFile(request, env, path.slice(1));
  },
};
