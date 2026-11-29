/**
 * Choices.js : champ Recherche utilisable (dropdown porté hors du <select>).
 * Usage: node scripts/test-form-controls-search.mjs
 */
import fs from 'fs';
import path from 'path';
import vm from 'vm';
import { fileURLToPath } from 'url';
import { checkBootCacheVersion } from './_cache-version.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const js = fs.readFileSync(path.join(root, 'form-controls.js'), 'utf8');
const css = fs.readFileSync(path.join(root, 'form-controls.css'), 'utf8');

let passed = 0;
let failed = 0;
const failures = [];
function assert(cond, msg) {
  if (cond) { passed++; console.log('  ✓', msg); }
  else { failed++; failures.push(msg); console.error('  ✗', msg); }
}

assert(checkBootCacheVersion(root).ok, 'cache __BOOT_CACHE_V défini');

console.log('\n=== Source : recherche toujours prévue ===\n');
assert(/searchEnabled:\s*n\s*>\s*12/.test(js), 'searchEnabled si plus de 12 options (inchangé)');
assert(/searchPlaceholderValue:\s*'Rechercher…'/.test(js), 'placeholder Rechercher…');
assert(/isSearchUi/.test(js), 'clic dans l’input : reconnu comme recherche');
assert(/_fcHoldOpen/.test(js), 'hold open : hideDropdown ignoré pendant la recherche');
assert(/focusPortalSearch/.test(js), 'focus du champ à l’ouverture du menu porté');
assert(/bindPortalChoicePick\(dd\)/.test(js) && /focusPortalSearch\(dd\)/.test(js),
  'portail : pick + focus recherche');
assert(/fc-choices-dropdown--portal \.choices__input/.test(css),
  'CSS du champ recherche hors .choices (menu porté)');
assert(/color-scheme:\s*dark/.test(css), 'color-scheme dark (Safari clair)');
assert(/-webkit-appearance:\s*none/.test(css), 'Safari : pas le fond blanc natif');
assert(!/#fff/.test(css.match(/\.choices__input[\s\S]{0,400}/)[0]),
  'champ recherche : pas de fond #fff');

function makeNode(tag, extra) {
  const node = {
    tagName: String(tag).toUpperCase(),
    id: '',
    className: '',
    children: [],
    parentElement: null,
    parentNode: null,
    listeners: {},
    style: {},
    dataset: {},
    value: '',
    multiple: false,
    _choices: null,
    _attrs: {},
    options: [],
    _c: new Set(),
    classList: {
      add(c) { node._c.add(c); node.className = [...node._c].join(' '); },
      remove(c) { node._c.delete(c); node.className = [...node._c].join(' '); },
      contains(c) { return node._c.has(c); }
    },
    setAttribute(k, v) { node._attrs[k] = String(v); },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(node._attrs, k) ? node._attrs[k] : null; },
    hasAttribute(k) { return Object.prototype.hasOwnProperty.call(node._attrs, k); },
    addEventListener(type, fn, opts) {
      const cap = !!(opts && opts.capture);
      const key = type + (cap ? '|cap' : '');
      (node.listeners[key] || (node.listeners[key] = [])).push(fn);
    },
    dispatchEvent(ev) {
      const list = node.listeners[ev.type] || [];
      list.forEach((fn) => fn(ev));
      const cap = node.listeners[ev.type + '|cap'] || [];
      cap.forEach((fn) => fn(ev));
      return true;
    },
    appendChild(ch) {
      if (ch.parentElement && ch.parentElement.children) {
        ch.parentElement.children = ch.parentElement.children.filter((c) => c !== ch);
      }
      ch.parentElement = node;
      ch.parentNode = node;
      node.children.push(ch);
      return ch;
    },
    querySelector(sel) {
      const all = node.querySelectorAll(sel);
      return all[0] || null;
    },
    querySelectorAll(sel) {
      const out = [];
      function walk(n) {
        n.children.forEach((c) => {
          if (matchSel(c, sel)) out.push(c);
          walk(c);
        });
      }
      walk(node);
      return out;
    },
    closest(sel) {
      let n = node;
      while (n) {
        if (matchSel(n, sel)) return n;
        n = n.parentElement;
      }
      return null;
    },
    getBoundingClientRect() {
      return { top: 10, bottom: 50, left: 20, width: 280, right: 300, height: 40 };
    },
    focus() { node._focused = true; }
  };
  if (extra) Object.assign(node, extra);
  if (extra && extra.className) extra.className.split(/\s+/).filter(Boolean).forEach((c) => node._c.add(c));
  return node;
}

function matchSel(n, sel) {
  if (!sel) return false;
  if (sel.includes(',')) return sel.split(',').map((s) => s.trim()).some((s) => matchSel(n, s));
  if (sel.startsWith('.')) return n.classList.contains(sel.slice(1));
  if (sel === 'select') return n.tagName === 'SELECT';
  if (sel === 'input') return n.tagName === 'INPUT';
  if (sel === 'textarea') return n.tagName === 'TEXTAREA';
  if (sel.startsWith('input.')) {
    return n.tagName === 'INPUT' && n.classList.contains(sel.slice(6));
  }
  if (sel.startsWith('input[')) {
    const m = sel.match(/^input\[type="([^"]+)"\]$/);
    return n.tagName === 'INPUT' && m && n._attrs.type === m[1];
  }
  if (sel === '[data-choice-selectable]') return n.hasAttribute('data-choice-selectable');
  if (sel === 'input[type="date"]:not([data-fc-skip])') return false;
  if (sel === 'select:not([data-fc-skip])') return n.tagName === 'SELECT' && n.dataset.fcSkip === undefined;
  if (sel === 'input[type="checkbox"]:not([data-fc-skip])') return false;
  if (sel === '.filters') return n.classList.contains('filters');
  return false;
}

function makeEvent(type, target, extra) {
  const ev = {
    type,
    target,
    preventDefault() { ev.defaultPrevented = true; },
    stopPropagation() { ev.propagationStopped = true; },
    defaultPrevented: false,
    propagationStopped: false
  };
  return Object.assign(ev, extra || {});
}

console.log('\n=== Runtime : menu porté, clic recherche vs option ===\n');

const body = makeNode('body');
const ov = makeNode('div', { className: 'ov' });
const sel = makeNode('select', { id: 'fChapitre' });
sel.options = Array.from({ length: 20 }, (_, i) => ({ value: 'c' + i, text: 'Chapitre ' + i }));
ov.appendChild(sel);
body.appendChild(ov);

const outer = makeNode('div', { className: 'choices fc-choices' });
const dd = makeNode('div', { className: 'choices__list--dropdown' });
const searchInp = makeNode('input', { className: 'choices__input' });
searchInp.setAttribute('type', 'search');
const item = makeNode('div');
item.setAttribute('data-choice-selectable', '');
item.setAttribute('data-value', 'c3');
dd.appendChild(searchInp);
dd.appendChild(item);
outer.appendChild(dd);

const lastOpts = { current: null };
function FakeChoices(element, opts) {
  lastOpts.current = opts;
  this.opts = opts;
  this.dropdown = { element: dd };
  this.containerOuter = { element: outer };
  this.passedElement = { element };
  this._hidden = false;
  this._setVal = null;
  this.setChoiceByValue = function (v) { this._setVal = v; };
  this.hideDropdown = function () { this._hidden = true; };
  this.destroy = function () {};
}

const documentMock = {
  readyState: 'complete',
  body,
  getElementById() { return null; },
  createElement(tag) {
    const n = makeNode(tag);
    if (String(tag).toLowerCase() === 'textarea') {
      Object.defineProperty(n, 'innerHTML', {
        set(v) { n.value = String(v); },
        get() { return n.value; }
      });
    }
    return n;
  },
  querySelectorAll() { return []; },
  querySelector() { return null; },
  addEventListener() {}
};

const queuedTimeouts = [];
const sandbox = {
  window: { Choices: FakeChoices, hydrateIcons: null },
  Choices: FakeChoices,
  document: documentMock,
  console,
  setTimeout: function (fn) { queuedTimeouts.push(fn); return queuedTimeouts.length; },
  clearTimeout: function () {},
  Event: function Event(type, init) {
    this.type = type;
    this.bubbles = !!(init && init.bubbles);
  }
};
sandbox.window.document = documentMock;
sandbox.window.Choices = FakeChoices;
sandbox.globalThis = sandbox;
function flushTimeouts() {
  const q = queuedTimeouts.splice(0, queuedTimeouts.length);
  q.forEach((fn) => { if (typeof fn === 'function') fn(); });
}
vm.runInNewContext(js, sandbox, { filename: 'form-controls.js' });

sandbox.window.fcEnhanceSelect(sel);
assert(!!sel._choices, 'Choices attaché au <select> overlay');
assert(lastOpts.current.searchEnabled === true, '20 options → searchEnabled');
assert(lastOpts.current.searchPlaceholderValue === 'Rechercher…', 'placeholder Choices');

sel.dispatchEvent({ type: 'showDropdown' });
flushTimeouts();
assert(dd.parentElement === body, 'dropdown porté sur body');
assert(dd.classList.contains('fc-choices-dropdown--portal'), 'classe portal');
assert(searchInp._focused === true, 'champ recherche focus à l’ouverture');

const evInput = makeEvent('mousedown', searchInp);
dd.dispatchEvent(evInput);
assert(sel._choices._fcHoldOpen === true, 'clic recherche : hold open');
assert(evInput.defaultPrevented !== true, 'clic recherche : pas de preventDefault (on peut taper)');
sel._choices.hideDropdown(true);
assert(sel._choices._hidden !== true, 'clic recherche : hideDropdown ignoré (liste reste ouverte)');
assert(sel._choices._setVal == null, 'clic recherche : aucune option sélectionnée');

const evUp = makeEvent('mouseup', searchInp);
dd.dispatchEvent(evUp);
flushTimeouts();
assert(sel._choices._fcHoldOpen === false, 'mouseup : hold open relâché');

const evItem = makeEvent('mousedown', item);
dd.dispatchEvent(evItem);
assert(sel._choices._setVal === 'c3', 'clic option : sélection conservée');
assert(sel._choices._hidden === true, 'clic option : ferme le menu');
assert(evItem.defaultPrevented === true, 'clic option : preventDefault (inchangé)');

const selSmall = makeNode('select');
selSmall.options = [{}, {}, {}];
const ov2 = makeNode('div', { className: 'ov' });
ov2.appendChild(selSmall);
sandbox.window.fcEnhanceSelect(selSmall);
assert(lastOpts.current.searchEnabled === false, '3 options → pas de champ recherche (évite le bruit)');

console.log(`\n${passed} ok, ${failed} échec`);
if (failed) {
  console.error(failures.map((m) => `  - ${m}`).join('\n'));
  process.exit(1);
}
