import assert from "node:assert/strict";
import test from "node:test";
import worker from "../cloudflare/figshare-proxy.js";

const origin = "https://ludhovik.github.io";
const recordUrl = "https://deep-figshare-proxy.ludhovik-research.workers.dev/figshare/articles/33455986";
const itemUrl = "https://deep-figshare-proxy.ludhovik-research.workers.dev/figshare/items/33455986";

test("Figshare record replacements bypass edge caches, prefer API v3, and are not cached by the browser", async (t) => {
  let revision = 1;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, "https://api.figshare.com/v3/items/33455986");
    assert.equal(options.cache, "no-store");
    assert.equal(options.cf?.cacheEverything, undefined);
    return Response.json({ version: revision }, { headers: { "Cache-Control": "public, max-age=3600" } });
  });
  for (const [idx, route] of [recordUrl, itemUrl].entries()) {
    revision = idx + 1;
    const response = await worker.fetch(new Request(route, { headers: { Origin: origin } }));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.equal(response.headers.get("Access-Control-Allow-Origin"), origin);
    assert.equal((await response.json()).version, revision);
  }
});

test("proxy falls back to API v2 when API v3 returns 410, 5xx, or a network error", async (t) => {
  for (const mode of [410, 503, "network"]) {
    const seen = [];
    t.mock.method(globalThis, "fetch", async (url) => {
      seen.push(url);
      if (url.includes("/v3/items/")) {
        if (mode === "network") throw new TypeError("v3 unreachable");
        return new Response("Unavailable", { status: mode });
      }
      return Response.json({ id: 33455986, version: 2, files: [] });
    });
    const response = await worker.fetch(new Request(`${itemUrl}/versions/2`, { headers: { Origin: origin } }));
    assert.equal(response.status, 200);
    assert.equal((await response.json()).version, 2);
    assert.deepEqual(seen, [
      "https://api.figshare.com/v3/items/33455986/versions/2",
      "https://api.figshare.com/v2/articles/33455986/versions/2",
    ]);
  }
});

test("proxy refresh retains read-only routes, upstream status and CORS behaviour", async (t) => {
  let requests = 0;
  t.mock.method(globalThis, "fetch", async () => {
    requests++;
    return Response.json({ message: "Not found" }, { status: 404 });
  });
  const response = await worker.fetch(new Request(recordUrl, { headers: { Origin: origin } }));
  assert.equal(response.status, 404);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), origin);
  assert.equal((await worker.fetch(new Request(recordUrl, { method: "POST" }))).status, 405);
  assert.equal((await worker.fetch(new Request(recordUrl.replace("33455986", "invalid")))).status, 404);
  const preflight = await worker.fetch(new Request(recordUrl, { method: "OPTIONS", headers: { Origin: origin } }));
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("Access-Control-Allow-Methods"), "GET, OPTIONS");
  assert.equal(requests, 1);
  const otherOrigin = await worker.fetch(new Request(recordUrl, { headers: { Origin: "https://unrelated.example" } }));
  assert.equal(otherOrigin.headers.get("Access-Control-Allow-Origin"), null);
});

test("file fallback follows Figshare's signed R2 redirect server-side and streams bytes with CORS", async (t) => {
  const route = recordUrl.replace(/articles\/\d+$/, "files/70406592");
  const storage = "https://test.r2.cloudflarestorage.com/figshare-com-storage/70406592/metadata.json?signature=test";
  const urls = [];
  let controller;
  const body = new ReadableStream({ start(c) { controller = c; } });
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    urls.push(url);
    assert.equal(opts.redirect, "manual");
    assert.equal(opts.cache, "no-store");
    assert.equal(opts.headers, undefined);
    if (urls.length === 1) return Response.redirect(storage, 302);
    return new Response(body, { headers: { "Content-Length": "4", "Set-Cookie": "irrelevant" } });
  });
  const response = await worker.fetch(new Request(route, { headers: { Origin: origin } }));
  assert.deepEqual(urls, ["https://ndownloader.figshare.com/files/70406592", storage]);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), origin);
  assert.equal(response.headers.get("Set-Cookie"), null);
  assert.equal(response.headers.get("Content-Length"), "4");
  assert.equal(response.headers.get("Cache-Control"), "public, max-age=86400, immutable");
  controller.enqueue(Uint8Array.of(0, 1, 254, 255)); controller.close();
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), Uint8Array.of(0, 1, 254, 255));
});

test("file relay rejects URL inputs and never follows an unrelated redirect", async (t) => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    return Response.redirect("https://other.example/public", 302);
  });
  assert.equal((await worker.fetch(new Request(recordUrl.replace("articles/33455986", "files/example")))).status, 404);
  const res = await worker.fetch(new Request(recordUrl.replace("articles/", "files/"), { headers: { Origin: origin } }));
  assert.equal(res.status, 502);
  assert.equal(res.headers.get("Cache-Control"), "no-store");
  assert.equal(res.headers.get("Access-Control-Allow-Origin"), origin);
  assert.equal(calls, 1);
});

test("proxy routes versioned Figshare items/articles and keeps non-OK file responses uncached", async (t) => {
  const seen = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    seen.push(url);
    if (url.includes("/versions/2")) return Response.json({ id: 33455986, version: 2, files: [] });
    return new Response("Missing", { status: 404 });
  });
  const versioned = await worker.fetch(new Request(`${recordUrl}/versions/2`, { headers: { Origin: origin } }));
  assert.equal(versioned.status, 200);
  assert.equal(versioned.headers.get("Cache-Control"), "no-store");
  assert.equal((await versioned.json()).version, 2);
  assert.equal(seen[0], "https://api.figshare.com/v3/items/33455986/versions/2");

  const versionedItem = await worker.fetch(new Request(`${itemUrl}/versions/2`, { headers: { Origin: origin } }));
  assert.equal(versionedItem.status, 200);
  assert.equal(seen[1], "https://api.figshare.com/v3/items/33455986/versions/2");

  const badFileVersion = await worker.fetch(new Request(recordUrl.replace("articles/33455986", "files/70406592/versions/2")));
  assert.equal(badFileVersion.status, 404);

  const missingFile = await worker.fetch(new Request(recordUrl.replace("articles/33455986", "files/70406592")));
  assert.equal(missingFile.status, 404);
  assert.equal(missingFile.headers.get("Cache-Control"), "no-store");
});
