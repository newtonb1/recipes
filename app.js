const $ = (id) => document.getElementById(id);

let recipes = [];
let cur = null; // the open recipe
let editing = false;
let active = null; // { kind: 'item' | 'prep' | 'box' | 'notes', id } last cell clicked; a box is part of the heading
let ticked = new Set();
let undoStack = [];
let redoStack = [];
let bookTitle = 'Our Recipe Book';
let lastBackup = 0;
let lastChange = 0;

/* ---------- small helpers ---------- */

function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (k === 'text') n.textContent = v;
    else if (k in n && typeof v !== 'string') n[k] = v;
    else n.setAttribute(k, v);
  }
  n.append(...kids.flat().filter((x) => x != null && x !== false));
  return n;
}
const button = (text, onclick, props = {}) => el('button', { type: 'button', text, onclick, ...props });

let toastTimer;
function toast(text, label, action, { stay = false, onclose } = {}) {
  const t = $('toast');
  const close = () => { t.hidden = true; clearTimeout(toastTimer); };
  t.replaceChildren(el('span', { text }));
  if (action) t.append(button(label, () => { close(); action(); }));
  t.append(button('', () => { close(); onclose?.(); }, { class: 'x', 'aria-label': 'Dismiss' }));
  t.hidden = false;
  clearTimeout(toastTimer);
  if (!stay) toastTimer = setTimeout(close, action ? 12000 : 5000);
}

function download(name, blob) {
  const url = URL.createObjectURL(blob);
  const a = el('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
const fileName = (s) => s.trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '') || 'recipe';
const titleOf = (r) => r.title.trim() || 'Untitled recipe';

/* ---------- saving and undo ---------- */

const unsaved = new Set();
let saveTimer;
function touch(r = cur) {
  r.updated = lastChange = Date.now();
  unsaved.add(r);
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flush, 400);
}
async function flush() {
  clearTimeout(saveTimer);
  const batch = [...unsaved];
  unsaved.clear();
  try {
    await Promise.all([...batch.map(Store.put), batch.length && Store.set('lastChange', lastChange)]);
  } catch (e) {
    console.error(e);
    batch.forEach((r) => unsaved.add(r));
    toast('Could not save in this browser. Save a copy so nothing is lost.', 'Save', saveBook);
  }
  saveNote();
}

function remember() {
  undoStack.push(JSON.stringify(cur));
  if (undoStack.length > 200) undoStack.shift();
  redoStack = [];
  typing = null;
}
function change(fn) {
  remember();
  const focus = fn();
  touch();
  render(focus);
}
function timeTravel(from, to) {
  if (!from.length) return;
  to.push(JSON.stringify(cur));
  const old = JSON.parse(from.pop());
  Object.keys(cur).forEach((k) => delete cur[k]);
  Object.assign(cur, old);
  typing = null;
  touch();
  render();
}
const undo = () => timeTravel(undoStack, redoStack);
const redo = () => timeTravel(redoStack, undoStack);

/* Typing in one cell counts as a single undo step until there is a pause. */
let typing = null;
let typingTimer;
function typed(key, write) {
  const first = typing !== key;
  if (first) { remember(); typing = key; }
  clearTimeout(typingTimer);
  typingTimer = setTimeout(() => { typing = null; }, 1500);
  write();
  touch();
  if (first) syncTools();
  refit();
}

/* ---------- crossing off while cooking ---------- */

/* Kept for this tab only, so a phone that reloads mid-recipe remembers, and nothing prints crossed off. */
const doneKey = (r) => 'done:' + r.id;
function doneSet(r) {
  try { return new Set(JSON.parse(sessionStorage.getItem(doneKey(r)) ?? '[]')); } catch { return new Set(); }
}
function setDone(ids, on) {
  const done = doneSet(cur);
  ids.forEach((id) => (on ? done.add(id) : done.delete(id)));
  try { sessionStorage.setItem(doneKey(cur), JSON.stringify([...done])); } catch { /* still shown until reload */ }
  for (const c of $('desk').querySelectorAll('[data-done]')) {
    if (ids.includes(c.dataset.done)) c.setAttribute('aria-checked', String(on));
  }
  $('uncross').hidden = !$('desk').querySelector('[aria-checked=true]');
}
/* Finishing a step also finishes everything that went into it. */
function crossable(cell, id, inside, done) {
  const flip = () => { const on = cell.getAttribute('aria-checked') !== 'true'; setDone(on ? [id, ...inside] : [id], on); };
  for (const [k, v] of Object.entries({ role: 'checkbox', tabindex: '0', 'aria-checked': String(done.has(id)), 'data-done': id })) cell.setAttribute(k, v);
  cell.addEventListener('keydown', (e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); flip(); } });
  return flip;
}

/* ---------- bold, italic, underline, text color ---------- */

const STYLES = { b: ['bold', 'Bold'], i: ['italic', 'Italic'], u: ['underline', 'Underline'] };
const runsOf = (text, rich) => (rich && rich.map(([t]) => t).join('') === text ? rich : [[text, '']]);
function styled(runs) {
  return runs.map(([text, flags]) => [...flags].reduce((inner, c) => (Store.TEXT[c] ? el('font', { color: Store.TEXT[c][1] }, inner) : el(c, {}, inner)), document.createTextNode(text)));
}
/* '#b3261e' or 'rgb(179, 38, 30)' to its letter. Anything else counts as plain. */
function letterOf(color) {
  const rgb = /^rgba?\((\d+), ?(\d+), ?(\d+)/.exec(color);
  const hex = rgb ? '#' + rgb.slice(1).map((n) => (+n).toString(16).padStart(2, '0')).join('') : String(color).toLowerCase();
  return Object.keys(Store.TEXT).find((c) => Store.TEXT[c][1] === hex) ?? '';
}
/* Read what the browser's editor made back into plain runs, keeping only the styles used here. */
function readRuns(root) {
  const out = [];
  const add = (text, flags) => {
    const last = out.at(-1);
    if (last && last[1] === flags) last[0] += text; else if (text) out.push([text, flags]);
  };
  const visit = (node, flags) => {
    if (node.nodeType === 3) return add(node.data, flags);
    if (node.nodeName === 'BR') return add('\n', flags);
    const tag = { B: 'b', STRONG: 'b', I: 'i', EM: 'i', U: 'u' }[node.nodeName];
    const st = node.style ?? {};
    const on = new Set(flags);
    if (tag) on.add(tag);
    if (node !== root) {
      if (+st.fontWeight >= 600 || st.fontWeight === 'bold') on.add('b');
      if (st.fontStyle === 'italic') on.add('i');
      if (st.textDecoration?.includes('underline')) on.add('u');
      if (/^(DIV|P)$/.test(node.nodeName) && out.length) add('\n', '');
    }
    const color = node !== root && (node.getAttribute('color') || st.color);
    if (color) { Object.keys(Store.TEXT).forEach((c) => on.delete(c)); on.add(letterOf(color)); }
    const next = Store.flagsOf([...on].join(''));
    node.childNodes.forEach((k) => visit(k, next));
  };
  visit(root, '');
  const last = out.at(-1);
  if (last?.[0].endsWith('\n')) { last[0] = last[0].slice(0, -1); if (!last[0]) out.pop(); }
  return out;
}
function writeRuns(owner, key, richKey, runs) {
  const text = runs.map(([t]) => t).join('');
  owner[key] = text.trim() ? text : '';
  if (text.trim() && runs.some(([, f]) => f)) owner[richKey] = runs; else delete owner[richKey];
}
/* The heading's boxes keep their styles together in cur.rich. */
function writeBox(k, runs) {
  const own = { text: '' };
  writeRuns(own, 'text', 'rich', runs);
  cur[k] = own.text;
  const rich = { ...cur.rich };
  if (own.rich) rich[k] = own.rich; else delete rich[k];
  cur.rich = rich;
}
/* style is b, i, u, a text color letter, or '' for plain black. With words selected, styles just those words.
 * Otherwise a button styles the whole box, while a shortcut (or anything in the notes) styles what is typed next. */
function styleText(style, typingOn = false) {
  const toggles = style in STYLES;
  if (ticked.size) {
    const nodes = [...ticked].map((id) => Tree.find(cur.items, id));
    const all = nodes.every((n) => runsOf(n.text, n.rich).every(([, f]) => f.includes(style)));
    const next = (f) => (toggles ? (all ? f.replace(style, '') : f + style) : f.replace(/[A-Z]/g, '') + style);
    return change(() => nodes.forEach((n) => writeRuns(n, 'text', 'rich', runsOf(n.text, n.rich).map(([t, f]) => [t, Store.flagsOf(next(f))]))));
  }
  const box = byKey(['notes', 'box'].includes(active.kind) ? active.id ?? 'notes' : `${active.kind}:${active.id}`);
  if (!box) return;
  if (document.activeElement !== box) focusEnd(box);
  const whole = box.textContent && getSelection().isCollapsed && !typingOn && active.kind !== 'notes';
  if (whole) getSelection().selectAllChildren(box);
  document.execCommand('styleWithCSS', false, false);
  if (toggles) document.execCommand(STYLES[style][0]);
  else document.execCommand('foreColor', false, style ? Store.TEXT[style][1] : '#000000');
  if (whole) getSelection().collapseToEnd();
  showStyles();
}
/* Shows in the bar how the selected words look now. */
function showStyles() {
  const nodes = [...ticked].map((id) => Tree.find(cur.items, id)).filter(Boolean);
  const typingIn = document.activeElement?.isContentEditable;
  for (const b of $('bar').querySelectorAll('[data-style]')) {
    const flag = b.dataset.style;
    const on = nodes.length ? nodes.every((n) => runsOf(n.text, n.rich).every(([, f]) => f.includes(flag)))
      : typingIn && document.queryCommandState(STYLES[flag][0]);
    b.setAttribute('aria-pressed', String(!!on));
  }
  const letter = nodes.length ? (/[A-Z]/.exec(runsOf(nodes[0].text, nodes[0].rich)[0][1])?.[0] ?? '') : typingIn ? letterOf(document.queryCommandValue('foreColor')) : '';
  $('bar').querySelector('.letter')?.style.setProperty('--t', Store.TEXT[letter]?.[1] ?? '#000');
  for (const b of $('bar').querySelectorAll('[data-text]')) b.setAttribute('aria-pressed', String(b.dataset.text === letter));
}
document.addEventListener('selectionchange', () => { if (!$('bar').hidden) showStyles(); });

/* ---------- drawing a recipe ---------- */

/* Auto paper turns sideways once a recipe has enough steps to need the width. */
const MANY_STEPS = 6;
const isSide = (r) => (r.page.side === 'auto' ? Math.max(0, ...r.items.map(Tree.depth)) >= MANY_STEPS : r.page.side);

/* Editable text, or plain text when not editing. */
function field(edit, tag, cls, text, { key, hint, label, write, rich, onEnter, onPaste, onfocus }) {
  const content = rich ? styled(runsOf(text, rich.runs)) : [text];
  if (!edit) return el(tag, { class: cls }, content);
  const n = el(tag, { class: cls + ' field', 'data-key': key, 'data-hint': hint, role: 'textbox', 'aria-label': label, 'aria-multiline': 'true', spellcheck: 'true' }, text ? content : []);
  n.setAttribute('contenteditable', rich ? 'true' : 'plaintext-only');
  if (!rich && n.contentEditable !== 'plaintext-only') n.setAttribute('contenteditable', 'true');
  n.addEventListener('input', () => {
    if (rich) {
      const runs = readRuns(n);
      if (!runs.some(([t]) => t.trim())) n.textContent = '';
      return typed(key, () => rich.write(runs));
    }
    const value = n.innerText.replace(/\n$/, '');
    if (!value.trim()) n.textContent = '';
    typed(key, () => write(value.trim() ? value : ''));
  });
  n.addEventListener('focus', () => onfocus?.());
  n.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && onEnter) { e.preventDefault(); onEnter(); } else if (e.key === 'Enter' && rich && !e.isComposing) { e.preventDefault(); document.execCommand('insertLineBreak'); }
    const flag = (e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase();
    if (rich && flag && STYLES[flag]) { e.preventDefault(); styleText(flag, true); }
  });
  n.addEventListener('paste', (e) => {
    const t = e.clipboardData?.getData('text/plain');
    if (t == null) return;
    e.preventDefault();
    if (onPaste?.(t)) return;
    document.execCommand('insertText', false, onEnter ? t.replace(/\s*\n\s*/g, ' ').trim() : t);
  });
  return n;
}

function picture(id, alt) {
  const src = Store.images.get(id);
  return src ? el('img', { src, alt }) : null;
}

const NEW_KIND = '\u0000new';
function kindPicker(now, pick, props = {}, first = 'Choose') {
  const names = [...new Set([...KINDS, ...recipes.map((r) => r.category.trim()).filter(Boolean)])];
  const box = el('select', { 'aria-label': 'Kind', ...props, onchange: () => {
    if (box.value !== NEW_KIND) return pick(box.value);
    const own = el('input', { placeholder: 'Type a kind', 'aria-label': 'New kind', maxlength: '40' });
    let done = false;
    const finish = () => { if (!done) { done = true; pick(own.value.trim()); } };
    own.addEventListener('blur', finish);
    own.addEventListener('keydown', (e) => { if (e.key === 'Enter') finish(); });
    box.replaceWith(own);
    own.focus();
  } }, el('option', { value: '', text: first }), names.map((n) => el('option', { value: n, text: n, selected: n === now })), el('option', { value: NEW_KIND, text: 'Add your own' }));
  return box;
}

const fill = (n, ...kids) => { n.append(...kids.filter(Boolean)); return n; };

/* The instructions as imported, kept under the page to check against. They are not part of it and never print. */
let originalOpen = false;
function drawOriginal() {
  return el('details', { class: 'original', open: originalOpen, ontoggle: (e) => { originalOpen = e.target.open; } }, el('summary', { text: 'Original instructions' }),
    el('p', { text: cur.original }),
    editing ? el('div', { class: 'row' },
      button('Redraw the diagram from these', () => { change(() => Object.assign(cur, Import.redraw(cur))); toast('Diagram redrawn.', 'Undo', undo); }),
      button('Remove these instructions', () => change(() => { delete cur.original; }), { class: 'danger' })) : null);
}

/* Builds one recipe. The same function draws the screen, the printed page and the measuring copy. */
function drawSheet(r, { edit = false, live = false, number = 0 } = {}) {
  const meta = [
    ['serves', 'Makes', 'How many?'],
    ['time', 'Time', 'How long?'],
    ['from', 'From', 'Whose recipe?'],
    ['category', 'Kind', 'Desserts, soups'],
  ].filter(([k]) => edit || r[k].trim());

  // The heading's boxes can be colored too. Clicking anywhere in one puts the cursor in it.
  const box = (k, cls) => el('div', { class: cls + tint({ color: r.colors?.[k] }), 'data-box': k,
    onclick: edit ? (e) => { if (!e.target.closest('[data-key]')) focusKey(k); } : null });
  const head = el('header', { class: 'head' },
    fill(box('title', 'name'),
      field(edit, 'h1', '', r.title || (edit ? '' : titleOf(r)), {
        key: 'title', hint: 'Recipe name', label: 'Recipe name', onEnter: () => focusKey('serves'), onfocus: () => setActive('box', 'title'),
        rich: { runs: r.rich?.title, write: (v) => { writeBox('title', v); drawList(); } },
      }),
      number ? el('span', { class: 'number', text: `No. ${number}` }) : null),
    meta.length ? el('div', { class: 'meta' }, meta.map(([k, label, hint]) => {
      const cell = fill(box(k, 'fact'), el('span', { class: 'label', text: label }));
      if (k === 'category' && edit) {
        cell.append(kindPicker(r.category, (v) => change(() => { cur.category = v; }), { 'data-key': k, onfocus: () => setActive('box', k) }));
      } else {
        cell.append(field(edit, 'span', 'value', r[k], { key: k, hint, label, onEnter: () => {}, onfocus: () => setActive('box', k), rich: { runs: r.rich?.[k], write: (v) => writeBox(k, v) } }));
      }
      return cell;
    })) : null);

  const main = el('div', {}, drawDiagram(r, edit, live) ?? '');
  if (edit) {
    if (r.items.length) main.append(stepTray());
    main.append(el('div', { class: 'adders' },
      button('Ingredient', addIngredient, { 'aria-label': 'Add ingredient' }),
      button('Get-ready line', () => addPrep(), { 'aria-label': 'Add a get-ready line' }),
      button('Photos', () => pickPhotos(), { 'aria-label': 'Add photos' })));
  }
  if (edit || r.notes.trim()) {
    main.append(el('section', { class: 'notes' }, el('h2', { text: 'Notes' }),
      field(edit, 'div', 'body', r.notes, { key: 'notes', hint: 'Tips, swaps, family stories', label: 'Notes', rich: { runs: r.notesRich, write: (v) => writeRuns(cur, 'notes', 'notesRich', v) }, onfocus: () => setActive('notes') })));
  }
  const photos = drawPhotos(r, false, edit, live);
  const side = isSide(r);
  // On sideways paper the photos sit to the right of the diagram.
  const sheet = el('article', { class: `sheet ink-${r.page.ink ?? 'black'}${side ? ' sideways' : ''}${side && photos ? ' beside' : ''}` }, head,
    drawPhotos(r, true, edit, live), el('div', { class: 'spread' }, main, photos));
  return sheet;
}

const tint = (n) => (n.color ? ' c-' + n.color : '');
const itemKey = (n) => 'item:' + n.id;

function drawDiagram(r, edit, live) {
  const done = live ? doneSet(r) : null;
  const rows = Tree.layout(r.items);
  const cols = Math.max(1, ...rows.flat().map((c) => c.col + c.colspan));
  const body = el('tbody');
  const shownPrep = r.prep.filter((p) => edit || p.text.trim());
  for (const p of shownPrep) {
    const key = 'prep:' + p.id;
    const td = el('td', { class: 'prep' + tint(p), colSpan: cols, 'data-prep': p.id },
      field(edit, 'div', 'txt', p.text, {
        key, hint: 'Preheat the oven, grease the pan', label: 'Get-ready line',
        rich: { runs: p.rich, write: (v) => writeRuns(p, 'text', 'rich', v) }, onEnter: () => addPrep(p.id), onfocus: () => setActive('prep', p.id),
      }));
    if (edit) td.append(prepTab(p));
    if (live) td.addEventListener('click', crossable(td.firstChild, p.id, [], done));
    body.append(el('tr', {}, td));
  }
  for (const row of rows) {
    const tr = el('tr');
    for (const c of row) {
      if (c.blank) { tr.append(el('td', { class: 'gap', colSpan: c.colspan, rowSpan: c.rowspan, 'data-row': rows.indexOf(row) })); continue; }
      const n = c.node;
      const td = el('td', { class: (c.step ? 'step' : 'ing') + tint(n), rowSpan: c.rowspan, 'data-id': n.id });
      const pic = n.img && picture(n.img, n.text);
      const txt = field(edit, 'div', 'txt', n.text, {
        key: itemKey(n), hint: c.step ? 'Do what?' : 'Amount and ingredient', label: c.step ? 'Step' : 'Ingredient',
        rich: { runs: n.rich, write: (v) => writeRuns(n, 'text', 'rich', v) }, onfocus: () => setActive('item', n.id),
        onEnter: c.step ? null : () => addBelow(n.id),
        onPaste: c.step ? null : (t) => pasteList(n, t),
      });
      if (edit && !c.step) td.append(rowTab(n));
      const cell = el('div', { class: 'cell' }, pic, txt);
      td.append(cell);
      if (live && (n.text.trim() || pic)) {
        const inside = [];
        if (c.step) Tree.walk(n.kids, (k) => inside.push(k.id));
        td.addEventListener('click', crossable(cell, n.id, inside, done));
      }
      if (edit && c.step) stepHandles(td, n, txt);
      if (edit) td.addEventListener('click', (e) => { if (e.target === td || e.target.matches('.cell, img')) focusEnd(txt); });
      tr.append(td);
    }
    body.append(tr);
  }
  return body.children.length ? el('div', { class: 'diagram' }, el('p', { class: 'slide-cue', text: 'Slide sideways for later steps' }), el('table', {}, body)) : null;
}

/* One tab in the margin per row: click to select it, drag to move it, arrow keys do the same. */
function rowTab(n) {
  const name = n.text || 'ingredient';
  return el('span', {
    class: 'tab', role: 'checkbox', tabindex: '0', 'aria-checked': String(ticked.has(n.id)), 'aria-label': 'Select ' + name,
    title: 'Click to select, drag to move',
    onpointerdown: (e) => dragRow(e, n),
    onclick: (e) => { e.stopPropagation(); if (!dragged) toggleTick(n.id, e.currentTarget); },
    onkeydown: (e) => {
      if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); toggleTick(n.id, e.currentTarget); }
      const dir = { ArrowUp: -1, ArrowDown: 1 }[e.key];
      if (!dir) return;
      e.preventDefault();
      change(() => { Tree.move(cur.items, n.id, dir); });
      $('desk').querySelector(`td[data-id="${CSS.escape(n.id)}"] .tab`)?.focus();
    },
  });
}
function toggleTick(id, tab) {
  ticked.has(id) ? ticked.delete(id) : ticked.add(id);
  tab.setAttribute('aria-checked', String(ticked.has(id)));
  showTicks();
}
function prepTab(p) {
  const shift = (to) => change(() => { cur.prep.splice(to, 0, cur.prep.splice(cur.prep.findIndex((x) => x.id === p.id), 1)[0]); });
  return el('span', {
    class: 'tab', role: 'button', tabindex: '0', 'aria-label': 'Move get-ready line, use the up and down arrow keys', title: 'Drag to move',
    onpointerdown: (e) => dragPrep(e, p, shift),
    onkeydown: (e) => {
      const to = cur.prep.findIndex((x) => x.id === p.id) + ({ ArrowUp: -1, ArrowDown: 1 }[e.key] ?? NaN);
      if (!(to >= 0 && to < cur.prep.length)) return;
      e.preventDefault();
      shift(to);
      $('desk').querySelector(`td[data-prep="${CSS.escape(p.id)}"] .tab`)?.focus();
    },
  });
}

/* A step is dragged by its cell. Its top and bottom edges stretch it over more or fewer ingredients. */
function stepHandles(td, n, txt) {
  td.addEventListener('pointerdown', (e) => {
    if (e.target.closest('.edge')) return;
    dragStep(e, n, { from: td, typing: document.activeElement === txt && e.target.closest('.txt') && e.pointerType === 'mouse' });
  });
  for (const edge of ['top', 'bottom']) {
    td.append(el('button', {
      type: 'button', class: 'edge ' + edge, title: 'Drag to cover more or fewer ingredients',
      'aria-label': `${edge === 'top' ? 'Top' : 'Bottom'} edge of ${n.text || 'step'}. Up and down arrow keys change what it covers`,
      onclick: (e) => e.stopPropagation(),
      onpointerdown: (e) => dragEdge(e, n, edge),
      onkeydown: (e) => {
        const dir = { ArrowUp: -1, ArrowDown: 1 }[e.key];
        if (!dir) return;
        e.preventDefault();
        const ids = stretched(n, edge, (at) => at + dir);
        if (!ids) return;
        change(() => { Tree.cover(cur.items, n, ids); });
        $('desk').querySelector(`td[data-id="${CSS.escape(n.id)}"] .edge.${edge}`)?.focus();
      },
    }));
  }
}
const rowIds = () => cur.items.flatMap(Tree.leaves).map((l) => l.id);
/* The ingredients a step would cover if one edge moved to another row. */
function stretched(n, edge, moveTo) {
  const all = rowIds();
  const now = Tree.leaves(n).map((l) => all.indexOf(l.id));
  let [a, b] = [now[0], now.at(-1)];
  if (edge === 'top') a = Math.min(b, Math.max(0, moveTo(a)));
  else b = Math.max(a, Math.min(all.length - 1, moveTo(b)));
  return a === now[0] && b === now.at(-1) ? null : all.slice(a, b + 1);
}

/* Ready-made steps to drag onto the diagram, in any order. */
const COMMON = ['mix', 'whisk', 'melt', 'fold in', 'chill', 'bake'];
function stepTray() {
  const chip = (text) => {
    const label = text || 'Blank step';
    return el('button', {
      type: 'button', class: 'chip', text: label,
      onpointerdown: (e) => dragStep(e, { id: Tree.newId(), text, kids: [] }, { from: e.currentTarget, label }),
      onclick: () => { if (!dragged) addStep(text); },
    });
  };
  return el('div', { class: 'tray' },
    chip(''), COMMON.map(chip), el('span', { class: 'quiet', text: 'Drag onto the diagram' }));
}
function addStep(text = '') {
  change(() => {
    const step = ticked.size ? Tree.join(cur.items, ticked) : Tree.wrapAll(cur.items);
    step.text = text;
    ticked.clear();
    return itemKey(step);
  });
}

function drawPhotos(r, top, edit, live) {
  const photos = r.photos.filter((p) => p.top === top && Store.images.has(p.img));
  if (!photos.length) return null;
  return el('div', { class: 'photos' }, photos.map((p) => {
    const set = (k, v) => change(() => { cur.photos.find((x) => x.id === p.id)[k] = v; });
    const pic = picture(p.img, p.caption || 'Photo of ' + titleOf(r));
    return el('figure', { class: p.size },
      live ? el('button', { type: 'button', class: 'photo', 'aria-label': 'Enlarge: ' + pic.alt, onclick: () => enlarge(pic, p.caption) }, pic) : pic,
      edit || p.caption.trim() ? field(edit, 'figcaption', '', p.caption, {
        key: 'photo:' + p.id, hint: 'Caption', label: 'Photo caption', onEnter: () => {}, onfocus: () => setActive('photo', p.id), rich: { runs: p.rich, write: (v) => writeRuns(p, 'caption', 'rich', v) },
      }) : null,
      edit ? el('div', { class: 'photo-tools' },
        ['small', 'medium', 'large'].map((s) => button(s[0].toUpperCase() + s.slice(1), () => set('size', s), { 'aria-pressed': String(p.size === s) })),
        button(top ? 'Move below' : 'Move to top', () => set('top', !top)),
        button('Remove', () => change(() => { cur.photos = cur.photos.filter((x) => x.id !== p.id); }))) : null);
  }));
}

function enlarge(pic, caption) {
  const big = el('img', { src: pic.src, alt: pic.alt });
  $('viewer-body').replaceChildren(big, caption.trim() ? el('p', { text: caption }) : '');
  const a = pic.getBoundingClientRect();
  $('viewer').showModal();
  const b = big.getBoundingClientRect();
  if (b.width) glide(big, `translate(${a.left + a.width / 2 - b.left - b.width / 2}px, ${a.top + a.height / 2 - b.top - b.height / 2}px) scale(${a.width / b.width})`);
}

/* ---------- motion: only to show where something went ---------- */

const still = matchMedia('(prefers-reduced-motion: reduce)');
function glide(node, from) {
  if (!still.matches) node.animate([{ transform: from }, { transform: 'none' }], { duration: 240, easing: 'cubic-bezier(.2, .8, .2, 1)' });
}
function whereCells() {
  const spots = new Map();
  for (const td of $('desk').querySelectorAll('td[data-id]')) spots.set(td.dataset.id, td.querySelector('.cell').getBoundingClientRect());
  return spots;
}
/* After a join, move or undo, each row slides from its old place and new cells flash yellow. */
function showMoves(before) {
  if (still.matches) return;
  for (const td of $('desk').querySelectorAll('td[data-id]')) {
    const a = before.get(td.dataset.id);
    if (!a) { td.animate([{ backgroundColor: '#fff0a3' }, { backgroundColor: 'transparent' }], { duration: 1100, easing: 'ease-out' }); continue; }
    const b = td.querySelector('.cell').getBoundingClientRect();
    const [x, y] = [a.left - b.left, a.top - b.top];
    if (Math.abs(x) + Math.abs(y) > 2) for (const part of td.children) glide(part, `translate(${x}px, ${y}px)`);
  }
}

/* ---------- fitting to paper ---------- */

const INCH = 96;
const BASE = { small: 0.85, normal: 1, large: 1.2 };
const SMALLEST = 0.66; // about 8pt type

/* Lays the recipe out at real letter size, off screen, and finds the largest type that fits. */
async function fitted(r, number) {
  await Store.loadImages(r);
  const sheet = drawSheet(r, { number });
  const wide = (isSide(r) ? 10 : 7.5) * INCH;
  const tall = (isSide(r) ? 7.5 : 10) * INCH - 8;
  const box = el('div', { style: `width:${wide}px` }, sheet);
  $('measure').append(box);
  await Promise.all([document.fonts.ready, ...[...sheet.querySelectorAll('img')].map((i) => i.decode().catch(() => {}))]);
  const table = sheet.querySelector('table');
  let scale = BASE[r.page.size];
  const spills = () => !!table && table.offsetWidth > table.parentElement.clientWidth + 1;
  const over = () => {
    sheet.style.setProperty('--s', scale);
    return (r.page.fit && sheet.offsetHeight > tall) || spills();
  };
  sheet.style.setProperty('--s', scale);
  // Many steps: narrow the columns before shrinking the type.
  sheet.classList.toggle('tight', spills());
  // No room for photos at the side: they go underneath instead.
  if (spills()) sheet.classList.remove('beside');
  sheet.classList.remove('tight');
  const tight = spills();
  sheet.classList.toggle('tight', tight);
  const beside = sheet.classList.contains('beside');
  // Photos give up room before the words do.
  let photo = 1;
  const setPhoto = () => sheet.style.setProperty('--p', photo);
  setPhoto();
  if (r.photos.length) while (over() && !spills() && photo > 0.5) { photo = Math.max(0.5, photo - 0.05); setPhoto(); }
  while (over() && scale > SMALLEST) scale = Math.max(SMALLEST, scale - 0.02);
  // Nothing may hang off the paper's edge, however small that makes it.
  while (spills() && scale > 0.4) { scale = Math.max(0.4, scale - 0.02); sheet.style.setProperty('--s', scale); }
  const pages = Math.ceil(sheet.offsetHeight / tall);
  const tooWide = spills();
  box.remove();
  return { sheet, scale, photo, pages, tight, beside, tooWide };
}

let fitTimer;
function refit() {
  clearTimeout(fitTimer);
  fitTimer = setTimeout(fitNow, 250);
}
let fitRun = 0;
async function fitNow() {
  clearTimeout(fitTimer);
  const run = ++fitRun;
  const r = cur;
  if (!r) { $('print').replaceChildren(); return; }
  const fit = await fitted(r);
  if (run !== fitRun || r !== cur) return;
  const shown = $('desk').querySelector('.sheet');
  shown?.style.setProperty('--s', fit.scale);
  shown?.style.setProperty('--p', fit.photo);
  shown?.style.setProperty('--pages', fit.pages);
  shown?.classList.toggle('tight', fit.tight);
  shown?.classList.toggle('beside', fit.beside);
  // Kept ready so the browser's own Print menu also works.
  setPaper(isSide(r));
  $('print').replaceChildren(el('div', { class: 'page' }, fit.sheet));
  const diagram = $('desk').querySelector('.diagram');
  if (diagram) diagram.classList.toggle('slides', diagram.scrollWidth > diagram.clientWidth + 2);
  const note = $('fit-note');
  if (note) {
    note.textContent = fit.tooWide ? 'Too wide for the page. Try sideways paper.'
      : fit.pages === 1 ? 'Fits on 1 page' : `Prints on ${fit.pages} pages`;
  }
}
function setPaper(side) {
  // In a whole-book print each recipe picks its own direction. A general size here would override that.
  $('paper').textContent = side == null ? '@page { margin: 0.5in; }'
    : `@page { size: letter ${side ? 'landscape' : 'portrait'}; margin: 0.5in; }`;
}

async function printRecipe() {
  await fitNow();
  window.print();
}

/* Every recipe laid out on its own page, and a contents page when it is the whole book. */
async function bookPages(list, whole) {
  clearTimeout(fitTimer);
  fitRun++;
  const pages = [];
  const contents = el('div', { class: 'contents' });
  let number = 0;
  for (const [kind, group] of grouped(list)) {
    const ol = el('ol');
    for (const r of group) {
      number++;
      ol.append(el('li', {}, el('span', { text: titleOf(r) }), el('span', { text: `No. ${number}` })));
      pages.push({ recipe: r, node: (await fitted(r, whole ? number : 0)).sheet, side: isSide(r) });
    }
    contents.append(el('h2', { text: kind === KIND_NONE ? 'Other recipes' : kind }), ol);
  }
  if (whole) pages.unshift({ node: el('div', {}, el('h1', { class: 'cover', text: bookTitle }), contents), side: false });
  return pages;
}
async function printPages(pages) {
  setPaper(null);
  $('print').replaceChildren(...pages.map(({ node, side }) => el('div', { class: 'page ' + (side ? 'land' : 'port') }, node)));
  window.addEventListener('afterprint', refit, { once: true });
  window.print();
}
async function printBook() {
  if (!recipes.length) return toast('There are no recipes to print yet.');
  await printPages(await bookPages(recipes, true));
}

/* ---------- PDF and Word files ---------- */

/* Puts a page on the hidden desk at its real width while fn reads it. */
async function layOut(node, side, fn) {
  const box = el('div', { style: `width:${(side ? 10 : 7.5) * INCH}px` }, node);
  $('measure').append(box);
  try {
    await Promise.all([document.fonts.ready, ...[...box.querySelectorAll('img')].map((i) => i.decode().catch(() => {}))]);
    return await fn(box);
  } finally { box.remove(); }
}
async function savePdf(list, name, whole) {
  if (!list.length) return toast('There are no recipes to save yet.');
  toast('Making the PDF.', null, null, { stay: true });
  try {
    await flush();
    download(name + '.pdf', await Export.pdf(await bookPages(list, whole), whole ? bookTitle : titleOf(list[0]), layOut));
    toast('PDF saved.');
  } catch (e) { console.error(e); toast('The PDF could not be made. Use Print and choose Save as PDF instead.'); } finally { if (cur) refit(); }
}
async function saveWord(list, name, title) {
  if (!list.length) { toast('There are no recipes to save yet.'); return false; }
  toast('Making the Word file.', null, null, { stay: true });
  try {
    await flush();
    const pages = (await bookPages(list, false)).map(({ recipe, node, side }) => ({ recipe, sheet: node, side }));
    download(name + '.docx', await Export.word(pages, title || titleOf(list[0]), await Store.toFile(list, title), layOut));
    toast('Saved. You can open this file in Word, or here again to get everything back.');
    return true;
  } catch (e) { console.error(e); toast('The Word file could not be made.'); return false; } finally { if (cur) refit(); }
}

/* Just these recipes, one after another, with no contents page. */
async function printSome(list) { await printPages(await bookPages(list, false)); }

/* ---------- screen ---------- */

const KINDS = ['Appetizers', 'Entrees', 'Sides', 'Soups & Salads', 'Breads', 'Breakfast', 'Desserts', 'Drinks'];
const KIND_NONE = 'Not sorted';
function grouped(list) {
  const groups = new Map();
  const names = new Map();
  for (const r of [...list].sort((a, b) => titleOf(a).localeCompare(titleOf(b)))) {
    const kind = r.category.trim();
    const k = kind.toLowerCase();
    if (!names.has(k)) names.set(k, kind || KIND_NONE);
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  const place = (k) => { const i = KINDS.findIndex((x) => x.toLowerCase() === k); return i < 0 ? KINDS.length : i; };
  return [...groups].sort(([a], [b]) => (!a) - (!b) || place(a) - place(b) || a.localeCompare(b)).map(([k, v]) => [names.get(k), v]);
}

/* The home page shows each recipe as a small picture of its real page, drawn when it scrolls into view. */
const watcher = new IntersectionObserver((seen) => seen.forEach(async ({ isIntersecting, target }) => {
  if (!isIntersecting) return;
  watcher.unobserve(target);
  const r = recipes.find((x) => x.id === target.dataset.recipe);
  if (!r) return;
  await Store.loadImages(r);
  const cover = r.photos.map((p) => Store.images.get(p.img)).find(Boolean);
  const sheet = cover ? el('img', { src: cover, alt: '' }) : drawSheet(r);
  // Short recipes are drawn larger so they fill their card.
  const rows = r.items.flatMap(Tree.leaves).length + r.prep.length;
  const roomy = Math.max(0, ...r.items.map(Tree.depth)) <= 3;
  sheet.style.setProperty('--s', roomy && rows <= 5 ? 1.7 : roomy && rows <= 8 ? 1.3 : 1);
  target.querySelector('.mini').replaceChildren(sheet);
  const table = sheet.querySelector('table');
  for (const s of [1.3, 1]) if (table && table.offsetWidth > table.parentElement.clientWidth + 1) sheet.style.setProperty('--s', s);
}), { rootMargin: '300px' });
const cards = new Map(); // kept between visits so the page doesn't flicker
function miniature(r) {
  const stamp = r.updated + r.title;
  if (cards.get(r.id)?.stamp === stamp) return cards.get(r.id).node;
  const node = el('button', { type: 'button', class: 'card', 'data-recipe': r.id, 'aria-label': titleOf(r), onclick: () => { const now = recipes.find((x) => x.id === r.id); picking ? pick(now) : openRecipe(now); } },
    el('span', { class: 'paper' }, el('span', { class: 'mini', 'aria-hidden': 'true', inert: true })),
    el('b', { text: titleOf(r) }), r.time.trim() ? el('small', { text: r.time }) : null);
  watcher.observe(node);
  cards.set(r.id, { stamp, node });
  return node;
}

/* ---------- choosing recipes on the home page ---------- */

const picked = new Set();
let picking = false;
function pick(r) {
  picking = true;
  picked.has(r.id) ? picked.delete(r.id) : picked.add(r.id);
  drawPicks();
}
function stopPicking() { picking = false; picked.clear(); drawPicks(); }
function pickMark(r) {
  return el('button', { type: 'button', class: 'mark', role: 'checkbox', 'aria-checked': 'false', 'data-pick': r.id, 'aria-label': 'Select ' + titleOf(r), onclick: () => pick(r) });
}
const divider = () => el('span', { class: 'divider', 'aria-hidden': 'true' });
function drawPicks() {
  $('home').classList.toggle('picking', picking);
  $('select').textContent = picking ? 'Cancel' : 'Select';
  for (const m of $('list').querySelectorAll('.mark')) m.setAttribute('aria-checked', String(picked.has(m.dataset.pick)));
  const bar = $('pickbar');
  bar.hidden = !picking;
  if (!picking) return;
  const chosen = () => grouped(recipes.filter((r) => picked.has(r.id))).flatMap(([, list]) => list);
  const shown = [...$('list').querySelectorAll('.mark')].map((m) => m.dataset.pick);
  const off = !picked.size;
  const every = shown.length > 0 && shown.every((id) => picked.has(id));
  const info = el('div', { class: 'info' }, el('span', { text: off ? 'Choose recipes' : `${picked.size} selected`, role: 'status' }),
    button(every ? 'Clear' : 'Select all', () => { if (every) picked.clear(); else shown.forEach((id) => picked.add(id)); drawPicks(); $('pickbar').querySelector('.info button').focus(); }, { class: 'quiet-button', disabled: !shown.length }));
  const close = button('', stopPicking, { class: 'x', 'aria-label': 'Close' });
  // Nothing to do until something is chosen, so the actions appear with the first one.
  if (off) return bar.replaceChildren(info, close);
  const move = (kind) => { chosen().forEach((r) => { r.category = kind; touch(r); }); stopPicking(); drawList(); toast(`Moved to ${kind}.`); };
  const names = [...new Set([...KINDS, ...recipes.map((r) => r.category.trim()).filter(Boolean)])];
  const own = el('input', { placeholder: 'Or type your own', 'aria-label': 'Move to a new kind', maxlength: '40', onkeydown: (e) => { if (e.key === 'Enter' && own.value.trim()) move(own.value.trim()); } });
  bar.replaceChildren(info, divider(),
    el('div', { class: 'acts' },
      el('details', { class: 'menu up move' }, el('summary', { class: 'with-icon folder', text: 'Move to' }), el('div', {}, names.map((n) => button(n, () => move(n))), own)),
      button('Delete', () => removeRecipes(chosen()), { class: 'with-icon bin danger' }),
      button('Print', () => printSome(chosen()), { class: 'with-icon printer primary' })),
    divider(), close);
}

let kindShown = null; // null is every recipe
/* Tabs for the kinds of recipe. Cards glide to their new places when the tab changes. */
function drawKinds(groups) {
  const own = groups.map(([name]) => name).filter((n) => !KINDS.some((k) => k.toLowerCase() === n.toLowerCase()));
  const names = [...KINDS, ...own];
  if (!names.includes(kindShown)) kindShown = null;
  const old = pillAt($('kinds'));
  $('kinds').replaceChildren(choices('Show', 'kind', kindShown, [[null, 'All'], ...names.map((n) => [n, n])], (_, kind) => {
    const before = new Map([...$('list').querySelectorAll('.card')].map((c) => [c.dataset.recipe, c.getBoundingClientRect()]));
    kindShown = kind;
    drawList();
    $('kinds').querySelector(':checked')?.focus({ preventScroll: true });
    if (still.matches) return;
    for (const c of $('list').querySelectorAll('.card')) {
      const a = before.get(c.dataset.recipe);
      const b = c.getBoundingClientRect();
      if (a) glide(c, `translate(${a.left - b.left}px, ${a.top - b.top}px)`);
      else c.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 240 });
    }
  }));
  slidePill($('kinds'), old);
}

function drawList() {
  const q = $('search').value.trim().toLowerCase();
  const words = (r) => {
    const parts = [r.original ?? '', r.title, r.category, r.from, r.notes];
    Tree.walk(r.items, (n) => parts.push(n.text));
    return parts.join(' ').toLowerCase();
  };
  const hits = q ? recipes.filter((r) => q.split(/\s+/).every((w) => words(r).includes(w))) : recipes;
  if (!cur) {
    const groups = grouped(recipes);
    drawKinds(groups);
    $('kinds').hidden = !!q;
    const shown = q ? grouped(hits) : groups.filter(([name]) => !kindShown || name.toLowerCase() === kindShown.toLowerCase());
    const list = shown.flatMap(([, rs]) => rs).sort((a, b) => titleOf(a).localeCompare(titleOf(b)));
    $('list').replaceChildren(el('ul', {},
      q ? null : el('li', {}, el('button', { type: 'button', class: 'blank', id: 'new', onclick: newRecipe }, el('span', { class: 'sheet-blank' }), el('b', { text: 'New recipe' }))),
      list.map((r) => el('li', {}, miniature(r), pickMark(r)))));
    drawPicks();
    if (!hits.length && q) $('list').append(el('p', { class: 'empty', text: 'No recipes match that search.' }));
    else if (!list.length && kindShown) $('list').firstChild.append(el('li', { class: 'none quiet', text: `No ${kindShown.toLowerCase()} yet` }));
  }
  document.title = cur ? `${titleOf(cur)} · ${bookTitle}` : bookTitle;
}

const day = (t) => new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
function saveNote() {
  $('save-note').textContent = `Word file, opens here again. ${lastBackup ? `Last saved ${day(lastBackup)}` : 'Not saved yet'}`;
}
/* A reminder on the home page every few days while there are changes no saved copy has. */
const REMIND = 3 * 864e5;
async function remindSave() {
  if (cur || !$('toast').hidden || lastChange <= lastBackup) return;
  const since = Math.max(lastBackup, (await Store.get('reminded')) ?? 0);
  if (!since) return Store.set('reminded', Date.now());
  if (Date.now() - since < REMIND || cur) return;
  const later = () => Store.set('reminded', Date.now());
  toast('Recipes live only in this browser. Keep a copy?', 'Save', () => { later(); saveBook(); }, { stay: true, onclose: later });
}

let homeY = 0;
async function openRecipe(r, edit = false) {
  flush();
  const last = cur;
  const card = (x) => x && $('list').querySelector(`[data-recipe="${CSS.escape(x.id)}"]`);
  const fromCard = !last && !edit ? card(r) : null;
  if (!last) homeY = scrollY;
  cur = r;
  editing = edit;
  active = null;
  ticked.clear();
  undoStack = [];
  redoStack = [];
  typing = null;
  $('bar').hidden = true;
  $('toast').hidden = true;
  if (r) { picking = false; picked.clear(); }
  const hash = r ? '#' + encodeURIComponent(r.id) : '#';
  if (location.hash !== hash && !(hash === '#' && !location.hash)) history.pushState(null, '', hash);
  if (r) await Store.loadImages(r);
  if (cur !== r) return;
  const show = () => {
    document.body.classList.toggle('show-list', !r);
    drawList();
    render(edit ? 'title' : null);
    scrollTo(0, r ? 0 : homeY);
    if (r && !edit && last !== r) $('tools').querySelector('.back').focus({ preventScroll: true });
    if (!r && last) card(last)?.focus({ preventScroll: true });
  };
  // The small page grows into the real one.
  if (!fromCard || still.matches || !document.startViewTransition) show();
  else {
    const mini = fromCard.querySelector('.mini');
    mini.style.viewTransitionName = 'page';
    await document.startViewTransition(() => {
      mini.style.viewTransitionName = '';
      show();
      $('desk').firstChild.style.viewTransitionName = 'page';
    }).finished.catch(() => {});
    $('desk').firstChild?.style.removeProperty('view-transition-name');
  }
  if (!r) remindSave();
}

function render(focus) {
  const y = scrollY;
  document.body.classList.toggle('editing', !!cur && editing);
  if (!cur) {
    $('tools').replaceChildren();
    $('desk').replaceChildren();
    $('bar').hidden = true;
    refit();
    return;
  }
  const old = $('desk').querySelector('.sheet');
  const scale = old?.style.getPropertyValue('--s') || BASE[cur.page.size];
  const sheet = drawSheet(cur, { edit: editing, live: !editing });
  sheet.dataset.for = cur.id + editing;
  const before = editing && old?.dataset.for === sheet.dataset.for ? whereCells() : null;
  const toolId = document.activeElement?.closest('#tools') && document.activeElement.id;
  sheet.style.setProperty('--s', scale);
  sheet.style.setProperty('--p', old?.style.getPropertyValue('--p') || 1);
  sheet.classList.toggle('tight', !!old?.classList.contains('tight'));
  const pills = pillAt($('tools'));
  drawTools();
  slidePill($('tools'), pills);
  $('desk').replaceChildren(sheet, ...(cur.original ? [drawOriginal()] : []));
  const ids = new Set();
  Tree.walk(cur.items, (n) => ids.add(n.id));
  ticked = new Set([...ticked].filter((id) => ids.has(id)));
  if (active && !['notes', 'box'].includes(active.kind) && !(active.kind === 'item' ? ids.has(active.id) : active.kind === 'photo' ? cur.photos.some((p) => p.id === active.id) : cur.prep.some((p) => p.id === active.id))) active = null;
  scrollTo(0, y);
  if (focus) focusKey(focus);
  else if (toolId) $(toolId)?.focus({ preventScroll: true });
  if (before) showMoves(before);
  showTicks();
  fitNow();
}

function menu(cls, label, name, ...items) {
  const open = $('tools').querySelector(`details.${cls}`)?.open;
  return el('details', { class: 'menu ' + cls, open: !!open }, el('summary', { 'aria-label': name, title: name }, label), el('div', {}, items));
}
function drawTools() {
  const r = cur;
  const setPage = (k, v) => change(() => { cur.page[k] = v; });
  const more = menu('more', el('span', { class: 'dots' }), 'More', 
    button('Make a copy', duplicate),
    button('Save as PDF', () => savePdf([r], fileName(titleOf(r)), false)),
    button('Save as Word', () => saveWord([r], fileName(titleOf(r)), '')),
    button('Delete recipe', removeRecipe, { class: 'danger' }));
  const page = editing ? menu('page-menu', 'Page', 'Page setup',
    choices('Paper', 'side', r.page.side, [['auto', 'Auto'], [false, 'Upright'], [true, 'Sideways']], setPage),
    choices('Text', 'size', r.page.size, [['small', 'Small'], ['normal', 'Normal'], ['large', 'Large']], setPage),
    el('div', { class: 'inks' }, el('span', { text: 'Color' }), swatches(Store.INKS, r.page.ink ?? 'black', (c) => setPage('ink', c), 'ink')),
    el('label', {}, el('input', { type: 'checkbox', id: 'page-fit', checked: r.page.fit, onchange: (e) => setPage('fit', e.target.checked) }), ' Shrink to fit one page'),
    el('p', { id: 'fit-note', role: 'status', text: $('fit-note')?.textContent ?? '' })) : null;
  const toggle = () => { $('toast').hidden = true; editing = !editing; active = null; ticked.clear(); render(); $('mode').focus({ preventScroll: true }); };
  $('tools').replaceChildren(...[
    button('All recipes', () => openRecipe(null), { class: 'back' }),
    el('span', { class: 'space' }),
    editing ? button('', undo, { id: 'undo', class: 'icon', 'aria-label': 'Undo', title: 'Undo' }) : button('Clear crossed-off', () => setDone([...doneSet(r)], false), { id: 'uncross', hidden: !doneSet(r).size }),
    editing ? button('', redo, { id: 'redo', class: 'icon', 'aria-label': 'Redo', title: 'Redo' }) : null,
    page,
    button('Print', printRecipe, { title: 'Print this recipe' }),
    more,
    button(editing ? 'Done' : 'Edit', toggle, { class: 'primary', id: 'mode' }),
  ].filter(Boolean));
  syncTools();
}
/* The white pill under the chosen option slides over from the last one. */
const pillAt = (root) => new Map([...root.querySelectorAll('.choices')].map((c) => [c.dataset.key, c.querySelector(':checked + span')?.getBoundingClientRect()]));
function slidePill(root, old) {
  if (still.matches) return;
  for (const c of root.querySelectorAll('.choices')) {
    const a = old.get(c.dataset.key);
    const span = c.querySelector(':checked + span');
    const b = span?.getBoundingClientRect();
    if (!a?.width || !b.width || Math.abs(a.left - b.left) < 2) continue;
    span.animate([{ transform: `translateX(${a.left - b.left}px) scaleX(${a.width / b.width})` }, { transform: 'none' }],
      { duration: 260, easing: 'cubic-bezier(.2, .8, .2, 1)', pseudoElement: '::after' });
  }
}
function swatches(names, now, pick, kind) {
  return el('div', { class: 'swatches', role: 'group', 'aria-label': kind === 'ink' ? 'Line color' : 'Cell color' }, names.map((c) =>
    button('', () => pick(c), { class: `swatch ${kind}-${c || 'none'}`, 'aria-label': c || 'No color', title: c || 'No color', 'aria-pressed': String((now || '') === c) })));
}
function choices(name, key, now, options, pick) {
  return el('fieldset', { class: 'choices ' + key, 'data-key': key }, el('legend', { text: name }), el('div', { class: 'track' }, options.map(([value, text]) =>
    el('label', {}, el('input', { type: 'radio', name: 'page-' + key, id: `page-${key}-${value}`, checked: value === now, onchange: () => pick(key, value) }),
      el('span', { text })))));
}
function syncTools() {
  if (!$('undo')) return;
  $('undo').disabled = !undoStack.length;
  $('redo').disabled = !redoStack.length;
}

const byKey = (key) => $('desk').querySelector(`[data-key="${CSS.escape(key)}"]`);
function focusEnd(n) {
  n.focus();
  if (n.isContentEditable) getSelection().selectAllChildren(n), getSelection().collapseToEnd();
}
function focusKey(key) { const n = byKey(key); if (n) focusEnd(n); }

/* ---------- the action bar ---------- */

function setActive(kind, id) { active = { kind, id }; drawBar(); }

function showTicks() {
  const group = editing && ticked.size ? Tree.plan(cur.items, ticked) : null;
  const included = new Set(group?.hit.flatMap(Tree.leaves).map((l) => l.id));
  for (const td of $('desk').querySelectorAll('td.ing')) td.classList.toggle('included', included.has(td.dataset.id));
  drawBar(included.size);
}

function closeBar() {
  active = null;
  ticked.clear();
  document.activeElement?.closest('#desk, #bar') && document.activeElement.blur();
  $('desk').querySelectorAll('.tab[aria-checked=true]').forEach((t) => t.setAttribute('aria-checked', 'false'));
  showTicks();
}
/* Only there while something is selected. */
function drawBar(included = 0) {
  const bar = $('bar');
  $('desk').querySelector('.active')?.classList.remove('active');
  const id = active?.id;
  const node = active?.kind === 'item' && !ticked.size ? Tree.find(cur?.items ?? [], id) : null;
  bar.hidden = !editing || !(ticked.size || active);
  if (bar.hidden) return;
  let parts;
  const targets = ticked.size ? [...ticked].map((x) => Tree.find(cur.items, x)) : [node ?? cur.prep.find((p) => p.id === id)].filter(Boolean);
  const colorMenu = (now, pick) => el('details', { class: 'menu up' }, el('summary', { 'aria-label': 'Cell color', title: 'Cell color' }, el('span', { class: 'drop c-' + (now ?? 'none') })),
    el('div', {}, swatches(['', ...Store.COLORS], now, pick, 'c')));
  const heading = active?.kind === 'box' && id === 'title'; // always bold
  const looks = [...Object.entries(STYLES).filter(([flag]) => !(heading && flag === 'b')).map(([flag, [, label]]) => button(label[0], () => styleText(flag), { class: 'style ' + flag, 'data-style': flag, 'aria-label': label, title: label })),
    el('details', { class: 'menu up' }, el('summary', { 'aria-label': 'Text color', title: 'Text color' }, el('span', { class: 'letter', text: 'A' })),
      el('div', {}, el('div', { class: 'swatches', role: 'group', 'aria-label': 'Text color' }, [['', ['black', '#000']], ...Object.entries(Store.TEXT)].map(([c, [name, hex]]) =>
        button('A', () => styleText(c), { class: 'swatch text', style: `color: ${hex}`, 'data-text': c, 'aria-label': `${name} text`, title: name }))))),
    targets.length ? colorMenu(targets[0].color, (c) => change(() => {
      targets.forEach((t) => { if (c) t.color = c; else delete t.color; });
      return ticked.size ? null : `${active.kind}:${id}`;
    })) : ''];
  if (ticked.size) {
    const count = included || Tree.plan(cur.items, ticked).hit.flatMap(Tree.leaves).length;
    parts = [el('span', { text: count > ticked.size ? `${ticked.size} selected, ${count} with their steps` : `${ticked.size} selected` }),
      ...looks, divider(), button('Join into a step', () => addStep(), { class: 'primary' })];
  } else if (node) {
    const step = Tree.isStep(node);
    $('desk').querySelector(`td[data-id="${CSS.escape(id)}"]`)?.classList.add('active');
    const { before, after } = step ? Tree.neighbors(cur.items, id) : {};
    const beside = (label, t, isAfter) => button(label, () => change(() => { Tree.putBeside(cur.items, node, t.id, isAfter); return 'item:' + id; }), { disabled: !t });
    parts = [...looks, divider(), ...(step ? [beside('Earlier', before, false), beside('Later', after, true)] : []),
      node.img ? button('Remove picture', () => change(() => { delete node.img; })) : button('Picture', () => pickPhotos(id), { 'aria-label': 'Add picture' }),
      button('Delete', () => change(() => { active = null; Tree.remove(cur.items, id); }), { class: 'danger', 'aria-label': step ? 'Remove step' : 'Delete ingredient' })];
  } else if (active.kind === 'notes' || active.kind === 'photo') parts = looks;
  else if (active.kind === 'box') {
    const recolor = (c) => change(() => {
      const colors = { ...cur.colors };
      if (c) colors[id] = c; else delete colors[id];
      cur.colors = colors;
      return id;
    });
    // Kind is picked from a list, so it has no words to style.
    parts = id === 'category' ? [swatches(['', ...Store.COLORS], cur.colors?.[id], recolor, 'c')] : [...looks, colorMenu(cur.colors?.[id], recolor)];
  }
  else {
    parts = [...looks, divider(), button('Delete line', () => change(() => { active = null; cur.prep = cur.prep.filter((p) => p.id !== id); }), { class: 'danger' })];
  }
  bar.replaceChildren(...parts, divider(), button('', closeBar, { class: 'x', 'aria-label': 'Close' }));
  showStyles();
}
$('desk').addEventListener('pointerdown', (e) => {
  if (editing && active && !e.target.closest('.head, .diagram, .notes, figcaption, button')) { active = null; drawBar(); }
});
$('desk').addEventListener('focusin', (e) => {
  if (active && !e.target.closest('.head, .diagram, .notes, figcaption')) { active = null; drawBar(); }
});
// Keep the cursor in the cell when a bar button is pressed.
$('bar').addEventListener('mousedown', (e) => e.preventDefault());

/* ---------- editing actions ---------- */

const blank = (text = '') => ({ id: Tree.newId(), text });

function addIngredient() {
  change(() => { const n = blank(); cur.items.push(n); return itemKey(n); });
}
function addBelow(id) {
  change(() => { const n = blank(); Tree.insertAfter(cur.items, id, [n]); return itemKey(n); });
}
function addPrep(afterId) {
  change(() => {
    const p = blank();
    const at = cur.prep.findIndex((x) => x.id === afterId);
    cur.prep.splice(at < 0 ? cur.prep.length : at + 1, 0, p);
    return 'prep:' + p.id;
  });
}

/* Pasting a list of ingredients makes one row per line. */
function pasteList(node, text) {
  const lines = text.split(/\r?\n/).map((l) => l.replace(/^\s*[-*•▢☐]\s*/, '').trim()).filter(Boolean);
  if (lines.length < 2) return false;
  change(() => {
    if (!node.text.trim()) node.text = lines.shift();
    const added = lines.map((l) => blank(l));
    Tree.insertAfter(cur.items, node.id, added);
    return itemKey(added.at(-1) ?? node);
  });
  return true;
}

/* ---------- dragging ---------- */

let dragged = false; // true while a drag ends, so the click that follows is ignored

/*
 * Shared by rows, steps, edges and the tray. Nothing starts until the pointer has clearly moved, so a click still
 * edits. aim(x, y) returns { hint, drop, mark } for a valid spot, or null.
 */
function drag(e, { from, label, typing = false, aim }) {
  if (e.button || !e.isPrimary) return;
  const [x0, y0] = [e.clientX, e.clientY];
  const id = e.pointerId;
  let [x, y] = [x0, y0];
  let ghost = null;
  let target = null;
  let frame = 0;
  const far = () => {
    if (!typing) return Math.hypot(x - x0, y - y0) > 6;
    const b = from.getBoundingClientRect(); // selecting text until the pointer leaves the cell
    return x < b.left || x > b.right || y < b.top || y > b.bottom;
  };
  const unmark = () => $('desk').querySelectorAll('.before, .after, .onto, .included').forEach((n) => n.classList.remove('before', 'after', 'onto', 'included'));
  const look = () => {
    unmark();
    target = aim(x, y);
    target?.mark();
    ghost.style.transform = `translate(${x + 14}px, ${y + 14}px) rotate(-1.5deg)`;
    ghost.lastChild.textContent = target?.hint ?? '';
  };
  // Scroll when held near the top or bottom of the window.
  const creep = () => {
    const top = $('tools').getBoundingClientRect().bottom;
    const bottom = innerHeight - 40;
    const by = y < top + 20 ? -9 : y > bottom - 20 ? 9 : 0;
    if (by) { scrollBy(0, by); look(); }
    frame = requestAnimationFrame(creep);
  };
  const onMove = (ev) => {
    if (ev.pointerId !== id) return;
    [x, y] = [ev.clientX, ev.clientY];
    if (!ghost) {
      if (!far()) return;
      getSelection().removeAllRanges();
      document.activeElement?.blur();
      from.classList.add('dragging');
      document.body.classList.add('moving');
      ghost = el('div', { class: 'ghost' }, el('b', { text: label }), el('span'));
      document.body.append(ghost);
      frame = requestAnimationFrame(creep);
    }
    look();
  };
  const stop = (ev) => {
    if (ev.type === 'keydown' ? ev.key !== 'Escape' : ev.pointerId !== id) return;
    for (const t of ['pointermove', 'pointerup', 'pointercancel', 'keydown']) removeEventListener(t, t === 'pointermove' ? onMove : stop);
    if (!ghost) return;
    cancelAnimationFrame(frame);
    ghost.remove();
    unmark();
    from.classList.remove('dragging');
    document.body.classList.remove('moving');
    dragged = true;
    setTimeout(() => { dragged = false; });
    if (ev.type === 'pointerup' && target) change(target.drop);
    else showTicks();
  };
  addEventListener('pointermove', onMove);
  for (const t of ['pointerup', 'pointercancel', 'keydown']) addEventListener(t, stop);
}

const quote = (n) => `\u201c${n.text.trim() || (Tree.isStep(n) ? 'step' : 'ingredient')}\u201d`;
const half = (td, at, side) => { const b = td.getBoundingClientRect(); return side === 'x' ? at > b.left + b.width / 2 : at > b.top + b.height / 2; };
const rowAt = (selector, y) => [...$('desk').querySelectorAll(selector)].find((t) => { const b = t.getBoundingClientRect(); return y >= b.top && y < b.bottom; });

function dragRow(e, n) {
  const from = e.currentTarget.closest('td');
  drag(e, { from, label: n.text || 'ingredient', aim: (x, y) => {
    const td = rowAt('td.ing', y);
    if (!td || td === from) return null;
    const after = half(td, y, 'y');
    return { hint: '', mark: () => td.classList.add(after ? 'after' : 'before'), drop: () => { Tree.drop(cur.items, n.id, td.dataset.id, after); } };
  } });
}

function dragPrep(e, p, shift) {
  const from = e.currentTarget.closest('td');
  drag(e, { from, label: p.text || 'get-ready line', aim: (x, y) => {
    const td = rowAt('td.prep', y);
    if (!td || td === from) return null;
    const after = half(td, y, 'y');
    return { hint: '', mark: () => td.classList.add(after ? 'after' : 'before'), drop: () => {
      const line = cur.prep.splice(cur.prep.findIndex((q) => q.id === p.id), 1)[0];
      cur.prep.splice(cur.prep.findIndex((q) => q.id === td.dataset.prep) + after, 0, line);
    } };
  } });
}

/* Try a change on a copy and report which ingredients the step would end up covering. */
function preview(stepId, act) {
  const items = structuredClone(cur.items);
  act(items);
  return new Set(Tree.leaves(Tree.find(items, stepId)).map((l) => l.id));
}
function stepTarget(step, td, edge, hint, act) {
  return {
    hint,
    drop: () => { act(cur.items); return itemKey(step); },
    mark: () => {
      const ids = preview(step.id, act);
      $('desk').querySelectorAll('td.ing').forEach((t) => t.classList.toggle('included', ids.has(t.dataset.id)));
      td?.classList.add(edge);
    },
  };
}

function dragStep(e, step, { from, label = step.text || 'step', typing }) {
  drag(e, { from, label, typing, aim: (x, y) => {
    const td = document.elementFromPoint(x, y)?.closest('#desk .diagram td');
    if (!td || td.dataset.id === step.id) return null;
    if (td.classList.contains('gap')) {
      const ids = rowIds().slice(+td.dataset.row, +td.dataset.row + td.rowSpan);
      return stepTarget(step, td, 'onto', 'for the yellow rows', (items) => Tree.cover(items, step, ids));
    }
    const over = td.dataset.id && Tree.find(cur.items, td.dataset.id);
    if (!over) return null;
    if (!Tree.isStep(over)) return stepTarget(step, td, 'onto', 'only for ' + quote(over), (items) => Tree.putBeside(items, step, over.id, true));
    const after = half(td, x, 'x');
    return stepTarget(step, td, after ? 'after' : 'before', `${after ? 'after' : 'before'} ${quote(over)}`, (items) => Tree.putBeside(items, step, over.id, after));
  } });
}

function dragEdge(e, step, edge) {
  e.stopPropagation();
  drag(e, { from: e.currentTarget.closest('td'), label: step.text || 'step', aim: (x, y) => {
    const rows = [...$('desk').querySelectorAll('td.ing')];
    const at = rows.findIndex((t) => y < t.getBoundingClientRect().bottom);
    const ids = stretched(step, edge, () => (at < 0 ? rows.length - 1 : at));
    return ids && stepTarget(step, null, '', 'covers the yellow rows', (items) => Tree.cover(items, step, ids));
  } });
}

/* Photos are shrunk before saving so the book stays quick to open and back up. */
let photoFor = null;
function pickPhotos(itemId = null) {
  photoFor = { recipe: cur, itemId };
  $('file-photo').multiple = !itemId;
  $('file-photo').value = '';
  $('file-photo').click();
}
async function shrink(file, max) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const c = el('canvas');
    c.width = Math.max(1, Math.round(img.naturalWidth * k));
    c.height = Math.max(1, Math.round(img.naturalHeight * k));
    const g = c.getContext('2d');
    g.fillStyle = '#fff';
    g.fillRect(0, 0, c.width, c.height);
    g.drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.85);
  } finally { URL.revokeObjectURL(url); }
}
$('file-photo').addEventListener('change', (e) => addPhotos(e.target.files, photoFor.recipe, photoFor.itemId));
async function addPhotos(files, recipe, itemId) {
  const added = [];
  for (const file of files) {
    try { added.push(await Store.addImage(await shrink(file, itemId ? 700 : 1600))); } catch (err) {
      console.error(err);
      toast(`Could not use ${file.name}. Try a JPG or PNG picture.`);
    }
  }
  if (!added.length || recipe !== cur) return;
  change(() => {
    if (itemId) { const n = Tree.find(cur.items, itemId); if (n) n.img = added[0]; } else {
      cur.photos.push(...added.map((img) => ({ id: Tree.newId(), img, caption: '', size: 'medium', top: false })));
    }
  });
}

/* Photos can also be dropped anywhere on the page. Always catch files, or the browser would leave the site to open them. */
const hasFiles = (e) => e.dataTransfer?.types.includes('Files');
addEventListener('dragover', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  $('desk').classList.toggle('dropping', !!cur && editing);
});
addEventListener('dragleave', (e) => { if (!e.relatedTarget) $('desk').classList.remove('dropping'); });
addEventListener('drop', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  $('desk').classList.remove('dropping');
  if (cur && editing) addPhotos([...e.dataTransfer.files], cur);
  else toast('Press Edit first, then drop photos onto the recipe.');
});

/* ---------- whole recipes ---------- */

function newRecipe() {
  const r = Store.clean({ items: [blank()], category: kindShown && kindShown !== KIND_NONE ? kindShown : '' });
  recipes.push(r);
  touch(r);
  $('search').value = '';
  openRecipe(r, true);
}
function duplicate() {
  const r = Store.clean(JSON.parse(JSON.stringify(cur)));
  r.id = Tree.newId();
  r.title = titleOf(cur) + ' (copy)';
  recipes.push(r);
  touch(r);
  openRecipe(r, true);
}
const removeRecipe = () => removeRecipes([cur]);
async function removeRecipes(list) {
  await flush();
  recipes = recipes.filter((r) => !list.includes(r));
  for (const r of list) await Store.del(r.id);
  stopPicking();
  const wasOpen = !!cur;
  if (cur) await openRecipe(null); else drawList();
  const only = list.length === 1;
  toast(only ? `Deleted ${titleOf(list[0])}.` : `Deleted ${list.length} recipes.`, 'Undo', () => {
    recipes.push(...list);
    list.forEach((r) => touch(r));
    if (wasOpen) openRecipe(list[0]); else drawList();
  });
}

/* ---------- a recipe from a link ---------- */

function openLink() {
  $('link-text').value = '';
  $('link-note').textContent = '';
  $('link').showModal();
}
$('link-word').addEventListener('click', () => { $('file-word').value = ''; $('file-word').click(); });
/* Opens any file: a book saved here as Word, an older saved book, or someone's own Word document. */
async function openFile(file, say) {
  if (/\.doc$/i.test(file.name)) return say('This is an older kind of Word file. Open it in Word, choose Save As, pick .docx, then try again.');
  if (/\.pdf$/i.test(file.name)) return say('A PDF cannot be opened here. Choose the Word file you saved instead.');
  await flush();
  let found;
  try {
    const kept = /\.json$/i.test(file.name) ? { text: await file.text() } : await Export.saved(file);
    if (kept) {
      const book = Store.parse(kept.text);
      $('link').close();
      return await addToBook(book, kept.edited ? ' Changes made in Word are not included.' : '');
    }
    say('Reading the document.');
    found = await Word.read(file);
  } catch (err) {
    console.error(err);
    return say('That file could not be read. Choose a Word file (.docx).');
  }
  if (!found.length) return say('No recipes found. Each recipe needs a title and a list of ingredients. You can also paste one here.');
  let missed = 0;
  for (const f of found) {
    missed += f.missed;
    for (const image of f.images) {
      try { f.recipe.photos.push({ id: Tree.newId(), img: await Store.addImage(await shrink(image, 1600)), caption: '', size: 'medium', top: false }); } catch (err) { console.error(err); missed++; }
    }
  }
  const added = found.map((f) => f.recipe);
  recipes.push(...added);
  added.forEach((r) => touch(r));
  $('link').close();
  kindShown = null;
  $('search').value = '';
  drawList();
  const n = added.length;
  toast(`Added ${n} ${n === 1 ? 'recipe' : 'recipes'}. Check each one; the original instructions are under its page.${missed ? ` ${missed} ${missed === 1 ? 'picture' : 'pictures'} could not be read.` : ''}`,
    'Undo', () => removeRecipes(added), { stay: true });
}
$('file-word').addEventListener('change', (e) => { if (e.target.files[0]) openFile(e.target.files[0], (t) => { $('link-note').textContent = t; }); });
$('link-cancel').addEventListener('click', () => $('link').close());
$('link').querySelector('form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = $('link-text').value.trim();
  const say = (t) => { $('link-note').textContent = t; };
  if (!text) return say('Paste a web address or a recipe first.');
  const url = /^(https?:\/\/|www\.)\S+$/i.test(text) ? text.replace(/^www\./i, 'https://www.') : null;
  $('link-go').disabled = true;
  if (url) say('Reading the page. This can take a few seconds.');
  const r = url ? await Import.fromLink(url) : Import.fromText(text);
  $('link-go').disabled = false;
  if (!$('link').open) return;
  if (!r) {
    return say(url ? 'That page could not be read. Open it, copy the ingredients and steps, and paste them here instead.'
      : 'No ingredients found. Paste the ingredient list, one per line, followed by the steps.');
  }
  $('link').close();
  if (!r.category && kindShown && kindShown !== KIND_NONE) r.category = kindShown;
  recipes.push(r);
  touch(r);
  await openRecipe(r, true);
  closeBar();
  toast('This diagram is a first draft. Check it against the original instructions under the page.', null, null, { stay: true });
});

/* ---------- saved copies ---------- */

async function saveBook() {
  const day = new Date();
  const stamp = [day.getFullYear(), day.getMonth() + 1, day.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
  if (!await saveWord(recipes, `${fileName(bookTitle)}-${stamp}`, bookTitle)) return;
  lastBackup = Date.now();
  saveNote();
  await Store.set('lastBackup', lastBackup);
}

/* True while the book is still just the sample it came with, as in a new or cleared browser. */
async function untouched() {
  const starter = await Store.get('starter');
  return !recipes.length || (!!starter && recipes.every((r) => starter[r.id] === r.updated));
}
async function addToBook(book, more = '') {
  // Opening a saved book in a fresh browser should give back that book, not that book plus the sample.
  if (book.title && await untouched()) {
    for (const r of recipes) if (!book.recipes.some((b) => b.id === r.id)) await Store.del(r.id);
    for (const [id, data] of book.images) await Store.addImage(data, id);
    recipes = book.recipes;
    for (const r of recipes) await Store.put(r);
    setBookTitle(book.title);
    kindShown = null;
    await openRecipe(null);
    return toast(`Your recipe book is back, with ${recipes.length} ${recipes.length === 1 ? 'recipe' : 'recipes'}.${more}`);
  }
  if (book.title && bookTitle === 'Our Recipe Book') setBookTitle(book.title);
  const same = (a, b) => JSON.stringify({ ...Store.clean(a), updated: 0 }) === JSON.stringify({ ...Store.clean(b), updated: 0 });
  const mine = new Map(recipes.map((r) => [r.id, r]));
  const fresh = book.recipes.filter((r) => !mine.has(r.id));
  const clash = book.recipes.filter((r) => mine.has(r.id) && !same(mine.get(r.id), r));
  let answer = 'both';
  if (clash.length) {
    const d = $('clash');
    $('clash-text').textContent = `${clash.length === 1 ? `Your copy of ${titleOf(clash[0])} is` : `${clash.length} of your recipes are`} different from the one in the file. What should happen?`;
    d.returnValue = 'cancel';
    d.showModal();
    await new Promise((ok) => d.addEventListener('close', ok, { once: true }));
    answer = d.returnValue;
    if (answer === 'cancel' || !answer) return;
  }
  for (const [id, data] of book.images) await Store.addImage(data, id);
  for (const r of clash) {
    if (answer === 'replace') recipes.splice(recipes.indexOf(mine.get(r.id)), 1, r);
    else { r.id = Tree.newId(); r.title = titleOf(r) + ' (from file)'; recipes.push(r); }
  }
  recipes.push(...fresh);
  for (const r of [...fresh, ...clash]) await Store.put(r);
  const n = fresh.length + clash.length;
  await openRecipe(cur && recipes.find((r) => r.id === cur.id) || null);
  toast(n ? `Added ${n} ${n === 1 ? 'recipe' : 'recipes'}.${more}` : `You already have all of these recipes.${more}`);
}

$('file-book').addEventListener('change', (e) => { if (e.target.files[0]) openFile(e.target.files[0], toast); });

async function fetchWebsiteBook() {
  const word = await fetch('book.docx', { cache: 'no-cache' }).catch(() => null);
  if (word?.ok) { const kept = await Export.saved(await word.blob()); if (kept) return Store.parse(kept.text); }
  const res = await fetch('book.json', { cache: 'no-cache' });
  if (!res.ok) throw new Error(`book.json: ${res.status}`);
  return Store.parse(await res.text());
}

function setBookTitle(t) {
  bookTitle = t.trim() || 'Our Recipe Book';
  $('book-title').value = bookTitle;
  Store.set('bookTitle', bookTitle);
  drawList();
}

/* ---------- start ---------- */

$('viewer').addEventListener('click', (e) => { if (!e.target.closest('img, p')) $('viewer').close(); });
$('search').addEventListener('input', drawList);
$('import').addEventListener('click', openLink);
$('print-book').addEventListener('click', printBook);
$('save').addEventListener('click', saveBook);
$('save-pdf').addEventListener('click', () => savePdf(recipes, fileName(bookTitle), true));
$('restore').addEventListener('click', () => { $('file-book').value = ''; $('file-book').click(); });
$('select').addEventListener('click', () => { if (picking) stopPicking(); else { picking = true; drawPicks(); } });
/* When someone publishes new recipes in book.json, offer them once. */
async function offerNew() {
  const book = await fetchWebsiteBook();
  const ids = book.recipes.map((r) => r.id);
  const known = await Store.get('offered');
  const seen = () => Store.set('offered', ids);
  const fresh = known ? book.recipes.filter((r) => !known.includes(r.id) && !recipes.some((m) => m.id === r.id)) : [];
  if (!fresh.length) return seen();
  if (cur || !$('toast').hidden) return;
  toast(fresh.length === 1 ? `New on this site: ${titleOf(fresh[0])}` : `${fresh.length} new recipes on this site`, 'Add to my book',
    async () => { await seen(); await addToBook({ ...book, title: '', recipes: fresh }); }, { stay: true, onclose: seen });
}
$('book-title').addEventListener('change', (e) => setBookTitle(e.target.value));

addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
  const k = e.key.toLowerCase();
  if (k === 'p' && cur) { e.preventDefault(); printRecipe(); }
  if (e.target === $('search') || e.target === $('book-title')) return;
  if (k === 's') { e.preventDefault(); flush().then(() => toast('Saved. Changes are always saved as you type.')); }
  if (!editing) return;
  if (k === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); }
  if (k === 'y') { e.preventDefault(); redo(); }
});
addEventListener('popstate', () => {
  const id = decodeURIComponent(location.hash.slice(1));
  openRecipe(recipes.find((r) => r.id === id) ?? null);
});
addEventListener('pagehide', flush);
addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || $('viewer').open || document.body.classList.contains('moving')) return;
  const open = document.querySelector('details.menu[open]');
  if (open) { open.open = false; open.firstChild.focus(); } else if (!$('bar').hidden) closeBar();
  else if (picking && !document.querySelector('dialog[open]')) stopPicking();
});
document.addEventListener('click', (e) => {
  document.querySelectorAll('details.menu[open]').forEach((d) => { if (!d.contains(e.target) || e.target.closest('button')) d.open = false; });
});
document.addEventListener('visibilitychange', async () => {
  if (document.hidden) return flush();
  // Pick up changes made in another tab.
  if (unsaved.size) return;
  const latest = await Store.all();
  const stamp = (list) => list.map((r) => r.id + r.updated).sort().join();
  if (unsaved.size || stamp(latest) === stamp(recipes)) return;
  recipes = latest;
  const again = cur && recipes.find((r) => r.id === cur.id);
  if (!cur || !again || again.updated !== cur.updated) openRecipe(again ?? null, !!again && editing);
  else { recipes.splice(recipes.indexOf(again), 1, cur); drawList(); }
});

(async () => {
  try { await Store.open(); } catch (e) {
    console.error(e);
    $('desk').replaceChildren(el('div', { class: 'empty' }, el('p', { text: 'This browser will not let the site save anything, so recipes cannot be kept here. Private browsing is the usual cause. Open the page in a normal window.' })));
    document.body.classList.remove('show-list');
    return;
  }
  recipes = await Store.all();
  bookTitle = (await Store.get('bookTitle')) ?? bookTitle;
  lastBackup = (await Store.get('lastBackup')) ?? 0;
  lastChange = (await Store.get('lastChange')) ?? 0;
  if (!(await Store.get('seeded'))) {
    try {
      const book = await fetchWebsiteBook();
      for (const [id, data] of book.images) await Store.addImage(data, id);
      for (const r of book.recipes) {
        if (recipes.some((x) => x.id === r.id)) continue;
        recipes.push(r);
        await Store.put(r);
      }
      if (book.title) bookTitle = book.title;
      await Store.set('bookTitle', bookTitle);
      await Store.set('starter', Object.fromEntries(book.recipes.map((r) => [r.id, r.updated])));
      await Store.set('seeded', true);
    } catch (e) { console.warn('No starter recipes loaded', e); }
  }
  $('book-title').value = bookTitle;
  saveNote();
  const id = decodeURIComponent(location.hash.slice(1));
  await openRecipe(recipes.find((r) => r.id === id) ?? null);
  Store.tidy(recipes).catch(console.error);
  offerNew().catch((e) => console.info('No site recipes to check', e.message));
})();
