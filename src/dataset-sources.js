export const FIGSHARE_PROXY_ORIGIN = "https://deep-figshare-proxy.ludhovik-research.workers.dev";

export function normaliseExternalDatasetReference(path) {
  const raw = String(path || "").trim();
  if (/^(figshare|zenodo):[^/]+(?:\/.*)?$/i.test(raw)) return raw;

  const figshareApi = raw.match(
    /(?:api\.figshare\.com\/(?:v2\/articles|v3\/items)\/|figshare\.com\/ndownloader\/articles\/)(\d+)(?:\/versions\/(\d+))?/i
  );
  const figshareWeb = !figshareApi && raw.match(
    /figshare\.com\/(?:articles|items)\/(?:[^/?#]+\/)*?(\d+)(?:\/(\d+))?\/?(?:[?#]|$)/i
  );
  const figshareDoi = !figshareApi && !figshareWeb && raw.match(
    /10\.6084\/m9\.figshare\.(\d+)(?:\.v(\d+))?/i
  );
  const figshare = figshareApi || figshareWeb || figshareDoi;
  if (figshare) return figshare[2] ? `figshare:${figshare[1]}.v${figshare[2]}` : `figshare:${figshare[1]}`;

  const zenodo = raw.match(/zenodo\.org\/(?:api\/)?records\/(\d+)/i)
    || raw.match(/10\.5281\/zenodo\.(\d+)/i);
  if (zenodo) return `zenodo:${zenodo[1]}`;

  return raw;
}

export function normaliseDatasetRoot(path, { defaultRoot = "/data", appBaseUrl = null } = {}) {
  let raw = String(path || defaultRoot).trim();
  if (!raw) return defaultRoot;
  raw = normaliseExternalDatasetReference(raw);

  if (/^(figshare|zenodo):[^/]+(?:\/.*)?$/i.test(raw)) return raw;

  if (/^fsdir:[^/]+(?:\/.*)?$/i.test(raw)) {
    return raw.replace(/\\/g, "/").replace(/\/+$/, "");
  }

  raw = raw.replace(/\\/g, "/");

  if (/^https?:\/\//i.test(raw)) return raw.replace(/\/+$/, "");
  if (/^\.{1,2}\//.test(raw) && appBaseUrl) {
    return new URL(raw, appBaseUrl).toString().replace(/\/+$/, "");
  }

  // Local absolute paths use a synthetic localfs: root. Vite serves them via
  // the localhost middleware in vite.config.js. This is more reliable on
  // Windows than Vite's internal /@fs/ route and also works in preview mode.
  if (/^localfs:/i.test(raw)) {
    return `localfs:${raw.replace(/^localfs:/i, "").replace(/\/+$/, "")}`;
  }

  // Backward compatibility with roots saved by older viewer versions.
  if (raw.startsWith("/@fs/")) {
    return `localfs:${raw.slice(5).replace(/\/+$/, "")}`;
  }

  const wasFileUrl = /^file:/i.test(raw);
  if (/^file:\/\/\/?[A-Za-z]:\//i.test(raw)) {
    raw = raw.replace(/^file:\/\/\/?/i, "");
  } else if (/^file:\/\//i.test(raw)) {
    raw = raw.replace(/^file:\/\/\/?/i, "/");
  } else if (/^file:\//i.test(raw)) {
    raw = raw.replace(/^file:/i, "");
  }

  if (/^[A-Za-z]:\//.test(raw)) {
    return `localfs:${raw.replace(/\/+$/, "")}`;
  }
  if (wasFileUrl && raw.startsWith("/")) {
    return `localfs:${raw.replace(/\/+$/, "")}`;
  }

  let p = raw.replace(/^public\//, "");
  p = p.replace(/\/+$/, "");
  if (!p) return defaultRoot;
  if (!p.startsWith("/")) p = `/${p}`;
  return p;
}

export function parseLocalFilesystemPath(path) {
  const raw = String(path || "");
  if (!/^localfs:/i.test(raw)) return null;
  const absolutePath = raw.replace(/^localfs:/i, "");
  return absolutePath || null;
}

export function encodeLocalFilesystemPath(path) {
  const bytes = new TextEncoder().encode(String(path || ""));
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

export function parseFolderSourcePath(path) {
  const match = String(path || "").match(/^fsdir:([^/]+)(?:\/(.*))?$/i);
  if (!match) return null;
  return {
    role: match[1].toLowerCase(),
    relativePath: String(match[2] || "").replace(/^\/+|\/+$/g, ""),
  };
}

export async function fileFromDirectoryHandle(directoryHandle, relativePath) {
  const parts = String(relativePath || "").split("/").filter(Boolean);
  if (parts.length === 0) throw new Error("No file path was supplied.");

  let current = directoryHandle;
  for (let i = 0; i < parts.length - 1; i++) {
    current = await current.getDirectoryHandle(parts[i]);
  }
  const fileHandle = await current.getFileHandle(parts[parts.length - 1]);
  return await fileHandle.getFile();
}

export function normaliseRepositoryPath(path) {
  return String(path || "")
    .replace(/\\/g, "/")
    .replace(/^\/+|\/+$/g, "")
    .replace(/^(?:\.\/)+/, "")
    .replace(/\/+/g, "/");
}

export function stripRepositoryDatasetPrefix(entries) {
  // Preserve full paths. A sequence or user-supplied root may still contain
  // the uploaded folder name even after automatic dataset-root discovery.
  const files = new Map();
  for (const [name, url] of entries) {
    const path = normaliseRepositoryPath(name);
    if (!path || !url) continue;
    if (files.has(path) && files.get(path) !== url) {
      throw new Error(`Repository contains conflicting files at ${path}; folder paths must be preserved on upload.`);
    }
    files.set(path, url);
  }
  if (files.has("sequence.json")) return [...files];
  if (files.has("metadata.json")) {
    // Updating a folder-uploaded record via API or single-file web upload can
    // place metadata.json at the record root while leaving untouched files in
    // one original subfolder. Alias those files into the root only when no
    // nested dataset manifests exist and every non-root file shares a prefix.
    const nonRoot = [...files.entries()].filter(([path]) => path.includes("/"));
    if (nonRoot.length === 0) return [...files];
    if (nonRoot.some(([path]) => /\/(?:sequence|metadata)\.json$/.test(path))) return [...files];
    const dirLists = nonRoot.map(([path]) => path.split("/").slice(0, -1));
    let commonLen = dirLists[0].length;
    for (let i = 1; i < dirLists.length && commonLen > 0; i++) {
      let k = 0;
      while (k < commonLen && k < dirLists[i].length && dirLists[i][k] === dirLists[0][k]) k++;
      commonLen = k;
    }
    if (commonLen === 0) return [...files];
    const prefix = `${dirLists[0].slice(0, commonLen).join("/")}/`;
    const aliases = [];
    const seenAliases = new Set();
    for (const [path, url] of nonRoot) {
      const rel = path.slice(prefix.length);
      if (!rel || files.has(rel) || seenAliases.has(rel)) continue;
      seenAliases.add(rel);
      aliases.push([rel, url]);
    }
    return [...files, ...aliases];
  }
  const roots = [...new Set([...files.keys()]
    .filter(path => /\/(?:sequence|metadata)\.json$/.test(path))
    .map(path => path.slice(0, path.lastIndexOf("/"))))];
  const topRoots = roots.filter(root => !roots.some(other => root !== other && root.startsWith(`${other}/`)));
  // Never pick an arbitrary dataset or flatten several frames into one.
  if (topRoots.length !== 1) return [...files];
  const prefix = `${topRoots[0]}/`;
  const relative = [...files].filter(([path]) => path.startsWith(prefix))
    .map(([path, url]) => [path.slice(prefix.length), url]);
  return [...files, ...relative];
}

export function parseFigshareRecordSpec(articleId) {
  const versionMatch = String(articleId || "").match(/^(\d+)(?:\.v(\d+))?$/i);
  const id = versionMatch?.[1] || String(articleId || "");
  const version = versionMatch?.[2] || null;
  const apiPath = version ? `${id}/versions/${version}` : id;
  return { id, version, apiPath };
}

function isDirectCorsOrNetworkError(error) {
  return error?.name === "TypeError"
    || String(error?.message || "").startsWith("Network request failed for ");
}

export function createRemoteRepositoryClient({
  fetchWithTimeout,
  readDatasetResponse,
  releaseDatasetResponse,
  jsonCache = null,
  indexCache = new Map(),
  proxyOrigin = FIGSHARE_PROXY_ORIGIN,
  setTimeoutFn = (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeoutFn = (id) => globalThis.clearTimeout(id),
}) {
  let preferFigshareFileProxy = false;

  function resetFileProxyPreference() {
    preferFigshareFileProxy = false;
  }

  function refreshLookup(rootPath) {
    const match = String(rootPath).match(/^(figshare|zenodo):([^/]+)(?:\/|$)/i);
    if (!match) return;
    const key = `${match[1].toLowerCase()}:${match[2]}`;
    indexCache.delete(key);
    // Reopening a moved dataset must read its current sequence and metadata.
    if (jsonCache) {
      for (const path of jsonCache.keys()) {
        if (path.startsWith(`${key}/`)) jsonCache.delete(path);
      }
    }
  }

  async function waitRetryDelay(signal, delayMs = 500) {
    await new Promise((resolve, reject) => {
      if (signal?.aborted) { reject(signal.reason); return; }
      const abort = () => {
        clearTimeoutFn(timer);
        reject(signal.reason);
      };
      const timer = setTimeoutFn(() => {
        signal?.removeEventListener("abort", abort);
        resolve();
      }, delayMs);
      signal?.addEventListener("abort", abort, { once: true });
    });
  }

  async function buildFigshareIndex(articleId, options = {}) {
    // Like Zenodo, try Figshare's public API from the browser first (v3 items,
    // with a single retry on transient failure and a v2 articles fallback).
    // Some networks block workers.dev even when Figshare itself is reachable;
    // keep the record proxy as a final fallback for CORS/network failures.
    const { apiPath } = parseFigshareRecordSpec(articleId);
    const routes = [
      { label: "Direct v3 API", url: `https://api.figshare.com/v3/items/${apiPath}`, isDirect: true, isRetry: false },
      { label: "Direct v3 API retry", url: `https://api.figshare.com/v3/items/${apiPath}`, isDirect: true, isRetry: true },
      { label: "Direct v2 API fallback", url: `https://api.figshare.com/v2/articles/${apiPath}`, isDirect: true, isRetry: false },
      { label: "Proxy fallback", url: `${proxyOrigin}/figshare/articles/${apiPath}`, isDirect: false, isRetry: false },
    ];
    let record;
    let retryDirect = false;
    const failures = [];
    for (let attempt = 0; attempt < routes.length; attempt++) {
      const route = routes[attempt];
      if (route.isRetry && !retryDirect) continue;
      try {
        if (route.isRetry) {
          // A second user-initiated load can succeed after a transient failure.
          // Retry once here instead, before depending on a fallback or blocked proxy.
          await waitRetryDelay(options.signal, 500);
        }
        const timeoutMs = route.isDirect ? Math.min(options.timeoutMs ?? 15000, 15000) : options.timeoutMs;
        const response = await fetchWithTimeout(route.url, {
          signal: options.signal, cache: options.cache ?? "no-store",
        }, timeoutMs);
        if (!response.ok) {
          releaseDatasetResponse(response);
          throw Object.assign(new Error(`HTTP ${response.status}`), {
            retryable: response.status === 408 || response.status >= 500,
          });
        }
        record = await readDatasetResponse(response, "json");
        if (!Array.isArray(record?.files)) throw new Error("Record response has no file list.");
        break;
      } catch (error) {
        // Cancellation must not start another request, including cancellation
        // from the progress panel while reading the response body.
        if (options.signal?.aborted || error?.name === "AbortError") throw error;
        if (attempt === 0) {
          retryDirect = error?.retryable === true
            || ["TypeError", "NetworkError", "TimeoutError"].includes(error?.name)
            || String(error?.message || "").startsWith("Network request failed for ");
        }
        failures.push(`${route.label} (${route.url}): ${error?.message || error}`);
        if (attempt === routes.length - 1) {
          const combined = new Error(`Figshare record ${articleId} could not be read. ${failures.join("; ")}`);
          if (error?.name === "TimeoutError") combined.name = "TimeoutError";
          throw combined;
        }
      }
    }
    const folders = record.folder_structure || {};
    const entries = (record.files || []).map((file) => {
      const folder = normaliseRepositoryPath(folders[String(file.id)] || folders[file.id] || "");
      const name = normaliseRepositoryPath(file.name);
      // Some uploads include the relative path in the filename as well as in
      // folder_structure. Do not prepend that directory a second time.
      const entryPath = folder && !name.startsWith(`${folder}/`) ? `${folder}/${name}` : name;
      return [entryPath, file.download_url && { url: file.download_url, id: file.is_link_only ? null : file.id }];
    });
    return new Map(stripRepositoryDatasetPrefix(entries));
  }

  async function buildZenodoIndex(recordId, options = {}) {
    const response = await fetchWithTimeout(
      `https://zenodo.org/api/records/${recordId}`,
      { signal: options.signal, cache: options.cache }, options.timeoutMs
    );
    if (!response.ok) {
      releaseDatasetResponse(response);
      throw new Error(`Zenodo record ${recordId} returned HTTP ${response.status}.`);
    }
    const record = await readDatasetResponse(response, "json");
    const entries = (record.files || []).map((file) => [
      normaliseRepositoryPath(file.key),
      file.links?.content || file.links?.self,
    ]).filter(([, url]) => Boolean(url));
    return new Map(stripRepositoryDatasetPrefix(entries));
  }

  // Figshare may redirect a public download to a signed storage URL without
  // browser CORS permission. The worker needs only the public file ID.
  // Once a direct browser download fails CORS and the proxy succeeds, remember
  // that preference for the session to avoid repeating failed CORS round-trips.
  async function fetchFigshareFile(file, options = {}) {
    const init = { signal: options.signal, cache: options.cache };
    const canFallback = /^[0-9]+$/.test(String(file.id));
    const proxy = canFallback ? `${proxyOrigin}/figshare/files/${file.id}` : null;

    if (preferFigshareFileProxy && proxy) {
      try {
        const response = await fetchWithTimeout(proxy, init, options.timeoutMs);
        if (response.ok) return response;
        releaseDatasetResponse(response);
        throw new Error(`HTTP ${response.status}`);
      } catch (proxyError) {
        if (options.signal?.aborted) throw options.signal.reason;
        if (proxyError?.name === "AbortError") throw proxyError;
        preferFigshareFileProxy = false;
        try {
          const directResponse = await fetchWithTimeout(file.url, init, options.timeoutMs);
          if (directResponse.ok) return directResponse;
          releaseDatasetResponse(directResponse);
          throw new Error(`HTTP ${directResponse.status}`);
        } catch (directError) {
          if (options.signal?.aborted) throw options.signal.reason;
          if (directError?.name === "AbortError") throw directError;
          throw new Error(`File proxy (${proxy}): ${proxyError.message}; direct file (${file.url}): ${directError.message}`);
        }
      }
    }

    try {
      const response = await fetchWithTimeout(file.url, init, options.timeoutMs);
      if (response.ok || !canFallback || !(response.status === 403 || response.status === 429 || response.status >= 500)) {
        return response;
      }
      releaseDatasetResponse(response);
      throw new Error(`HTTP ${response.status}`);
    } catch (direct) {
      if (options.signal?.aborted) throw options.signal.reason;
      if (direct?.name === "AbortError" || !canFallback) throw direct;
      try {
        const response = await fetchWithTimeout(proxy, init, options.timeoutMs);
        if (response.ok) {
          if (isDirectCorsOrNetworkError(direct)) preferFigshareFileProxy = true;
          return response;
        }
        releaseDatasetResponse(response);
        throw new Error(`HTTP ${response.status}`);
      } catch (fallback) {
        if (options.signal?.aborted) throw options.signal.reason;
        if (fallback?.name === "AbortError") throw fallback;
        throw new Error(`Direct file (${file.url}): ${direct.message}; file proxy (${proxy}): ${fallback.message}`);
      }
    }
  }

  async function fetchResource(path, options = {}) {
    const match = String(path || "").match(/^(figshare|zenodo):([^/]+)(?:\/(.*))?$/i);
    if (!match) return null;

    const provider = match[1].toLowerCase();
    const recordId = match[2];
    const relativePath = normaliseRepositoryPath(match[3]);
    const cacheKey = `${provider}:${recordId}`;

    const previousIndexPromise = indexCache.get(cacheKey);
    let indexPromise = previousIndexPromise;
    // Replacing a published file can change its download ID. An uncached view
    // read must refresh the record's file list as well as the file contents.
    if (!indexPromise || options.cache === "no-store") {
      indexPromise = provider === "figshare"
        ? buildFigshareIndex(recordId, options)
        : buildZenodoIndex(recordId, options);
      indexCache.set(cacheKey, indexPromise);
    }

    let indexResolved = false;
    try {
      const index = await indexPromise;
      indexResolved = true;
      const file = index.get(relativePath);
      if (!file) {
        return new Response(`${relativePath} is not present in ${provider} record ${recordId}.`, {
          status: 404,
          statusText: "Not Found",
        });
      }
      if (provider === "figshare") return await fetchFigshareFile(file, options);
      return await fetchWithTimeout(file, { signal: options.signal, cache: options.cache }, options.timeoutMs);
    } catch (error) {
      // Keep a valid file list on a download failure. A late failed lookup must
      // not evict a newer index; a failed optional refresh can reuse the old one.
      if (!indexResolved && indexCache.get(cacheKey) === indexPromise) {
        indexCache.delete(cacheKey);
        if (previousIndexPromise && previousIndexPromise !== indexPromise) {
          previousIndexPromise.then(() => {
            if (!indexCache.has(cacheKey)) {
              indexCache.set(cacheKey, previousIndexPromise);
            }
          }, () => {});
        }
      }
      if (error?.name === "AbortError" || error?.name === "TimeoutError") throw error;
      return Object.assign(new Response(error?.message || "Remote dataset lookup failed.", {
        status: 502,
        statusText: "Remote dataset lookup failed",
      }), { deepDatasetError: error?.message || "Remote dataset lookup failed." });
    }
  }

  return {
    indexCache,
    refreshLookup,
    buildFigshareIndex,
    buildZenodoIndex,
    fetchFigshareFile,
    fetchResource,
    resetFileProxyPreference,
    get preferFigshareFileProxy() { return preferFigshareFileProxy; },
  };
}
