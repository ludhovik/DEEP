import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { Window } from 'happy-dom';
import { NamedViews, ViewJournal, portableView, mergeNamedView, validCameraPose, createViewWorkspace, captureGuiFolders, restoreGuiFolders } from '../src/view-workspace.js';
import { createComparisonBridge, COMPARISON_CHANNEL } from '../src/comparison-bridge.js';
import { mountComparison, parseComparisonQuery } from '../src/comparison-controller.js';

const pose = {position:[0,-3,1], target:[0,0,0], up:[0,0,1], fov:45};
const view = () => ({version:2, cameraLengthUnit:'r_outer', cameraPose:structuredClone(pose), params:{equatorField:'T',equatorScale:'manual',equatorMin:-1,equatorMax:1,showEquator:true}});
const memory = () => { const map = new Map(); return {getItem:key=>map.get(key),setItem:(key,value)=>map.set(key,value)}; };
const tick = () => new Promise(resolve => setImmediate(resolve));

test('named views are portable across radii and datasets without losing scientific display settings', () => {
  const store = new NamedViews(memory()), snapshot = view();
  Object.assign(snapshot.params,{primaryNativeRadius:1.53,primaryPhysicalRadius:3480,secondaryNativeRadius:1.2,
    secondaryPhysicalRadius:3480,placementUnit:'km',datasetPath:'private/folder',sequenceFrame:8,
    meridianField:'PHI:1',phiAvgCount:1,phiAvg1Field:'ur',phiAvg1Mode:'mean'});
  store.save('Mean flow',snapshot);
  const saved = store.list()[0].snapshot;
  assert.equal(saved.params.meridianField,'PHI:1'); assert.equal(saved.params.phiAvg1Field,'ur');
  for(const key of ['primaryNativeRadius','primaryPhysicalRadius','secondaryNativeRadius','secondaryPhysicalRadius','placementUnit','datasetPath','sequenceFrame']) assert.equal(saved.params[key],undefined);
  assert.equal(saved.params.equatorMin,-1); assert.deepEqual(saved.cameraPose,pose);
  assert.equal(snapshot.params.primaryNativeRadius,1.53,'saving must not mutate active settings');
  const appearance = portableView(saved,false);
  assert.equal(appearance.params.meridianField,undefined);assert.equal(appearance.params.phiAvgCount,undefined);
  assert.equal(appearance.params.equatorScale,'manual');
  const current=view();Object.assign(current.params,{primaryNativeRadius:2.7,phiAvgCount:2,meridianField:'PHI:2',phiAvg2Field:'T'});
  const merged=mergeNamedView(current,saved,false);
  assert.equal(merged.params.primaryNativeRadius,2.7);assert.equal(merged.params.phiAvgCount,2);
  assert.equal(merged.params.meridianField,'PHI:2');assert.equal(merged.params.phiAvg2Field,'T');
});

test('named views round-trip, merge without overwriting, and reject malformed/quota-limited storage', () => {
  const store = new NamedViews(memory());
  store.save('Temperature',view());
  assert.throws(()=>store.save('Temperature',view()),/already exists/);
  store.import(store.export()); assert.deepEqual(store.list().map(x=>x.name),['Temperature','Temperature (2)']);
  store.rename('Temperature (2)','Velocity'); store.remove('Temperature');
  const exported=store.export(); const other=new NamedViews(memory()); other.import(exported);
  assert.equal(other.list()[0].name,'Velocity');
  assert.throws(()=>store.rename('Velocity',''),/names/);
  assert.throws(()=>store.import('{bad'),SyntaxError);
  assert.throws(()=>store.import(JSON.stringify({format:'deepscope-named-views',version:1,views:[{name:'bad',snapshot:{version:2,params:{foo:{run:'code'}}}}]})),/Invalid view/);
  const blocked=new NamedViews({getItem:()=>null,setItem:()=>{throw new Error('quota');}});
  assert.throws(()=>blocked.save('Test',view()),/quota/);
  assert.throws(()=>store.import(' '.repeat(2_000_001)),/2 MB/);
});

test('undo and redo cover UI changes, branch correctly and retain history across frames but not datasets',async()=>{
  let state=view(),root='core',frame=0;
  const journal=new ViewJournal({capture:()=>state,apply:async value=>{state=value;},identity:()=>root,ready:()=>true,limit:4});
  journal.record(); state.params.equatorField='ur';journal.record();frame=12;
  await journal.step(-1);assert.equal(state.params.equatorField,'T');assert.equal(frame,12);
  await journal.step(1);assert.equal(state.params.equatorField,'ur');
  await journal.step(-1);state.params.equatorField='C';journal.record();
  await assert.rejects(journal.step(1),/Nothing to redo/);
  root='mantle';await assert.rejects(journal.step(-1),/Nothing to undo/);
  for(let i=0;i<10;i++){state.params.equatorMin=i;journal.record();}assert.equal(journal.states.length,4);
});

test('failed history operations restore the previous view and cannot overlap or cross dataset boundaries',async()=>{
  let state=view(),root='same',unblock;
  const journal=new ViewJournal({capture:()=>state,identity:()=>root,ready:()=>true,apply:async value=>{
    state=value;
    if(value.params.equatorField==='bad')throw new Error('missing field');
    if(value.params.equatorField==='slow')await new Promise(resolve=>{unblock=resolve;});
  }});
  journal.record();
  await assert.rejects(journal.restore({...view(),params:{equatorField:'bad'}}),/missing field/);
  assert.equal(state.params.equatorField,'T');assert.equal(journal.states.length,1);
  const pending=journal.restore({...view(),params:{equatorField:'slow'}});
  await assert.rejects(journal.restore(view()),/Wait for/);
  root='other';state=view();unblock();await assert.rejects(pending,/dataset changed/i);
  assert.equal(state.params.equatorField,'T','must not roll back into another dataset');
});

test('named-view UI saves, updates, loads and keeps text editing shortcuts native',async t=>{
  const window=new Window();Object.assign(globalThis,{window,document:window.document});
  let state=view(),errors=[];const workspace=createViewWorkspace({capture:()=>state,apply:async value=>{state=value;},identity:()=>1,ready:()=>true,
    initial:()=>view(),storage:memory(),openComparison(){},onError:message=>errors.push(message)});
  const parent=document.createElement('div');document.body.append(parent);
  const history=document.createElement('div');document.body.prepend(history);workspace.mountHistory(history);
  workspace.mount(parent);
  assert.equal(parent.querySelector('[data-action=undo]'),null,'history must be outside named views');
  assert.equal(history.querySelectorAll('button').length,2);
  t.after(async()=>{window.dispatchEvent(new window.Event('pagehide'));await window.happyDOM.close();});
  const input=parent.querySelector('[data-name]'); input.value='Sections';
  parent.querySelector('[data-action=save]').click();await tick();
  assert.equal(parent.querySelector('select').value,'Sections');
  workspace.journal.record();state.params.equatorField='ur';workspace.journal.record();
  parent.querySelector('[data-action=load]').click();await tick();assert.equal(state.params.equatorField,'T');
  history.querySelector('[data-action=undo]').click();await tick();assert.equal(state.params.equatorField,'ur');
  const textUndo=new window.KeyboardEvent('keydown',{key:'z',ctrlKey:true,bubbles:true,cancelable:true});
  input.dispatchEvent(textUndo);assert.equal(textUndo.defaultPrevented,false);
  const undo=new window.KeyboardEvent('keydown',{key:'z',ctrlKey:true,bubbles:true,cancelable:true});
  document.body.dispatchEvent(undo);await tick();assert.equal(undo.defaultPrevented,true);assert.equal(state.params.equatorField,'T');
  assert.deepEqual(errors,[]);
  parent.querySelector('[data-fields]').checked=false;
  input.value='New draft';
  const replacement=document.createElement('div');parent.replaceWith(replacement);workspace.mount(replacement);
  assert.equal(replacement.querySelector('select').value,'Sections');
  assert.equal(replacement.querySelector('[data-fields]').checked,false);
  assert.equal(replacement.querySelector('[data-name]').value,'New draft');
});

test('restoring a view preserves which control folders are open without replaying control values',()=>{
  const folder=(title,closed,folders=[])=>({_title:title,_closed:closed,folders,open(value){this._closed=!value;}});
  const old=folder('Controls',false,[folder('Views & comparison',false),folder('Slices',true)]);
  const state=captureGuiFolders(old),next=folder('Controls',true,[folder('Views & comparison',true),folder('Slices',false)]);
  restoreGuiFolders(next,state);
  assert.equal(next._closed,false);assert.equal(next.folders[0]._closed,false);assert.equal(next.folders[1]._closed,true);
});

test('camera validation rejects degenerate/nonfinite poses but keeps rolled cameras',()=>{
  assert.equal(validCameraPose(pose),true);
  assert.equal(validCameraPose({...pose,position:[0,0,0]}),false);
  assert.equal(validCameraPose({...pose,up:[0,0,0]}),false);
  assert.equal(validCameraPose({...pose,fov:Infinity}),false);
  assert.equal(validCameraPose({...pose,up:[1,0,0]}),true);
});

test('comparison bridge bootstraps data once and transfers only view codes through copy requests',async()=>{
  const listeners={},sent=[],parent={postMessage:(message,origin)=>sent.push({message,origin})};
  let poll, camera=structuredClone(pose), loads=0,viewLoads=[],frame=0,colours={equatorScale:'manual',equatorMin:-1,equatorMax:1};
  const window={parent,location:{origin:'https://viewer.test',href:'https://viewer.test/DEEP/'},
    addEventListener:(name,fn)=>{listeners[name]=fn;},setInterval:fn=>{poll=fn;},clearInterval(){}};
  globalThis.window=window;
  const bundle={root:'fsdir:primary-1',folders:[['primary-1',{type:'files',files:new Map([['metadata.json',new Blob(['{}'])]])}]],snapshot:view()};
  createComparisonBridge({captureCamera:()=>camera,applyCamera:value=>{camera=value;},captureDataset:()=>bundle,
    applyDataset:async()=>{loads++;},captureView:()=> 'DTV2:view',applyView:async code=>{viewLoads.push(code);},ready:()=>true,onError:message=>assert.fail(message),
    captureFrame:()=>frame,applyFrame:async value=>{frame=value;},captureColours:()=>colours,applyColours:async value=>{colours=value;}});
  const message=(source,origin,type,payload={})=>listeners.message({source,origin,data:{channel:COMPARISON_CHANNEL,type,...payload}});
  await message({},window.location.origin,'load-dataset',{bundle});
  await message(parent,'https://evil.test','load-dataset',{bundle});assert.equal(loads,0);
  await message(parent,window.location.origin,'load-dataset',{bundle});assert.equal(loads,1);
  await message(parent,window.location.origin,'request-view',{request:7});
  const transfer=sent.find(entry=>entry.message.type==='view').message;
  assert.equal(transfer.request,7);assert.equal(transfer.code,'DTV2:view');assert.equal(transfer.bundle,undefined);
  await message(parent,window.location.origin,'load-view',{code:transfer.code});
  assert.deepEqual(viewLoads,['DTV2:view']);assert.equal(loads,1);assert.equal(frame,0);
  const noDatasetExport=sent.length;
  await message(parent,window.location.origin,'request-dataset',{request:8});
  assert.equal(sent.length,noDatasetExport,'old dataset-copy protocol has been removed');
  const moved={...pose,position:[1,-4,2]};await message(parent,window.location.origin,'camera',{pose:moved});
  const count=sent.length;await poll();assert.equal(sent.length,count);
  camera={...pose,position:[2,-4,2]};await poll();assert.equal(sent.at(-1).message.type,'camera');
  await message(parent,window.location.origin,'frame',{frame:7});await poll();assert.equal(frame,7);
  const linkedCount=sent.length;await poll();assert.equal(sent.length,linkedCount,'linked frame must not echo');
  await message(parent,window.location.origin,'colours',{colours:{equatorMin:-3}});await poll();assert.equal(colours.equatorMin,-3);
  await message(parent,window.location.origin,'frame',{frame:9});
  await message(parent,window.location.origin,'unlink',{kind:'frame'});await poll();assert.equal(frame,7);
});

test('comparison host queues initial data, links only cameras and routes copy requests to the intended pane',async t=>{
  const dom=new Window();t.after(()=>dom.happyDOM.close());
  const html=fs.readFileSync(new URL('../compare.html',import.meta.url),'utf8').replace(/src="\.\/\?comparison[^\"]*"/g,'');
  dom.document.body.innerHTML=html;
  const frames=[...dom.document.querySelectorAll('iframe')],sent=[[],[]],listeners={};
  frames.forEach((frame,i)=>{Object.defineProperty(frame,'contentWindow',{value:{postMessage:message=>sent[i].push(message)}});});
  const opener={postMessage(){}},window={location:{origin:'https://viewer.test'},opener,addEventListener:(name,fn)=>listeners[name]=fn};
  mountComparison(dom.document,window);
  assert.equal(sent[0][0].type,'hello');sent[0].length=sent[1].length=0;
  const message=(source,type,payload={})=>listeners.message({source,origin:window.location.origin,data:{channel:COMPARISON_CHANNEL,type,...payload}});
  message(opener,'bootstrap',{bundle:{root:'mantle',snapshot:view()}});assert.equal(sent[0].length,0);
  message(frames[0].contentWindow,'viewer-ready');assert.equal(sent[0][0].type,'load-dataset');
  message(frames[1].contentWindow,'viewer-ready');
  message(frames[0].contentWindow,'camera',{pose});assert.equal(sent[1].at(-1).type,'camera');
  const count=sent[1].length;dom.document.querySelector('#link-cameras').checked=false;
  message(frames[0].contentWindow,'camera',{pose});assert.equal(sent[1].length,count);
  dom.document.querySelector('#copy-a').click();const request=sent[0].at(-1).request;
  message(frames[1].contentWindow,'view',{request,code:'wrong'});assert.equal(sent[1].length,count);
  message(frames[0].contentWindow,'view',{request,code:'DTV2:appearance'});assert.equal(sent[1].at(-1).code,'DTV2:appearance');
  assert.equal(sent[1].some(message=>message.type==='load-dataset'),false,'copy appearance must never load a dataset');
  message({},'camera',{pose});assert.equal(sent[1].at(-1).type,'load-view');
  dom.document.querySelector('#copy-b').click();const reverse=sent[1].at(-1).request;
  assert.equal(sent[1].at(-1).type,'request-view');
  message(frames[1].contentWindow,'view',{request:reverse,code:'DTV2:other'});
  assert.equal(sent[0].at(-1).type,'load-view');assert.equal(sent[0].at(-1).code,'DTV2:other');
  const before=sent[1].length;message(frames[0].contentWindow,'frame',{frame:3});assert.equal(sent[1].length,before);
  dom.document.querySelector('#link-frames').checked=true;
  message(frames[0].contentWindow,'frame',{frame:3});assert.equal(sent[1].at(-1).frame,3);
  dom.document.querySelector('#link-colours').checked=true;
  message(frames[0].contentWindow,'colours',{colours:{equatorMin:-8}});assert.equal(sent[1].at(-1).colours.equatorMin,-8);
});

test('view transfer uses destination history, blocks overlapping links and does not echo the applied pose',async()=>{
  const listeners={},sent=[],errors=[],parent={postMessage:message=>sent.push(message)};
  let poll,bridge,release,state=view();
  globalThis.window={parent,location:{origin:'https://viewer.test'},addEventListener:(name,fn)=>{listeners[name]=fn;},setInterval:fn=>{poll=fn;},clearInterval(){}};
  const journal=new ViewJournal({capture:()=>state,identity:()=>1,ready:()=>!bridge?.busy,
    apply:async value=>{state=value;if(release===undefined)await new Promise(resolve=>{release=resolve;});}});
  const target={...view(),cameraPose:{...pose,position:[3,-4,2]}};
  bridge=createComparisonBridge({captureCamera:()=>state.cameraPose,applyCamera:value=>{state.cameraPose=value;},
    captureDataset:()=>assert.fail('No dataset transfer'),applyDataset:async()=>assert.fail('No dataset load'),
    captureView:()=> 'DTV2:test',applyView:async()=>journal.restore(target),ready:()=>true,onError:message=>errors.push(message)});
  const message=(type,payload={})=>listeners.message({source:parent,origin:'https://viewer.test',data:{channel:COMPARISON_CHANNEL,type,...payload}});
  const pending=message('load-view',{code:'DTV2:test'});
  assert.equal(journal.busy,true);
  await message('camera',{pose});assert.deepEqual(state.cameraPose,target.cameraPose);
  await message('load-view',{code:'DTV2:another'});assert.equal(errors.length,1);
  const during=sent.length;await poll();assert.equal(sent.length,during);
  release();await pending;assert.equal(journal.index,1);
  assert.equal(sent.at(-1).type,'view-applied');
  const count=sent.length;await poll();assert.equal(sent.length,count);
  await journal.step(-1);assert.deepEqual(state.cameraPose,pose);
});

test('comparison compact styles stay scoped and preserve separate slider/value columns',async t=>{
  for(const comparison of [false,true]) {
    const window=new Window();t.after(()=>window.happyDOM.close());
    const {document}=window;
    // happy-dom caches descendant computed styles on ancestor-class changes;
    // use separate documents, just as standalone and comparison viewers do.
    document.documentElement.classList.toggle('comparison-view',comparison);
    for(const file of ['style.css','mobile-layout.css','view-workspace.css','comparison-viewer.css']) {
      const style=document.createElement('style');style.textContent=fs.readFileSync(new URL(`../src/${file}`,import.meta.url),'utf8');document.head.append(style);
    }
    document.body.innerHTML='<div class="lil-gui main-controls-gui"><div class="lil-controller numeric-enhanced lil-has-slider"><input></div></div>';
    const gui=document.querySelector('.lil-gui'),input=document.querySelector('input');
    assert.equal(window.getComputedStyle(gui).getPropertyValue('--font-size'),comparison?'10.5px':'11px');
    assert.equal(window.getComputedStyle(input).gridColumn,'5');
    if(comparison)assert.match(window.getComputedStyle(gui).maxWidth,/260px/);
  }
});

test('comparison URL query pre-loads panes, honours link/layout options, and copies shareable links', async t => {
  const parsed = parseComparisonQuery('?left=10.6084/m9.figshare.34718586&right=figshare:34718742&layout=rows&link=0&frames=1&colours=1');
  assert.equal(parsed.a, 'figshare:34718586');
  assert.equal(parsed.b, 'figshare:34718742');
  assert.equal(parsed.layout, 'rows');
  assert.equal(parsed.linkCameras, false);
  assert.equal(parsed.linkFrames, true);
  assert.equal(parsed.linkColours, true);

  const dom = new Window();
  t.after(() => dom.happyDOM.close());
  const html = fs.readFileSync(new URL('../compare.html', import.meta.url), 'utf8').replace(/src="\.\/\?comparison[^"]*"/g, '');
  dom.document.body.innerHTML = html;
  const frames = [...dom.document.querySelectorAll('iframe')];
  const sent = [[], []];
  const listeners = {};
  frames.forEach((frame, i) => {
    Object.defineProperty(frame, 'contentWindow', { value: { postMessage: message => sent[i].push(message) } });
  });
  let copiedText = '';
  const win = {
    location: {
      origin: 'https://viewer.test',
      href: 'https://viewer.test/DEEP/compare.html?a=figshare:34718586&b=figshare:34718742&layout=rows&frames=1',
      search: '?a=figshare:34718586&b=figshare:34718742&layout=rows&frames=1',
    },
    navigator: { clipboard: { writeText: async text => { copiedText = text; } } },
    addEventListener: (name, fn) => { listeners[name] = fn; },
  };
  const mounted = mountComparison(dom.document, win);
  assert.equal(frames[0].getAttribute('src'), './?comparison=1&pane=A&dataset=figshare%3A34718586');
  assert.equal(frames[1].getAttribute('src'), './?comparison=1&pane=B&dataset=figshare%3A34718742');
  assert.equal(dom.document.querySelector('#comparison-layout').value, 'rows');
  assert.equal(dom.document.querySelector('#comparison-panes').classList.contains('rows'), true);
  assert.equal(dom.document.querySelector('#link-frames').checked, true);

  // Child updates pane B dataset ref to a new Figshare dataset
  listeners.message({
    source: frames[1].contentWindow,
    origin: win.location.origin,
    data: { channel: COMPARISON_CHANNEL, type: 'dataset-ref', root: 'figshare:34718712' },
  });
  assert.deepEqual(mounted.datasetRefs, ['figshare:34718586', 'figshare:34718712']);

  dom.document.querySelector('#copy-comparison-link').click();
  await tick();
  assert.equal(
    copiedText,
    'https://viewer.test/DEEP/compare.html?a=figshare%3A34718586&b=figshare%3A34718712&layout=rows&frames=1',
  );

  // Local folders are never leaked into shareable comparison links
  listeners.message({
    source: frames[0].contentWindow,
    origin: win.location.origin,
    data: { channel: COMPARISON_CHANNEL, type: 'dataset-ref', root: 'fsdir:private-1' },
  });
  listeners.message({
    source: frames[1].contentWindow,
    origin: win.location.origin,
    data: { channel: COMPARISON_CHANNEL, type: 'dataset-ref', root: 'localfs:/secret/run' },
  });
  copiedText = '';
  dom.document.querySelector('#copy-comparison-link').click();
  await tick();
  assert.equal(copiedText, '');
  assert.match(dom.document.querySelector('#comparison-status').textContent, /Load at least one remote/i);
});

test('portableView, mergeNamedView, and validateView handle spectrum and radial states cleanly', async () => {
  const { validateView } = await import('../src/view-workspace.js');
  const baseCurrent = view();
  const current = {
    ...baseCurrent,
    params: { ...baseCurrent.params, showMollweide: false, mollweideField: 'Br' },
    spectrum: { show: false, field: 'T', compareField: '', scope: 'surface', plotMode: 'degree' },
    radial: { show: false, syncField: true, p1Field: 'T', p1Mode: 'point', p1Theta: 90, p1Phi: 0 },
  };
  const baseSaved = view();
  const saved = {
    ...baseSaved,
    params: { ...baseSaved.params, showMollweide: true, mollweideField: 'C' },
    spectrum: { show: true, field: 'VEC:ME', compareField: 'Br', scope: 'volume', plotMode: 'both' },
    radial: { show: true, syncField: false, p1Field: 'Br', p2Field: 'C', p1Mode: 'point', p1Theta: 45, p1Phi: 120, autoX: false, xMin: 0.4, xMax: 0.9 },
  };
  assert.equal(validateView(saved), saved);

  // Full view transfer (includeFields=true) copies spectrum & radial fields and settings
  const full = mergeNamedView(current, saved, true);
  assert.equal(full.params.showMollweide, true);
  assert.equal(full.params.mollweideField, 'C');
  assert.equal(full.spectrum.show, true);
  assert.equal(full.spectrum.field, 'VEC:ME');
  assert.equal(full.spectrum.compareField, 'Br');
  assert.equal(full.radial.show, true);
  assert.equal(full.radial.p1Field, 'Br');
  assert.equal(full.radial.p1Theta, 45);
  assert.equal(full.radial.xMin, 0.4);

  // Appearance-only transfer (includeFields=false) preserves destination fields while copying geometry/display
  const appOnly = mergeNamedView(current, saved, false);
  assert.equal(appOnly.spectrum.show, true);
  assert.equal(appOnly.spectrum.field, 'T');
  assert.equal(appOnly.spectrum.plotMode, 'both');
  assert.equal(appOnly.radial.show, true);
  assert.equal(appOnly.radial.p1Field, 'T');
  assert.equal(appOnly.radial.p1Theta, 45);

  // Invalid spectrum/radial payloads are rejected by validateView
  assert.throws(() => validateView({ ...saved, spectrum: { bad: NaN } }), /Invalid view spectrum parameter/);
  assert.throws(() => validateView({ ...saved, radial: [] }), /Invalid view radial state/);
});

test('comparison bridge and host synchronize radial profiles live with echo suppression and radial=1 links', async t => {
  // 1. Bridge live radial sync (immediate, no 400ms wait, echo-suppressed)
  const listeners = {}, sent = [], errors = [];
  const parent = { postMessage: msg => sent.push(msg) };
  let poll;
  globalThis.window = {
    parent,
    location: { origin: 'https://viewer.test' },
    addEventListener: (name, fn) => { listeners[name] = fn; },
    setInterval: fn => { poll = fn; },
    clearInterval() {},
  };
  let radial = { show: true, p1Theta: 90, p1Phi: 0 };
  createComparisonBridge({
    captureCamera: () => pose, applyCamera: () => {},
    captureDataset: () => ({}), applyDataset: async () => {},
    captureView: () => 'DTV2:ok', applyView: async () => {},
    captureRadial: () => ({ ...radial }),
    applyRadial: value => { radial = { ...radial, ...value }; },
    ready: () => true,
    onError: msg => errors.push(msg),
  });
  const sendFromHost = (type, payload = {}) => listeners.message({
    source: parent, origin: 'https://viewer.test',
    data: { channel: COMPARISON_CHANNEL, type, ...payload },
  });

  // Incoming radial update applies immediately and does NOT echo back on next poll
  const beforeCount = sent.length;
  await sendFromHost('radial', { radial: { show: true, p1Theta: 32.5, p1Phi: 215 } });
  assert.equal(radial.p1Theta, 32.5);
  assert.equal(radial.p1Phi, 215);
  await poll();
  assert.equal(sent.length, beforeCount, 'incoming radial update must not echo back');

  // Local drag change emits immediately on next poll
  radial = { show: true, p1Theta: 60, p1Phi: 145.5 };
  await poll();
  assert.equal(sent.at(-1).type, 'radial');
  assert.equal(sent.at(-1).radial.p1Theta, 60);
  assert.equal(sent.at(-1).radial.p1Phi, 145.5);

  // request-radial responds with current state
  await sendFromHost('request-radial');
  assert.equal(sent.at(-1).type, 'radial');
  assert.equal(sent.at(-1).radial.p1Phi, 145.5);
  assert.equal(errors.length, 0);

  // 2. Host controller: parseComparisonQuery radial=1, checkbox relay A<->B, and Copy link includes radial=1
  const parsed = parseComparisonQuery('?a=figshare:34718586&b=figshare:34718742&radial=1');
  assert.equal(parsed.linkRadial, true);

  const dom = new Window();
  t.after(() => dom.happyDOM.close());
  const html = fs.readFileSync(new URL('../compare.html', import.meta.url), 'utf8').replace(/src="\.\/\?comparison[^"]*"/g, '');
  dom.document.body.innerHTML = html;
  const frames = [...dom.document.querySelectorAll('iframe')];
  const hostSent = [[], []];
  const hostListeners = {};
  frames.forEach((frame, i) => {
    Object.defineProperty(frame, 'contentWindow', { value: { postMessage: msg => hostSent[i].push(msg) } });
  });
  let copiedUrl = '';
  const win = {
    location: {
      origin: 'https://viewer.test',
      href: 'https://viewer.test/DEEP/compare.html?a=figshare:34718586&b=figshare:34718742&radial=1',
      search: '?a=figshare:34718586&b=figshare:34718742&radial=1',
    },
    navigator: { clipboard: { writeText: async text => { copiedUrl = text; } } },
    addEventListener: (name, fn) => { hostListeners[name] = fn; },
  };
  mountComparison(dom.document, win);
  const linkRadialEl = dom.document.querySelector('#link-radial');
  assert.equal(linkRadialEl.checked, true);
  const emit = (source, type, payload = {}) => hostListeners.message({
    source, origin: win.location.origin, data: { channel: COMPARISON_CHANNEL, type, ...payload },
  });
  emit(frames[0].contentWindow, 'viewer-ready');
  emit(frames[1].contentWindow, 'viewer-ready');

  // Pane A radial move forwards to Pane B, and Pane B radial move forwards to Pane A
  emit(frames[0].contentWindow, 'radial', { radial: { show: true, p1Theta: 40, p1Phi: 100 } });
  assert.equal(hostSent[1].at(-1).type, 'radial');
  assert.equal(hostSent[1].at(-1).radial.p1Theta, 40);
  emit(frames[1].contentWindow, 'radial', { radial: { show: true, p1Theta: 115, p1Phi: 270 } });
  assert.equal(hostSent[0].at(-1).type, 'radial');
  assert.equal(hostSent[0].at(-1).radial.p1Phi, 270);

  // Unchecking stops forwarding; re-checking requests sync from Pane A
  linkRadialEl.checked = false;
  linkRadialEl.dispatchEvent(new dom.Event('change'));
  const beforeB = hostSent[1].length;
  emit(frames[0].contentWindow, 'radial', { radial: { show: true, p1Theta: 10, p1Phi: 10 } });
  assert.equal(hostSent[1].length, beforeB, 'unlinked radial moves must not forward');

  linkRadialEl.checked = true;
  linkRadialEl.dispatchEvent(new dom.Event('change'));
  assert.equal(hostSent[0].at(-1).type, 'request-radial');

  dom.document.querySelector('#copy-comparison-link').click();
  await tick();
  assert.equal(
    copiedUrl,
    'https://viewer.test/DEEP/compare.html?a=figshare%3A34718586&b=figshare%3A34718742&radial=1',
  );
});

test('b05120e audit finding 2: comparison bridge queues busy radial updates, drops them on unlink, and detects small manual axis changes', async () => {
  const listeners = {}, sent = [], errors = [];
  const parent = { postMessage: msg => sent.push(msg) };
  let poll;
  globalThis.window = {
    parent,
    location: { origin: 'https://viewer.test' },
    addEventListener: (name, fn) => { listeners[name] = fn; },
    setInterval: fn => { poll = fn; },
    clearInterval() {},
  };
  let isReady = false;
  let radial = { show: true, p1Theta: 30, p1Phi: 0, autoY: false, yMin: 0, yMax: 1e-8 };
  createComparisonBridge({
    captureCamera: () => pose, applyCamera: () => {},
    captureDataset: () => ({}), applyDataset: async () => {},
    captureView: () => 'DTV2:ok', applyView: async () => {},
    captureRadial: () => ({ ...radial }),
    applyRadial: value => { radial = { ...radial, ...value }; },
    ready: () => isReady,
    onError: msg => errors.push(msg),
  });
  const sendFromHost = (type, payload = {}) => listeners.message({
    source: parent, origin: 'https://viewer.test',
    data: { channel: COMPARISON_CHANNEL, type, ...payload },
  });

  // Busy pane receives two radial updates during loading -> keeps newest (75°) and applies once ready
  await sendFromHost('radial', { radial: { ...radial, p1Theta: 60 } });
  await sendFromHost('radial', { radial: { ...radial, p1Theta: 75 } });
  assert.equal(radial.p1Theta, 30, 'busy pane must defer radial apply until ready');
  isReady = true;
  const sentBeforeFlush = sent.length;
  await poll();
  assert.equal(radial.p1Theta, 75, 'queued radial update must apply once ready');
  await poll();
  assert.equal(sent.length, sentBeforeFlush, 'flushed pending radial update must not echo back');

  // Unlink while busy discards any queued radial update
  isReady = false;
  await sendFromHost('radial', { radial: { ...radial, p1Theta: 120 } });
  await sendFromHost('unlink', { kind: 'radial' });
  isReady = true;
  await poll();
  await poll();
  assert.equal(radial.p1Theta, 75, 'unlink must discard queued radial update');

  // Small scientific axis bound change (1e-8 -> 2e-8) is detected at full precision and emitted
  radial = { ...radial, yMax: 2e-8 };
  await poll();
  assert.equal(sent.at(-1).type, 'radial');
  assert.equal(sent.at(-1).radial.yMax, 2e-8);
  assert.equal(errors.length, 0);
});

test('b05120e audit finding 5: workspace FOV-only command preserves rolled cameraPose while non-FOV camera command clears it', async t => {
  const dom = new Window();
  t.after(() => dom.happyDOM.close());
  globalThis.window = dom.window;
  globalThis.document = dom.document;
  globalThis.performance = { now: () => 0 };
  const rolled = { position: [0, -3, 0], target: [0, 0, 0], up: [1, 0, 0], fov: 45 };
  let current = { version: 2, params: { showCMB: true, cameraFovDeg: 45, cameraAzimuthDeg: 0 }, cameraPose: structuredClone(rolled) };
  const ws = createViewWorkspace({
    capture: () => structuredClone(current),
    apply: async next => { current = structuredClone(next); },
    identity: () => 'ds1',
    ready: () => true,
    initial: () => ({ version: 2, params: { showCMB: true, cameraFovDeg: 45, cameraAzimuthDeg: 0 }, cameraPose: structuredClone(rolled) }),
    openComparison: () => {},
    storage: memory(),
    onError: msg => assert.fail(msg),
  });
  await ws.runCommand({ action: 'apply', patch: { cameraFovDeg: 55 } });
  assert.deepEqual(current.cameraPose, { ...rolled, fov: 55 }, 'FOV-only command must preserve rolled up vector');
  await ws.runCommand({ action: 'undo' });
  assert.deepEqual(current.cameraPose, rolled, 'undo must restore previous exact cameraPose');
  await ws.runCommand({ action: 'apply', patch: { cameraAzimuthDeg: 35 } });
  assert.equal(current.cameraPose, undefined, 'non-FOV camera command clears stale cameraPose');
});

test('5295d20 audit finding 1: busy source bridge queues initial request-radial, replies when ready, and cancels on unlink', async t => {
  // End-to-end host + two panes: A loading at 75°, B ready at 30°
  const dom = new Window();
  t.after(() => dom.happyDOM.close());
  const html = fs.readFileSync(new URL('../compare.html', import.meta.url), 'utf8').replace(/src="\.\/\?comparison[^"]*"/g, '');
  dom.document.body.innerHTML = html;
  const frames = [...dom.document.querySelectorAll('iframe')];
  const hostListeners = {};
  const hostWin = {
    location: { origin: 'https://viewer.test', href: 'https://viewer.test/compare.html', search: '' },
    addEventListener: (name, fn) => { hostListeners[name] = fn; },
  };
  const paneHandlers = [{}, {}];
  const panePolls = [null, null];
  const paneReady = [false, true];
  const paneRadials = [
    { show: true, p1Theta: 75, p1Phi: 10 },
    { show: true, p1Theta: 30, p1Phi: 20 },
  ];
  const paneWindows = [null, null];
  const createPaneWin = idx => ({
    parent: {
      postMessage: data => hostListeners.message?.({
        source: paneWindows[idx],
        origin: 'https://viewer.test',
        data,
      }),
    },
    location: { origin: 'https://viewer.test' },
    addEventListener: (name, fn) => { paneHandlers[idx][name] = fn; },
    setInterval: fn => { panePolls[idx] = fn; },
    clearInterval() {},
    postMessage: data => paneHandlers[idx].message?.({
      source: paneWindows[idx].parent,
      origin: 'https://viewer.test',
      data,
    }),
  });
  paneWindows[0] = createPaneWin(0);
  paneWindows[1] = createPaneWin(1);
  frames.forEach((frame, i) => {
    Object.defineProperty(frame, 'contentWindow', { value: paneWindows[i] });
  });
  mountComparison(dom.document, hostWin);

  const prevWindow = globalThis.window;
  t.after(() => { globalThis.window = prevWindow; });
  for (const idx of [0, 1]) {
    globalThis.window = paneWindows[idx];
    createComparisonBridge({
      captureCamera: () => pose, applyCamera: () => {},
      captureDataset: () => ({}), applyDataset: async () => {},
      captureView: () => 'DTV2:ok', applyView: async () => {},
      captureRadial: () => ({ ...paneRadials[idx] }),
      applyRadial: value => { paneRadials[idx] = { ...paneRadials[idx], ...value }; },
      ready: () => paneReady[idx],
      onError: msg => assert.fail(msg),
    });
  }

  // Enable Link radial profiles while pane A is still busy loading (ready = false)
  const linkRadialEl = dom.document.querySelector('#link-radial');
  linkRadialEl.checked = true;
  linkRadialEl.dispatchEvent(new dom.Event('change'));
  assert.equal(paneRadials[1].p1Theta, 30, 'B stays at 30° while A is still loading');

  // Once A becomes ready and polls, A replies with its queued snapshot and B updates to 75°
  paneReady[0] = true;
  await panePolls[0]();
  assert.equal(paneRadials[1].p1Theta, 75, 'B must sync to A (75°) as soon as A finishes loading without re-toggling');

  // Now verify unlink while A is busy cancels the queued request-radial
  paneReady[0] = false;
  paneRadials[0] = { show: true, p1Theta: 140, p1Phi: 90 };
  paneRadials[1] = { show: true, p1Theta: 30, p1Phi: 20 };
  linkRadialEl.checked = false;
  linkRadialEl.dispatchEvent(new dom.Event('change'));
  linkRadialEl.checked = true;
  linkRadialEl.dispatchEvent(new dom.Event('change'));
  linkRadialEl.checked = false;
  linkRadialEl.dispatchEvent(new dom.Event('change'));
  paneReady[0] = true;
  await panePolls[0]();
  assert.equal(paneRadials[1].p1Theta, 30, 'unlinking before A becomes ready must cancel the queued request-radial');
});

test('f022ef0 audit finding 2: busy destination bridge queues incoming linked camera pose, applies when ready without echo, and discards on unlink', async t => {
  const dom = new Window();
  t.after(() => dom.happyDOM.close());
  const html = fs.readFileSync(new URL('../compare.html', import.meta.url), 'utf8').replace(/src="\.\/\?comparison[^"]*"/g, '');
  dom.document.body.innerHTML = html;
  const frames = [...dom.document.querySelectorAll('iframe')];
  const hostListeners = {};
  const hostWin = {
    location: { origin: 'https://viewer.test', href: 'https://viewer.test/compare.html?link=0', search: '?link=0' },
    addEventListener: (name, fn) => { hostListeners[name] = fn; },
  };
  const paneHandlers = [{}, {}];
  const panePolls = [null, null];
  const paneReady = [true, false];
  const pose75 = { position: [0, -3.5, 0.8], target: [0, 0, 0], up: [0, 0, 1], fov: 75 };
  const pose30 = { position: [0, -3.5, 0.8], target: [0, 0, 0], up: [0, 0, 1], fov: 30 };
  const panePoses = [structuredClone(pose75), structuredClone(pose30)];
  const sentToHost = [[], []];
  const paneWindows = [null, null];
  const createPaneWin = idx => ({
    parent: {
      postMessage: data => {
        sentToHost[idx].push(data);
        hostListeners.message?.({
          source: paneWindows[idx],
          origin: 'https://viewer.test',
          data,
        });
      },
    },
    location: { origin: 'https://viewer.test' },
    addEventListener: (name, fn) => { paneHandlers[idx][name] = fn; },
    setInterval: fn => { panePolls[idx] = fn; },
    clearInterval() {},
    postMessage: data => paneHandlers[idx].message?.({
      source: paneWindows[idx].parent,
      origin: 'https://viewer.test',
      data,
    }),
  });
  paneWindows[0] = createPaneWin(0);
  paneWindows[1] = createPaneWin(1);
  frames.forEach((frame, i) => {
    Object.defineProperty(frame, 'contentWindow', { value: paneWindows[i] });
  });
  mountComparison(dom.document, hostWin);

  const prevWindow = globalThis.window;
  t.after(() => { globalThis.window = prevWindow; });
  for (const idx of [0, 1]) {
    globalThis.window = paneWindows[idx];
    createComparisonBridge({
      captureCamera: () => structuredClone(panePoses[idx]),
      applyCamera: value => { panePoses[idx] = structuredClone(value); },
      captureDataset: () => ({}), applyDataset: async () => {},
      captureView: () => 'DTV2:ok', applyView: async () => {},
      ready: () => paneReady[idx],
      onError: msg => assert.fail(msg),
    });
  }

  // Enable Link cameras while B is busy loading (A at 75° FOV, B at 30° FOV)
  const linkCamerasEl = dom.document.querySelector('#link-cameras');
  assert.equal(linkCamerasEl.checked, false);
  linkCamerasEl.checked = true;
  linkCamerasEl.dispatchEvent(new dom.Event('change'));
  assert.equal(panePoses[1].fov, 30, 'busy pane B must defer camera apply while loading');

  // Once B finishes loading and polls three times, B syncs to 75° FOV without echoing back
  paneReady[1] = true;
  const bSentBefore = sentToHost[1].length;
  await panePolls[1]();
  await panePolls[1]();
  await panePolls[1]();
  assert.equal(panePoses[0].fov, 75);
  assert.equal(panePoses[1].fov, 75, 'pane B must apply queued camera pose as soon as it becomes ready');
  assert.equal(sentToHost[1].length, bSentBefore, 'flushed camera pose must not echo back to pane A');

  // Multiple moves in A while B is busy coalesce to the latest pose
  paneReady[1] = false;
  panePoses[0] = { ...pose75, fov: 60 };
  await panePolls[0]();
  panePoses[0] = { ...pose75, fov: 52 };
  await panePolls[0]();
  assert.equal(panePoses[1].fov, 75);
  paneReady[1] = true;
  await panePolls[1]();
  assert.equal(panePoses[1].fov, 52, 'pane B must apply the latest queued camera pose');

  // Unlinking cameras while B is busy discards any queued camera pose
  paneReady[1] = false;
  panePoses[0] = { ...pose75, fov: 85 };
  await panePolls[0]();
  linkCamerasEl.checked = false;
  linkCamerasEl.dispatchEvent(new dom.Event('change'));
  paneReady[1] = true;
  await panePolls[1]();
  await panePolls[1]();
  assert.equal(panePoses[1].fov, 52, 'unlinking while busy must discard the queued camera pose');
});

test('f022ef0 audit finding 1: mergeNamedView preserves legacy panelLayoutVersion=1 for pre-f022ef0 saved named views', () => {
  const current = {
    version: 2,
    params: { showCMB: true },
    spectrum: { show: true, field: 'Br', panelLayoutVersion: 2, panelCustomPos: true, panelX: 0.2, panelY: 0.8 },
    radial: { show: true, p1Field: 'Br', panelLayoutVersion: 2, panelCustomPos: true, panelX: 0.2, panelY: 0.8 },
  };
  const legacySaved = {
    version: 2,
    params: { showCMB: true },
    spectrum: { show: true, field: 'T', panelCustomPos: true, panelX: 0.5, panelY: 0.755102, panelWidth: 540, panelPlotHeight: 320, panelCollapsed: false },
    radial: { show: true, p1Field: 'T', panelCustomPos: true, panelX: 0.5, panelY: 0.755102, panelWidth: 540, panelPlotHeight: 320, panelCollapsed: false },
  };
  const merged = mergeNamedView(current, legacySaved, true);
  assert.equal(merged.spectrum.panelLayoutVersion, 1);
  assert.equal(merged.spectrum.panelY, 0.755102);
  assert.equal(merged.radial.panelLayoutVersion, 1);
  assert.equal(merged.radial.panelY, 0.755102);

  // New v2 saved named view keeps panelLayoutVersion: 2
  const modernSaved = {
    version: 2,
    params: { showCMB: true },
    spectrum: { show: true, field: 'T', panelLayoutVersion: 2, panelCustomPos: true, panelX: 0.5, panelY: 0.854497, panelWidth: 540, panelPlotHeight: 320, panelCollapsed: false },
    radial: { show: true, p1Field: 'T', panelLayoutVersion: 2, panelCustomPos: true, panelX: 0.5, panelY: 0.854497, panelWidth: 540, panelPlotHeight: 320, panelCollapsed: false },
  };
  const mergedModern = mergeNamedView(current, modernSaved, true);
  assert.equal(mergedModern.spectrum.panelLayoutVersion, 2);
  assert.equal(mergedModern.radial.panelLayoutVersion, 2);
});
