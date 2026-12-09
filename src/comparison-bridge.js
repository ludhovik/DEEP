import { validCameraPose } from './view-workspace.js';
export const COMPARISON_CHANNEL = 'deepscope-comparison-v1';
const cameraSignature = pose => JSON.stringify(pose, (_, value) => typeof value === 'number' ? Math.round(value * 1e7) / 1e7 : value);

const radialSignature = radial => radial && typeof radial === 'object' ? JSON.stringify(radial) : 'null';

// Same-origin, explicitly known window peers only. Never accept arbitrary URLs
// or messages from other tabs/sites. Files/handles stay in the browser.
export function createComparisonBridge({captureCamera, applyCamera, captureDataset, applyDataset, ready, onError,
  captureView, applyView, captureFrame = () => null, applyFrame = async () => {}, captureColours = () => null, applyColours = async () => {},
  captureRadial = () => null, applyRadial = () => {},
  captureDatasetRef = () => null}) {
  const win = window;
  const origin = win.location.origin, embedded = win.parent !== win;
  const opened = new Map();
  let lastCamera = cameraSignature(captureCamera()), applying = false, applyingView = false;
  let lastFrame = captureFrame(), lastColours = JSON.stringify(captureColours()), colourCandidate = lastColours, colourSince = 0;
  let lastRadial = radialSignature(captureRadial());
  let lastDatasetRef = captureDatasetRef();
  const pending = new Map();
  const pendingRequests = new Set();
  const send = (target, type, payload = {}) => target.postMessage({channel:COMPARISON_CHANNEL,type,...payload}, origin);
  const sendSnapshot = kind => {
    if (kind === 'camera') {
      const pose = captureCamera();
      lastCamera = cameraSignature(pose);
      send(win.parent, 'camera', {pose});
    } else if (kind === 'frame') {
      const frame = captureFrame();
      lastFrame = frame;
      if (frame !== null) send(win.parent, 'frame', {frame});
    } else if (kind === 'colours') {
      const colours = captureColours();
      lastColours = colourCandidate = JSON.stringify(colours);
      send(win.parent, 'colours', {colours});
    } else if (kind === 'radial') {
      const radial = captureRadial();
      lastRadial = radialSignature(radial);
      if (radial && typeof radial === 'object') send(win.parent, 'radial', {radial});
    }
  };
  const reportDatasetRef = (force = false) => {
    const ref = captureDatasetRef();
    if (typeof ref === 'string' && ref && (force || ref !== lastDatasetRef)) {
      lastDatasetRef = ref;
      send(win.parent, 'dataset-ref', {root: ref});
    }
  };
  win.addEventListener('message', async event => {
    if (event.origin !== origin || event.data?.channel !== COMPARISON_CHANNEL) return;
    const message = event.data;
    try {
      if (opened.has(event.source) && message.type === 'host-ready') {
        send(event.source, 'bootstrap', {bundle:opened.get(event.source)});
        opened.delete(event.source);
        return;
      }
      if (!embedded || event.source !== win.parent) return;
      if (message.type === 'hello') {
        send(win.parent, 'viewer-ready');
        reportDatasetRef(true);
      } else if (message.type === 'camera' && validCameraPose(message.pose)) {
        if (applyingView) {
          // Block overlapping link messages during an explicit view-code transfer.
        } else if (ready() && !applying && !pending.has('frame') && !pending.has('camera')) {
          applyCamera(message.pose);
          lastCamera = cameraSignature(captureCamera()); // suppress echo to peer
        } else {
          pending.set('camera', message.pose);
        }
      } else if (message.type === 'radial' && message.radial && typeof message.radial === 'object') {
        if (applyingView) {
          // Block overlapping link messages during an explicit view-code transfer.
        } else if (ready() && !applying && !pending.has('frame') && !pending.has('radial')) {
          applyRadial(message.radial);
          lastRadial = radialSignature(captureRadial()); // suppress echo to peer
        } else {
          pending.set('radial', message.radial);
        }
      } else if (message.type === 'request-camera' || message.type === 'request-frame'
        || message.type === 'request-colours' || message.type === 'request-radial') {
        const kind = message.type.slice('request-'.length);
        if (ready() && !applying && !applyingView) sendSnapshot(kind);
        else pendingRequests.add(kind);
      } else if (message.type === 'frame' && Number.isInteger(message.frame) && message.frame >= 0) {
        pending.set('frame',message.frame);
      } else if (message.type === 'colours' && message.colours && typeof message.colours === 'object') {
        pending.set('colours',message.colours);
      } else if (message.type === 'unlink') {
        pending.delete(message.kind);
        pendingRequests.delete(message.kind);
      } else if (message.type === 'request-view') {
        if (!ready() || applying || applyingView) throw new Error('Wait for this panel to finish loading or restoring its view.');
        send(win.parent, 'view', {code:captureView(), request:message.request});
      } else if (message.type === 'load-view') {
        if (!ready() || applying || applyingView) throw new Error('Load a dataset in this panel and wait for loading or restoring to finish.');
        if (typeof message.code !== 'string' || message.code.length > 2_000_000) throw new Error('Invalid comparison view code.');
        // The workspace journal owns the view transaction and its undo/rollback.
        // Keep link events out, without blocking that journal's readiness check.
        pending.delete('camera');
        pending.delete('radial');
        applyingView = true;
        try {
          await applyView(message.code);
          lastCamera = cameraSignature(captureCamera());
          lastFrame = captureFrame(); lastColours = colourCandidate = JSON.stringify(captureColours());
          lastRadial = radialSignature(captureRadial());
          send(win.parent, 'view-applied');
        } finally { applyingView = false; }
      } else if (message.type === 'load-dataset') {
        if (applying || applyingView) throw new Error('This panel is already loading or restoring a comparison view.');
        applying = true;
        try {
          await applyDataset(message.bundle);
          lastCamera = cameraSignature(captureCamera());
          lastFrame = captureFrame(); lastColours = colourCandidate = JSON.stringify(captureColours());
          lastRadial = radialSignature(captureRadial());
          reportDatasetRef(true);
          send(win.parent, 'loaded');
        } finally { applying = false; }
      }
    } catch(error) {
      const text = error?.message || String(error);
      onError(text);
      if (embedded && event.source === win.parent) send(win.parent, 'error', {message:text});
    }
  });
  if (embedded) {
    const timer = win.setInterval(async () => {
      if (!ready() || applying || applyingView) return;
      if (pending.size) {
        const [kind,value] = pending.entries().next().value; pending.delete(kind); applying = true;
        try {
          if (kind === 'camera') { await applyCamera(value); }
          else if (kind === 'frame') { await applyFrame(value); lastFrame = captureFrame(); }
          else if (kind === 'radial') { await applyRadial(value); lastRadial = radialSignature(captureRadial()); }
          else { await applyColours(value); lastColours = colourCandidate = JSON.stringify(captureColours()); }
          lastCamera = cameraSignature(captureCamera());
        } catch(error) { onError(error.message); send(win.parent,'error',{message:error.message}); }
        finally { applying = false; }
        return;
      }
      if (pendingRequests.size) {
        const kinds = [...pendingRequests];
        pendingRequests.clear();
        for (const kind of kinds) sendSnapshot(kind);
      }
      reportDatasetRef(false);
      const pose = captureCamera(), key = cameraSignature(pose);
      if (key !== lastCamera) { lastCamera = key; send(win.parent, 'camera', {pose}); }
      const radial = captureRadial(), radialKey = radialSignature(radial);
      if (radialKey !== lastRadial) { lastRadial = radialKey; if (radial && typeof radial === 'object') send(win.parent, 'radial', {radial}); }
      const frame = captureFrame();
      if (frame !== lastFrame) { lastFrame = frame; if (frame !== null) send(win.parent,'frame',{frame}); }
      const colours = captureColours(), colourKey = JSON.stringify(colours), now = Date.now();
      if (colourKey !== colourCandidate) { colourCandidate = colourKey; colourSince = now; }
      else if (colourKey !== lastColours && now - colourSince > 400) { lastColours = colourKey; send(win.parent,'colours',{colours}); }
    }, 80);
    win.addEventListener('pagehide', () => win.clearInterval(timer), {once:true});
    send(win.parent, 'viewer-ready');
  }
  return {
    get busy() { return applying; },
    open() {
      if (embedded) throw new Error('Use the comparison toolbar above these panels.');
      const bundle = captureDataset();
      const target = win.open(new URL('compare.html', win.location.href), '_blank');
      if (!target) throw new Error('Allow this site to open the comparison tab, then try again.');
      opened.set(target, bundle);
    },
  };
}
