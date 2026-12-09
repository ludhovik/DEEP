import { COMPARISON_CHANNEL } from './comparison-bridge.js';
import { validCameraPose } from './view-workspace.js';
import { normaliseExternalDatasetReference } from './dataset-sources.js';
import { buildShareableComparisonUrl, isShareableDatasetRoot } from './export-pipeline.js';

export function parseComparisonQuery(search = '') {
  const query = new URLSearchParams(search || '');
  const rawA = (query.get('a') || query.get('left') || '').trim();
  const rawB = (query.get('b') || query.get('right') || '').trim();
  const a = rawA ? normaliseExternalDatasetReference(rawA) : '';
  const b = rawB ? normaliseExternalDatasetReference(rawB) : '';
  const layout = query.get('layout') === 'rows' ? 'rows' : 'columns';
  const linkParam = query.get('link');
  const linkCameras = linkParam === null ? true : !['0', 'false', 'no', 'off'].includes(linkParam.toLowerCase());
  const framesParam = query.get('frames');
  const linkFrames = framesParam !== null && ['1', 'true', 'yes', 'on'].includes(framesParam.toLowerCase());
  const coloursParam = query.get('colours') ?? query.get('colors');
  const linkColours = coloursParam !== null && ['1', 'true', 'yes', 'on'].includes(coloursParam.toLowerCase());
  const radialParam = query.get('radial');
  const linkRadial = radialParam !== null && ['1', 'true', 'yes', 'on'].includes(radialParam.toLowerCase());
  return { a, b, layout, linkCameras, linkFrames, linkColours, linkRadial };
}

export function mountComparison(document, window) {
  const frames = [...document.querySelectorAll('iframe')], ready = [false, false], queue = [null, null];
  const origin = window.location.origin, status = document.querySelector('#comparison-status');
  const link = document.querySelector('#link-cameras');
  const frameLink = document.querySelector('#link-frames'), colourLink = document.querySelector('#link-colours');
  const radialLink = document.querySelector('#link-radial');
  const layoutSelect = document.querySelector('#comparison-layout');
  const panesEl = document.querySelector('#comparison-panes');
  const copyLinkButton = document.querySelector('#copy-comparison-link');
  const initial = parseComparisonQuery(window.location?.search || '');
  const datasetRefs = [initial.a, initial.b];

  if (link) link.checked = initial.linkCameras;
  if (frameLink) frameLink.checked = initial.linkFrames;
  if (colourLink) colourLink.checked = initial.linkColours;
  if (radialLink) radialLink.checked = initial.linkRadial;
  if (layoutSelect) layoutSelect.value = initial.layout;
  if (panesEl) panesEl.classList.toggle('rows', initial.layout === 'rows');

  frames.forEach((frame, index) => {
    const ref = datasetRefs[index];
    if (!ref) return;
    const pane = index === 0 ? 'A' : 'B';
    frame.setAttribute('src', `./?comparison=1&pane=${pane}&dataset=${encodeURIComponent(ref)}`);
  });

  let nextRequest = 0;
  const requests = new Map();
  const notice = (text, error = false) => { status.textContent = text; status.classList.toggle('error', error); };
  const send = (index, type, payload = {}) => frames[index].contentWindow.postMessage({ channel: COMPARISON_CHANNEL, type, ...payload }, origin);
  const load = (index, bundle) => {
    if (!ready[index]) { queue[index] = bundle; return; }
    try { send(index, 'load-dataset', { bundle }); notice(`Loading view ${index ? 'B' : 'A'}…`); }
    catch (error) { notice(`Could not copy local folder access: ${error.message}. Open the folder directly in the destination panel.`, true); }
  };
  if (initial.a || initial.b) {
    notice(`Loading comparison datasets${initial.a ? ` A=${initial.a}` : ''}${initial.b ? ` B=${initial.b}` : ''}…`);
  }

  window.addEventListener('message', event => {
    if (event.origin !== origin || event.data?.channel !== COMPARISON_CHANNEL) return;
    const data = event.data, index = frames.findIndex(frame => frame.contentWindow === event.source);
    if (index < 0) {
      if (event.source === window.opener && data.type === 'bootstrap') load(0, data.bundle);
      return;
    }
    if (data.type === 'viewer-ready') {
      ready[index] = true;
      if (queue[index]) { const bundle = queue[index]; queue[index] = null; load(index, bundle); }
      else if (!datasetRefs[0] && !datasetRefs[1]) notice('Choose datasets in the panels. Each panel has its own Views & comparison controls.');
    } else if (data.type === 'dataset-ref' && typeof data.root === 'string') {
      datasetRefs[index] = data.root;
    } else if (data.type === 'camera' && validCameraPose(data.pose) && link.checked && ready[1 - index]) {
      send(1 - index, 'camera', { pose: data.pose });
    } else if (data.type === 'frame' && frameLink.checked && ready[1 - index] && Number.isInteger(data.frame) && data.frame >= 0) {
      send(1 - index, 'frame', { frame: data.frame });
    } else if (data.type === 'colours' && colourLink.checked && ready[1 - index] && data.colours && typeof data.colours === 'object') {
      send(1 - index, 'colours', { colours: data.colours });
    } else if (data.type === 'radial' && radialLink?.checked && ready[1 - index] && data.radial && typeof data.radial === 'object') {
      send(1 - index, 'radial', { radial: data.radial });
    } else if (data.type === 'view' && requests.get(data.request)?.from === index) {
      const request = requests.get(data.request); requests.delete(data.request);
      if (typeof data.code !== 'string' || data.code.length > 2_000_000) { notice('Invalid comparison view code.', true); return; }
      send(request.to, 'load-view', { code: data.code });
      notice(`Applying view code to ${request.to ? 'B' : 'A'}…`);
    } else if (data.type === 'error') {
      notice(`View ${index ? 'B' : 'A'}: ${String(data.message).slice(0, 2000)}`, true);
    } else if (data.type === 'view-applied') {
      notice(`View code applied to ${index ? 'B' : 'A'}. Fields, colours, Mollweide, spectrum and radial profiles copied; its datasets, frame and radius mapping are unchanged.`);
    } else if (data.type === 'loaded') {
      notice(`View ${index ? 'B' : 'A'} loaded. Fields and grids remain independent.`);
      if (link.checked) send(0, 'request-camera');
    }
  });
  for (const [id, from, to] of [['copy-a', 0, 1], ['copy-b', 1, 0]]) document.getElementById(id).addEventListener('click', () => {
    if (!ready[from] || !ready[to]) { notice('Wait for both viewers to finish starting.', true); return; }
    const request = ++nextRequest; requests.set(request, { from, to });
    send(from, 'request-view', { request });
  });
  const align = () => { if (ready[0] && ready[1]) { link.checked = true; send(0, 'request-camera'); } };
  document.getElementById('align-a').addEventListener('click', align);
  link.addEventListener('change', () => {
    if (link.checked) align();
    else for (let i = 0; i < 2; i++) if (ready[i]) send(i, 'unlink', { kind: 'camera' });
  });
  for (const [checkbox, kind] of [[frameLink, 'frame'], [colourLink, 'colours'], [radialLink, 'radial']]) {
    if (!checkbox) continue;
    checkbox.addEventListener('change', () => {
      if (checkbox.checked && ready[0] && ready[1]) send(0, `request-${kind}`);
      else for (let i = 0; i < 2; i++) if (ready[i]) send(i, 'unlink', { kind });
    });
  }
  layoutSelect.addEventListener('change', event => {
    panesEl.classList.toggle('rows', event.target.value === 'rows');
  });
  copyLinkButton?.addEventListener('click', async () => {
    const shareableA = isShareableDatasetRoot(datasetRefs[0]) ? datasetRefs[0] : '';
    const shareableB = isShareableDatasetRoot(datasetRefs[1]) ? datasetRefs[1] : '';
    if (!shareableA && !shareableB) {
      notice('Load at least one remote/Figshare/Zenodo dataset to build a shareable comparison link (local folders stay private to your browser).', true);
      return;
    }
    const baseHref = window.location?.href || `${origin}/compare.html`;
    const url = buildShareableComparisonUrl(baseHref, {
      a: shareableA,
      b: shareableB,
      layout: layoutSelect?.value || 'columns',
      linkCameras: Boolean(link?.checked),
      linkFrames: Boolean(frameLink?.checked),
      linkColours: Boolean(colourLink?.checked),
      linkRadial: Boolean(radialLink?.checked),
    });
    const skippedLocal = (datasetRefs[0] && !shareableA) || (datasetRefs[1] && !shareableB)
      ? ' (local folder panel omitted)' : '';
    try {
      if (window.navigator?.clipboard?.writeText) {
        await window.navigator.clipboard.writeText(url);
        notice(`Copied comparison link${skippedLocal}: ${url}`);
      } else {
        notice(`Comparison link${skippedLocal}: ${url}`);
      }
    } catch {
      notice(`Comparison link${skippedLocal}: ${url}`);
    }
  });
  // Cover both cold loads and a cached child that became ready before the host.
  frames.forEach((frame, index) => {
    frame.addEventListener('load', () => send(index, 'hello'));
    send(index, 'hello');
  });
  if (window.opener) window.opener.postMessage({ channel: COMPARISON_CHANNEL, type: 'host-ready' }, origin);
  return { ready, datasetRefs };
}
