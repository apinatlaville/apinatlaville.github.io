/**
 * Session Synchrotron : cadre élargi puis police réduite, sans retours ajoutés.
 * Usage: node scripts/test-anki-session-fit.mjs
 */
import fs from 'fs';
import path from 'path';
import vm from 'vm';
import { fileURLToPath } from 'url';
import { checkBootCacheVersion } from './_cache-version.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const appSrc = fs.readFileSync(path.join(root, 'anki-app-v2.js'), 'utf8');
const css = fs.readFileSync(path.join(root, 'style.css'), 'utf8');
const latexSrc = fs.readFileSync(path.join(root, 'latex-test.js'), 'utf8');

let passed = 0;
let failed = 0;
const failures = [];
function assert(cond, msg) {
  if (cond) { passed++; console.log('  ✓', msg); }
  else { failed++; failures.push(msg); console.error('  ✗', msg); }
}

assert(checkBootCacheVersion(root).ok, 'cache __BOOT_CACHE_V défini');

console.log('\n=== Source : ordre grow → shrink, pas de mutation ===\n');

const fitChunkStart = appSrc.indexOf('var ANKI_SESS_FIT = {');
const fitChunkEnd = appSrc.indexOf('window.fitSessionCardFaces = fitSessionCardFaces;');
assert(fitChunkStart >= 0 && fitChunkEnd > fitChunkStart, 'bloc ANKI_SESS_FIT / fitSessionCardFaces présent');
const fitChunk = fitChunkStart >= 0 && fitChunkEnd > fitChunkStart
  ? appSrc.slice(fitChunkStart, fitChunkEnd + 'window.fitSessionCardFaces = fitSessionCardFaces;'.length)
  : '';

assert(/growStep/.test(fitChunk) && /fontStep/.test(fitChunk), 'constantes growStep et fontStep');
assert(fitChunk.indexOf('width + ANKI_SESS_FIT.growStep') < fitChunk.indexOf('ANKI_SESS_FIT.fontStep'),
  'la boucle d’élargissement est avant la réduction de police');
assert(/el\.style\.whiteSpace = 'pre-wrap'/.test(fitChunk),
  'wrap CSS seulement en filet de sécurité (classe anki-sess-face--wrap)');
assert(!/\.innerHTML\s*=/.test(fitChunk), 'fitSessionCardFaces ne réécrit pas innerHTML');
assert(!/c\.question\s*=/.test(fitChunk) && !/c\.reponse\s*=/.test(fitChunk),
  'fit ne mute pas question / reponse');
assert(/function runFit\(\)/.test(appSrc) && /fitSessionCardFaces\(host\)/.test(appSrc),
  'hydrateSessionLatex appelle le fit (texte seul et après LaTeX)');
assert(/replace\(\/\\r\\n\|\\r\|\\n\/g,\s*'<br>'\)/.test(latexSrc),
  'seuls les \\n auteurs deviennent <br> (formatCardFaceHtml)');

console.log('\n=== CSS : nowrap session, wrap seulement en secours ===\n');

const sessQ = css.match(/#ovAnkiSession \.anki-sess-q \{[\s\S]*?\n\}/);
assert(sessQ && /white-space:\s*nowrap/.test(sessQ[0]), '#ovAnkiSession .anki-sess-q : nowrap');
assert(sessQ && /text-align:\s*center/.test(sessQ[0]), 'question : centrée');
assert(/#ovAnkiSession \.anki-sess-r-body \{[\s\S]*?text-align:\s*center/.test(css),
  'réponse : centrée');
assert(sessQ && /overflow-x:\s*clip/.test(sessQ[0]), 'question : overflow-x clip (pas de débord ni scrollbar)');
assert(/#ovAnkiSession \.anki-sess-r-body \{[\s\S]*?white-space:\s*nowrap/.test(css),
  'réponse : nowrap');
assert(/anki-sess-face--wrap[\s\S]*?white-space:\s*pre-wrap/.test(css),
  'filet de sécurité : pre-wrap seulement avec --wrap');

console.log('\n=== Runtime : agrandir d’abord, puis rétrécir ===\n');

function loadFit() {
  const layout = { cardW: 860 };
  function makeNode(className, extra) {
    const cls = new Set(String(className || '').split(/\s+/).filter(Boolean));
    const node = {
      className: [...cls].join(' '),
      children: [],
      parentElement: null,
      innerHTML: extra && extra.innerHTML || '',
      _baseFont: (extra && extra.baseFont) || 22,
      _textW: extra && extra.textW,
      style: {
        fontSize: '',
        whiteSpace: '',
        width: '',
        maxWidth: '',
        setProperty(k, v) {
          if (k === 'max-width') this.maxWidth = v;
        },
        removeProperty(k) {
          if (k === 'max-width') this.maxWidth = '';
        }
      },
      classList: {
        contains(c) { return cls.has(c); },
        add(c) { cls.add(c); node.className = [...cls].join(' '); },
        remove(c) { cls.delete(c); node.className = [...cls].join(' '); }
      },
      querySelector(sel) {
        const all = node.querySelectorAll(sel);
        return all[0] || null;
      },
      querySelectorAll(sel) {
        const out = [];
        function walk(n) {
          n.children.forEach((ch) => {
            if (matchSel(ch, sel)) out.push(ch);
            walk(ch);
          });
        }
        walk(node);
        return out;
      }
    };
    Object.defineProperty(node, 'clientWidth', {
      get() {
        if (cls.has('anki-sess-q') || cls.has('anki-sess-r-body')) return Math.max(0, layout.cardW - 40);
        const w = parseFloat(node.style.width);
        return w || layout.cardW;
      }
    });
    Object.defineProperty(node, 'scrollWidth', {
      get() {
        if (node._textW) {
          const fs = parseFloat(node.style.fontSize) || node._baseFont;
          return node._textW * (fs / node._baseFont);
        }
        return node.clientWidth;
      }
    });
    Object.defineProperty(node, 'clientHeight', { get() { return 48; } });
    Object.defineProperty(node, 'scrollHeight', { get() { return 48; } });
    Object.defineProperty(node, 'offsetWidth', { get() { return node.clientWidth; } });
    const origWidthDesc = Object.getOwnPropertyDescriptor(node.style, 'width');
    Object.defineProperty(node.style, 'width', {
      configurable: true,
      enumerable: true,
      get() { return this._w || ''; },
      set(v) {
        this._w = v;
        const n = parseFloat(v);
        if (n && (cls.has('anki-deck-scene') || cls.has('anki-deck-card'))) layout.cardW = n;
      }
    });
    if (extra) Object.assign(node, extra);
    return node;
  }
  function matchSel(n, sel) {
    if (!sel) return false;
    if (sel.startsWith('.')) return n.classList.contains(sel.slice(1));
    return false;
  }

  const host = makeNode('ov');
  const scene = makeNode('anki-deck-scene');
  const card = makeNode('anki-deck-card');
  const q = makeNode('anki-sess-q anki-sess-q--solo', {
    innerHTML: 'Quel est le produit scalaire canonique sur Mn(R) ? Comment l’écrire avec une trace ?',
    textW: 1100,
    baseFont: 22
  });
  host.children.push(scene);
  scene.children.push(card);
  card.children.push(q);
  scene.parentElement = host;
  card.parentElement = scene;
  q.parentElement = card;

  const log = [];
  const origApplyWatcher = {
    get width() { return layout.cardW; }
  };

  const sandbox = {
    window: {
      innerWidth: 1440,
      getComputedStyle(el) { return { fontSize: (el._baseFont || 22) + 'px' }; },
      fitLatexPreviewMath(h) { log.push('latex'); sandbox._latexHost = h; }
    },
    document: { querySelector() { return null; } },
    console
  };
  sandbox.window.window = sandbox.window;
  sandbox.globalThis = sandbox;
  vm.runInNewContext(
    fitChunk + '\nwindow._layout = true;',
    sandbox,
    { filename: 'anki-sess-fit.js' }
  );

  const w = sandbox.window;
  const widths = [];
  const fonts = [];
  const qStyle = q.style;
  Object.defineProperty(q.style, 'fontSize', {
    configurable: true,
    enumerable: true,
    get() { return this._fs || ''; },
    set(v) { this._fs = v; fonts.push(parseFloat(v)); }
  });
  const sceneStyle = scene.style;
  Object.defineProperty(scene.style, 'width', {
    configurable: true,
    enumerable: true,
    get() { return this._w || ''; },
    set(v) {
      this._w = v;
      const n = parseFloat(v);
      if (n) { layout.cardW = n; widths.push(n); }
    }
  });

  w.fitSessionCardFaces(host, { viewportWidth: 1440 });

  return { w, host, scene, card, q, layout, widths, fonts, log };
}

const live = loadFit();
assert(typeof live.w.ankiSessFitMaxWidth === 'function', 'ankiSessFitMaxWidth exporté');
assert(live.w.ankiSessFitMaxWidth(1440) === Math.min(1400, Math.floor(1440 * 0.96)),
  'plafond largeur = min(1400, 96vw)');
assert(live.w.ankiSessFitMaxWidth(800) === Math.floor(800 * 0.96), 'viewport étroit : 96vw, pas 860 forcé');
assert(live.w.ankiSessFitMinFont(live.q) === 13, 'plancher police question solo = 13px');
assert(live.w.ankiSessFitMinFont({ classList: { contains(c) { return c === 'anki-sess-r-body'; } } }) === 12,
  'plancher réponse = 12px');

assert(live.widths.length > 0, 'le cadre a été élargi');
assert(live.widths[0] >= 860, 'élargissement part de ~860px');
assert(Math.max.apply(null, live.widths) <= 1400, 'ne dépasse pas 1400px');
assert(live.layout.cardW > 860, 'carte plus large que 860px pour la question longue');
assert(live.log[0] === 'latex', 'fitLatexPreviewMath après grow/shrink');
assert(!live.q.classList.contains('anki-sess-face--wrap'),
  'pas de wrap : la question du screenshot tient après grow/shrink');
assert(live.q.innerHTML.indexOf('<br>') < 0, 'aucun <br> injecté dans la face');
assert(live.q.scrollWidth <= live.q.clientWidth + 1, 'plus de débord horizontal');

if (live.fonts.length && live.widths.length) {
  const firstGrow = live.widths.findIndex((x) => x > 860);
  assert(firstGrow >= 0, 'au moins un pas d’élargissement');
}

console.log('\n=== Filet de sécurité wrap (paragraphe énorme, viewport étroit) ===\n');

function loadWrapCase() {
  const layout = { cardW: 400 };
  function makeNode(className, extra) {
    const cls = new Set(String(className || '').split(/\s+/).filter(Boolean));
    const node = {
      className: [...cls].join(' '),
      children: [],
      innerHTML: extra && extra.innerHTML || '',
      _baseFont: (extra && extra.baseFont) || 14,
      _textW: extra && extra.textW,
      style: {
        fontSize: '',
        whiteSpace: '',
        width: '',
        maxWidth: '',
        setProperty(k, v) { if (k === 'max-width') this.maxWidth = v; },
        removeProperty(k) { if (k === 'max-width') this.maxWidth = ''; }
      },
      classList: {
        contains(c) { return cls.has(c); },
        add(c) { cls.add(c); node.className = [...cls].join(' '); },
        remove(c) { cls.delete(c); node.className = [...cls].join(' '); }
      },
      querySelector(sel) {
        const all = node.querySelectorAll(sel);
        return all[0] || null;
      },
      querySelectorAll(sel) {
        const out = [];
        function walk(n) {
          n.children.forEach((ch) => {
            if (sel.startsWith('.') && ch.classList.contains(sel.slice(1))) out.push(ch);
            walk(ch);
          });
        }
        walk(node);
        return out;
      }
    };
    Object.defineProperty(node, 'clientWidth', {
      get() {
        if (cls.has('anki-sess-r-body')) return Math.max(0, layout.cardW - 40);
        const w = parseFloat(node.style.width);
        return w || layout.cardW;
      }
    });
    Object.defineProperty(node, 'scrollWidth', {
      get() {
        if (node._textW) {
          const fs = parseFloat(node.style.fontSize) || node._baseFont;
          return node._textW * (fs / node._baseFont);
        }
        return node.clientWidth;
      }
    });
    Object.defineProperty(node, 'clientHeight', { get() { return 40; } });
    Object.defineProperty(node, 'scrollHeight', { get() { return 40; } });
    Object.defineProperty(node, 'offsetWidth', { get() { return node.clientWidth; } });
    Object.defineProperty(node.style, 'width', {
      configurable: true,
      enumerable: true,
      get() { return this._w || ''; },
      set(v) {
        this._w = v;
        const n = parseFloat(v);
        if (n && (cls.has('anki-deck-scene') || cls.has('anki-deck-card'))) layout.cardW = n;
      }
    });
    return node;
  }
  const host = makeNode('ov');
  const scene = makeNode('anki-deck-scene');
  const card = makeNode('anki-deck-card');
  const r = makeNode('anki-sess-r-body', {
    innerHTML: 'preuve '.repeat(200),
    textW: 8000,
    baseFont: 14
  });
  host.children.push(scene);
  scene.children.push(card);
  card.children.push(r);
  const sandbox = {
    window: {
      innerWidth: 400,
      getComputedStyle() { return { fontSize: '14px' }; }
    },
    document: { querySelector() { return null; } },
    console
  };
  sandbox.window.window = sandbox.window;
  sandbox.globalThis = sandbox;
  vm.runInNewContext(fitChunk, sandbox, { filename: 'anki-sess-fit.js' });
  sandbox.window.fitSessionCardFaces(host, { viewportWidth: 400, skipLatex: true });
  return r;
}

const wrapEl = loadWrapCase();
assert(wrapEl.classList.contains('anki-sess-face--wrap'),
  'paragraphe trop long au plancher : wrap CSS (rien ne sort du cadre)');
assert(wrapEl.style.whiteSpace === 'pre-wrap', 'wrap de secours = pre-wrap (garde les <br> auteurs)');
assert(wrapEl.innerHTML === 'preuve '.repeat(200), 'le HTML de la réponse n’est pas modifié');

console.log(`\n${passed} ok, ${failed} échec`);
if (failed) {
  console.error(failures.map((m) => `  - ${m}`).join('\n'));
  process.exit(1);
}
