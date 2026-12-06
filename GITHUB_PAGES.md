# GitHub Pages deployment

This release is designed to be used as a static website. End users do **not** need Node.js or a clone of this repository.

## One-time repository setup

1. Push this project to GitHub with the viewer project at the repository root.
2. In **Settings → Pages → Build and deployment**, choose **GitHub Actions** as the source.
3. Push to `main` (or run the `Deploy DEEPscope to GitHub Pages` workflow manually).
4. Open the URL reported by the deployment job.

The workflow in `.github/workflows/deploy-pages.yml` runs `npm ci`, builds the Vite application, uploads `dist/`, and deploys it to GitHub Pages. A companion CI workflow (`.github/workflows/ci.yml`) runs the full viewer JS test suite (`npm run test-viewer`), converter Python tests (`npm run test-converters`), and production Vite build on every push and pull request.

`vite.config.js` uses `base: "./"`, so the same build works for both:

- `https://USER.github.io/REPOSITORY/`
- a custom-domain Pages site.

## What a user does

A visitor opens the website and chooses one of three sources:

### Open local dataset folder

Choose the directory produced by one of the converters. The browser reads the selected files directly. The dataset is not uploaded to GitHub Pages or another server.

A single-frame root contains for example:

```text
viewer_data/
├── metadata.json
├── coordinates.json
├── profiles.json
├── Br_volume.f32
├── Bt_volume.f32
├── Bp_volume.f32
└── ...
```

A time sequence can be selected at its root:

```text
viewer_data/
├── sequence.json
└── frames/
    ├── state03484/
    │   ├── metadata.json
    │   └── ...
    ├── state03826/
    │   └── ...
    └── state04086/
        └── ...
```

The local-folder route uses the browser directory API when available and falls back to directory file selection (`webkitdirectory`).

### Open bundled demonstration

The `public/data/` dataset is built into the deployed website and can be used immediately.

### Load dataset from URL

Enter the URL (or Figshare/Zenodo DOI or shorthand) of a converted dataset root, or click one of the published Figshare example buttons on the launcher. Custom remote hosts must allow browser cross-origin (CORS) reads for `metadata.json`, `.f32`, and other dataset files.

The viewer can also be opened directly with shareable query parameters (or generated via **Copy link** in Quick export, **Views & comparison**, or the comparison toolbar):

```text
# Single dataset (URL, Figshare/Zenodo DOI, or shorthand)
https://USER.github.io/REPOSITORY/?dataset=figshare:ARTICLE_ID

# Two overlaid datasets (e.g., core + mantle on independent grids)
https://USER.github.io/REPOSITORY/?dataset=figshare:CORE_ID&secondary=figshare:MANTLE_ID

# Side-by-side comparison (optional layout=rows, link=0, frames=1, colours=1)
https://USER.github.io/REPOSITORY/compare.html?a=figshare:ID_A&b=figshare:ID_B
```

Local browser-selected folders stay private to your computer and are never embedded into copied links. The same CORS requirement applies to custom HTTP hosts.

## Figshare proxy

The viewer reads the record directly from Figshare's public API v3 (`/v3/items/ID`, including versioned Figshare DOIs such as `10.6084/m9.figshare.ID.v2` via `/v3/items/ID/versions/V`), falling back to `/v2/articles/ID` and then to `/figshare/articles/ID` (or `/figshare/items/ID`, plus `/versions/V`) on the Worker. For published files, it tries the direct download URL first; if a direct browser read fails due to a CORS/network error, timeout, or HTTP `403`, `429`, or `5xx`, it requests `/figshare/files/FILE_ID` from the same Worker. After a direct CORS/network block succeeds through the Worker, subsequent files in that session route straight through the Worker to avoid repeated failed CORS round-trips (automatically falling back to direct downloads if the Worker later fails). The Worker follows the Figshare storage redirect and streams the file with CORS permission for DEEPscope. It accepts numeric IDs, not arbitrary URLs.

- **Caching:** Item/article listing endpoints (`/figshare/items/*` and `/figshare/articles/*`) use `Cache-Control: no-store` so published `view.DTV2` or file-ID replacements are discovered immediately. File endpoints (`/figshare/files/*`) are immutable by numeric Figshare file ID and served with `Cache-Control: public, max-age=86400, immutable`.
- **CORS allowlist:** `cloudflare/figshare-proxy.js` allows `https://ludhovik.github.io` plus `localhost` / `127.0.0.1` origins. If you deploy DEEPscope on a fork or custom domain, add that origin to `ALLOWED_ORIGINS` before deploying your own Worker.

A GitHub Pages deployment updates this direct-first viewer behaviour; deploy Worker changes separately from the repository root:

```bash
npx wrangler deploy --config cloudflare/wrangler.jsonc
```

The configuration targets the `deep-figshare-proxy` Worker and pins a compatibility date that supports [`cache: "no-store"`](https://developers.cloudflare.com/changelog/post/2024-11-11-cache-no-store/). To check the file route from a terminal, use a current metadata file ID, for example:

```bash
curl -fsS -D - -o /dev/null -H 'Origin: https://YOUR-USER.github.io' \
  https://YOUR-WORKER.workers.dev/figshare/files/FILE_ID
```

Expect HTTP 200 and `Access-Control-Allow-Origin: https://YOUR-USER.github.io`.

After updating both deployments, refresh DEEPscope once to load the new code. Subsequent saved-view updates need only be published and the dataset reopened. Use the exact filename `view.DTV2`; a sequence-root view beside `sequence.json` takes precedence over its initial frame's view.

## Privacy model

The geometry Web Worker is a static JavaScript asset emitted into `dist/assets/`
by Vite and runs on the visitor's computer. Deploy the complete `dist/` through
the existing Pages workflow. It requires no extra Cloudflare Worker, subscription,
server or dataset upload.

For **Open local dataset folder**, the website receives no simulation files. The browser grants the page read access only to the directory explicitly selected by the user. Data are decoded locally into browser memory for visualization.

## Cloudflare proxy capacity

As checked on 7 September 2026, Workers Free permits 100 Workers per account,
sharing 100,000 incoming requests daily, resetting at midnight UTC. The CPU
allowance is 10 ms per request and isolate memory is 128 MB; waiting for network
I/O does not consume CPU time. See [Cloudflare's current limits](https://developers.cloudflare.com/workers/platform/limits/).

The proxy streams record listings and any files for which the direct browser fetch fails. Cloudflare
does not add a separate Workers bandwidth charge; request/runtime limits still
apply. See [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/).

Check actual request totals, CPU and errors in **Workers & Pages →
deep-figshare-proxy → Metrics**, selecting the last 24 hours. Another Worker
shares the account quota. See [metrics instructions](https://developers.cloudflare.com/workers/observability/metrics-and-analytics/).

## Development remains unchanged

Developers can still use:

```bash
npm ci
npm run dev
```

and the converter commands in `tools/`. The old absolute-filesystem-path helper in `vite.config.js` remains available during local Vite development, but it is not required by the public website.
