import { COMMAND_EXAMPLES } from './viewer-commands.js';
import { commandSuggestions } from './command-suggestions.js';

export function attachMovableBar({
  element,
  handle,
  state = { customPos: false, x: 0, y: 0 },
  isOpen = () => true,
  ignoreTarget = () => false,
  document: doc = document,
}) {
  const win = doc.defaultView || (typeof window !== 'undefined' ? window : { innerWidth: 1200, innerHeight: 800 });
  let drag = null;
  let suppressClick = false;

  const isMobile = () => Boolean(doc.documentElement?.classList.contains('mobile-layout'));
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  const clampIntoViewport = (fitBody = false) => {
    if (!state.customPos || isMobile()) return;
    const vw = win.innerWidth || 1200;
    const vh = win.innerHeight || 800;
    const rect = element.getBoundingClientRect?.();
    const w = element.offsetWidth || rect?.width || 220;
    const h = element.offsetHeight || rect?.height || 36;
    const maxLeft = Math.max(4, vw - w - 4);
    const maxTop = fitBody && isOpen()
      ? Math.max(4, vh - Math.min(h, Math.round(vh * 0.72)) - 4)
      : Math.max(4, vh - 36);
    state.x = Math.round(clamp(state.x, 4, maxLeft));
    state.y = Math.round(clamp(state.y, 4, maxTop));
    element.style.left = `${state.x}px`;
    element.style.top = `${state.y}px`;
    element.style.right = 'auto';
    element.style.bottom = 'auto';
    element.style.transform = 'none';
    element.classList.add('is-moved');
  };

  const onPointerDown = event => {
    if (event.button !== 0 || isMobile() || ignoreTarget(event.target)) return;
    const rect = element.getBoundingClientRect?.() || { left: 0, top: 0 };
    const parsedLeft = parseFloat(element.style.left);
    const parsedTop = parseFloat(element.style.top);
    const left = Number.isFinite(rect.left) && (rect.width > 0 || rect.left !== 0)
      ? rect.left
      : (Number.isFinite(parsedLeft) ? parsedLeft : 18);
    const top = Number.isFinite(rect.top) && (rect.height > 0 || rect.top !== 0)
      ? rect.top
      : (Number.isFinite(parsedTop) ? parsedTop : 18);
    drag = { id: event.pointerId, x0: event.clientX, y0: event.clientY, left, top, moved: false };
    suppressClick = false;
  };

  const onPointerMove = event => {
    if (!drag || event.pointerId !== drag.id) return;
    const dx = event.clientX - drag.x0;
    const dy = event.clientY - drag.y0;
    if (!drag.moved) {
      if (Math.hypot(dx, dy) < 4) return;
      drag.moved = true;
      suppressClick = true;
      element.classList.add('is-dragging');
      handle.setPointerCapture?.(event.pointerId);
    }
    event.preventDefault();
    state.customPos = true;
    state.x = drag.left + dx;
    state.y = drag.top + dy;
    clampIntoViewport(false);
  };

  const endDrag = event => {
    if (!drag || (event.pointerId !== undefined && event.pointerId !== drag.id)) return;
    if (drag.moved) {
      if (handle.hasPointerCapture?.(drag.id)) handle.releasePointerCapture?.(drag.id);
      element.classList.remove('is-dragging');
    }
    drag = null;
  };

  const onClickCapture = event => {
    if (!suppressClick) return;
    suppressClick = false;
    event.preventDefault();
    event.stopImmediatePropagation();
  };

  const onResize = () => clampIntoViewport(false);

  handle.addEventListener('pointerdown', onPointerDown);
  handle.addEventListener('click', onClickCapture, true);
  win.addEventListener?.('pointermove', onPointerMove);
  win.addEventListener?.('pointerup', endDrag);
  win.addEventListener?.('pointercancel', endDrag);
  win.addEventListener?.('resize', onResize);

  if (state.customPos) clampIntoViewport(false);

  return {
    clamp: clampIntoViewport,
    state,
    dispose() {
      handle.removeEventListener('pointerdown', onPointerDown);
      handle.removeEventListener('click', onClickCapture, true);
      win.removeEventListener?.('pointermove', onPointerMove);
      win.removeEventListener?.('pointerup', endDrag);
      win.removeEventListener?.('pointercancel', endDrag);
      win.removeEventListener?.('resize', onResize);
    },
  };
}

export function createCommandBox({ execute, getSettings = () => [], document: doc = document }) {
  const box = doc.createElement('details');
  box.id = 'viewer-command-box';
  box.innerHTML = `<summary title="Click to expand / reduce; drag bar to move"><span class="command-summary-title">View commands</span><span class="command-summary-meta">local · free</span><button type="button" class="command-toggle-btn" aria-label="Expand view commands" aria-expanded="false" title="Expand / reduce">+</button></summary>
    <form><label for="viewer-command-input">Describe the view</label>
    <textarea id="viewer-command-input" aria-autocomplete="list" aria-controls="viewer-command-suggestions" aria-expanded="false" rows="3" maxlength="1200" placeholder="Show meridional ur, equatorial Br and CMB Br"></textarea>
    <div id="viewer-command-suggestions" role="listbox" aria-label="Command suggestions" hidden></div>
    <small class="command-completion-hint">↑/↓ choose · Tab completes · Enter accepts or applies</small>
    <div class="command-actions"><button type="submit">Apply</button><button type="button" data-action="undo">Undo</button><button type="button" data-action="redo">Redo</button><button type="button" data-action="reset">Reset view</button><button type="button" data-action="examples">Examples</button><button type="button" data-action="settings">All settings</button></div></form>
    <div class="command-feedback" role="status" aria-live="polite">Commands run in your browser. Open Examples to see supported phrases.</div>
    <div class="command-examples" hidden></div>
    <div class="command-settings" hidden>
      <label>Find a setting or field<input type="search" class="command-setting-search" placeholder="e.g. colour, camera, Br, phi" /></label>
      <label>Setting<select class="command-setting-list" size="5"></select></label>
      <label>Value<select class="command-setting-choice" hidden></select><input class="command-setting-value" type="text" /></label>
      <div class="command-setting-hint"></div><button type="button" data-action="insert">Use command</button>
      <small>View settings only. Use the existing buttons to load data, run playback or export.</small>
    </div>`;
  doc.body.appendChild(box);
  const summary = box.querySelector('summary');
  const toggleBtn = box.querySelector('.command-toggle-btn');
  const form = box.querySelector('form'), input = box.querySelector('textarea');
  const feedback = box.querySelector('.command-feedback'), examples = box.querySelector('.command-examples');
  const buttons = [...box.querySelectorAll('form button, .command-settings button')];
  const suggestionBox = box.querySelector('#viewer-command-suggestions');

  const movable = attachMovableBar({
    element: box,
    handle: summary,
    isOpen: () => Boolean(box.open),
    ignoreTarget: target => Boolean(target?.closest?.('.command-toggle-btn')),
    document: doc,
  });
  const syncToggleButton = () => {
    const open = Boolean(box.open);
    toggleBtn.textContent = open ? '−' : '+';
    toggleBtn.setAttribute('aria-expanded', String(open));
    toggleBtn.setAttribute('aria-label', open ? 'Reduce view commands' : 'Expand view commands');
    movable.clamp(open);
  };
  toggleBtn.addEventListener('click', event => {
    event.preventDefault();
    event.stopPropagation();
    box.open = !box.open;
    syncToggleButton();
  });
  box.addEventListener('toggle', syncToggleButton);

  let suggestions = [], activeSuggestion = -1;
  const hideSuggestions = () => {
    suggestions = []; activeSuggestion = -1; suggestionBox.hidden = true;
    suggestionBox.replaceChildren(); input.setAttribute('aria-expanded','false'); input.removeAttribute('aria-activedescendant');
  };
  const highlight = () => {
    [...suggestionBox.children].forEach((element,i)=>element.setAttribute('aria-selected',String(i===activeSuggestion)));
    if (activeSuggestion < 0) input.removeAttribute('aria-activedescendant');
    else {
      const element=suggestionBox.children[activeSuggestion];
      input.setAttribute('aria-activedescendant',element.id); element.scrollIntoView({block:'nearest'});
    }
  };
  const complete = index => {
    const suggestion=suggestions[index]; if (!suggestion) return;
    input.value=suggestion.value; hideSuggestions(); input.focus(); input.setSelectionRange(input.value.length,input.value.length); hideSuggestions();
  };
  const suggest = () => {
    if (input.disabled || input.selectionStart !== input.value.length || input.selectionEnd !== input.value.length) { hideSuggestions(); return; }
    suggestions=commandSuggestions(input.value,getSettings()); activeSuggestion=-1; suggestionBox.replaceChildren();
    suggestions.forEach((suggestion,i)=>{
      const item=doc.createElement('div'); item.id=`viewer-command-suggestion-${i}`;
      item.setAttribute('role','option'); item.setAttribute('aria-selected','false');
      const label=doc.createElement('span');label.textContent=suggestion.label;item.appendChild(label);
      if(suggestion.hint){const hint=doc.createElement('small');hint.textContent=suggestion.hint;item.appendChild(hint);}
      item.addEventListener('pointerdown',event=>event.preventDefault());
      item.addEventListener('click',()=>complete(i));suggestionBox.appendChild(item);
    });
    suggestionBox.hidden=!suggestions.length;input.setAttribute('aria-expanded',String(Boolean(suggestions.length)));
  };
  input.addEventListener('input',suggest);
  input.addEventListener('focus',suggest);
  input.addEventListener('blur',hideSuggestions);

  for (const example of COMMAND_EXAMPLES) {
    const button = doc.createElement('button');
    button.type = 'button'; button.textContent = example;
    button.addEventListener('click', () => { input.value = example; input.focus(); });
    examples.appendChild(button);
  }
  const catalogue = box.querySelector('.command-settings');
  const search = box.querySelector('.command-setting-search');
  const list = box.querySelector('.command-setting-list');
  const choices = box.querySelector('.command-setting-choice');
  const valueInput = box.querySelector('.command-setting-value');
  const hint = box.querySelector('.command-setting-hint');
  let settings = [];
  const selected = () => settings.find(s => s.key === list.value);
  const showValue = () => {
    const setting = selected();
    choices.replaceChildren();
    if (!setting) { hint.textContent = 'No matching setting. Try another search.'; return; }
    const values = setting.options || (setting.type === 'boolean' ? [{label:'on',value:true},{label:'off',value:false}] : null);
    choices.hidden = !values; valueInput.hidden = Boolean(values);
    if (values) {
      for (const item of values) {
        const option = doc.createElement('option'); option.value = String(item.value); option.textContent = item.label;
        choices.appendChild(option);
      }
      choices.value = String(setting.value);
      if (choices.selectedIndex < 0 && choices.options.length) choices.selectedIndex = 0;
    } else valueInput.value = String(setting.value);
    hint.textContent = setting.type === 'number'
      ? `${setting.integer ? 'Integer' : 'Number'}${setting.min !== undefined ? ` ≥ ${setting.min}` : ''}${setting.max !== undefined ? ` ≤ ${setting.max}` : ''}`
      : values ? `${values.length} available choices` : setting.color ? 'Hex colour, e.g. #3366cc' : 'Text (quoted automatically)';
  };
  const refreshSettings = () => {
    const oldKey = list.value, query = search.value.toLowerCase();
    settings = getSettings(); list.replaceChildren();
    for (const setting of settings) {
      const text = [setting.label, setting.key, ...(setting.aliases || []), ...(setting.options || []).map(o => o.label)].join(' ').toLowerCase();
      if (query && !text.includes(query)) continue;
      const option = doc.createElement('option'); option.value = setting.key; option.textContent = setting.label;
      list.appendChild(option);
    }
    if ([...list.options].some(o=>o.value===oldKey)) list.value = oldKey;
    showValue();
  };
  search.addEventListener('input', refreshSettings); list.addEventListener('change', showValue);
  box.querySelector('[data-action="settings"]').addEventListener('click', () => {
    catalogue.hidden = !catalogue.hidden;
    if (!catalogue.hidden) { refreshSettings(); search.focus(); }
  });
  box.querySelector('[data-action="insert"]').addEventListener('click', () => {
    const setting = selected(); if (!setting) return;
    const raw = choices.hidden ? valueInput.value : choices.value;
    if (!choices.hidden && choices.selectedIndex < 0) return;
    input.value = `set ${JSON.stringify(setting.label)} to ${setting.type === 'string' ? JSON.stringify(raw) : raw}`;
    input.focus();
  });
  const run = async text => {
    hideSuggestions();
    if (!text.trim()) { input.focus(); return; }
    for (const button of buttons) button.disabled = true;
    input.disabled = true; box.setAttribute('aria-busy', 'true');
    feedback.classList.remove('error'); feedback.textContent = 'Applying view…';
    try {
      const result = await execute(text);
      if (result.help) { examples.hidden = false; feedback.textContent = 'Choose an example, edit it, then Apply. Combine instructions with commas or “and”.'; }
      else feedback.textContent = result.message;
    } catch (error) {
      feedback.classList.add('error'); feedback.textContent = error.message;
    } finally {
      for (const button of buttons) button.disabled = false;
      input.disabled = false; box.removeAttribute('aria-busy');
      if (!catalogue.hidden) refreshSettings();
    }
  };
  form.addEventListener('submit', event => { event.preventDefault(); void run(input.value); });
  input.addEventListener('keydown', event => {
    if (event.isComposing) return;
    if (suggestions.length && ['ArrowDown','ArrowUp'].includes(event.key)) {
      event.preventDefault(); activeSuggestion=activeSuggestion<0 ? (event.key==='ArrowDown'?0:suggestions.length-1) : (activeSuggestion+(event.key==='ArrowDown'?1:-1)+suggestions.length)%suggestions.length; highlight(); return;
    }
    if (suggestions.length && ((event.key==='Tab' && !event.shiftKey) || (event.key==='Enter' && activeSuggestion>=0 && !event.shiftKey))) {
      event.preventDefault();complete(activeSuggestion<0?0:activeSuggestion);return;
    }
    if(event.key==='Escape' && suggestions.length){event.preventDefault();hideSuggestions();return;}
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); void run(input.value); }
    if (event.key === 'Escape') { box.open = false; syncToggleButton(); summary.focus(); }
  });
  box.querySelector('[data-action="reset"]').addEventListener('click', () => void run('reset view'));
  box.querySelector('[data-action="undo"]').addEventListener('click', () => void run('undo'));
  box.querySelector('[data-action="redo"]').addEventListener('click', () => void run('redo'));
  box.querySelector('[data-action="examples"]').addEventListener('click', () => { examples.hidden = !examples.hidden; });
  return { element: box, dispose: () => movable.dispose() };
}
