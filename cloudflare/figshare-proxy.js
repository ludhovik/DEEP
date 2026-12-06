function corsHeaders(origin) {
  const allowed = origin === "https://ludhovik.github.io" ||
    /^http:\/\/(?:localhost|127\.0\.0\.1):\d+$/.test(origin);
  return new Headers({
    ...(allowed ? { "Access-Control-Allow-Origin": origin } : {}),
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "86400",
    "Cache-Control": "no-store",
    "Vary": "Origin",
  });
}

// Only follow redirects issued by the public file service to HTTPS download
// hosts. Never take a destination URL or credentials from the caller.
function downloadHost(url) {
  if (url.protocol !== "https:" || url.username || url.password || url.port) return false;
  return /(^|\.)(figshare\.com|figstatic\.com|r2\.cloudflarestorage\.com)$/.test(url.hostname)
    || /(^|\.)s3(?:[.-][a-z0-9-]+)*\.amazonaws\.com$/.test(url.hostname);
}

async function publicFile(id, signal) {
  let url = new URL(`https://ndownloader.figshare.com/files/${id}`);
  for (let hop = 0; hop <= 5; hop++) {
    const response = await fetch(url.href, { redirect: "manual", cache: "no-store", signal });
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    const location = response.headers.get("Location");
    await response.body?.cancel();
    if (!location) break;
    url = new URL(location, url);
    if (!downloadHost(url)) break;
  }
  throw new Error("Unsupported Figshare download redirect");
}

async function publicRecord(id, version, signal) {
  const apiPath = version ? `${id}/versions/${version}` : id;
  const primaryUrl = `https://api.figshare.com/v3/items/${apiPath}`;
  const fallbackUrl = `https://api.figshare.com/v2/articles/${apiPath}`;
  const init = { headers: { Accept: "application/json" }, cache: "no-store", signal };
  try {
    const upstream = await fetch(primaryUrl, init);
    if (upstream.ok || ![410, 501, 502, 503, 504].includes(upstream.status)) return upstream;
    await upstream.body?.cancel();
  } catch (err) {
    if (signal?.aborted || err?.name === "AbortError") throw err;
  }
  return await fetch(fallbackUrl, init);
}

export default {
  async fetch(request) {
    const headers = corsHeaders(request.headers.get("Origin") || "");
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
    if (request.method !== "GET") return new Response("Method not allowed", { status: 405, headers });

    const match = new URL(request.url).pathname.match(/^\/figshare\/(articles|items|files)\/([0-9]+)(?:\/versions\/([0-9]+))?\/?$/);
    if (!match || (match[1] === "files" && match[3])) {
      return new Response("Use /figshare/items/ID[/versions/V], /figshare/articles/ID[/versions/V], or /figshare/files/ID", { status: 404, headers });
    }
    const [, route, id, version] = match;
    try {
      const file = route === "files";
      const upstream = file
        ? await publicFile(id, request.signal)
        : await publicRecord(id, version, request.signal);
      if (file) {
        // Serve public uploads as downloads even if a file contains HTML.
        headers.set("Content-Type", "application/octet-stream");
        headers.set("Content-Disposition", "attachment");
        headers.set("X-Content-Type-Options", "nosniff");
        if (upstream.ok) headers.set("Cache-Control", "public, max-age=86400, immutable");
        const length = upstream.headers.get("Content-Length");
        if (length && !upstream.headers.has("Content-Encoding")) headers.set("Content-Length", length);
      } else {
        headers.set("Content-Type", upstream.headers.get("Content-Type") || "application/json");
      }
      return new Response(upstream.body, { status: upstream.status, statusText: upstream.statusText, headers });
    } catch {
      return new Response("Could not retrieve the public Figshare " + (route === "files" ? "file" : "record"),
        { status: 502, headers });
    }
  },
};
