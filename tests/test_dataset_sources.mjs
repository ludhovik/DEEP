import assert from "node:assert/strict";
import test from "node:test";
import {
  FIGSHARE_PROXY_ORIGIN,
  normaliseExternalDatasetReference,
  normaliseDatasetRoot,
  parseLocalFilesystemPath,
  encodeLocalFilesystemPath,
  parseFolderSourcePath,
  normaliseRepositoryPath,
  stripRepositoryDatasetPrefix,
  parseFigshareRecordSpec,
  createRemoteRepositoryClient,
} from "../src/dataset-sources.js";

test("normaliseExternalDatasetReference supports Figshare API v3, v2, web items/articles, DOIs, and Zenodo", () => {
  assert.equal(normaliseExternalDatasetReference("https://api.figshare.com/v3/items/34718742"), "figshare:34718742");
  assert.equal(normaliseExternalDatasetReference("https://api.figshare.com/v3/items/34718742/versions/4"), "figshare:34718742.v4");
  assert.equal(normaliseExternalDatasetReference("https://figshare.com/items/34718742"), "figshare:34718742");
  assert.equal(normaliseExternalDatasetReference("https://figshare.com/items/34718742/3"), "figshare:34718742.v3");
  assert.equal(normaliseExternalDatasetReference("https://api.figshare.com/v2/articles/34718712/versions/2"), "figshare:34718712.v2");
  assert.equal(normaliseExternalDatasetReference("https://figshare.com/articles/dataset/Core_Run/34718712/3"), "figshare:34718712.v3");
  assert.equal(normaliseExternalDatasetReference("https://doi.org/10.6084/m9.figshare.34718712.v2"), "figshare:34718712.v2");
  assert.equal(normaliseExternalDatasetReference("https://doi.org/10.6084/m9.figshare.34718586"), "figshare:34718586");
  assert.equal(normaliseExternalDatasetReference("https://zenodo.org/records/1234567"), "zenodo:1234567");
  assert.equal(normaliseExternalDatasetReference("https://doi.org/10.5281/zenodo.1234567"), "zenodo:1234567");
  assert.equal(normaliseExternalDatasetReference("figshare:34718712/sub"), "figshare:34718712/sub");
});

test("normaliseDatasetRoot and path helpers handle local, folder, relative, and remote roots", () => {
  assert.equal(normaliseDatasetRoot("C:\\runs\\dc08\\"), "localfs:C:/runs/dc08");
  assert.equal(normaliseDatasetRoot("file:///tmp/run/"), "localfs:/tmp/run");
  assert.equal(normaliseDatasetRoot("file:///C:/runs/dc08/"), "localfs:C:/runs/dc08");
  assert.equal(normaliseDatasetRoot("/@fs/C:/runs/dc08/"), "localfs:C:/runs/dc08");
  assert.equal(normaliseDatasetRoot("/@fs//tmp/run/"), "localfs:/tmp/run");
  assert.equal(normaliseDatasetRoot("public/data_dc08/"), "/data_dc08");
  assert.equal(normaliseDatasetRoot("./data/", { appBaseUrl: new URL("https://example.org/DEEP/") }), "https://example.org/DEEP/data");
  assert.equal(parseLocalFilesystemPath("localfs:/tmp/run"), "/tmp/run");
  assert.equal(parseLocalFilesystemPath("/data"), null);
  assert.ok(/^[A-Za-z0-9_-]+$/.test(encodeLocalFilesystemPath("/tmp/my run/data")));
  assert.deepEqual(parseFolderSourcePath("fsdir:Primary/frames/0/T.f32"), { role: "primary", relativePath: "frames/0/T.f32" });
  assert.equal(normaliseRepositoryPath("./uploads\\run//T.f32/"), "uploads/run/T.f32");
  assert.deepEqual(parseFigshareRecordSpec("34718712.v4"), { id: "34718712", version: "4", apiPath: "34718712/versions/4" });
});

test("stripRepositoryDatasetPrefix recovers mixed root + single-subfolder records without breaking sequences or precedence", () => {
  const mixed = new Map(stripRepositoryDatasetPrefix([
    ["metadata.json", "meta-root"],
    ["view.DTV2", "view-root"],
    ["data_DC05_avg/view.DTV2", "view-old-subfolder"],
    ["data_DC05_avg/Br_CMB_lmax13_cmb.f32", "br-cmb"],
    ["data_DC05_avg/C_volume.f32", "c-vol"],
  ]));
  assert.equal(mixed.get("metadata.json"), "meta-root");
  assert.equal(mixed.get("view.DTV2"), "view-root", "root file takes precedence over stale subfolder copy");
  assert.equal(mixed.get("Br_CMB_lmax13_cmb.f32"), "br-cmb", "untouched subfolder file is aliased at root");
  assert.equal(mixed.get("C_volume.f32"), "c-vol");
  assert.equal(mixed.get("data_DC05_avg/Br_CMB_lmax13_cmb.f32"), "br-cmb", "original subfolder path stays addressable");

  const multiSub = new Map(stripRepositoryDatasetPrefix([
    ["metadata.json", "meta-root"],
    ["dirA/a.f32", "a"],
    ["dirB/b.f32", "b"],
  ]));
  assert.equal(multiSub.has("a.f32"), false, "multiple unrelated subfolders are not flattened");
  assert.equal(multiSub.has("b.f32"), false);

  const nestedManifest = new Map(stripRepositoryDatasetPrefix([
    ["metadata.json", "root"],
    ["other/sequence.json", "nested"],
    ["other/Br.f32", "br"],
  ]));
  assert.equal(nestedManifest.has("sequence.json"), false, "nested manifest disables mixed-folder aliasing");
  assert.equal(nestedManifest.has("Br.f32"), false);

  const rootSequence = new Map(stripRepositoryDatasetPrefix([
    ["sequence.json", "seq"],
    ["frames/0/T.f32", "t0"],
  ]));
  assert.equal(rootSequence.has("T.f32"), false, "sequence datasets never flatten frame directories");
});

test("buildFigshareIndex prefers API v3, falls back to v2 on non-retryable v3 error, and uses proxy last", async () => {
  const calls = [];
  const client = createRemoteRepositoryClient({
    fetchWithTimeout: async (url) => {
      calls.push(url);
      if (url.includes("/v3/items/")) return new Response("Gone", { status: 410 });
      if (url.includes("/v2/articles/")) {
        return Response.json({
          files: [{ id: 101, name: "metadata.json", download_url: "https://files.example/101" }],
        });
      }
      throw new Error("Should not reach proxy when v2 succeeds");
    },
    readDatasetResponse: (res, method) => res[method](),
    releaseDatasetResponse: () => {},
  });

  const index = await client.buildFigshareIndex("34718712.v3");
  assert.equal(index.get("metadata.json").id, 101);
  assert.deepEqual(calls, [
    "https://api.figshare.com/v3/items/34718712/versions/3",
    "https://api.figshare.com/v2/articles/34718712/versions/3",
  ]);
});

test("fetchFigshareFile memoizes per-session CORS proxy fallback and self-heals if proxy later fails", async () => {
  const calls = [];
  let proxyHealthy = true;
  let directAllowed = false;
  const client = createRemoteRepositoryClient({
    fetchWithTimeout: async (url) => {
      calls.push(url);
      if (url.startsWith(`${FIGSHARE_PROXY_ORIGIN}/figshare/files/`)) {
        if (!proxyHealthy) return new Response("Down", { status: 503 });
        return new Response("proxy-ok", { status: 200 });
      }
      if (!directAllowed) throw new TypeError("Failed to fetch");
      return new Response("direct-ok", { status: 200 });
    },
    readDatasetResponse: (res, method) => res[method](),
    releaseDatasetResponse: () => {},
  });

  assert.equal(client.preferFigshareFileProxy, false);
  const r1 = await client.fetchFigshareFile({ url: "https://files.example/1", id: 1 });
  assert.equal(await r1.text(), "proxy-ok");
  assert.equal(client.preferFigshareFileProxy, true);

  // Subsequent files skip the doomed direct CORS request.
  const r2 = await client.fetchFigshareFile({ url: "https://files.example/2", id: 2 });
  assert.equal(await r2.text(), "proxy-ok");
  assert.deepEqual(calls, [
    "https://files.example/1",
    `${FIGSHARE_PROXY_ORIGIN}/figshare/files/1`,
    `${FIGSHARE_PROXY_ORIGIN}/figshare/files/2`,
  ]);

  // If the proxy later fails while direct works, the client clears the preference and recovers.
  proxyHealthy = false;
  directAllowed = true;
  const r3 = await client.fetchFigshareFile({ url: "https://files.example/3", id: 3 });
  assert.equal(await r3.text(), "direct-ok");
  assert.equal(client.preferFigshareFileProxy, false);

  // Non-CORS HTTP 403 falls back to proxy once without permanently setting preferFigshareFileProxy.
  proxyHealthy = true;
  const calls403 = [];
  const client403 = createRemoteRepositoryClient({
    fetchWithTimeout: async (url) => {
      calls403.push(url);
      if (url.startsWith("https://files.example/")) return new Response("Forbidden", { status: 403 });
      return new Response("proxy-403-ok", { status: 200 });
    },
    readDatasetResponse: (res, method) => res[method](),
    releaseDatasetResponse: () => {},
  });
  const r403 = await client403.fetchFigshareFile({ url: "https://files.example/9", id: 9 });
  assert.equal(await r403.text(), "proxy-403-ok");
  assert.equal(client403.preferFigshareFileProxy, false);
  assert.equal(calls403.length, 2);
});
