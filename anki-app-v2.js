/**
 * anki-app.js v4 — UI Mode Synchrotron (PC*)
 * Vues : Cockpit · Réservoir · Bibliothèque · Prévisions · Stats · Réglages
 * (Agenda / devoirs → onglet dédié agenda.js)
 */
(function () {
  const $ = id => document.getElementById(id);

  window.ankiQueueEmptyHtml = function (isManualTab, withQueueClass) {
    const M = window.APP_MSG || {};
    const msg = isManualTab
      ? (M.QUEUE_EMPTY_MANUAL || 'Sélectionne des cartes en mode manuel.')
      : (M.QUEUE_EMPTY || 'Aucune carte à réviser.');
    const icon = isManualTab ? 'search' : 'sparkles';
    const cls = withQueueClass ? 'anki-empty anki-queue-empty' : 'anki-empty';
    return `<div class="${cls}">${window.iconLabel(icon, msg)}</div>`;
  };

  const S = {
    view: "cockpit",
    queue: [], current: null, showAnswer: false,
    faceSwapById: Object.create(null),
    chronoStart: 0, chronoElapsed: 0, chronoInt: null,
    chronoRunning: false,
    chronoPausedAt: 0, chronoPausedAccum: 0,
    stats: { ok: 0, mid: 0, bad: 0, total: 0 },
    mode: "normal",
    libFilter: { mat: "", stat: "", profil: "", q: "" },
    libOpenMat: new Set(),
    libOpenGrp: new Set(),
    libFilterTimer: null,
    reservoirFilter: { mat: "", q: "" },  // v4: filtre de la vue Réservoir
    reservoirSel: new Set(),              // v4: sélection multiple pour activation groupée
    forecastDays: 14,
    forecastMode: 'days',          // 'days' | 'cours' | 'grade'
    forecastCoursFilter: '',
    forecastGradeCardId: '',
    forecastSimScores: [3, 5, 7, 8, 9, 10],
    selectionIds: new Set(),
    selectionOrder: [],
    pinnedIds: new Set(),      // auto : cartes ajoutées à la file
    excludedIds: new Set(),    // auto : cartes retirées de la file algo
    coursLinkSelection: new Set(),
    coursLinkQuery: "",
    coursLinkAriane: { mat: '', cl: '', inter: '' },
    manualOrder: null, // array d'ids quand l'utilisateur drag&drop
    sessionMinTonight: null,
    expandedDay: null,
    sliderValue: 7,
    showSlider: false,
    sessionTempsManuel: null,             // v4: temps réel saisi manuellement (minutes)
    /** Session manuelle : note + temps OK, mais pas de SRS / prio (entraînement). */
    practiceNoSrs: false,
    dernierExerciceModifie: null,         // v4: snapshot pour Undo
    sessionGeneree: false,                 // v4: flag "session du soir générée"
    sessionUI: 'mini',                   // 'full' | 'dock' | 'mini' — panneau Synchrotron
    dockShowCardDetail: false,
    cockpitMode: 'auto',                   // 'auto' | 'manual'
    cockpitPickKind: '',                   // '' | 'main' (X-) | 'quick' (Y-)
    cockpitFilterMat: '',
    cockpitFilterCours: '',                // X: chapitreId (ou legacy coursUnite uid) · Y: groupId
  };

  /**
   * Mémo valable uniquement pendant un rendu synchrone (withRenderMemo) : les cartes ne
   * changent pas entre deux appels du même rendu. Invalidé si la date ou window.D change.
   */
  let _renderMemo = null;
  let _renderMemoDepth = 0;

  function withRenderMemo(fn) {
    _renderMemoDepth++;
    if (_renderMemoDepth === 1) _renderMemo = null;
    try {
      return fn();
    } finally {
      _renderMemoDepth--;
      if (_renderMemoDepth === 0) _renderMemo = null;
    }
  }

  function activeRenderMemo() {
    if (!_renderMemoDepth || !window.AnkiAlgoV2) return null;
    const today = window.AnkiAlgoV2.todayISO();
    if (!_renderMemo || _renderMemo.today !== today || _renderMemo.D !== window.D) {
      _renderMemo = { today, D: window.D, cands: Object.create(null), sessions: [], prio: new WeakMap() };
    }
    return _renderMemo;
  }

  function memoCandidates(kind, exercices) {
    const A = window.AnkiAlgoV2;
    const compute = () => (kind === 'quick' ? A.getQuickCandidates(exercices) : A.getCandidates(exercices));
    const memo = Array.isArray(exercices) ? activeRenderMemo() : null;
    if (!memo) return compute();
    const hit = memo.cands[kind];
    if (hit && hit.src === exercices && hit.len === exercices.length) return hit.list.slice();
    const list = compute();
    if (!Array.isArray(list)) return list;
    memo.cands[kind] = { src: exercices, len: exercices.length, list };
    return list.slice();
  }

  function cloneSessionResult(res) {
    if (!res || typeof res !== 'object') return res;
    return Object.assign({}, res, {
      cartes: Array.isArray(res.cartes) ? res.cartes.slice() : res.cartes,
      reportees: Array.isArray(res.reportees) ? res.reportees.slice() : res.reportees
    });
  }

  function memoBuildSession(pool, opts) {
    const A = window.AnkiAlgoV2;
    const memo = Array.isArray(pool) ? activeRenderMemo() : null;
    if (!memo) return A.buildSession(pool, opts);
    let key;
    try {
      key = JSON.stringify([opts, (window.D && window.D.settings) || null]);
    } catch (e) {
      return A.buildSession(pool, opts);
    }
    const hit = memo.sessions.find(s => s.key === key && s.pool.length === pool.length
      && s.pool.every((c, i) => c === pool[i]));
    if (hit) return cloneSessionResult(hit.res);
    const res = A.buildSession(pool, opts);
    memo.sessions.push({ key, pool: pool.slice(), res });
    return cloneSessionResult(res);
  }

  /** Associe à un clone de carte le score (file + total) calculé dans le rendu courant. */
  function notePrioInRender(clone, file, priority) {
    const memo = activeRenderMemo();
    if (!memo || (file !== 'main' && file !== 'quick')) return clone;
    memo.prio.set(clone, { file, priority });
    return clone;
  }

  function cockpitShowXOnly() {
    return !!(window.D && window.D.settings && window.D.settings.ankiCockpitShowXOnly);
  }

  /** Affichage file cockpit : X- seulement si la coche est active (Y restent dans le plan). */
  function queueCardsForDisplay(cartes) {
    const list = cartes || [];
    if (!cockpitShowXOnly()) return list.slice();
    return list.filter(c => c && !isQuickCard(c));
  }

  /** Après DnD sur une file filtrée X- : réinjecte les Y aux mêmes places relatives. */
  function mergeVisibleOrderIntoFull(fullIds, visibleNewIds) {
    const full = (fullIds || []).slice();
    const q = (visibleNewIds || []).slice();
    if (!cockpitShowXOnly()) return q;
    const used = new Set();
    const out = [];
    full.forEach(function (id) {
      const c = ankFind(cardBaseId(id));
      if (c && isQuickCard(c)) {
        out.push(id);
        return;
      }
      const next = q.shift();
      if (next) {
        out.push(next);
        used.add(next);
      }
    });
    q.forEach(function (id) {
      if (!used.has(id)) out.push(id);
    });
    return out;
  }

  /** Fil d’Ariane pick Cockpit : cartes sans chapitre / sans dossier Rapide */
  const COCKPIT_PICK_NONE = '__none__';

  function jsPick(s) {
    return typeof window.escapeJsStr === 'function'
      ? window.escapeJsStr(s)
      : String(s == null ? '' : s).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  }

  /** 0 = X|Y · 1 = matière · 2 = chapitre|groupe · 3 = cartes */
  function getCockpitPickNavLevel() {
    if (!S.cockpitPickKind) return 0;
    if (!S.cockpitFilterMat) return 1;
    if (!S.cockpitFilterCours) return 2;
    return 3;
  }

  function isCockpitPickQuick() {
    return S.cockpitPickKind === 'quick';
  }

  function cardMatchesPickKind(c) {
    if (!S.cockpitPickKind) return true;
    const q = isQuickCard(c);
    return S.cockpitPickKind === 'quick' ? q : !q;
  }

  function chapterUnitUidsForMat(matId) {
    const set = new Set();
    if (typeof window.listChapitres === 'function') {
      window.listChapitres({ mat: matId }).forEach(ch => {
        const uid = ch.coursUniteUid || (typeof window.resolveChapitreCoursUid === 'function'
          ? window.resolveChapitreCoursUid(ch.id) : '');
        if (uid) set.add(uid);
      });
    }
    (window.D.cours || []).forEach(co => {
      if (co.mat === matId && typeof window.isCoursUnite === 'function' && window.isCoursUnite(co)) {
        set.add(co.uid);
      }
    });
    return set;
  }

  function cardCoursIdList(c) {
    return c.coursIds || (c.coursId ? [c.coursId] : []);
  }

  /** Chapitre Programme d’une carte X- : champ explicite, sinon inféré via cours unité lié. */
  function resolveCardChapitreId(c) {
    if (!c) return '';
    if (c.chapitreId) return String(c.chapitreId);
    var ids = cardCoursIdList(c);
    for (var i = 0; i < ids.length; i++) {
      var co = (window.D.cours || []).find(function (x) { return x && x.uid === ids[i]; });
      if (co && co.chapitreId) return String(co.chapitreId);
    }
    return '';
  }

  function chapitreDisplayLabel(chapitreId) {
    if (!chapitreId) return 'Sans chapitre lié';
    var ch = (window.D.chapitres || []).find(function (x) { return x && x.id === chapitreId; });
    if (!ch) return String(chapitreId);
    if (typeof window.formatChapitreLabel === 'function') return window.formatChapitreLabel(ch, false);
    return ch.title || ch.id;
  }

  function renderExoChapitreSelect(matId, selectedId, opts) {
    opts = opts || {};
    var sid = opts.id || 'exoChapitre';
    var onchg = opts.onchange || (sid === 'xlabChapitre'
      ? 'window.xlabOnChapitreChange()'
      : 'window.ankiV2OnExoChapitreChange()');
    var chaps = (window.D.chapitres || []).filter(function (ch) {
      return ch && ch.mat === matId;
    }).slice().sort(function (a, b) {
      return (Number(a.order) || 0) - (Number(b.order) || 0)
        || String(a.title || '').localeCompare(String(b.title || ''), 'fr');
    });
    var optsHtml = '<option value="">— Aucun chapitre —</option>' + chaps.map(function (ch) {
      var lab = chapitreDisplayLabel(ch.id);
      return '<option value="' + esc(ch.id) + '"' + (ch.id === selectedId ? ' selected' : '') + '>' +
        esc(lab) + '</option>';
    }).join('');
    return '<select id="' + esc(sid) + '" class="fi" aria-label="Chapitre Programme" onchange="' + onchg + '">' +
      optsHtml + '</select>';
  }

  function ensureUniteInCoursIds(chapitreId, coursIds) {
    var out = Array.isArray(coursIds) ? coursIds.slice() : [];
    if (!chapitreId) return out;
    var uid = typeof window.resolveChapitreCoursUid === 'function'
      ? window.resolveChapitreCoursUid(chapitreId)
      : '';
    if (!uid) {
      var ch = (window.D.chapitres || []).find(function (x) { return x && x.id === chapitreId; });
      uid = ch && ch.coursUniteUid ? ch.coursUniteUid : '';
    }
    if (uid && out.indexOf(uid) === -1) out.push(uid);
    return out;
  }

  function cardSansChapitreForMat(c, matId, unitUids) {
    if (c.mat !== matId) return false;
    if (resolveCardChapitreId(c)) return false;
    const ids = cardCoursIdList(c);
    if (!ids.length) return true;
    return !ids.some(uid => unitUids.has(uid));
  }

  /** Match carte X- ↔ clé cockpit (chapitreId Programme, ou legacy uid cours unité). */
  function cardMatchesChapterKey(c, key) {
    if (!c || !key) return false;
    const chapId = resolveCardChapitreId(c);
    if (chapId && chapId === key) return true;
    const ids = cardCoursIdList(c);
    if (ids.includes(key)) return true;
    if (typeof window.resolveChapitreCoursUid === 'function') {
      const uid = window.resolveChapitreCoursUid(key);
      if (uid && ids.includes(uid)) return true;
    }
    return false;
  }

  /** counts[i] === cards.filter(c => cardMatchesChapterKey(c, chaps[i].id)).length, en une passe. */
  function chapterTileCounts(chaps, cards) {
    const counts = chaps.map(() => 0);
    const byKey = new Map();
    chaps.forEach((ch, idx) => {
      if (!ch || !ch.id) return;
      if (!byKey.has(ch.id)) byKey.set(ch.id, []);
      byKey.get(ch.id).push(idx);
    });
    if (!byKey.size || !cards.length) return counts;
    const perCard = [];
    cards.forEach(c => {
      const ids = cardCoursIdList(c);
      if (!Array.isArray(ids)) {
        chaps.forEach((ch, idx) => {
          if (ch && ch.id && cardMatchesChapterKey(c, ch.id)) counts[idx]++;
        });
        return;
      }
      const hit = new Set();
      const chapId = resolveCardChapitreId(c);
      if (chapId && byKey.has(chapId)) byKey.get(chapId).forEach(i => hit.add(i));
      ids.forEach(id => {
        const l = byKey.get(id);
        if (l) l.forEach(i => hit.add(i));
      });
      hit.forEach(i => { counts[i]++; });
      perCard.push({ ids, hit });
    });
    if (!perCard.length || typeof window.resolveChapitreCoursUid !== 'function') return counts;
    const byUid = new Map();
    chaps.forEach((ch, idx) => {
      if (!ch || !ch.id || counts[idx] >= cards.length) return;
      const uid = window.resolveChapitreCoursUid(ch.id);
      if (!uid) return;
      if (!byUid.has(uid)) byUid.set(uid, []);
      byUid.get(uid).push(idx);
    });
    if (!byUid.size) return counts;
    perCard.forEach(p => {
      p.ids.forEach(id => {
        const l = byUid.get(id);
        if (!l) return;
        l.forEach(i => {
          if (p.hit.has(i)) return;
          p.hit.add(i);
          counts[i]++;
        });
      });
    });
    return counts;
  }

  function getCockpitPickBaseList() {
    const allCards = (window.D.exercices || []).filter(c => (c.statut === 'actif' || c.statut === 'attente' || c.statut === 'reservoir') && !isDevoirCard(c));
    const candidatsX = memoCandidates('main', window.D.exercices)
      .map(x => notePrioInRender({ ...x.card, _prio: x.score.total, _prioFile: 'main' }, 'main', x.score.total));
    const candidatsY = (window.AnkiAlgoV2.getQuickCandidates
      ? memoCandidates('quick', window.D.exercices)
      : [])
      .map(x => notePrioInRender({ ...x.card, _prio: x.score.total, _prioFile: 'quick' }, 'quick', x.score.total));
    const cockpitSearch = (S.cockpitSearch || '').trim().toLowerCase();
    const isManualTab = S.cockpitMode === 'manual';
    let list = isManualTab ? allCards.map(c => {
      const sc = window.AnkiAlgoV2.scoreSession(c);
      return notePrioInRender({ ...c, _prio: sc.total, _prioFile: sc.file || (isQuickCard(c) ? 'quick' : 'main') }, sc.file, sc.total);
    }) : candidatsX.concat(candidatsY);

    list = list.filter(cardMatchesPickKind);

    if (cockpitSearch && getCockpitPickNavLevel() >= 3) {
      list = list.filter(c => {
        const blob = [
          c.titre || '',
          c.question || '',
          c.id || '',
          cardCoursSearchText(c)
        ].join(' ').toLowerCase();
        return blob.includes(cockpitSearch);
      });
      if (!isManualTab) {
        list = list.map(c => {
          const sc = window.AnkiAlgoV2.scoreSession(c);
          const out = {
            ...c,
            _prio: c._prio != null ? c._prio : sc.total,
            _prioFile: c._prioFile || sc.file
          };
          const memo = activeRenderMemo();
          const known = memo && memo.prio.get(c);
          if (known && out._prio === known.priority && out._prioFile === known.file) {
            notePrioInRender(out, known.file, known.priority);
          }
          return out;
        });
      }
    }
    list.sort((a, b) => {
      const fa = a._prioFile === 'quick' || isQuickCard(a) ? 1 : 0;
      const fb = b._prioFile === 'quick' || isQuickCard(b) ? 1 : 0;
      if (fa !== fb) return fa - fb;
      return (b._prio || 0) - (a._prio || 0);
    });
    return list;
  }

  function getCockpitDisplayList() {
    const level = getCockpitPickNavLevel();
    if (level < 3) return [];
    let list = getCockpitPickBaseList().filter(c => c.mat === S.cockpitFilterMat);
    if (isCockpitPickQuick()) {
      if (S.cockpitFilterCours === COCKPIT_PICK_NONE) {
        list = list.filter(c => !c.groupId);
      } else if (S.cockpitFilterCours) {
        list = list.filter(c => c.groupId === S.cockpitFilterCours);
      }
    } else if (S.cockpitFilterCours === COCKPIT_PICK_NONE) {
      const uids = chapterUnitUidsForMat(S.cockpitFilterMat);
      list = list.filter(c => cardSansChapitreForMat(c, S.cockpitFilterMat, uids));
    } else if (S.cockpitFilterCours) {
      list = list.filter(c => cardMatchesChapterKey(c, S.cockpitFilterCours));
    }
    return list;
  }

  function cockpitGroupCards(matId, groupKey) {
    let list = getCockpitPickBaseList().filter(c => c.mat === matId && isQuickCard(c));
    if (groupKey === COCKPIT_PICK_NONE) list = list.filter(c => !c.groupId);
    else list = list.filter(c => c.groupId === groupKey);
    return list;
  }

  function renderCockpitPickBreadcrumb(isManualTab) {
    const chev = window.iconHtml ? window.iconHtml('chevron-right', 14) : '›';
    const pickLabel = isManualTab ? 'Choisir mes cartes' : 'Ajouter des cartes';
    let crumbs = `<button type="button" class="cours-bc-crumb${!S.cockpitPickKind ? ' is-current' : ''}" onclick="window.ankiV2CockpitPickReset()">${window.iconLabel('search', pickLabel)}</button>`;
    if (S.cockpitPickKind) {
      const kindLabel = isCockpitPickQuick()
        ? (window.iconLabel ? window.iconLabel('zap', 'Rapides Y-') : 'Rapides Y-')
        : (window.iconLabel ? window.iconLabel('book-open', 'Principales X-') : 'Principales X-');
      crumbs += `<span class="cours-bc-sep" aria-hidden="true">${chev}</span>`;
      crumbs += `<button type="button" class="cours-bc-crumb${!S.cockpitFilterMat ? ' is-current' : ''}" onclick="window.ankiV2CockpitPickKind('${jsPick(S.cockpitPickKind)}')">${kindLabel}</button>`;
    }
    if (S.cockpitFilterMat) {
      const m = mat(S.cockpitFilterMat);
      crumbs += `<span class="cours-bc-sep" aria-hidden="true">${chev}</span>`;
      crumbs += `<button type="button" class="cours-bc-crumb${!S.cockpitFilterCours ? ' is-current' : ''}" onclick="window.ankiV2CockpitPickMat('${jsPick(S.cockpitFilterMat)}')">${esc(m.name || m.label || S.cockpitFilterMat)}</button>`;
    }
    if (S.cockpitFilterCours) {
      let leafLabel = isCockpitPickQuick() ? 'Sans dossier' : 'Sans chapitre';
      if (S.cockpitFilterCours !== COCKPIT_PICK_NONE) {
        if (isCockpitPickQuick()) {
          const g = ((window.D.quickGroups || []).find(x => x.id === S.cockpitFilterCours));
          leafLabel = (g && g.name) || S.cockpitFilterCours;
        } else {
          const chById = (window.D.chapitres || []).find(x => x && x.id === S.cockpitFilterCours);
          if (chById) leafLabel = chById.title || chById.id;
          else {
            const co = (window.D.cours || []).find(x => x.uid === S.cockpitFilterCours);
            if (co) leafLabel = co.title || co.uid;
            else if (typeof window.listChapitres === 'function') {
              const ch = window.listChapitres({ mat: S.cockpitFilterMat }).find(c =>
                (c.coursUniteUid || (typeof window.resolveChapitreCoursUid === 'function'
                  ? window.resolveChapitreCoursUid(c.id) : '')) === S.cockpitFilterCours
              );
              if (ch) leafLabel = ch.title || ch.id;
            }
          }
        }
      }
      crumbs += `<span class="cours-bc-sep" aria-hidden="true">${chev}</span>`;
      crumbs += `<span class="cours-bc-crumb is-current">${esc(leafLabel)}</span>`;
    }
    return `<nav class="cours-bc-bar" aria-label="Fil d’Ariane — ajout à la session">${crumbs}</nav>`;
  }

  function renderCockpitPickKindTiles(baseList) {
    void baseList;
    const isManualTab = S.cockpitMode === 'manual';
    let countX, countY;
    if (isManualTab) {
      const allCards = (window.D.exercices || []).filter(c =>
        (c.statut === 'actif' || c.statut === 'attente' || c.statut === 'reservoir') && !isDevoirCard(c)
      );
      countX = allCards.filter(c => !isQuickCard(c)).length;
      countY = allCards.filter(c => isQuickCard(c)).length;
    } else {
      countX = (memoCandidates('main', window.D.exercices) || []).length;
      countY = (window.AnkiAlgoV2.getQuickCandidates
        ? memoCandidates('quick', window.D.exercices) : []).length;
    }
    if (!countX && !countY) {
      return `<div class="cours-bc-empty">${isManualTabEmptyHint()}</div>`;
    }
    let tiles = '';
    if (countX) {
      tiles += (
        `<button type="button" class="cours-bc-tile" style="--mat-color:#5b8def" onclick="window.ankiV2CockpitPickKind('main')">` +
          `<span class="cours-bc-tile-name">${window.iconLabel('book-open', 'Principales X-')}</span>` +
          `<span class="cours-bc-tile-meta">${countX} carte${countX > 1 ? 's' : ''} · chapitres</span>` +
        `</button>`
      );
    }
    if (countY) {
      tiles += (
        `<button type="button" class="cours-bc-tile" style="--mat-color:#5cd49a" onclick="window.ankiV2CockpitPickKind('quick')">` +
          `<span class="cours-bc-tile-name">${window.iconLabel('zap', 'Rapides Y-')}</span>` +
          `<span class="cours-bc-tile-meta">${countY} carte${countY > 1 ? 's' : ''} · dossiers</span>` +
        `</button>`
      );
    }
    return (
      '<div class="cours-bc-level-head">' +
        '<h3 class="cours-bc-level-title">Type de cartes</h3>' +
        '<p class="cours-bc-level-sub anki-mut">X- = exos principaux (chapitres) · Y- = rapides (dossiers). Tu peux sélectionner un dossier Y- entier.</p>' +
      '</div>' +
      `<div class="cours-bc-grid">${tiles}</div>`
    );
  }

  function renderCockpitPickMatTiles(baseList) {
    const mats = window.D.matieres || [];
    const tiles = mats.map(m => {
      const n = baseList.filter(c => c.mat === m.id).length;
      if (!n) return '';
      return (
        `<button type="button" class="cours-bc-tile" style="--mat-color:${esc(m.color)}" onclick="window.ankiV2CockpitPickMat('${jsPick(m.id)}')">` +
          `<span class="cours-bc-tile-name">${esc(m.name || m.label)}</span>` +
          `<span class="cours-bc-tile-meta">${n} carte${n > 1 ? 's' : ''}</span>` +
        `</button>`
      );
    }).join('');
    if (!tiles) {
      return `<div class="cours-bc-empty">${isManualTabEmptyHint()}</div>`;
    }
    const sub = isCockpitPickQuick()
      ? 'Puis dossier Rapide → cartes (ou sélectionne un dossier entier).'
      : 'Puis chapitre Programme → cartes à ajouter à la session.';
    return (
      '<div class="cours-bc-level-head">' +
        `<h3 class="cours-bc-level-title">Choisir une matière — ${isCockpitPickQuick() ? 'Y-' : 'X-'}</h3>` +
        `<p class="cours-bc-level-sub anki-mut">${sub}</p>` +
      '</div>' +
      `<div class="cours-bc-grid">${tiles}</div>`
    );
  }

  function isManualTabEmptyHint() {
    return S.cockpitMode === 'manual'
      ? 'Aucune carte active pour composer une session.'
      : 'Aucune carte due pour le moment.';
  }

  function renderCockpitPickChapterTiles(baseList) {
    const matId = S.cockpitFilterMat;
    const m = mat(matId);
    const matCards = baseList.filter(c => c.mat === matId);
    const unitUids = chapterUnitUidsForMat(matId);
    let tiles = '';
    if (typeof window.listChapitres === 'function') {
      const chaps = window.listChapitres({ mat: matId });
      const counts = chapterTileCounts(chaps, matCards);
      chaps.forEach((ch, idx) => {
        if (!ch || !ch.id) return;
        const n = counts[idx];
        if (!n) return;
        tiles += (
          `<button type="button" class="cours-bc-tile" style="--mat-color:${esc(m.color)}" onclick="window.ankiV2CockpitPickChapter('${jsPick(ch.id)}')">` +
            `<span class="cours-bc-tile-name">${esc(ch.title || ch.id)}</span>` +
            `<span class="cours-bc-tile-meta">${n} carte${n > 1 ? 's' : ''}</span>` +
          `</button>`
        );
      });
    }
    const noneCount = matCards.filter(c => cardSansChapitreForMat(c, matId, unitUids)).length;
    if (noneCount) {
      tiles += (
        `<button type="button" class="cours-bc-tile" style="--mat-color:#6a7088" onclick="window.ankiV2CockpitPickChapter('${jsPick(COCKPIT_PICK_NONE)}')">` +
          `<span class="cours-bc-tile-name">Sans chapitre</span>` +
          `<span class="cours-bc-tile-meta">${noneCount} carte${noneCount > 1 ? 's' : ''}</span>` +
        `</button>`
      );
    }
    if (!tiles) {
      return `<div class="cours-bc-empty">Aucune carte X- pour ${esc(m.name || m.label)} avec les filtres actuels.</div>`;
    }
    return (
      '<div class="cours-bc-level-head">' +
        `<h3 class="cours-bc-level-title">Chapitres — ${esc(m.name || m.label)}</h3>` +
        `<p class="cours-bc-level-sub anki-mut">${matCards.length} carte${matCards.length > 1 ? 's' : ''} · ordre Programme</p>` +
      '</div>' +
      `<div class="cours-bc-grid">${tiles}</div>`
    );
  }

  function renderCockpitPickGroupTiles(baseList) {
    const matId = S.cockpitFilterMat;
    const m = mat(matId);
    const matCards = baseList.filter(c => c.mat === matId);
    const groups = ((window.D.quickGroups || []).slice()).filter(g => {
      if (g.mat && g.mat !== matId) return false;
      return matCards.some(c => c.groupId === g.id);
    }).sort((a, b) => {
      const ao = a.order != null ? Number(a.order) : 0;
      const bo = b.order != null ? Number(b.order) : 0;
      if (ao !== bo) return ao - bo;
      return String(a.name || '').localeCompare(String(b.name || ''), 'fr');
    });
    let tiles = '';
    groups.forEach(g => {
      const n = matCards.filter(c => c.groupId === g.id).length;
      if (!n) return;
      const color = g.color || m.color || '#5cd49a';
      tiles += (
        `<div class="cours-bc-tile-wrap">` +
          `<button type="button" class="cours-bc-tile" style="--mat-color:${esc(color)}" onclick="window.ankiV2CockpitPickChapter('${jsPick(g.id)}')">` +
            `<span class="cours-bc-tile-name">${esc(g.name || g.id)}</span>` +
            `<span class="cours-bc-tile-meta">${n} carte${n > 1 ? 's' : ''}</span>` +
          `</button>` +
          `<button type="button" class="bs cours-bc-tile-sel" onclick="event.stopPropagation();window.ankiV2SelectCockpitGroup('${jsPick(g.id)}')" title="Ajouter tout le dossier à la session">${window.iconLabel('plus', 'Groupe')}</button>` +
        `</div>`
      );
    });
    const noneCount = matCards.filter(c => !c.groupId).length;
    if (noneCount) {
      tiles += (
        `<div class="cours-bc-tile-wrap">` +
          `<button type="button" class="cours-bc-tile" style="--mat-color:#6a7088" onclick="window.ankiV2CockpitPickChapter('${jsPick(COCKPIT_PICK_NONE)}')">` +
            `<span class="cours-bc-tile-name">Sans dossier</span>` +
            `<span class="cours-bc-tile-meta">${noneCount} carte${noneCount > 1 ? 's' : ''}</span>` +
          `</button>` +
          `<button type="button" class="bs cours-bc-tile-sel" onclick="event.stopPropagation();window.ankiV2SelectCockpitGroup('${jsPick(COCKPIT_PICK_NONE)}')" title="Ajouter toutes les cartes sans dossier">${window.iconLabel('plus', 'Groupe')}</button>` +
        `</div>`
      );
    }
    if (!tiles) {
      return `<div class="cours-bc-empty">Aucune carte Y- pour ${esc(m.name || m.label)}.</div>`;
    }
    return (
      '<div class="cours-bc-level-head">' +
        `<h3 class="cours-bc-level-title">Dossiers Rapide — ${esc(m.name || m.label)}</h3>` +
        `<p class="cours-bc-level-sub anki-mut">${matCards.length} carte${matCards.length > 1 ? 's' : ''} · ouvre un dossier ou ajoute-le entier via « Groupe »</p>` +
      '</div>' +
      `<div class="cours-bc-grid">${tiles}</div>`
    );
  }

  function renderCockpitPickGridArea(isManualTab, displayList) {
    const cockpitSearch = S.cockpitSearch || '';
    const pickHint = isManualTab
      ? (cockpitSearch ? `<b>Recherche</b> (${displayList.length}) — clique pour sélectionner` : 'Clique pour ajouter ou retirer de la file · triées par prio ↓')
      : (cockpitSearch ? `<b>Recherche</b> (${displayList.length})` : '<b>Cartes dues</b> — clique pour ajouter / retirer (budget recalculé)');
    const showSearch = isManualTab || cockpitSearch || displayList.length > 12;
    return (
      (showSearch ? searchField(
        isManualTab ? 'Cherche carte, code…' : 'Filtrer les cartes dues…',
        `id="ankiCockpitSearch" value="${esc(cockpitSearch)}" oninput="window.ankiV2CockpitSearch(this.value)"`
      ) : '') +
      `<p class="anki-mut anki-cockpit-pick-hint">${pickHint}</p>` +
      `<div class="cgrid anki-pick-grid" id="ankiPickGrid" style="grid-template-columns:repeat(auto-fill,minmax(120px,1fr));gap:10px;">` +
        (displayList.map(c => renderPickPcard(c)).join('') ||
          `<div class="anki-empty" style="grid-column:1/-1;">${(window.APP_MSG && window.APP_MSG.EMPTY_SEARCH) || 'Aucun résultat'}</div>`) +
      `</div>`
    );
  }

  function renderCockpitPickBody(isManualTab) {
    const baseList = getCockpitPickBaseList();
    const level = getCockpitPickNavLevel();
    if (level === 0) return renderCockpitPickKindTiles(baseList);
    if (level === 1) return renderCockpitPickMatTiles(baseList);
    if (level === 2) {
      return isCockpitPickQuick()
        ? renderCockpitPickGroupTiles(baseList)
        : renderCockpitPickChapterTiles(baseList);
    }
    return renderCockpitPickGridArea(isManualTab, getCockpitDisplayList());
  }

  function renderCockpitPickBlock(isManualTab) {
    const isManualTabLocal = isManualTab;
    const level = getCockpitPickNavLevel();
    const pickStats = isManualTabLocal
      ? `${S.selectionIds.size} sélectionnée(s)`
      : `${S.pinnedIds.size} ajoutée(s) · ${S.excludedIds.size} retirée(s)`;
    const canPlayChapter = level >= 3 && !isCockpitPickQuick()
      && S.cockpitFilterCours && S.cockpitFilterCours !== COCKPIT_PICK_NONE;
    const canSelGroup = level >= 3 && isCockpitPickQuick() && S.cockpitFilterCours;
    return `
      <div class="anki-card-block anki-cockpit-pick" id="ankiPickSection">
        <div class="pbar">
          <div>
            <h3 style="font-family:'Inter';font-size:16px;margin-bottom:4px;">${window.iconLabel('layers', isManualTabLocal ? 'Composer la session' : 'Ajouter à la session')}</h3>
            <p style="color:var(--mut);font-size:12px;margin:0;" id="ankiPickStats">${pickStats}</p>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            ${canPlayChapter ? `<button type="button" class="bp" onclick="window.ankiV2PlayChapter('${esc(S.cockpitFilterCours)}')" title="Réviser toutes les cartes actives du chapitre">${window.iconLabel('play', 'Play chapitre')}</button>` : ''}
            ${canSelGroup ? `<button type="button" class="bp" onclick="window.ankiV2SelectCockpitGroup('${jsPick(S.cockpitFilterCours)}')">${window.iconLabel('plus', 'Sél. groupe')}</button>` : ''}
            ${level >= 3 ? (isManualTabLocal ? `<button class="cbt" type="button" onclick="window.ankiV2SelectAllPick()">Sél. toutes</button>` : `<button class="cbt" type="button" onclick="window.ankiV2ResetAutoAdjust()">Réinit. algo</button>`) : ''}
            ${level >= 3 ? `<button class="cbt" type="button" onclick="window.ankiV2SelectClear()">Vider</button>` : ''}
          </div>
        </div>
        <div class="cours-bc-page anki-cockpit-pick-bc">
          ${renderCockpitPickBreadcrumb(isManualTabLocal)}
          <div class="cours-bc-body" id="ankiPickBody">${renderCockpitPickBody(isManualTabLocal)}</div>
        </div>
      </div>`;
  }

  function refreshCockpitPickSection() {
    return withRenderMemo(refreshCockpitPickSectionNow);
  }

  function refreshCockpitPickSectionNow() {
    const section = $('ankiPickSection');
    if (!section) { renderActiveView(); return; }
    const isManualTab = S.cockpitMode === 'manual';
    const body = $('ankiPickBody');
    const scrollTop = body ? body.scrollTop : 0;
    const grid = $('ankiPickGrid');
    const gridScroll = grid ? grid.scrollTop : 0;
    section.outerHTML = renderCockpitPickBlock(isManualTab);
    const newBody = $('ankiPickBody');
    const newGrid = $('ankiPickGrid');
    if (newBody && !newGrid) newBody.scrollTop = scrollTop;
    if (newGrid) newGrid.scrollTop = gridScroll;
    const host = $('ankiPickSection');
    if (host && window.hydrateIcons) window.hydrateIcons(host);
  }

  window.ankiV2CockpitPickReset = function () {
    S.cockpitPickKind = '';
    S.cockpitFilterMat = '';
    S.cockpitFilterCours = '';
    S.cockpitSearch = '';
    refreshCockpitPickSection();
  };

  window.ankiV2CockpitPickKind = function (kind) {
    S.cockpitPickKind = kind === 'quick' ? 'quick' : 'main';
    S.cockpitFilterMat = '';
    S.cockpitFilterCours = '';
    S.cockpitSearch = '';
    refreshCockpitPickSection();
  };

  window.ankiV2CockpitPickMat = function (matId) {
    S.cockpitFilterMat = matId || '';
    S.cockpitFilterCours = '';
    S.cockpitSearch = '';
    refreshCockpitPickSection();
  };

  window.ankiV2CockpitPickChapter = function (uid) {
    S.cockpitFilterCours = uid || '';
    S.cockpitSearch = '';
    refreshCockpitPickSection();
  };

  /** Ajoute toutes les cartes Y- d’un dossier (groupe) à la session. */
  window.ankiV2SelectCockpitGroup = function (groupKey) {
    return withRenderMemo(() => selectCockpitGroupNow(groupKey));
  };

  function selectCockpitGroupNow(groupKey) {
    const key = groupKey || COCKPIT_PICK_NONE;
    const matId = S.cockpitFilterMat;
    if (!matId) return;
    const cards = cockpitGroupCards(matId, key);
    if (!cards.length) {
      if (typeof window.showToast === 'function') {
        window.showToast('Aucune carte dans ce dossier.', { type: 'warn' });
      }
      return;
    }
    if (S.cockpitMode === 'manual') {
      cards.forEach(function (c) {
        if (!c || !c.id) return;
        if (!S.selectionIds.has(c.id)) {
          S.selectionIds.add(c.id);
          S.selectionOrder.push(c.id);
        }
      });
      S.manualOrder = null;
    } else {
      cards.forEach(function (c) {
        if (!c || !c.id) return;
        const base = cardBaseId(c.id);
        S.excludedIds.delete(base);
        S.pinnedIds.add(base);
      });
    }
    S.cockpitFilterCours = key;
    S.cockpitSearch = '';
    refreshCockpitPickSection();
    refreshQueueOnly();
    if (typeof window.showToast === 'function') {
      window.showToast(cards.length + ' carte' + (cards.length > 1 ? 's' : '') + ' du dossier ajoutée' + (cards.length > 1 ? 's' : '') + '.', { type: 'ok' });
    }
  }
  function stopChronoInterval() {
    if (S.chronoInt) { clearInterval(S.chronoInt); S.chronoInt = null; }
  }
  function syncChronoElapsed() {
    if (S.chronoRunning && S.chronoStart) {
      S.chronoElapsed = Math.max(0, (Date.now() - S.chronoStart) / 1000);
    }
  }
  function chronoColor() {
    if (!cardUsesSessionTiming(S.current)) return "var(--mut)";
    const cible = (S.current && S.current.tempsCible) || 60;
    if (!S.chronoRunning && S.chronoElapsed <= 0) return "var(--mut)";
    if (S.chronoElapsed > cible * 1.5) return "var(--red)";
    if (S.chronoElapsed > cible) return "var(--gold)";
    return "var(--grn)";
  }
  function paintChronoToggleBtn(btn, size) {
    if (!btn) return;
    const wantIcon = S.chronoRunning ? "pause" : "play";
    // Ne pas réécrire innerHTML à chaque tick (casse le tap Pause sur mobile)
    if (btn.dataset.chronoIcon !== wantIcon) {
      btn.dataset.chronoIcon = wantIcon;
      btn.innerHTML = window.iconHtml(wantIcon, size);
    }
    const title = S.chronoRunning
      ? "Pause chrono"
      : (S.chronoElapsed > 0 ? "Reprendre le chrono" : "Lancer le chrono");
    if (btn.title !== title) btn.title = title;
    if (btn.getAttribute("aria-label") !== btn.title) btn.setAttribute("aria-label", btn.title);
  }
  function paintChronoText(el, t, col) {
    if (el.textContent !== t) el.textContent = t;
    if (el.style.color !== col) el.style.color = col;
  }
  function paintChronoDisplays() {
    syncChronoElapsed();
    const t = fmtSec(S.chronoElapsed);
    const col = chronoColor();
    ["ankiChrono", "syncDockChrono"].forEach(id => {
      const el = $(id);
      if (el) paintChronoText(el, t, col);
    });
    document.querySelectorAll(".sync-dock-mini-time").forEach(el => {
      paintChronoText(el, t, col);
    });
    const hint = $("ankiChronoHint");
    if (hint) {
      const hintTxt = S.showAnswer
        ? 'Chrono arrêté · auto-évalue ci-dessous'
        : (S.chronoRunning
          ? "Chrono en cours"
          : (S.chronoElapsed > 0 ? "Chrono en pause — reprends ou remets à zéro" : "Lance le chrono quand tu es prêt(e)"));
      if (hint.textContent !== hintTxt) hint.textContent = hintTxt;
    }
    const toggle = $("btnChronoToggle");
    if (toggle) {
      const sz = toggle.closest(".anki-chrono-wrap--deck") ? 14 : 20;
      paintChronoToggleBtn(toggle, sz);
    }
    paintChronoToggleBtn($("btnChronoToggleDock"), 14);
    const chronoEl = $("ankiChrono");
    if (chronoEl) chronoEl.classList.toggle("anki-chrono-idle", !S.chronoRunning && S.chronoElapsed <= 0);
  }
  function tickChrono() {
    paintChronoDisplays();
  }
  /** keepRunningIntent : true = pause technique (onglet / navigation), l'intention utilisateur reste « en cours » */
  function pauseChrono(keepRunningIntent) {
    syncChronoElapsed();
    stopChronoInterval();
    if (!keepRunningIntent) S.chronoRunning = false;
    paintChronoDisplays();
  }
  function startChrono() {
    if (!S.current || !cardUsesSessionTiming(S.current)) return;
    S.chronoStart = Date.now() - S.chronoElapsed * 1000;
    S.chronoRunning = true;
    stopChronoInterval();
    S.chronoInt = setInterval(tickChrono, 200);
    tickChrono();
  }
  function resetChronoCard() {
    stopChronoInterval();
    S.chronoRunning = false;
    S.chronoElapsed = 0;
    S.chronoStart = 0;
    S.chronoPausedAt = 0;
  }
  function renderChronoBlock(compact, deckMode) {
    deckMode = !!deckMode;
    if (deckMode && S.showAnswer) {
      return (
        `<div class="anki-chrono-wrap anki-chrono-wrap--deck anki-chrono-wrap--frozen">` +
          `<span class="anki-chrono-frozen-lbl anki-mut">${window.iconHtml('timer', 12)}</span>` +
          `<div class="anki-chrono anki-chrono--frozen" id="ankiChrono">${fmtSec(S.chronoElapsed)}</div>` +
        `</div>`
      );
    }
    const sz = deckMode ? 12 : (compact ? 14 : 20);
    const resetSz = deckMode ? 12 : 16;
    const timeId = compact ? "syncDockChrono" : "ankiChrono";
    const wrapClass = 'anki-chrono-wrap' + (compact ? ' compact' : '') + (deckMode ? ' anki-chrono-wrap--deck' : '');
    const showReset = deckMode || !compact;
    return `
      <div class="${wrapClass}">
        <button type="button" class="anki-chrono-btn" id="${compact ? 'btnChronoToggleDock' : 'btnChronoToggle'}" data-testid="btn-chrono-toggle${compact ? '-dock' : ''}" data-chrono-icon="${S.chronoRunning ? 'pause' : 'play'}" onclick="window.ankiV2ToggleChrono()" aria-label="${S.chronoRunning ? 'Pause chrono' : 'Lancer le chrono'}">
          ${window.iconHtml(S.chronoRunning ? "pause" : "play", sz)}
        </button>
        <div class="anki-chrono${!S.chronoRunning && S.chronoElapsed <= 0 ? ' anki-chrono-idle' : ''}${compact ? ' sync-dock-chrono' : ''}" id="${timeId}">${fmtSec(S.chronoElapsed)}</div>
        ${showReset ? `<button type="button" class="anki-chrono-btn anki-chrono-reset" data-testid="btn-chrono-reset" onclick="window.ankiV2ResetChrono()" title="Remettre à zéro">${window.iconHtml('refresh-cw', resetSz)}</button>` : ''}
      </div>
    `;
  }
  window.ankiV2ToggleChrono = function () {
    if (!S.current || !cardUsesSessionTiming(S.current) || S.showAnswer) return;
    if (S.chronoRunning) pauseChrono(false);
    else startChrono();
    // Ne pas reconstruire le dock ici : détruire le bouton sous le doigt
    // relance souvent le chrono (ghost tap → play) sur téléphone.
  };
  window.ankiV2ResetChrono = function () {
    if (!S.current || !cardUsesSessionTiming(S.current)) return;
    resetChronoCard();
    paintChronoDisplays();
    if ($("ovAnkiSession") && !$("ovAnkiSession").classList.contains("hidden")) {
      const wrap = document.querySelector("#ovAnkiSession .anki-chrono-wrap:not(.compact)");
      if (wrap) {
        const parent = wrap.parentElement;
        const hint = $("ankiChronoHint");
        wrap.outerHTML = renderChronoBlock(false, true) + (hint ? '' : `<p class="anki-chrono-hint anki-mut" id="ankiChronoHint">Lance le chrono quand tu es prêt(e)</p>`);
      }
    }
    renderSyncSessionDock();
  };
  if (typeof document !== 'undefined' && !window._ankiVisibilityBound) {
    /** Après veille / onglet caché : reprendre le tick sans figer le temps (chronoStart = mur). */
    function resumeChronoAfterBackground() {
      if (!S.chronoRunning || !S.current || !cardUsesSessionTiming(S.current) || S.showAnswer) return;
      stopChronoInterval();
      S.chronoInt = setInterval(tickChrono, 200);
      tickChrono();
    }
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        // Couper le setInterval seulement — ne pas sync/figer elapsed
        // sinon la mise en veille « vole » du temps au chrono.
        if (S.chronoRunning) stopChronoInterval();
      } else {
        resumeChronoAfterBackground();
      }
    });
    window.addEventListener('focus', resumeChronoAfterBackground);
    window._ankiVisibilityBound = true;
  }
  if (typeof document !== 'undefined' && !window._ankiRevealKeyBound) {
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter' || e.isComposing || e.repeat) return;
      if (e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
      if (S.sessionUI !== 'full' || !S.current || S.showAnswer) return;
      const ov = $('ovAnkiSession');
      if (!ov || ov.classList.contains('hidden')) return;
      const btn = ov.querySelector('[data-testid="btn-reveal"]');
      if (!btn) return;
      const active = document.activeElement;
      if (active) {
        const tag = active.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || active.isContentEditable) return;
      }
      e.preventDefault();
      window.revealAnkiV2();
    });
    window._ankiRevealKeyBound = true;
  }

  function ensure() {
    if (!window.D) return;
    if (!Array.isArray(window.D.exercices)) window.D.exercices = [];
    if (!Array.isArray(window.D.devoirs)) window.D.devoirs = [];
  }
  function ankAllCards() {
    return window.AnkiAlgoV2 ? window.AnkiAlgoV2.allCards(window.D) : (window.D.exercices || []).concat(window.D.devoirs || []);
  }
  function ankFind(id) {
    return window.AnkiAlgoV2 ? window.AnkiAlgoV2.findCard(window.D, id) : ((window.D.exercices || []).find(x => x.id === id) || (window.D.devoirs || []).find(x => x.id === id));
  }
  /** Id parent pour bouts virtuels W-xxx#n → W-xxx */
  function cardBaseId(id) {
    return id != null ? String(id).split('#')[0] : id;
  }
  function setEffectiveIdsFromPlan(plan) {
    const ids = new Set();
    (plan && plan.cartes || []).forEach(c => {
      if (!c || c.id == null) return;
      ids.add(c.id);
      ids.add(cardBaseId(c.id));
    });
    S._effectiveIds = ids;
  }
  function ankSessionPool() { return ankAllCards(); }
  function ankExistingIds() {
    return window.AnkiAlgoV2 ? Array.from(window.AnkiAlgoV2.allExistingIds(window.D)) : ankAllCards().map(c => c.id).concat((window.D.cours || []).map(x => x.uid));
  }
  function isQuickCard(c) {
    return !!(c && window.AnkiAlgoV2 && window.AnkiAlgoV2.cardKind(c) === 'quick');
  }
  function isMainCard(c) {
    return !!(c && window.AnkiAlgoV2 && window.AnkiAlgoV2.cardKind(c) === 'main');
  }
  /** Prévisions : uniquement les cartes X- (principales), pas Y- ni devoirs. */
  function forecastPoolX() {
    return ankSessionPool().filter(c => isMainCard(c) || (!isQuickCard(c) && !isDevoirCard(c)));
  }
  /** Chrono / saisie temps / objectif : cartes X uniquement (pas Y rapides, pas W devoirs). */
  function cardUsesSessionTiming(c) {
    return !!(c && !isQuickCard(c) && !isDevoirCard(c));
  }
  function countReservoirMain() {
    return (window.D.exercices || []).filter(c => window.AnkiAlgoV2.isReservoir(c) && !isQuickCard(c) && !isDevoirCard(c)).length;
  }
  function ankLocate(id) {
    const baseId = id != null ? String(id).split('#')[0] : id;
    let idx = (window.D.exercices || []).findIndex(x => x.id === id || x.id === baseId);
    if (idx >= 0) return { list: window.D.exercices, idx };
    idx = (window.D.devoirs || []).findIndex(x => x.id === id || x.id === baseId);
    if (idx >= 0) return { list: window.D.devoirs, idx };
    return null;
  }
  /** Rehydrate une entrée de file. Les bouts W-xxx#n ne sont plus supportés. */
  function rehydrateQueueCard(id) {
    if (!id) return null;
    const s = String(id);
    if (s.includes('#')) {
      // Ancien bout virtuel — ignorer (Agenda hors Synchrotron)
      return null;
    }
    const c = ankFind(id);
    if (c && isDevoirCard(c)) return null;
    return c;
  }
  function updateReservoirTabBadge(root) {
    const btn = root && root.querySelector('[data-testid="anki-tab-reservoir"]');
    if (!btn) return;
    const n = countReservoirMain();
    let badge = btn.querySelector('.anki-tab-badge');
    if (n) {
      if (!badge) { badge = document.createElement('span'); badge.className = 'anki-tab-badge'; btn.appendChild(badge); }
      badge.textContent = n;
    } else if (badge) badge.remove();
  }
  function fmtSec(s) {
    s = Math.max(0, Math.round(s));
    return String(Math.floor(s / 60)).padStart(2, "0") + ":" + String(s % 60).padStart(2, "0");
  }

  /** Entrées d’historique utiles (hors undo). */
  function histEvals(c) {
    return (c && c.historique || []).filter(h => h && h.type !== 'undo');
  }

  /** Derniers temps réels + notes (historique) pour affichage session */
  function getCardTimingStats(c) {
    const evals = histEvals(c);
    const times = evals
      .filter(h => typeof h.tempsReel === 'number' && h.tempsReel > 0)
      .map(h => h.tempsReel);
    /* Notes : ignorer les révisions « entraînement » (practice) pour garder la vraie prio. */
    const scores = evals
      .filter(h => typeof h.qScore === 'number' && !h.practice)
      .map(h => h.qScore);
    const last = times.slice(-5).reverse();
    const lastScores = scores.slice(-5).reverse();
    const avg = times.length
      ? Math.round(times.reduce((a, b) => a + b, 0) / times.length)
      : null;
    return {
      last,
      avg,
      count: times.length,
      lastScores,
      prevScore: lastScores.length ? lastScores[0] : null,
      scoreCount: scores.length
    };
  }

  function scoreChipTone(q) {
    if (q <= 3) return 'bad';
    if (q >= 8) return 'good';
    return 'mid';
  }

  function renderSessionTimingPanel(c) {
    const stats = getCardTimingStats(c);
    const cibleSec = c.tempsCible || 60;
    const cibleMin = (cibleSec / 60).toFixed(1).replace(/\.0$/, '');
    const chronoMin = (S.chronoElapsed / 60).toFixed(1).replace(/\.0$/, '');
    const avgLabel = stats.avg != null ? window.AnkiAlgoV2.fmtDur(stats.avg) : '—';
    const avgMin = stats.avg != null ? (stats.avg / 60).toFixed(1).replace(/\.0$/, '') : '';
    const lastHtml = stats.last.length
      ? stats.last.map(t => `<span class="anki-timing-chip">${window.AnkiAlgoV2.fmtDur(t)}</span>`).join('')
      : '<span class="anki-mut">Première révision</span>';
    const prevScoreHtml = stats.prevScore != null
      ? `<span class="anki-timing-chip anki-timing-chip--score anki-timing-chip--${scoreChipTone(stats.prevScore)}"><b>${stats.prevScore}</b>/10</span>` +
        (stats.lastScores.length > 1
          ? stats.lastScores.slice(1).map(q =>
              `<span class="anki-timing-chip anki-timing-chip--score anki-timing-chip--${scoreChipTone(q)}">${q}</span>`
            ).join('')
          : '')
      : '<span class="anki-mut">Aucune note encore</span>';
    const manualVal = S.sessionTempsManuel != null ? S.sessionTempsManuel : '';
    return `
      <div class="anki-timing-panel" data-testid="session-timing-panel">
        <div class="anki-timing-stats">
          <div class="anki-timing-stat">
            <span class="anki-timing-stat-lbl">Derniers temps</span>
            <div class="anki-timing-chips">${lastHtml}</div>
          </div>
          <div class="anki-timing-stat anki-timing-stat--score">
            <span class="anki-timing-stat-lbl">Note précédente</span>
            <div class="anki-timing-chips" data-testid="session-prev-score">${prevScoreHtml}</div>
          </div>
          <div class="anki-timing-stat anki-timing-stat--avg">
            <span class="anki-timing-stat-lbl">Moyenne temps</span>
            <strong class="anki-timing-avg-val">${avgLabel}</strong>
            ${stats.count ? `<span class="anki-mut anki-timing-avg-n">(${stats.count} rev.)</span>` : ''}
          </div>
        </div>
        <div class="anki-temps-manuel anki-temps-compact" data-testid="temps-manuel-wrap">
          <div class="anki-temps-row">
            <span class="anki-mut anki-temps-lbl">${window.iconLabel('timer', 'Temps réel')}</span>
            <div class="anki-session-min-wrap">
              <input type="number" class="fc-number" id="ankiTempsManuel" data-testid="input-temps-manuel" min="0" max="600" step="0.5"
                placeholder="${chronoMin}"
                value="${manualVal}"
                oninput="window._ankiSessionTempsManuel = this.value === '' ? null : parseFloat(this.value);"
                aria-label="Temps réel en minutes">
              <span class="anki-mut">min</span>
            </div>
            <button type="button" class="cbt anki-temps-chrono-btn" onclick="document.getElementById('ankiTempsManuel').value=${(S.chronoElapsed / 60).toFixed(2)};window._ankiSessionTempsManuel=parseFloat(document.getElementById('ankiTempsManuel').value);">${window.iconLabel('timer', 'Chrono')}</button>
            <span class="anki-mut anki-temps-hint">${fmtSec(S.chronoElapsed)}</span>
          </div>
        </div>
        <div class="anki-timing-target">
          <div class="anki-temps-row">
            <span class="anki-mut anki-temps-lbl">${window.iconLabel('target', 'Objectif prochaine fois')}</span>
            <span class="anki-mut anki-timing-cible-actuel">actuel ${window.AnkiAlgoV2.fmtDur(cibleSec)}</span>
            <div class="anki-session-min-wrap">
              <input type="number" class="fc-number" id="ankiTempsCibleNext" data-testid="input-temps-cible-next" min="0.5" max="600" step="0.5"
                value="${cibleMin}"
                aria-label="Temps objectif prochaine révision en minutes">
              <span class="anki-mut">min</span>
            </div>
            ${stats.avg ? `<button type="button" class="cbt anki-timing-avg-btn" data-testid="btn-temps-cible-moyenne" onclick="window.ankiV2ApplyAvgTempsCible('${avgMin}')">→ Moyenne (${avgLabel})</button>` : ''}
          </div>
        </div>
      </div>`;
  }

  window.ankiV2ApplyAvgTempsCible = function (minStr) {
    const input = document.getElementById('ankiTempsCibleNext');
    if (input) input.value = String(minStr);
  };
  function mat(id) { return (window.D.matieres || []).find(m => m.id === id) || { color: "#666", label: id || "?", name: id || "?" }; }
  const esc = s => window.escHtml(s);

  /** Face carte : LaTeX rendu si dispo, sinon texte échappé (jamais d’HTML brut). */
  function formatSessFace(str) {
    if (typeof window.formatCardFaceHtml === 'function') return window.formatCardFaceHtml(str);
    return esc(str);
  }

  function sessFaceNeedsMath(str) {
    var s = String(str == null ? '' : str);
    return s.indexOf('\\(') >= 0 || /\\[a-zA-Z[{]/.test(s);
  }

  /**
   * Session Synchrotron : agrandir le cadre, puis rétrécir la police.
   * Ne touche pas au HTML / aux données des cartes. Les <br> auteurs restent.
   */
  var ANKI_SESS_FIT = {
    baseMax: 860,
    cap: 1400,
    vwFrac: 0.96,
    growStep: 32,
    fontStep: 0.5,
    minQ: 13,
    minR: 12,
    minSolo: 13
  };

  function ankiSessFitMaxWidth(vw) {
    var v = Number(vw) || 0;
    if (!(v > 0)) v = ANKI_SESS_FIT.cap;
    return Math.min(ANKI_SESS_FIT.cap, Math.floor(v * ANKI_SESS_FIT.vwFrac));
  }

  function ankiSessFitMinFont(el) {
    if (!el || !el.classList) return ANKI_SESS_FIT.minQ;
    if (el.classList.contains('anki-sess-r-body')) return ANKI_SESS_FIT.minR;
    if (el.classList.contains('anki-sess-q--solo')) return ANKI_SESS_FIT.minSolo;
    return ANKI_SESS_FIT.minQ;
  }

  function ankiSessFaceOverflows(el) {
    if (!el) return false;
    return (el.scrollWidth > el.clientWidth + 1) || (el.scrollHeight > el.clientHeight + 2);
  }

  function fitSessionCardFaces(root, opts) {
    opts = opts || {};
    var host = root;
    if (!host || !host.querySelector) return;
    var scene = host.querySelector('.anki-deck-scene');
    var card = host.querySelector('.anki-deck-card') || host.querySelector('.anki-session');
    var qEl = host.querySelector('.anki-sess-q');
    var rEl = host.querySelector('.anki-sess-r-body');
    var faces = [];
    if (qEl) faces.push(qEl);
    if (rEl) faces.push(rEl);
    if (!faces.length) return;

    faces.forEach(function (el) {
      el.style.fontSize = '';
      el.style.whiteSpace = '';
      if (el.classList && el.classList.remove) el.classList.remove('anki-sess-face--wrap');
    });
    if (scene) {
      scene.style.maxWidth = '';
      scene.style.width = '';
    }
    if (card) {
      card.style.width = '';
      try { card.style.removeProperty('max-width'); } catch (eRm) { card.style.maxWidth = ''; }
    }

    var vw = opts.viewportWidth;
    if (vw == null) {
      vw = (typeof window !== 'undefined' && window.innerWidth) ? window.innerWidth : ANKI_SESS_FIT.cap;
    }
    var maxW = ankiSessFitMaxWidth(vw);
    var startW = (scene && scene.clientWidth) || (card && card.clientWidth) || ANKI_SESS_FIT.baseMax;
    if (!(startW > 0)) startW = ANKI_SESS_FIT.baseMax;
    var width = Math.min(startW, maxW);

    function applyWidth(w) {
      var px = Math.round(w) + 'px';
      if (scene) {
        scene.style.maxWidth = px;
        scene.style.width = px;
      }
      if (card) {
        card.style.width = px;
        try { card.style.setProperty('max-width', px, 'important'); } catch (eSet) {
          card.style.maxWidth = px;
        }
      }
    }

    function anyOverflow() {
      return faces.some(ankiSessFaceOverflows);
    }

    void (host.offsetWidth);
    applyWidth(width);
    void (host.offsetWidth);

    var growGuard = 0;
    while (growGuard < 40 && width < maxW && anyOverflow()) {
      width = Math.min(maxW, width + ANKI_SESS_FIT.growStep);
      applyWidth(width);
      void (host.offsetWidth);
      growGuard++;
    }

    var getCs = opts.getComputedStyle || (typeof window !== 'undefined' && window.getComputedStyle) || null;
    faces.forEach(function (el) {
      var cs = getCs ? getCs(el) : null;
      var base = parseFloat(cs && cs.fontSize) || (el.classList && el.classList.contains('anki-sess-q--solo') ? 22 : 14);
      var min = ankiSessFitMinFont(el);
      var size = base;
      el.style.fontSize = size + 'px';
      var guard = 0;
      while (guard < 40 && size > min && ankiSessFaceOverflows(el)) {
        size -= ANKI_SESS_FIT.fontStep;
        if (size < min) size = min;
        el.style.fontSize = size + 'px';
        guard++;
      }
    });

    if (!opts.skipLatex && typeof window.fitLatexPreviewMath === 'function') {
      window.fitLatexPreviewMath(host);
    }

    faces.forEach(function (el) {
      if (!ankiSessFaceOverflows(el)) return;
      el.style.whiteSpace = 'pre-wrap';
      if (el.classList && el.classList.add) el.classList.add('anki-sess-face--wrap');
    });
  }

  window.ankiSessFitMaxWidth = ankiSessFitMaxWidth;
  window.ankiSessFitMinFont = ankiSessFitMinFont;
  window.fitSessionCardFaces = fitSessionCardFaces;

  /** Charge MathLive puis re-peint les faces session (Synchrotron n’avait pas ce pipeline). */
  function hydrateSessionLatex(root) {
    var c = S.current;
    var host = root || $('ovAnkiSession');
    if (!c || !host) return Promise.resolve();
    var faces = sessionFaces(c);
    var q = faces.prompt || '';
    var r = (S.showAnswer && faces.answer) ? (faces.answer || '') : '';

    function runFit() {
      fitSessionCardFaces(host);
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(function () {
          if (S.current !== c) return;
          fitSessionCardFaces(host);
        });
      }
    }

    if (!sessFaceNeedsMath(q) && !sessFaceNeedsMath(r)) {
      runFit();
      return Promise.resolve();
    }

    var chain = Promise.resolve();
    if (typeof window.ensureScriptsForTab === 'function') {
      chain = window.ensureScriptsForTab('quickLatex');
    }
    return chain.then(function () {
      if (typeof window.ensureMathLive === 'function') return window.ensureMathLive();
    }).then(function () {
      if (S.current !== c) return;
      var qEl = host.querySelector('.anki-sess-q');
      if (qEl) qEl.innerHTML = formatSessFace(q);
      var rWrap = host.querySelector('.anki-sess-r-body');
      if (rWrap && r) rWrap.innerHTML = formatSessFace(r);
      var dockQ = document.querySelector('.sync-dock-detail-q');
      if (dockQ) dockQ.innerHTML = formatSessFace(q);
      runFit();
    }).catch(function (err) {
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('[Synchrotron] hydrate LaTeX', err);
      }
      try { fitSessionCardFaces(host); } catch (eFit) { /* ignore */ }
    });
  }
  function cardTypeKindOf(c) {
    if (window.cardTypeKind) return window.cardTypeKind(c);
    if (isDevoirCard(c)) return 'devoir';
    if (isQuickCard(c)) return 'quick';
    return 'main';
  }
  function cardTypeBadge(c) {
    return window.cardTypeBadgeHtml ? window.cardTypeBadgeHtml(cardTypeKindOf(c)) : '';
  }
  function cardAlgoStatsLine(c) {
    if (!c || !window.AnkiAlgoV2) return '';
    const today = window.AnkiAlgoV2.todayISO();
    if (window.AnkiAlgoV2.cardKind(c) === 'devoir' || isDevoirCard(c)) {
      const urg = window.AnkiAlgoV2.urgenceDevoir(c, today);
      const bits = [`urgW ${urg.total.toFixed(0)}`];
      if (c.dateLimite) bits.push(`limite ${c.dateLimite}`);
      return bits.join(' · ');
    }
    const isQuick = window.AnkiAlgoV2.cardKind(c) === 'quick' || isQuickCard(c);
    const memo = activeRenderMemo();
    const known = memo && memo.today === today ? memo.prio.get(c) : null;
    let priority;
    let phase;
    if (known && known.file === (isQuick ? 'quick' : 'main') && typeof known.priority === 'number') {
      priority = known.priority;
      phase = window.AnkiAlgoV2.getPhase(c);
    } else {
      const sc = isQuick
        ? window.AnkiAlgoV2.priorityScoreQuick(c, today)
        : window.AnkiAlgoV2.priorityScore(c, today);
      priority = sc.priority;
      phase = (sc.raw && sc.raw.phase) || window.AnkiAlgoV2.getPhase(c);
    }
    const bits = [
      (isQuick ? 'prioY ' : 'prioX ') + priority.toFixed(0),
      phase
    ];
    if (!isQuick) bits.push(`★${window.AnkiAlgoV2.getImportance(c)}`);
    bits.push(
      `ease ${(c.ease || 2.5).toFixed(1)}`,
      `rep ${c.repetitions || 0}`
    );
    if (c._v2WindowOpen && c._v2WindowClose) bits.push(`fen ${c._v2WindowOpen}→${c._v2WindowClose}`);
    else if (c.dateProchaineRevision) {
      bits.push(c.dateProchaineRevision < today ? `retard (${c.dateProchaineRevision})` : `→ ${c.dateProchaineRevision}`);
    }
    return bits.join(' · ');
  }

  /** IDs dédiés au sélecteur durée Cockpit (évite collision avec modales) */
  const SESSION_TIME_H_ID = 'ankiSessionTimeH';
  const SESSION_TIME_M_ID = 'ankiSessionTimeM';

  function getSessionMinutesV2() {
    // Toujours lire les settings (source de vérité) — évite qu'un cache S.sessionMinTonight
    // ignore un changement fait depuis la Carte mentale / un autre écran
    const st = window.AnkiAlgoV2 ? window.AnkiAlgoV2.getSettings() : {};
    if (st && st.sessionMinDefault != null) return st.sessionMinDefault;
    if (window.D && window.D.settings && window.D.settings.ankiSessionMin != null) {
      return window.D.settings.ankiSessionMin;
    }
    if (S.sessionMinTonight != null) return S.sessionMinTonight;
    return 90;
  }

  function getMaxQuickFill() {
    const st = (window.D && window.D.settings) || {};
    if (st.ankiMaxAnglaisFill == null || st.ankiMaxAnglaisFill === '') return 5;
    const n = parseInt(st.ankiMaxAnglaisFill, 10);
    if (!Number.isFinite(n) || n < 0) return 5;
    return Math.min(200, n);
  }

  function setMaxQuickFill(val) {
    if (!window.D.settings) window.D.settings = {};
    const n = Math.max(0, Math.min(200, parseInt(val, 10)));
    window.D.settings.ankiMaxAnglaisFill = Number.isFinite(n) ? n : 5;
    return window.D.settings.ankiMaxAnglaisFill;
  }

  function renderSessionTimeBar(sessionMin) {
    const total = Math.max(5, Math.min(300, parseInt(sessionMin, 10) || 60));
    const maxQuick = getMaxQuickFill();
    const presets = [[45, '45m'], [60, '1h'], [75, '1h15'], [90, '1h30'], [120, '2h']];
    const quickPresets = [5, 10, 15, 20, 30, 50];
    return `
      <div class="anki-session-bar">
        <span class="anki-session-bar-label">${window.iconLabel('timer', 'Durée session')}</span>
        ${durationPickerHtml(total, {
          hId: SESSION_TIME_H_ID,
          mId: SESSION_TIME_M_ID,
          hClass: 'anki-session-time-h',
          mClass: 'anki-session-time-m',
          minTotal: 5,
          maxTotal: 300,
          maxHours: 5,
          onChange: 'window.ankiV2SetSessionTime()'
        })}
        <div class="anki-session-presets">
          ${presets.map(([m, label]) =>
            `<button type="button" class="cbt anki-preset-time${total === m ? ' on' : ''}" data-preset="${m}" onclick="window.ankiV2SetSessionTimePreset(${m})">${label}</button>`
          ).join('')}
        </div>
        <div class="anki-session-bar-sep" aria-hidden="true"></div>
        <span class="anki-session-bar-label" title="Plafond de cartes Rapide (Y-) tissées dans la session">${window.iconLabel('zap', 'Max Rapide')}</span>
        <input type="number" class="fi anki-max-quick-input" id="ankiMaxQuickFill" min="0" max="200" step="1" value="${maxQuick}" onchange="window.ankiV2SetMaxQuickFill(this.value)" aria-label="Nombre max de cartes Rapide par session">
        <div class="anki-session-presets anki-quick-presets">
          ${quickPresets.map(n =>
            `<button type="button" class="cbt anki-preset-time${maxQuick === n ? ' on' : ''}" onclick="window.ankiV2SetMaxQuickFill(${n})">${n}</button>`
          ).join('')}
        </div>
      </div>`;
  }

  function durationPickerHtml(totalMin, opts) {
    opts = opts || {};
    const minTotal = opts.minTotal != null ? opts.minTotal : 5;
    const maxTotal = opts.maxTotal != null ? opts.maxTotal : 300;
    const maxHours = opts.maxHours != null ? opts.maxHours : 5;
    const minuteStep = opts.minuteStep != null ? opts.minuteStep : 5;
    const editable = !!opts.editable;
    const hId = opts.hId || '';
    const mId = opts.mId || '';
    const m0Id = opts.m0Id || (mId ? mId + '0' : '');
    const m1Id = opts.m1Id || (mId ? mId + '1' : '');
    const hClass = opts.hClass || 'anki-time-h';
    const mClass = opts.mClass || 'anki-time-m';
    const onChange = opts.onChange ? ` onchange="${opts.onChange}"` : '';
    const label = opts.label;
    const wrapClass = opts.wrapClass || 'anki-session-time';

    let total = Math.max(minTotal, Math.min(maxTotal, Math.round(parseFloat(totalMin)) || minTotal));
    let h = Math.floor(total / 60);
    let m = total % 60;
    if (minuteStep > 1 && !editable) {
      m = Math.round(m / minuteStep) * minuteStep;
      if (h * 60 + m < minTotal) m = minTotal - h * 60;
      if (m >= 60) { h += 1; m -= 60; }
      m = Math.round(m / minuteStep) * minuteStep;
      total = h * 60 + m;
    }
    if (editable) {
      /* Format h:mm → 1 case heure + 2 cases minutes (0–9 h max) */
      if (h > 9) { h = 9; m = Math.min(m, 59); total = h * 60 + m; }
    }

    let picker;
    if (editable) {
      const mm = String(m).padStart(2, '0');
      const hmmClass = opts.wrapClass || 'anki-hmm-boxes';
      picker = `
      <div class="${hmmClass}" role="group" aria-label="Durée h:mm">
        <input type="text" class="anki-hmm-box anki-hmm-h" ${hId ? `id="${hId}"` : ''} inputmode="numeric" pattern="[0-9]" value="${h}" aria-label="Heures" autocomplete="off">
        <span class="anki-hmm-sep" aria-hidden="true">:</span>
        <input type="text" class="anki-hmm-box anki-hmm-m0" ${m0Id ? `id="${m0Id}"` : ''} inputmode="numeric" pattern="[0-9]" value="${mm.charAt(0)}" aria-label="Dizaines de minutes" autocomplete="off">
        <input type="text" class="anki-hmm-box anki-hmm-m1" ${m1Id ? `id="${m1Id}"` : ''} inputmode="numeric" pattern="[0-9]" value="${mm.charAt(1)}" aria-label="Unités de minutes" autocomplete="off">
      </div>`;
    } else {
      /* Boutons site + menu fixe (pas de <select> natif Apple, pas de Choices coupé) */
      picker = `
      <div class="${wrapClass}" data-anki-duration-picker
           data-min-total="${minTotal}" data-max-total="${maxTotal}"
           data-max-hours="${maxHours}" data-minute-step="${minuteStep}"
           ${opts.onChange ? `data-onchange="${String(opts.onChange).replace(/"/g, '&quot;')}"` : ''}>
        <input type="hidden" class="${hClass}" ${hId ? `id="${hId}"` : ''} value="${h}" data-anki-dur-val="h">
        <input type="hidden" class="${mClass}" ${mId ? `id="${mId}"` : ''} value="${m}" data-anki-dur-val="m">
        <button type="button" class="anki-time-btn" data-anki-dur="h" aria-label="Heures" aria-haspopup="listbox" aria-expanded="false">${h}</button>
        <span class="anki-time-unit">h</span>
        <button type="button" class="anki-time-btn" data-anki-dur="m" aria-label="Minutes" aria-haspopup="listbox" aria-expanded="false">${String(m).padStart(2, '0')}</button>
        <span class="anki-time-unit">min</span>
      </div>`;
    }

    if (label) {
      return `<div class="fg anki-duration-field${editable ? ' anki-duration-field--hmm' : ''}"><label>${label}</label>${picker}</div>`;
    }
    return picker;
  }

  function readDurationFromPicker(hId, mId, hClass, mClass, minTotal, maxTotal, totalId) {
    /* Format h:mm (3 cases) */
    const hEl = hId ? $(hId) : null;
    const m0El = mId ? $(mId + '0') : null;
    const m1El = mId ? $(mId + '1') : null;
    if (hEl && m0El && m1El && hEl.classList.contains('anki-hmm-box')) {
      const h = parseInt(hEl.value, 10) || 0;
      const m0 = parseInt(m0El.value, 10) || 0;
      const m1 = parseInt(m1El.value, 10) || 0;
      let m = m0 * 10 + m1;
      if (m > 59) m = 59;
      return Math.max(minTotal, Math.min(maxTotal, h * 60 + m));
    }
    if (totalId) {
      const tEl = $(totalId);
      if (tEl && tEl.value !== '') {
        const t = parseInt(tEl.value, 10);
        if (!isNaN(t)) return Math.max(minTotal, Math.min(maxTotal, t));
      }
    }
    const hSel = hId ? $(hId) : document.querySelector('.' + (hClass || 'anki-time-h'));
    const mSel = mId ? $(mId) : document.querySelector('.' + (mClass || 'anki-time-m'));
    const h = hSel ? parseInt(hSel.value, 10) || 0 : 0;
    let m = mSel ? parseInt(mSel.value, 10) || 0 : 0;
    if (m > 59) m = 59;
    if (m < 0) m = 0;
    return Math.max(minTotal, Math.min(maxTotal, h * 60 + m));
  }

  function syncDurationPicker(total, hId, mId, hClass, mClass, totalId) {
    const h = Math.floor(total / 60);
    const m = total % 60;
    const hEl = hId ? $(hId) : document.querySelector('.' + (hClass || 'anki-time-h'));
    const m0El = mId ? $(mId + '0') : null;
    const m1El = mId ? $(mId + '1') : null;
    if (hEl && m0El && m1El && hEl.classList.contains('anki-hmm-box')) {
      const mm = String(Math.min(59, m)).padStart(2, '0');
      hEl.value = String(Math.min(9, h));
      m0El.value = mm.charAt(0);
      m1El.value = mm.charAt(1);
      return;
    }
    const mEl = mId ? $(mId) : document.querySelector('.' + (mClass || 'anki-time-m'));
    if (!hEl || !mEl) return;
    hEl.value = String(h);
    mEl.value = String(m);
    const wrap = hEl.closest('[data-anki-duration-picker]');
    if (wrap) {
      const hb = wrap.querySelector('[data-anki-dur="h"]');
      const mb = wrap.querySelector('[data-anki-dur="m"]');
      if (hb) hb.textContent = String(h);
      if (mb) mb.textContent = String(Math.min(59, m)).padStart(2, '0');
    }
    if (totalId) {
      const tEl = $(totalId);
      if (tEl) tEl.value = String(total);
    }
  }

  /** Menu durée site (position:fixed) — évite le picker Apple et le clip Choices. */
  function ensureAnkiDurationMenu() {
    let menu = document.getElementById('ankiDurationMenu');
    if (menu) return menu;
    menu = document.createElement('div');
    menu.id = 'ankiDurationMenu';
    menu.className = 'anki-duration-menu hidden';
    menu.setAttribute('role', 'listbox');
    document.body.appendChild(menu);

    function closeMenu() {
      menu.classList.add('hidden');
      menu.innerHTML = '';
      menu._anchorBtn = null;
      menu._wrap = null;
      document.querySelectorAll('.anki-time-btn[aria-expanded="true"]').forEach(function (b) {
        b.setAttribute('aria-expanded', 'false');
      });
    }

    menu.addEventListener('click', function (e) {
      const opt = e.target.closest('[data-anki-dur-opt]');
      if (!opt || !menu._wrap) return;
      e.preventDefault();
      const part = menu._part;
      const val = parseInt(opt.getAttribute('data-anki-dur-opt'), 10);
      const wrap = menu._wrap;
      const hInp = wrap.querySelector('[data-anki-dur-val="h"]');
      const mInp = wrap.querySelector('[data-anki-dur-val="m"]');
      if (part === 'h' && hInp) hInp.value = String(val);
      if (part === 'm' && mInp) mInp.value = String(val);
      const hb = wrap.querySelector('[data-anki-dur="h"]');
      const mb = wrap.querySelector('[data-anki-dur="m"]');
      if (hb && hInp) hb.textContent = String(parseInt(hInp.value, 10) || 0);
      if (mb && mInp) mb.textContent = String(parseInt(mInp.value, 10) || 0).padStart(2, '0');
      const cb = wrap.getAttribute('data-onchange') || '';
      closeMenu();
      const fnMatch = cb.match(/window\.([A-Za-z0-9_]+)\s*\(\s*\)/);
      if (fnMatch && typeof window[fnMatch[1]] === 'function') {
        window[fnMatch[1]]();
      } else if (typeof window.ankiV2SetSessionTime === 'function') {
        window.ankiV2SetSessionTime();
      }
    });

    document.addEventListener('click', function (e) {
      if (menu.classList.contains('hidden')) return;
      if (menu.contains(e.target)) return;
      if (e.target.closest && e.target.closest('[data-anki-dur]')) return;
      closeMenu();
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && !menu.classList.contains('hidden')) closeMenu();
    });
    window.addEventListener('scroll', function (e) {
      if (menu.classList.contains('hidden')) return;
      if (menu.contains(e.target)) return;
      closeMenu();
    }, true);
    window.addEventListener('resize', function () {
      if (!menu.classList.contains('hidden')) closeMenu();
    });

    menu._close = closeMenu;
    return menu;
  }

  function openAnkiDurationPart(btn) {
    const wrap = btn.closest('[data-anki-duration-picker]');
    if (!wrap) return;
    const part = btn.getAttribute('data-anki-dur');
    const menu = ensureAnkiDurationMenu();
    if (menu._anchorBtn === btn && !menu.classList.contains('hidden')) {
      menu._close();
      return;
    }
    const maxHours = parseInt(wrap.getAttribute('data-max-hours'), 10) || 5;
    const minuteStep = parseInt(wrap.getAttribute('data-minute-step'), 10) || 5;
    const hInp = wrap.querySelector('[data-anki-dur-val="h"]');
    const mInp = wrap.querySelector('[data-anki-dur-val="m"]');
    const cur = part === 'h'
      ? (parseInt(hInp && hInp.value, 10) || 0)
      : (parseInt(mInp && mInp.value, 10) || 0);

    let values = [];
    if (part === 'h') {
      for (let i = 0; i <= maxHours; i++) values.push(i);
    } else {
      for (let mm = 0; mm < 60; mm += minuteStep) values.push(mm);
      if (values.indexOf(cur) < 0) values.push(cur);
      values.sort(function (a, b) { return a - b; });
    }

    menu.innerHTML = values.map(function (v) {
      const label = part === 'm' ? String(v).padStart(2, '0') : String(v);
      const on = v === cur ? ' is-selected' : '';
      return `<button type="button" class="anki-duration-opt${on}" role="option" data-anki-dur-opt="${v}" aria-selected="${v === cur ? 'true' : 'false'}">${label}</button>`;
    }).join('');

    document.querySelectorAll('.anki-time-btn[aria-expanded="true"]').forEach(function (b) {
      b.setAttribute('aria-expanded', 'false');
    });
    btn.setAttribute('aria-expanded', 'true');
    menu._anchorBtn = btn;
    menu._wrap = wrap;
    menu._part = part;
    menu.classList.remove('hidden');

    const rect = btn.getBoundingClientRect();
    const menuW = Math.max(56, rect.width);
    menu.style.minWidth = menuW + 'px';
    menu.style.left = Math.max(8, Math.min(window.innerWidth - menuW - 8, rect.left)) + 'px';
    const spaceBelow = window.innerHeight - rect.bottom;
    const approxH = Math.min(240, values.length * 40 + 8);
    if (spaceBelow < approxH && rect.top > spaceBelow) {
      menu.style.top = Math.max(8, rect.top - approxH - 6) + 'px';
    } else {
      menu.style.top = (rect.bottom + 6) + 'px';
    }
  }

  if (!window._ankiDurationPickerBound) {
    window._ankiDurationPickerBound = true;
    document.addEventListener('click', function (e) {
      const btn = e.target.closest && e.target.closest('[data-anki-dur]');
      if (!btn || !btn.closest('[data-anki-duration-picker]')) return;
      e.preventDefault();
      openAnkiDurationPart(btn);
    });
  }

  /** Cases h:mm façon recherche code dashboard (auto-avance). */
  function wireEditableDurationPicker(opts) {
    opts = opts || {};
    const minTotal = opts.minTotal != null ? opts.minTotal : 1;
    const maxTotal = opts.maxTotal != null ? opts.maxTotal : 600;
    const hEl = opts.hId ? $(opts.hId) : null;
    const mId = opts.mId || '';
    const m0El = mId ? $(mId + '0') : null;
    const m1El = mId ? $(mId + '1') : null;
    if (!hEl || !m0El || !m1El) return;
    const boxes = [hEl, m0El, m1El];

    function digitOnly(el, maxDigit) {
      let v = String(el.value || '').replace(/\D/g, '');
      if (v.length > 1) v = v.slice(-1);
      if (v && maxDigit != null && parseInt(v, 10) > maxDigit) v = String(maxDigit);
      el.value = v;
    }

    function clampAndSync(soft) {
      let h = parseInt(hEl.value, 10) || 0;
      let m0 = parseInt(m0El.value, 10) || 0;
      let m1 = parseInt(m1El.value, 10) || 0;
      let m = m0 * 10 + m1;
      if (m > 59) {
        m = 59;
        m0El.value = '5';
        m1El.value = '9';
      }
      let total = h * 60 + m;
      /* Pendant la saisie : ne pas réécrire les cases si < min (sinon impossible de remplacer un chiffre). */
      if (!soft && total < minTotal) {
        total = minTotal;
        h = Math.floor(total / 60);
        m = total % 60;
        const mm = String(m).padStart(2, '0');
        hEl.value = String(h);
        m0El.value = mm.charAt(0);
        m1El.value = mm.charAt(1);
      } else if (total > maxTotal) {
        total = maxTotal;
        h = Math.floor(total / 60);
        m = total % 60;
        const mm = String(m).padStart(2, '0');
        hEl.value = String(Math.min(9, h));
        m0El.value = mm.charAt(0);
        m1El.value = mm.charAt(1);
      }
    }

    function applyDigit(box, i, digit) {
      const maxDigit = i === 1 ? 5 : 9;
      let v = String(digit);
      if (maxDigit != null && parseInt(v, 10) > maxDigit) v = String(maxDigit);
      box.value = v;
      if (i < boxes.length - 1) boxes[i + 1].focus();
      clampAndSync(true);
    }

    boxes.forEach(function (box, i) {
      if (box.dataset.hmmBound === '1') return;
      box.dataset.hmmBound = '1';
      /* maxlength=1 + select() bloque souvent le remplacement (Safari/iOS) : on gère au keydown. */
      try { box.removeAttribute('maxlength'); } catch (err) { /* ignore */ }
      box.addEventListener('keydown', function (e) {
        if (e.key >= '0' && e.key <= '9') {
          e.preventDefault();
          applyDigit(box, i, e.key);
          return;
        }
        if (e.key === 'Backspace') {
          e.preventDefault();
          if (box.value) {
            box.value = '';
            clampAndSync(true);
          } else if (i > 0) {
            boxes[i - 1].focus();
            boxes[i - 1].value = '';
            clampAndSync(true);
          }
        }
      });
      box.addEventListener('input', function () {
        digitOnly(box, i === 1 ? 5 : 9);
        if (box.value && i < boxes.length - 1) boxes[i + 1].focus();
        clampAndSync(true);
      });
      box.addEventListener('focus', function () {
        try { box.select(); } catch (err) { /* ignore */ }
      });
      box.addEventListener('blur', function () {
        if (!box.value) box.value = '0';
        clampAndSync(false);
      });
      box.addEventListener('paste', function (e) {
        e.preventDefault();
        const raw = ((e.clipboardData || window.clipboardData).getData('text') || '');
        const digits = raw.replace(/\D/g, '').substring(0, 3);
        if (!digits) return;
        hEl.value = digits.charAt(0) || '0';
        m0El.value = digits.charAt(1) || '0';
        m1El.value = digits.charAt(2) || '0';
        digitOnly(hEl, 9);
        digitOnly(m0El, 5);
        digitOnly(m1El, 9);
        clampAndSync(false);
        const focusIdx = Math.min(digits.length, 2);
        boxes[focusIdx].focus();
      });
    });
  }
  function stars(c) { return window.importanceLabel(c); }
  function cardImportance(c) { return window.AnkiAlgoV2.getImportance(c); }
  function sessStatsHtml(ok, mid, bad) {
    return `${window.iconHtml('check', 14, 'eval-good')} ${ok} · ${window.iconHtml('circle-minus', 14, 'eval-mid')} ${mid} · ${window.iconHtml('circle-x', 14, 'eval-bad')} ${bad}`;
  }
  function searchField(placeholder, attrs) {
    return `<div class="search-field"><span data-icon="search" data-icon-size="14"></span><input class="fi" placeholder="${placeholder}" ${attrs || ''}></div>`;
  }
  function isDevoirCard(c) {
    if (!c) return false;
    if (c._devoirChunkOf) return true;
    if (window.AnkiAlgoV2 && window.AnkiAlgoV2.cardKind(c) === 'devoir') return true;
    return c.type === 'devoir' || c.type === 'devoir-morceau';
  }
  function resolveDevoirRef(c) {
    if (!c) return c;
    if (window.AnkiAlgoV2 && window.AnkiAlgoV2.resolveDevoirParent) {
      return window.AnkiAlgoV2.resolveDevoirParent(window.D, c) || c;
    }
    if (c._devoirChunkOf) return ankFind(c._devoirChunkOf) || c;
    if (c.type === 'devoir-morceau' && c._morceauOf) return ankFind(c._morceauOf) || c;
    return c;
  }
  function profileLabel(p) { const pr = window.AnkiAlgoV2.getProfile(p); return pr ? pr.label : p; }

  /** Nom du dossier Y- (quickGroups), jamais le profil legacy « Anglais (court) ». */
  function quickGroupLabel(c) {
    if (!c || !c.groupId) return 'Sans dossier';
    const g = (window.D.quickGroups || []).find(x => x.id === c.groupId);
    return (g && g.name) ? g.name : String(c.groupId);
  }

  function quickGroupBidirectional(c) {
    if (typeof window.quickCardAllowsBidirectional === 'function') {
      return !!window.quickCardAllowsBidirectional(c);
    }
    if (!c || !c.groupId) return false;
    const g = (window.D.quickGroups || []).find(x => x.id === c.groupId);
    return !!(g && g.bidirectional);
  }

  /** Sens d’affichage Y- pour cette présentation (stable jusqu’à la prochaine file). */
  function sessionFaceSwap(c) {
    if (!isQuickCard(c) || !quickGroupBidirectional(c) || !c.id) return false;
    if (!S.faceSwapById) S.faceSwapById = Object.create(null);
    if (S.faceSwapById[c.id] == null) {
      S.faceSwapById[c.id] = Math.random() < 0.5;
    }
    return !!S.faceSwapById[c.id];
  }

  function sessionFaces(c) {
    const q = (c && c.question) || '';
    const r = (c && c.reponse) || '';
    const swapped = sessionFaceSwap(c);
    if (swapped) {
      return { prompt: r || q, answer: r ? q : '', swapped: true, hasAnswer: !!(r && r.trim()) };
    }
    return { prompt: q, answer: r, swapped: false, hasAnswer: !!(r && r.trim()) };
  }

  /** Ligne méta session : X- = profil · Y- = nom du groupe. */
  function sessMetaHtml(c, useTiming, linkedTitle) {
    const boost = c && c._blocageActif
      ? ' · <span style="color:var(--red);font-weight:700;">' + window.iconLabel('zap', 'BOOST blocage actif') + '</span>'
      : '';
    const linked = linkedTitle ? ' · ' + esc(linkedTitle) : '';
    if (isQuickCard(c)) {
      const dir = sessionFaceSwap(c) ? ' · verso → recto' : '';
      return `<div class="anki-sess-meta">${esc(quickGroupLabel(c))}${dir}${linked}${boost}</div>`;
    }
    const prof = profileLabel(c.profil || 'COURS');
    if (useTiming) {
      return `<div class="anki-sess-meta">${window.iconHtml('timer', 12)} Cible ${window.AnkiAlgoV2.fmtDur(c.tempsCible || 60)} · ${esc(prof)}${linked}${boost}</div>`;
    }
    return `<div class="anki-sess-meta">${esc(prof)}${linked}${boost}</div>`;
  }

  // ===== Vue principale =====
  window.renderAnkiV2 = function () {
    ensure();
    if (typeof window.migrateDevoirsLegacy === 'function') {
      if (window.migrateDevoirsLegacy()) {
        try { window.save(); } catch (e) { /* ignore */ }
      }
    }
    restoreSessionFromStorageIfAny();

    const root = $("paneAnkiV2");
    if (!root) return;

    const reservoir = countReservoirMain();
    const sessionActive = sessionIsLive();
    const sessionRem = sessionActive ? sessionRemainingCount() : 0;

    root.innerHTML = `
      <div class="anki-head">
        <h2>${window.iconLabel('dna', 'Synchrotron')} <span class="anki-sub">— Répétition espacée PC*</span></h2>
        <p>Fenêtres ★ · Phases · 2 files d’urgence (prioX / prioY). Les devoirs sont dans l’onglet Agenda.</p>
      </div>

      <div class="anki-nav">
        <button class="anki-tab ${S.view === 'cockpit' ? 'on' : ''}" data-anki-v2-view="cockpit" data-testid="anki-tab-cockpit" onclick="window.ankiV2SetView('cockpit')">${window.iconLabel('sliders', 'Cockpit')}</button>
        <button class="anki-tab ${S.view === 'reservoir' ? 'on' : ''}" data-anki-v2-view="reservoir" data-testid="anki-tab-reservoir" onclick="window.ankiV2SetView('reservoir')">${window.iconLabel('hourglass', 'Réservoir')}${reservoir ? `<span class="anki-tab-badge">${reservoir}</span>` : ''}</button>
        <button class="anki-tab ${S.view === 'library' ? 'on' : ''}" data-anki-v2-view="library" data-testid="anki-tab-library" onclick="window.ankiV2SetView('library')">${window.iconLabel('book-open', 'Bibliothèque')}</button>
        <button class="anki-tab ${S.view === 'forecast' ? 'on' : ''}" data-anki-v2-view="forecast" data-testid="anki-tab-forecast" onclick="window.ankiV2SetView('forecast')">${window.iconLabel('calendar', 'Prévisions')}</button>
        <button class="anki-tab ${S.view === 'stats' ? 'on' : ''}" data-anki-v2-view="stats" data-testid="anki-tab-stats" onclick="window.ankiV2SetView('stats')">${window.iconLabel('bar-chart', 'Stats')}</button>
        <button class="anki-tab ${S.view === 'settings' ? 'on' : ''}" data-anki-v2-view="settings" data-testid="anki-tab-settings" onclick="window.ankiV2SetView('settings')">${window.iconLabel('settings', 'Réglages')}</button>
      </div>

      ${sessionActive ? `
        <div class="anki-session-resume" data-testid="session-resume-bar">
          <span>${window.iconLabel('pin', `<b>Session en cours</b> — ${sessionRem} carte(s) restante(s)`)}</span>
          <div>
            <button class="bp" data-testid="btn-reprendre-session" onclick="window.ankiV2ResumeSession()">${window.iconLabel('play', 'Reprendre la session en cours')}</button>
            <button class="bs" data-testid="btn-abandon-session" onclick="window.ankiV2DiscardSession()">${window.iconLabel('trash-2', 'Abandonner')}</button>
          </div>
        </div>
      ` : ''}

      <div id="ankiV2ViewContent"></div>
    `;
    renderActiveView();
    renderSyncSessionDock();
    window.hydrateIcons(root);
    if (typeof window.syncNavSubMenu === 'function') window.syncNavSubMenu();
  };

  window.ankiV2SetView = function (v) {
    if (v === 'agenda') {
      if (typeof window.showTab === 'function') window.showTab('agenda');
      return;
    }
    if (S.current) pauseChrono(true);
    S.view = v;
    const root = $("paneAnkiV2");
    if (root && root.querySelector('.anki-nav')) {
      root.querySelectorAll('.anki-tab').forEach(btn => {
        const tab = btn.getAttribute('data-anki-v2-view');
        if (tab) btn.classList.toggle('on', tab === v);
      });
      updateReservoirTabBadge(root);
      renderActiveView();
      if (typeof window.syncNavSubMenu === 'function') window.syncNavSubMenu();
      return;
    }
    window.renderAnkiV2();
  };

  window.ankiV2SetCockpitMode = function (mode) {
    S.cockpitMode = mode === 'manual' ? 'manual' : 'auto';
    if (S.cockpitMode === 'auto') {
      S.selectionIds.clear();
      S.selectionOrder = [];
      S.pinnedIds.clear();
      S.excludedIds.clear();
      S.manualOrder = null;
      S.cockpitSearch = '';
      S.cockpitPickKind = '';
      S.cockpitFilterMat = '';
      S.cockpitFilterCours = '';
    }
    const root = $("paneAnkiV2");
    if (root && root.querySelector('.anki-nav')) {
      renderActiveView();
      return;
    }
    window.renderAnkiV2();
  };

  window.ankiV2SetCockpitShowXOnly = function (on) {
    if (!window.D.settings) window.D.settings = {};
    window.D.settings.ankiCockpitShowXOnly = !!on;
    if (typeof window.save === 'function') window.save();
    keepPageScroll(function () { renderActiveView(); });
  };

  function formatSessionKpi(min) {
    min = Math.max(0, parseInt(min, 10) || 0);
    const h = Math.floor(min / 60);
    const m = min % 60;
    if (h && m) return `${h}h${String(m).padStart(2, '0')}`;
    if (h) return `${h}h`;
    return `${m}<span style="font-size:14px;color:var(--mut);">min</span>`;
  }

  function cardDurationSec(c) {
    if (!c) return 60;
    if (window.AnkiAlgoV2.cardDuration) return window.AnkiAlgoV2.cardDuration(c);
    if (window.AnkiAlgoV2 && (c.type === 'devoir' || c.type === 'devoir-morceau' || c._devoirChunkOf || window.AnkiAlgoV2.cardKind(c) === 'devoir')) {
      return window.AnkiAlgoV2.cardDuration(c);
    }
    return c.tempsCible || 60;
  }

  function pickLowestPriorityCard(cartes) {
    const ref = window.AnkiAlgoV2.todayISO();
    let worst = null, worstScore = Infinity;
    (cartes || []).forEach(c => {
      const s = window.AnkiAlgoV2.scoreSession(c, ref).total;
      if (s < worstScore) { worstScore = s; worst = c; }
    });
    return worst;
  }

  function clearCockpitManualOrder() {
    S.manualOrder = null;
    if (window.D && window.D.sessionEnCoursV2) {
      window.D.sessionEnCoursV2.manualOrder = null;
    }
  }

  function applyAutoAdjustments(basePlan, sessionMin) {
    const settings = window.D.settings || {};
    const marge = typeof settings.margeBudget === 'number' ? settings.margeBudget : (window.AnkiAlgoV2.DEFAULT_COEFS && window.AnkiAlgoV2.DEFAULT_COEFS.MARGE_BUDGET_DEFAULT) || 0.92;
    const budget = (sessionMin || 60) * 60 * Math.max(0.5, Math.min(1, marge));
    const overflowExtend = !!settings.ankiSessionOverflow;
    // excludedIds stocke les ids parent (grille) — les bouts sont W-xxx#n
    let cartes = (basePlan.cartes || []).filter(c => !S.excludedIds.has(cardBaseId(c.id)));
    let used = cartes.reduce((s, c) => s + cardDurationSec(c), 0);

    S.pinnedIds.forEach(id => {
      const base = cardBaseId(id);
      if (cartes.some(c => cardBaseId(c.id) === base)) return;
      const c = ankFind(base);
      if (!c || !window.AnkiAlgoV2.isActive(c)) return;
      if (window.AnkiAlgoV2.cardKind(c) === 'devoir' || isDevoirCard(c)) return;
      const t = cardDurationSec(c);
      if (overflowExtend) {
        cartes.push(c);
        used += t;
        return;
      }
      // Garde-fou : si une carte n’est pas retirée (id bizarre / NaN), ne pas boucler à l’infini
      let guard = 0;
      const guardMax = Math.max(8, cartes.length + 2);
      while (used + t > budget && cartes.length > 0 && guard++ < guardMax) {
        const victim = pickLowestPriorityCard(cartes);
        if (!victim) break;
        const before = cartes.length;
        const vid = victim.id;
        cartes = cartes.filter(x => x !== victim && String(x.id) !== String(vid));
        if (cartes.length >= before) break;
        used = Math.max(0, used - cardDurationSec(victim));
      }
      if (used + t <= budget || cartes.length === 0) {
        cartes.push(c);
        used += t;
      }
    });

    // Ordre DnD : array d’ids uniquement
    if (Array.isArray(S.manualOrder) && S.manualOrder.length) {
      const isManualTab = S.cockpitMode === 'manual';
      const byId = {};
      cartes.forEach(function (c) { if (c && c.id != null) byId[c.id] = c; });

      if (!isManualTab) {
        // Auto : n’honorer le DnD que s’il réordonne exactement le même set.
        // Sinon (budget ↑, pins…) → ordre algo (entrelacement), pas d’append en bas.
        const ordered = [];
        const seen = new Set();
        let intact = true;
        for (let i = 0; i < S.manualOrder.length; i++) {
          const card = byId[S.manualOrder[i]];
          if (!card) { intact = false; break; }
          if (!seen.has(card.id)) {
            ordered.push(card);
            seen.add(card.id);
          }
        }
        if (intact && ordered.length === cartes.length && cartes.every(function (c) { return seen.has(c.id); })) {
          cartes = ordered;
          used = cartes.reduce(function (s, c) { return s + cardDurationSec(c); }, 0);
        } else {
          clearCockpitManualOrder();
        }
      } else {
        // Manuel : conserve l’ordre DnD, ajoute le reste à la fin
        const seen = new Set();
        const ordered = [];
        S.manualOrder.forEach(function (id) {
          const base = cardBaseId(id);
          cartes.forEach(function (c) {
            if (seen.has(c.id)) return;
            if (c.id === id || cardBaseId(c.id) === base || c.id === base) {
              ordered.push(c);
              seen.add(c.id);
            }
          });
        });
        cartes.forEach(function (c) {
          if (!seen.has(c.id)) {
            ordered.push(c);
            seen.add(c.id);
          }
        });
        cartes = ordered;
        used = cartes.reduce(function (s, c) { return s + cardDurationSec(c); }, 0);
      }
    }

    return Object.assign({}, basePlan, {
      cartes,
      tempsTotalPrev: used,
      reportees: (basePlan.reportees || []).concat(
        (basePlan.cartes || []).filter(c => S.excludedIds.has(cardBaseId(c.id)))
      )
    });
  }

  function computeCockpitPlan() {
    const settings = window.D.settings || {};
    const sessionMin = getSessionMinutesV2();
    // Réservoir = activation manuelle uniquement (ne pas auto-piocher via includeNew).
    const includeNew = 0;
    const isManualTab = S.cockpitMode === 'manual';

    if (isManualTab) {
      const selectedIds = getSelectedIds();
      if (!selectedIds.length) {
        return { cartes: [], tempsTotalPrev: 0, reportees: [], marge: settings.margeBudget || 0.92, countDevoir: 0, countMain: 0, countQuick: 0, overload: false, overloadDelta: 0 };
      }
      const map = {};
      ankSessionPool().forEach(c => { map[c.id] = c; });
      const ref = window.AnkiAlgoV2.todayISO();
      let cartes = [];
      selectedIds.forEach(id => {
        const c = map[id];
        if (!c) return;
        if (window.AnkiAlgoV2.cardKind(c) === 'devoir' || isDevoirCard(c)) return;
        cartes.push(c);
      });
      // Respecter un reorder DnD
      if (S.manualOrder && S.manualOrder.length) {
        const byId = {};
        cartes.forEach(c => { byId[c.id] = c; });
        const seen = new Set();
        const ordered = [];
        S.manualOrder.forEach(id => {
          if (byId[id] && !seen.has(id)) {
            ordered.push(byId[id]);
            seen.add(id);
          }
        });
        cartes.forEach(c => {
          if (!seen.has(c.id)) {
            ordered.push(c);
            seen.add(c.id);
          }
        });
        cartes = ordered;
      }
      // Ne pas écraser un ordre DnD déjà posé
      if (!S.manualOrder || !S.manualOrder.length) {
        S.manualOrder = selectedIds.slice();
      }
      let countDevoir = 0, countMain = 0, countQuick = 0;
      cartes.forEach(c => {
        const k = window.AnkiAlgoV2.cardKind(c);
        if (k === 'devoir') countDevoir++;
        else if (k === 'quick') countQuick++;
        else countMain++;
      });
      const tempsTotalPrev = cartes.reduce((s, c) => s + cardDurationSec(c), 0);
      return {
        cartes,
        tempsTotalPrev,
        reportees: [],
        marge: settings.margeBudget || 0.92,
        countDevoir,
        countMain,
        countQuick,
        countDevoirForce: 0,
        countDevoirLatent: 0,
        countQuickWoven: 0,
        countQuickExtra: 0,
        overload: false,
        overloadDelta: 0
      };
    }

    const base = memoBuildSession(ankSessionPool(), {
      sessionMinutes: sessionMin,
      includeNew,
      selectedIds: null,
      manualOrder: null,
      pullForward: (window.AnkiAlgoV2.getSettings().pullForward !== false)
    });
    return applyAutoAdjustments(base, sessionMin);
  }

  function setSessionMinutesV2(total) {
    const prev = getSessionMinutesV2();
    const n = Math.max(5, Math.min(300, parseInt(total, 10) || 90));
    if (!window.D.settings) window.D.settings = {};
    if (!window.D.settings.algoV2) window.D.settings.algoV2 = {};
    window.D.settings.algoV2.sessionMinDefault = n;
    // Alias legacy (anciens écrans / prompts) — une seule source de vérité
    window.D.settings.ankiSessionMin = n;
    S.sessionMinTonight = n;
    // Budget changé → abandonner l’ordre DnD figé (sinon nouvelles cartes collées en fin de file)
    if (n !== prev) clearCockpitManualOrder();
    return n;
  }

  function refreshSessionTimeBarOnly(total) {
    total = total != null ? total : getSessionMinutesV2();
    const bar = document.querySelector('.anki-session-bar');
    if (bar) {
      const wrap = document.createElement('div');
      wrap.innerHTML = renderSessionTimeBar(total);
      const newBar = wrap.firstElementChild;
      if (newBar) {
        bar.replaceWith(newBar);
        if (window.hydrateIcons) window.hydrateIcons(newBar);
      }
    }
    const kpi = document.getElementById('ankiKpiSessionDur');
    if (kpi) kpi.innerHTML = formatSessionKpi(total);
  }

  window.ankiV2SetSessionTime = function () {
    const total = setSessionMinutesV2(
      readDurationFromPicker(SESSION_TIME_H_ID, SESSION_TIME_M_ID, null, null, 5, 300)
    );
    window.save();
    refreshSessionTimeBarOnly(total);
    refreshQueueOnly();
  };

  window.ankiV2SetSessionTimePreset = function (min) {
    const total = setSessionMinutesV2(min);
    window.save();
    refreshSessionTimeBarOnly(total);
    refreshQueueOnly();
  };

  window.ankiV2ApplySessionMinSetting = function (val) {
    setSessionMinutesV2(val);
    window.save();
    window.renderAnkiV2();
  };

  window.ankiV2SetMaxIntervalDays = function (val) {
    if (window.AnkiAlgoV2 && typeof window.AnkiAlgoV2.setMaxIntervalDays === 'function') {
      window.AnkiAlgoV2.setMaxIntervalDays(val);
    } else if (window.AnkiAlgo && typeof window.AnkiAlgo.setMaxIntervalDays === 'function') {
      window.AnkiAlgo.setMaxIntervalDays(val);
    } else {
      if (!window.D.settings) window.D.settings = {};
      window.D.settings.ankiMaxIntervalDays = Math.max(7, Math.min(730, parseInt(val, 10) || 180));
    }
    window.save();
    window.renderAnkiV2();
  };

  window.ankiV2SetMaxQuickFill = function (val) {
    setMaxQuickFill(val);
    window.save();
    const bar = document.querySelector('.anki-session-bar');
    if (bar) {
      const inp = bar.querySelector('#ankiMaxQuickFill');
      const n = getMaxQuickFill();
      if (inp) inp.value = String(n);
      bar.querySelectorAll('.anki-quick-presets .anki-preset-time').forEach(function (btn) {
        const v = parseInt(btn.textContent, 10);
        btn.classList.toggle('on', v === n);
      });
    }
    refreshQueueOnly();
  };

  function syncSessionTimeUi(total) {
    refreshSessionTimeBarOnly(total);
  }

  window.ankiV2SetSessionOverflow = function (checked) {
    if (!window.D.settings) window.D.settings = {};
    window.D.settings.ankiSessionOverflow = !!checked;
    window.save();
    const picker = document.querySelector('.anki-overflow-picker');
    if (picker) {
      const on = !!checked;
      const toggle = picker.querySelector('.anki-overflow-switch');
      if (toggle) {
        toggle.classList.toggle('is-on', on);
        toggle.setAttribute('aria-pressed', on ? 'true' : 'false');
      }
      picker.querySelectorAll('.anki-overflow-side').forEach(function (btn) {
        const extend = btn.getAttribute('data-overflow') === 'extend';
        btn.classList.toggle('on', extend ? on : !on);
      });
    }
    refreshQueueOnly();
  };

  function renderSessionOverflowPicker() {
    const on = !!(window.D.settings && window.D.settings.ankiSessionOverflow);
    return `
      <div class="anki-overflow-picker" role="group" aria-label="Gestion du budget session">
        <button type="button" class="anki-overflow-side anki-overflow-side--left${on ? '' : ' on'}" data-overflow="trim" onclick="window.ankiV2SetSessionOverflow(false)">
          <span class="anki-overflow-side-title">Enlever les cartes</span>
          <span class="anki-overflow-side-hint anki-mut">moins prioritaires</span>
        </button>
        <button type="button" class="anki-overflow-switch${on ? ' is-on' : ''}" aria-pressed="${on ? 'true' : 'false'}" aria-label="Basculer le mode budget" onclick="window.ankiV2SetSessionOverflow(!(window.D.settings && window.D.settings.ankiSessionOverflow))">
          <span class="anki-overflow-switch-track" aria-hidden="true"><span class="anki-overflow-switch-thumb"></span></span>
        </button>
        <button type="button" class="anki-overflow-side anki-overflow-side--right${on ? ' on' : ''}" data-overflow="extend" onclick="window.ankiV2SetSessionOverflow(true)">
          <span class="anki-overflow-side-title">Dépasser le temps max</span>
          <span class="anki-overflow-side-hint anki-mut">si besoin</span>
        </button>
      </div>`;
  }

  window.ankiV2SetSessionMin = function (val) {
    window.ankiV2SetSessionTime();
  };

  function renderActiveView() {
    return withRenderMemo(renderActiveViewNow);
  }

  function renderActiveViewNow() {
    const c = $("ankiV2ViewContent");
    if (!c) return;
    const scrollY = S.view === "library" ? (window.scrollY || window.pageYOffset || 0) : 0;
    if (S.view === "diag" || S.view === "agenda") S.view = "cockpit";
    if (S.view === "cockpit")        c.innerHTML = viewCockpit();
    else if (S.view === "reservoir") c.innerHTML = viewReservoir();
    else if (S.view === "library")   c.innerHTML = viewLibrary();
    else if (S.view === "forecast")  c.innerHTML = viewForecast();
    else if (S.view === "stats")     c.innerHTML = viewStats();
    else if (S.view === "settings")  c.innerHTML = viewSettings();
    bindDragDrop();
    window.hydrateIcons(c);
    if (S.view === "library" && scrollY > 0) {
      requestAnimationFrame(function () { window.scrollTo(0, scrollY); });
    }
  }

  function renderCockpitKpisBar() {
    const exos = window.D.exercices || [];
    const actifs = exos.filter(c => c.statut === 'actif' && !isQuickCard(c) && !isDevoirCard(c)).length;
    const reservoir = countReservoirMain();
    const candsX = memoCandidates('main', exos);
    const candsY = window.AnkiAlgoV2.getQuickCandidates
      ? memoCandidates('quick', exos) : [];
    const sessionMin = getSessionMinutesV2();
    const tile = typeof window.uiTile === 'function' ? window.uiTile : function (v, l, o) {
      const c = o && o.color ? ' style="color:' + o.color + ';"' : '';
      const id = o && o.id ? ' id="' + o.id + '"' : '';
      return '<div class="kpi ui-tile"><div class="kpi-n"' + id + c + '>' + v + '</div><div class="kpi-l">' + l + '</div></div>';
    };
    return `
      <div class="anki-kpis">
        ${tile(candsX.length, 'Candidates X-', { color: 'var(--red)' })}
        ${tile(candsY.length, 'Candidates Y-', { color: 'var(--cyan, #5bc0de)' })}
        ${tile(reservoir, 'Réservoir', { color: 'var(--gold)' })}
        ${tile(actifs, 'Actives X-', { color: 'var(--grn)' })}
        ${tile(formatSessionKpi(sessionMin), 'Session', { id: 'ankiKpiSessionDur' })}
      </div>
      ${renderSessionTimeBar(sessionMin)}
    `;
  }

  function coursLabel(uid) {
    const co = (window.D.cours || []).find(x => x.uid === uid);
    return co ? `${co.uid} · ${co.title}` : uid;
  }

  function cardCoursSearchText(c) {
    return (c.coursIds || []).map(uid => coursLabel(uid)).join(' ');
  }

  function buildCockpitChapterOptions() {
    if (typeof window.listChapitres === 'function') {
      const list = window.listChapitres(S.cockpitFilterMat ? { mat: S.cockpitFilterMat } : {});
      return list.map(ch => {
        const uid = ch.coursUniteUid || (typeof window.resolveChapitreCoursUid === 'function'
          ? window.resolveChapitreCoursUid(ch.id) : '');
        if (!uid) return null;
        const label = ch.title || ch.id;
        return { uid, label };
      }).filter(Boolean);
    }
    return (window.D.cours || [])
      .filter(co => typeof window.isCoursUnite === 'function' && window.isCoursUnite(co))
      .map(co => ({ uid: co.uid, label: co.title || co.uid }));
  }

  // ====== VUE COCKPIT ======
  function viewCockpit() {
    const settings = window.D.settings || {};
    const isManualTab = S.cockpitMode === 'manual';
    const plan = computeCockpitPlan();
    setEffectiveIdsFromPlan(plan);

    const cartes = plan.cartes;
    const shown = queueCardsForDisplay(cartes);
    const total = plan.tempsTotalPrev;
    const xOnly = cockpitShowXOnly();
    const hiddenY = xOnly ? Math.max(0, cartes.length - shown.length) : 0;

    const counts = {
      main:   plan.countMain   || 0,
      quick:  plan.countQuick  || 0,
      quickW: plan.countQuickWoven || 0,
      quickE: plan.countQuickExtra || 0
    };
    const overloadBanner = '';
    const metaTxt = xOnly
      ? `(${cartes.length} cartes · ${window.AnkiAlgoV2.fmtDur(total)} · ${shown.length} X- affichée${shown.length > 1 ? 's' : ''})`
      : `(${cartes.length} cartes · ${window.AnkiAlgoV2.fmtDur(total)})`;

    let html = `
      ${renderCockpitKpisBar()}
      <div class="anki-cockpit-tabs">
        <button type="button" class="anki-cockpit-tab ${!isManualTab ? 'on' : ''}" onclick="window.ankiV2SetCockpitMode('auto')">${window.iconLabel('brain', 'Automatique')}</button>
        <button type="button" class="anki-cockpit-tab ${isManualTab ? 'on' : ''}" onclick="window.ankiV2SetCockpitMode('manual')">${window.iconLabel('mouse-pointer-click', 'Manuel')}</button>
      </div>
      ${overloadBanner}
      <div class="anki-card-block ${isManualTab ? 'manual' : 'auto'}">
        <div class="anki-block-hdr">
          <div>
            <h3>${isManualTab ? window.iconLabel('mouse-pointer-click', 'File manuelle') : window.iconLabel('brain', 'File automatique')} <span class="anki-mut" id="ankiQueueMeta">${metaTxt}</span></h3>
            <p class="anki-mut" data-testid="cockpit-piles-counts">
              <span style="color:var(--grn);font-weight:700;">${window.iconLabel('brain', `${counts.main} principale${counts.main > 1 ? 's' : ''}`)}</span>
              · <span style="color:#5b8def;font-weight:700;">${window.iconLabel('languages', `${counts.quick} rapide${counts.quick > 1 ? 's' : ''}`)}</span>${counts.quickW ? ` (${counts.quickW} tissée${counts.quickW > 1 ? 's' : ''}${counts.quickE ? ' + ' + counts.quickE + ' fin' : ''})` : ''}
              · marge ${Math.round((plan.marge || 0.92) * 100)}%
              · ${isManualTab ? '<span style="color:var(--gold);">Uniquement ta sélection</span>' : '<span style="color:var(--grn);">Algorithme + ajustements</span>'}
            </p>
          </div>
          <div class="anki-block-actions anki-cockpit-actions">
            <button type="button" class="anki-cockpit-btn anki-cockpit-btn--create" data-testid="btn-create-card" onclick="window.openCardTypePicker()" title="Devoir, principale ou rapide">${window.iconLabel('plus', 'Créer')}</button>
            <button type="button" class="anki-cockpit-btn anki-cockpit-btn--start" data-testid="btn-commencer-session" onclick="window.startAnkiV2Session()" ${cartes.length === 0 ? "disabled" : ""}>${window.iconLabel('play', 'Commencer')}</button>
          </div>
        </div>
        ${isManualTab ? `
          <label class="anki-practice-opt anki-mut" data-testid="cockpit-practice-no-srs" title="Entraînement : le temps est enregistré, mais ease / intervalle / date due restent inchangés.">
            <input type="checkbox" id="ankiPracticeNoSrs" ${S.practiceNoSrs ? 'checked' : ''}
              onchange="window.ankiV2SetPracticeNoSrs(this.checked)">
            <span><b>Révision sans effet SRS</b> — temps OK, priorité inchangée (idéal pour refaire un chapitre sans repousser les cartes à 3&nbsp;mois)</span>
          </label>
        ` : ''}
        ${!isManualTab ? renderSessionOverflowPicker() : ''}
        <div class="anki-cockpit-toolbar">
          <p class="anki-mut anki-cockpit-hint">${isManualTab
            ? window.iconLabel('lightbulb', 'Clique une carte ci-dessous → elle apparaît ici en haut. Glisse pour réordonner.')
            : window.iconLabel('lightbulb', 'L&apos;algo remplit la file. Clique une carte due pour l&apos;ajouter ou la retirer — le reste de la file est conservé.')
          }${xOnly ? ' <span style="color:var(--acc);">Vue X- : les Y- restent dans la session mais sont masquées.</span>' : ''}</p>
          <label class="anki-cockpit-xonly anki-mut" title="Les Y- restent dans la file et la session : elles sont seulement masquées ici.">
            <input type="checkbox" data-testid="cockpit-show-x-only" ${xOnly ? 'checked' : ''} onchange="window.ankiV2SetCockpitShowXOnly(this.checked)">
            <span>Afficher seulement X-</span>
          </label>
        </div>
        <div class="anki-queue anki-queue-fixed" id="ankiQueueDrop">
          ${shown.length === 0
            ? (cartes.length && xOnly
              ? `<div class="anki-empty anki-queue-empty">${window.iconLabel('layers', hiddenY + ' carte(s) Y- masquée(s) — décoche « Afficher seulement X- » pour les voir.')}</div>`
              : (typeof window.ankiQueueEmptyHtml === 'function' ? window.ankiQueueEmptyHtml(isManualTab) : `<div class="anki-empty">${isManualTab ? window.iconLabel('search', (window.APP_MSG && window.APP_MSG.QUEUE_EMPTY_MANUAL) || 'Sélectionne des cartes en mode manuel.') : window.iconLabel('sparkles', (window.APP_MSG && window.APP_MSG.QUEUE_EMPTY) || 'Aucune carte à réviser.')}</div>`))
            : shown.map((c, i) => renderQueueRow(c, i)).join('')}
        </div>
        ${plan.reportees.length && !isManualTab ? `<div class="anki-mut" style="margin-top:8px;font-size:11px;">${plan.reportees.length} carte(s) hors budget → reportées</div>` : ""}
      </div>
    `;

    html += renderCockpitPickBlock(isManualTab);
    return html;
  }

  // ====== VUE AGENDA déplacée vers l'onglet dédié (agenda.js) ======
  function viewAgenda() {
    if (typeof window.showTab === 'function') {
      setTimeout(function () { window.showTab('agenda'); }, 0);
    }
    return '<div class="anki-empty">Les devoirs sont dans l’onglet <b>Agenda</b>.</div>';
  }

  function renderAgendaList() {
    return '';
  }

  window.ankiV2CockpitSearch = function (v) {
    S.cockpitSearch = v;
    if (getCockpitPickNavLevel() < 3) return;
    keepPageScroll(function () {
      renderPickGridOnly();
      const input = $('ankiCockpitSearch') || document.querySelector('#ankiPickSection .search-field input');
      if (input) {
        input.focus();
        try { input.setSelectionRange(v.length, v.length); } catch (err) { /* ignore */ }
      }
    });
  };

  window.ankiV2CockpitFilter = function (k, v) {
    if (k === 'mat') {
      if (v) window.ankiV2CockpitPickMat(v);
      else window.ankiV2CockpitPickReset();
    } else if (k === 'cours') {
      if (v) {
        const co = (window.D.cours || []).find(x => x.uid === v);
        if (co && !S.cockpitFilterMat) S.cockpitFilterMat = co.mat;
      }
      window.ankiV2CockpitPickChapter(v || '');
    }
  };

  window.ankiV2BackToAuto = function () {
    S.cockpitMode = 'auto';
    S.selectionIds.clear();
    S.selectionOrder = [];
    S.pinnedIds.clear();
    S.excludedIds.clear();
    S.manualOrder = null;
    S.cockpitSearch = '';
    S.cockpitPickKind = '';
    S.cockpitFilterMat = '';
    S.cockpitFilterCours = '';
    renderActiveView();
  };

  function syncSelectionOrder() {
    S.selectionOrder = S.selectionOrder.filter(id => S.selectionIds.has(id));
    S.selectionIds.forEach(id => {
      if (!S.selectionOrder.includes(id)) S.selectionOrder.push(id);
    });
  }

  function getSelectedIds() {
    syncSelectionOrder();
    return S.selectionOrder.filter(id => S.selectionIds.has(id));
  }

  function renderPickPcard(c) {
    const m = mat(c.mat);
    const isManualTab = S.cockpitMode === 'manual';
    const sel = isManualTab
      ? S.selectionIds.has(c.id)
      : (S._effectiveIds && S._effectiveIds.has(c.id));
    const kind = window.AnkiAlgoV2.cardKind(c);
    const kindLabel = kind === 'devoir' ? 'W' : kind === 'quick' ? 'Y' : 'X';
    const pinTag = !isManualTab && S.pinnedIds.has(cardBaseId(c.id)) ? '<span class="anki-pcard-pin">+</span>' : '';
    return `
      <div class="pcard anki-pcard ${sel ? 'sel' : ''}" data-pickid="${c.id}" onclick="event.preventDefault();window.ankiV2TogglePick('${c.id}')">
        <div class="pc-check">${sel ? window.iconHtml('check', 14, 'icon-sm') : window.iconHtml('square', 14, 'icon-sm')}</div>
        ${pinTag}
        <div class="anki-pcard-mat" style="background:${m.color}20;color:${m.color};">${cardTypeBadge(c)} ${esc(m.label)}</div>
        <div class="pc-uid">${c.id}</div>
        <div class="pc-title">${esc(c.titre || (c.question || '').substring(0, 48))}</div>
        <div class="anki-pcard-stats anki-mut">${cardAlgoStatsLine(c)}</div>
        <div class="anki-pcard-urg" title="${c._prioFile === 'quick' || isQuickCard(c) ? 'prioY (file rapides)' : 'prioX (file cours)'}">${(c._prio || 0).toFixed(0)}</div>
      </div>`;
  }

  function renderPickGridOnly() {
    return withRenderMemo(renderPickGridOnlyNow);
  }

  function renderPickGridOnlyNow() {
    if (getCockpitPickNavLevel() < 3) {
      keepPageScroll(refreshCockpitPickSection);
      return;
    }
    const grid = $("ankiPickGrid");
    const stats = $("ankiPickStats");
    const scrollTop = grid ? grid.scrollTop : 0;
    if (!grid) { refreshCockpitPickSection(); return; }
    const plan = computeCockpitPlan();
    setEffectiveIdsFromPlan(plan);
    const list = getCockpitDisplayList();
    grid.innerHTML = list.map(c => renderPickPcard(c)).join('')
      || `<div class="anki-empty" style="grid-column:1/-1;">${(window.APP_MSG && window.APP_MSG.EMPTY_SEARCH) || 'Aucun résultat'}</div>`;
    if (stats) {
      stats.textContent = S.cockpitMode === 'manual'
        ? `${S.selectionIds.size} sélectionnée(s)`
        : `${S.pinnedIds.size} ajoutée(s) · ${S.excludedIds.size} retirée(s)`;
    }
    const hint = document.querySelector('#ankiPickSection .anki-cockpit-pick-hint');
    if (hint) {
      const isManualTab = S.cockpitMode === 'manual';
      const cockpitSearch = S.cockpitSearch || '';
      hint.innerHTML = isManualTab
        ? (cockpitSearch ? `<b>Recherche</b> (${list.length}) — clique pour sélectionner` : 'Clique pour ajouter ou retirer de la file · triées par prio ↓')
        : (cockpitSearch ? `<b>Recherche</b> (${list.length})` : '<b>Cartes dues</b> — clique pour ajouter / retirer (budget recalculé)');
    }
    grid.scrollTop = scrollTop;
    window.hydrateIcons(grid);
  }

  function renderQueueRow(c, i) {
    const m = mat(c.mat);
    const isManualTab = S.cockpitMode === 'manual';
    const today = window.AnkiAlgoV2.todayISO();
    const isLate = c.dateProchaineRevision && c.dateProchaineRevision < today;
    const kind = window.AnkiAlgoV2.cardKind(c);
    const kindTag = kind === 'devoir'
      ? `${window.iconHtml('file-text', 12)}W`
      : kind === 'quick'
        ? `${window.iconHtml('zap', 12)}Y`
        : `${window.iconHtml('brain', 12)}X`;
    const isDevoir = isDevoirCard(c);
    const tempsAffiche = ((c.tempsCible || 60) / 60).toFixed(1).replace(/\.0$/, '');
    return `
      <div class="anki-q-row ${isDevoir ? 'devoir' : ''}" draggable="true" data-id="${c.id}" data-idx="${i}">
        <span class="anki-q-handle" title="Glisser">⋮⋮</span>
        <div class="anki-q-num">${i + 1}</div>
        ${cardTypeBadge(c)}
        <div class="anki-q-mat" style="background:${m.color};">${isDevoir ? window.iconHtml('file-text', 12) : esc(m.label)}</div>
        <div class="anki-q-body" onclick="window.startAnkiV2Single('${c.id}')">
          <div class="anki-q-title">${esc(c.titre || (c.question || '').substring(0, 60))}</div>
          <div class="anki-q-meta">${c.id} · ${cardAlgoStatsLine(c)} ${isLate ? '<span style="color:var(--red);">· retard</span>' : ''}</div>
        </div>
        <div class="anki-q-time" onclick="event.stopPropagation();">
          <input type="number" min="0.25" max="600" step="0.25" value="${tempsAffiche}" title="Temps en minutes — éditable"
            onchange="window.ankiV2UpdateTemps('${c.id}', this.value, ${isDevoir})">
          <span class="anki-mut">min</span>
        </div>
        <div class="anki-q-go" onclick="window.startAnkiV2Single('${c.id}')">${window.iconHtml('play', 14)}</div>
        ${isManualTab ? `<button type="button" class="anki-q-remove" title="Retirer" onclick="event.stopPropagation();window.ankiV2TogglePick('${c.id}')">${window.iconHtml('x', 14)}</button>` : ''}
      </div>
    `;
  }

  function renderPickCard(c) {
    return renderPickPcard(c);
  }

  // ====== VUE RÉSERVOIR (v4) ======
  // Liste toutes les cartes en réservoir (statut 'reservoir' ou 'attente' legacy),
  // groupées par matière, avec activation individuelle ou groupée vers 'actif'.
  function viewReservoir() {
    const exos = window.D.exercices || [];
    const all = exos.filter(c => window.AnkiAlgoV2.isReservoir(c) && !isQuickCard(c) && !isDevoirCard(c));
    // Filtres
    let list = all.slice();
    if (S.reservoirFilter.mat) list = list.filter(c => c.mat === S.reservoirFilter.mat);
    if (S.reservoirFilter.q) {
      const q = S.reservoirFilter.q.toLowerCase();
      list = list.filter(c => ((c.titre || '') + ' ' + (c.question || '') + ' ' + (c.id || '')).toLowerCase().includes(q));
    }
    // Groupement par matière
    const groups = {};
    list.forEach(c => {
      const k = c.mat || '?';
      if (!groups[k]) groups[k] = [];
      groups[k].push(c);
    });
    const matKeys = Object.keys(groups).sort((a, b) => {
      const la = (mat(a).label || a), lb = (mat(b).label || b);
      return la.localeCompare(lb);
    });
    const matOpts = (typeof window.listSelectableMatieres === 'function'
      ? window.listSelectableMatieres({ includeId: S.reservoirFilter.mat || '' })
      : (window.D.matieres || [])
    ).map(m => `<option value="${m.id}" ${S.reservoirFilter.mat === m.id ? 'selected' : ''}>${esc(m.label)} — ${esc(m.name)}</option>`).join('');
    const selCount = S.reservoirSel.size;

    let html = `
      <div class="anki-card-block">
        <div class="anki-block-hdr">
          <div>
            <h3>${window.iconLabel('hourglass', 'Réservoir')} <span class="anki-mut">(${all.length} cartes)</span></h3>
            <p class="anki-mut" style="font-size:12px;">Les cartes du réservoir n'entrent JAMAIS dans les sessions automatiques. Active-les manuellement quand tu veux les intégrer aux révisions.</p>
          </div>
          <div class="anki-block-actions">
            <button class="bp" data-testid="btn-reservoir-new-card" onclick="window.openCardTypePicker()">+ Nouvelle carte</button>
          </div>
        </div>
        <div class="anki-filters">
          ${searchField('Titre, énoncé, code...', `data-testid="reservoir-search" value="${esc(S.reservoirFilter.q || '')}" oninput="window.ankiV2ReservoirFilter('q', this.value)"`)}
          <select class="fi" data-testid="reservoir-mat-filter" onchange="window.ankiV2ReservoirFilter('mat', this.value)">
            <option value="">Toutes matières</option>${matOpts}
          </select>
          <button class="bs" data-testid="btn-reservoir-clear-sel" onclick="window.ankiV2ReservoirClearSel()">Vider sél. (${selCount})</button>
          <button class="bp" data-testid="btn-reservoir-activate-selected" onclick="window.ankiV2ReservoirActivateSelected()" ${selCount === 0 ? "disabled style='opacity:.4;cursor:not-allowed;'" : ""}>${window.iconLabel('zap', `Activer la sélection (${selCount})`)}</button>
        </div>
        ${list.length === 0 ? `<div class="anki-empty">${(window.APP_MSG && window.APP_MSG.EMPTY_RESERVOIR) || 'Aucune carte dans le réservoir.'}</div>` : matKeys.map(k => {
          const m = mat(k);
          const cards = groups[k];
          return `
            <div class="anki-lib-group" data-testid="reservoir-group-${k}">
              <div class="anki-lib-group-hdr" style="border-left:4px solid ${m.color};">
                <span class="anki-lib-grp-mat" style="background:${m.color}20;color:${m.color};">${esc(m.label)}</span>
                <span class="anki-lib-grp-t">${esc(m.name || k)}</span>
                <span class="anki-mut" style="margin-left:auto;">${cards.length}</span>
                <button class="bs" style="margin-left:8px;" data-testid="btn-reservoir-activate-mat-${k}" onclick="window.ankiV2ReservoirActivateMat('${k}')">${window.iconLabel('zap', 'Activer toute la matière')}</button>
              </div>
              <div class="anki-lib-items">
                ${cards.map(c => renderReservoirRow(c)).join('')}
              </div>
            </div>
          `;
        }).join('')}
      </div>
    `;
    return html;
  }
  function renderReservoirRow(c) {
    const m = mat(c.mat);
    const checked = S.reservoirSel.has(c.id);
    const hasSrcE = c.sourceEnonce && (c.sourceEnonce.nom || c.sourceEnonce.details || c.sourceEnonce.coursUid);
    const hasSrcC = c.sourceCorrection && (c.sourceCorrection.nom || c.sourceCorrection.details || c.sourceCorrection.coursUid);
    const srcChips = [];
    if (hasSrcE) {
      const d = formatSrcDisplay(c.sourceEnonce);
      srcChips.push(`<span class="anki-tag" style="background:#ffaa3320;color:#ffaa33;border:1px solid #ffaa33;">${window.iconLabel('book-open', `Énoncé : ${esc(d.type || '?')} · ${esc(d.nom || '')} ${esc(d.details || '')}`)}</span>`);
    }
    if (hasSrcC) {
      const d = formatSrcDisplay(c.sourceCorrection);
      srcChips.push(`<span class="anki-tag" style="background:#42b56b20;color:#42b56b;border:1px solid #42b56b;">${window.iconLabel('check', `Corrigé : ${esc(d.type || '?')} · ${esc(d.nom || '')} ${esc(d.details || '')}`)}</span>`);
    }
    return `
      <div class="anki-lib-row" data-testid="reservoir-row-${c.id}">
        ${cardTypeBadge(c)}
        <label class="anki-pick ${checked ? 'on' : ''}" style="flex:0 0 auto;" data-pickid="res-${c.id}">
          <input type="checkbox" ${checked ? 'checked' : ''} data-testid="reservoir-check-${c.id}" onchange="window.ankiV2ReservoirToggleSel('${c.id}')">
        </label>
        <span class="uid-badge anki-lib-id">${c.id}</span>
        <div class="anki-lib-text">
          <div class="anki-lib-title">${esc(c.titre || (c.question || '').substring(0, 70))}</div>
          <div class="anki-lib-meta">
            <span class="anki-tag" style="border-color:${m.color}80;color:${m.color};">${profileLabel(c.profil || 'COURS')}</span>
            <span class="anki-mut">${window.iconHtml('timer', 12)} ${window.AnkiAlgoV2.fmtDur(c.tempsCible || 60)} · ${stars(c)}</span>
            <span class="anki-card-stats">${cardAlgoStatsLine(c)}</span>
            ${srcChips.join(' ')}
          </div>
        </div>
        <div class="anki-lib-acts">
          <button class="bp" data-testid="btn-reservoir-activate-${c.id}" onclick="window.ankiV2ReservoirActivateOne('${c.id}')" title="Activer pour les révisions">${window.iconLabel('zap', 'Activer')}</button>
          ${typeof window.iconEditDeletePair === 'function'
            ? window.iconEditDeletePair(`window.ankiV2EditExo('${c.id}')`, `window.ankiV2DelExo('${c.id}')`)
            : (window.iconBtn('pencil', 'Modifier', `onclick="window.ankiV2EditExo('${c.id}')"`) +
               window.iconBtn('trash-2', 'Supprimer', `style="color:var(--red);border-color:var(--red);" onclick="window.ankiV2DelExo('${c.id}')"`))}
        </div>
      </div>
    `;
  }
  window.ankiV2ReservoirFilter = function (k, v) { S.reservoirFilter[k] = v; renderActiveView(); };
  window.ankiV2ReservoirToggleSel = function (id) {
    if (S.reservoirSel.has(id)) S.reservoirSel.delete(id);
    else S.reservoirSel.add(id);
    renderActiveView();
  };
  window.ankiV2ReservoirClearSel = function () {
    S.reservoirSel.clear();
    renderActiveView();
  };
  function activateCardById(id) {
    const c = ankFind(id);
    if (!c) return false;
    return window.AnkiAlgoV2.activateFromReservoir(c);
  }
  window.ankiV2ReservoirActivateOne = function (id) {
    if (typeof window.refuseSecondaryFullMutation === 'function'
        && window.refuseSecondaryFullMutation('Appareil secondaire : activation de carte indisponible.')) {
      return;
    }
    if (activateCardById(id)) {
      S.reservoirSel.delete(id);
      window.AnkiAlgoV2.log("activate-reservoir", { id, mode: "single" });
      window.save();
      window.renderAnkiV2();
    }
  };
  window.ankiV2ReservoirActivateSelected = function () {
    if (typeof window.refuseSecondaryFullMutation === 'function'
        && window.refuseSecondaryFullMutation('Appareil secondaire : activation de carte indisponible.')) {
      return;
    }
    const ids = Array.from(S.reservoirSel);
    let n = 0;
    ids.forEach(id => { if (activateCardById(id)) n++; });
    S.reservoirSel.clear();
    window.AnkiAlgoV2.log("activate-reservoir", { count: n, mode: "selected" });
    window.save();
    window.sysAlert(`${n} carte(s) activée(s) pour les révisions (échéance : aujourd'hui).`, "Réservoir");
    window.renderAnkiV2();
  };
  window.ankiV2ReservoirActivateMat = function (matId) {
    if (typeof window.refuseSecondaryFullMutation === 'function'
        && window.refuseSecondaryFullMutation('Appareil secondaire : activation de carte indisponible.')) {
      return;
    }
    const list = (window.D.exercices || []).filter(c => c.mat === matId && window.AnkiAlgoV2.isReservoir(c));
    let n = 0;
    list.forEach(c => { if (window.AnkiAlgoV2.activateFromReservoir(c)) n++; });
    window.AnkiAlgoV2.log("activate-reservoir", { mat: matId, count: n, mode: "matiere" });
    window.save();
    window.sysAlert(`${n} carte(s) de la matière "${esc(mat(matId).name || matId)}" activées.`, "Réservoir");
    window.renderAnkiV2();
  };

  // ===== Drag & drop =====
  function bindDragDrop() {
    const box = $("ankiQueueDrop");
    if (!box) return;
    let dragId = null;
    box.querySelectorAll('.anki-q-row').forEach(row => {
      row.addEventListener('dragstart', e => {
        dragId = row.dataset.id;
        row.classList.add('dragging');
        e.dataTransfer.effectAllowed = 'move';
      });
      row.addEventListener('dragend', () => row.classList.remove('dragging'));
      row.addEventListener('dragover', e => {
        e.preventDefault();
        const dragging = box.querySelector('.dragging');
        if (!dragging || dragging === row) return;
        const rect = row.getBoundingClientRect();
        const after = (e.clientY - rect.top) > rect.height / 2;
        box.insertBefore(dragging, after ? row.nextSibling : row);
      });
      row.addEventListener('drop', e => {
        e.preventDefault();
        const visibleIds = Array.from(box.querySelectorAll('.anki-q-row')).map(r => r.dataset.id);
        const plan = computeCockpitPlan();
        const fullIds = (plan.cartes || []).map(c => c.id);
        const ids = mergeVisibleOrderIntoFull(fullIds, visibleIds);
        // Ordre file = ids complets (Y conservées si filtre X- actif)
        S.manualOrder = ids;
        if (S.cockpitMode === 'manual') {
          // selectionOrder reste en ids parent (grille pick) — uniques, ordre d'apparition
          const parents = [];
          const seenP = new Set();
          ids.forEach(function (id) {
            const b = cardBaseId(id);
            if (!seenP.has(b)) {
              seenP.add(b);
              parents.push(b);
            }
          });
          S.selectionOrder = parents.filter(function (p) { return S.selectionIds.has(p); });
        }
        window.AnkiAlgoV2.log("reorder", { ids, xOnly: cockpitShowXOnly() });
        refreshQueueOnly();
      });
    });
  }

  function keepPageScroll(fn) {
    const y = window.scrollY || window.pageYOffset || 0;
    fn();
    requestAnimationFrame(function () { window.scrollTo(0, y); });
  }

  // ===== Sélection style Impression (grille pcard + ordre ↑↓) =====
  function togglePickAuto(id) {
    const base = memoBuildSession(ankSessionPool(), {
      sessionMinutes: getSessionMinutesV2(),
      includeNew: 0,
      selectedIds: null,
      manualOrder: null
    });
    const baseId = cardBaseId(id);
    const inBase = base.cartes.some(c => cardBaseId(c.id) === baseId);
    S.manualOrder = null;

    if (S.excludedIds.has(baseId)) {
      S.excludedIds.delete(baseId);
    } else if (S.pinnedIds.has(baseId)) {
      S.pinnedIds.delete(baseId);
      S.excludedIds.add(baseId);
    } else if (inBase) {
      S.excludedIds.add(baseId);
    } else {
      S.pinnedIds.add(baseId);
      S.excludedIds.delete(baseId);
    }
  }

  window.ankiV2TogglePick = function (id) {
    keepPageScroll(() => withRenderMemo(function () {
      if (S.cockpitMode === 'manual') {
        if (S.selectionIds.has(id)) {
          S.selectionIds.delete(id);
          S.selectionOrder = S.selectionOrder.filter(x => x !== id);
        } else {
          S.selectionIds.add(id);
          S.selectionOrder = S.selectionOrder.filter(x => x !== id);
          S.selectionOrder.unshift(id);
        }
        S.manualOrder = S.selectionOrder.slice();
      } else {
        togglePickAuto(id);
      }
      renderPickGridOnly();
      refreshQueueOnly();
    }));
  };

  function refreshQueueOnly() {
    return withRenderMemo(refreshQueueOnlyNow);
  }

  function refreshQueueOnlyNow() {
    const box = $("ankiQueueDrop");
    if (!box) return;
    const pageY = window.scrollY || window.pageYOffset || 0;
    const isManualTab = S.cockpitMode === 'manual';
    const plan = computeCockpitPlan();
    setEffectiveIdsFromPlan(plan);
    const cartes = plan.cartes;
    const shown = queueCardsForDisplay(cartes);
    const xOnly = cockpitShowXOnly();
    const hiddenY = xOnly ? Math.max(0, cartes.length - shown.length) : 0;
    box.innerHTML = shown.length === 0
      ? (cartes.length && xOnly
        ? `<div class="anki-empty anki-queue-empty">${window.iconLabel('layers', hiddenY + ' carte(s) Y- masquée(s) — décoche « Afficher seulement X- » pour les voir.')}</div>`
        : (typeof window.ankiQueueEmptyHtml === 'function' ? window.ankiQueueEmptyHtml(isManualTab, true) : `<div class="anki-empty anki-queue-empty">${isManualTab ? window.iconLabel('search', (window.APP_MSG && window.APP_MSG.QUEUE_EMPTY_MANUAL) || 'Sélectionne des cartes en mode manuel.') : window.iconLabel('sparkles', (window.APP_MSG && window.APP_MSG.QUEUE_EMPTY) || 'Aucune carte à réviser.')}</div>`))
      : shown.map((c, i) => renderQueueRow(c, i)).join('');
    const meta = document.getElementById('ankiQueueMeta');
    if (meta) {
      meta.textContent = xOnly
        ? `(${cartes.length} cartes · ${window.AnkiAlgoV2.fmtDur(plan.tempsTotalPrev)} · ${shown.length} X- affichée${shown.length > 1 ? 's' : ''})`
        : `(${cartes.length} cartes · ${window.AnkiAlgoV2.fmtDur(plan.tempsTotalPrev)})`;
    }
    bindDragDrop();
    window.hydrateIcons(box);
    requestAnimationFrame(function () { window.scrollTo(0, pageY); });
  }
  window.ankiV2SelectClear = function () {
    if (S.cockpitMode === 'manual') {
      S.selectionIds.clear();
      S.selectionOrder = [];
    } else {
      S.pinnedIds.clear();
      S.excludedIds.clear();
    }
    S.manualOrder = null;
    withRenderMemo(function () {
      renderPickGridOnly();
      refreshQueueOnly();
    });
  };
  window.ankiV2ResetAutoAdjust = function () {
    S.pinnedIds.clear();
    S.excludedIds.clear();
    S.manualOrder = null;
    withRenderMemo(function () {
      renderPickGridOnly();
      refreshQueueOnly();
    });
  };
  window.ankiV2SelectAllPick = function () {
    withRenderMemo(function () {
      S.selectionIds.clear();
      S.selectionOrder = [];
      getCockpitDisplayList().forEach(c => {
        S.selectionIds.add(c.id);
        S.selectionOrder.push(c.id);
      });
      S.manualOrder = null;
      renderPickGridOnly();
      refreshQueueOnly();
    });
  };
  window.ankiV2UpdateTemps = function (id, valMin, isDevoir) {
    if (typeof window.refuseSecondaryFullMutation === 'function'
        && window.refuseSecondaryFullMutation('Appareil secondaire : modification de durée indisponible.')) {
      return;
    }
    const c = ankFind(cardBaseId(id));
    if (!c) return;
    const minVal = parseFloat(valMin) || 1;
    if (isDevoir) {
      // Devoirs hors Synchrotron : durée estimée simple, plus de découpage
      c._dureeEstimeeMin = minVal;
      c.tempsCible = Math.round(minVal * 60);
      delete c._morceauxTotal;
      delete c._morceauxFaits;
      delete c._sessionMinMin;
      delete c._tempsRestantMin;
      delete c._dureeTotaleMin;
    } else {
      c.tempsCible = Math.round(minVal * 60);
    }
    window.AnkiAlgoV2.log("update-temps", { id, min: minVal, isDevoir: !!isDevoir });
    window.save();
    refreshQueueOnly();
  };
  window.ankiV2ResetManualOrder = function () {
    S.manualOrder = null;
    window.AnkiAlgoV2.log("reorder", { reset: true });
    renderActiveView();
  };
  window.ankiV2QuickEditSession = function () {
    const cur = getSessionMinutesV2();
    const val = prompt("Durée de la session (minutes) :", cur);
    if (val === null) return;
    setSessionMinutesV2(Math.max(5, Math.min(300, parseInt(val) || cur)));
    window.save(); renderActiveView();
  };

  // ====== VUE BIBLIOTHÈQUE ======
  function viewLibrary() {
    let list = window.D.exercices.slice().filter(c => isMainCard(c));
    if (S.libFilter.mat) list = list.filter(c => c.mat === S.libFilter.mat);
    if (S.libFilter.stat) {
      if (S.libFilter.stat === 'reservoir') list = list.filter(c => window.AnkiAlgoV2.isReservoir(c));
      else list = list.filter(c => c.statut === S.libFilter.stat);
    }
    if (S.libFilter.profil) list = list.filter(c => (c.profil || "COURS") === S.libFilter.profil);
    if (S.libFilter.q) {
      const q = S.libFilter.q.toLowerCase();
      list = list.filter(c => ((c.titre || "") + ' ' + (c.question || "") + ' ' + c.id).toLowerCase().includes(q));
    }
    list.sort((a, b) => (a.dateProchaineRevision || "9999").localeCompare(b.dateProchaineRevision || "9999"));

    const byMat = {};
    list.forEach(c => {
      const matId = c.mat || "?";
      const chapId = resolveCardChapitreId(c) || "—";
      const gk = matId + "|" + chapId;
      if (!byMat[matId]) byMat[matId] = {};
      if (!byMat[matId][gk]) byMat[matId][gk] = [];
      byMat[matId][gk].push(c);
    });

    const matOrder = (window.D.matieres || []).map(m => m.id).filter(id => byMat[id]);
    Object.keys(byMat).forEach(id => { if (!matOrder.includes(id)) matOrder.push(id); });

    function sortChapitreGroupKeys(keys) {
      return keys.slice().sort(function (a, b) {
        const idA = a.split('|')[1];
        const idB = b.split('|')[1];
        if (idA === '—') return 1;
        if (idB === '—') return -1;
        const chA = (window.D.chapitres || []).find(function (x) { return x && x.id === idA; });
        const chB = (window.D.chapitres || []).find(function (x) { return x && x.id === idB; });
        const oA = chA ? (Number(chA.order) || 0) : 9999;
        const oB = chB ? (Number(chB.order) || 0) : 9999;
        if (oA !== oB) return oA - oB;
        return String(chapitreDisplayLabel(idA)).localeCompare(String(chapitreDisplayLabel(idB)), 'fr');
      });
    }

    const matOpts = (typeof window.listSelectableMatieres === 'function'
      ? window.listSelectableMatieres({ includeId: S.libFilter.mat || '' })
      : (window.D.matieres || [])
    ).map(m => `<option value="${m.id}" ${S.libFilter.mat === m.id ? 'selected' : ''}>${esc(m.label)} — ${esc(m.name)}</option>`).join('');
    const profOpts = window.AnkiAlgoV2.listProfiles().map(p => {
      const pr = window.AnkiAlgoV2.getProfile(p);
      return `<option value="${esc(p)}" ${S.libFilter.profil === p ? 'selected' : ''}>${esc(pr.label || p)}</option>`;
    }).join('');
    const matChips = (window.D.matieres || []).map(m => {
      const n = (byMat[m.id] && Object.values(byMat[m.id]).reduce((s, a) => s + a.length, 0)) || 0;
      if (!n && S.libFilter.mat !== m.id) return '';
      return `<button type="button" class="anki-lib-chip${S.libFilter.mat === m.id ? ' on' : ''}" onclick="window.ankiV2LibFilter('mat','${m.id}')">${esc(m.label)} <span class="anki-lib-chip-n">${n}</span></button>`;
    }).join('');
    const autoExpand = !!S.libFilter.q;

    let html = `
      <div class="anki-card-block">
        <div class="anki-block-hdr">
          <h3>Bibliothèque (${list.length})</h3>
          <div class="anki-block-actions">
            <button class="bp" onclick="window.openCardTypePicker()">+ Nouvelle carte</button>
          </div>
        </div>
        <div class="anki-filters">
          ${searchField('Titre, énoncé, code...', `id="ankiLibSearch" value="${esc(S.libFilter.q)}" oninput="window.ankiV2LibFilter('q', this.value)"`)}
          <select class="fi" onchange="window.ankiV2LibFilter('mat', this.value)"><option value="">Toutes matières</option>${matOpts}</select>
          <select class="fi" onchange="window.ankiV2LibFilter('stat', this.value)">
            <option value="">Tous statuts</option>
            <option value="actif" ${S.libFilter.stat === 'actif' ? 'selected' : ''}>Actif</option>
            <option value="reservoir" ${S.libFilter.stat === 'reservoir' ? 'selected' : ''}>Réservoir</option>
          </select>
          <select class="fi" onchange="window.ankiV2LibFilter('profil', this.value)"><option value="">Tous profils</option>${profOpts}</select>
        </div>
        <div class="anki-lib-chips">
          <button type="button" class="anki-lib-chip${!S.libFilter.mat ? ' on' : ''}" onclick="window.ankiV2LibFilter('mat','')">Toutes</button>
          ${matChips}
        </div>
        <div class="anki-lib">
    `;

    if (!list.length) {
      html += `<div class="anki-empty">${(window.APP_MSG && window.APP_MSG.EMPTY_FILTERS) || 'Aucune carte ne correspond aux filtres.'}</div>`;
    } else {
      html += matOrder.map(matId => {
        const m = mat(matId);
        const chGroups = byMat[matId];
        const matCount = Object.values(chGroups).reduce((s, arr) => s + arr.length, 0);
        const matOpen = autoExpand || S.libOpenMat.has(matId);
        const grpKeys = sortChapitreGroupKeys(Object.keys(chGroups));
        return `
          <div class="anki-lib-mat${matOpen ? ' open' : ''}" data-mat="${esc(matId)}">
            <div class="anki-lib-mat-hdr" style="border-left:4px solid ${m.color};" onclick="window.ankiV2LibToggleMat('${esc(matId)}')" role="button" tabindex="0">
              <span class="anki-lib-chevron">${matOpen ? '▼' : '▶'}</span>
              <span class="anki-lib-grp-mat" style="background:${m.color}20;color:${m.color};">${esc(m.label)}</span>
              <span class="anki-lib-mat-name">${esc(m.name || matId)}</span>
              <span class="anki-mut" style="margin-left:auto;">${matCount} carte${matCount > 1 ? 's' : ''}</span>
            </div>
            <div class="anki-lib-mat-body"${matOpen ? '' : ' hidden'}>
              ${grpKeys.map(gk => {
                const chapId = gk.split('|')[1];
                const grpTitle = chapId === '—' ? 'Sans chapitre lié' : chapitreDisplayLabel(chapId);
                const grpOpen = autoExpand || S.libOpenGrp.has(gk);
                const cards = chGroups[gk];
                return `
                  <div class="anki-lib-group${grpOpen ? ' open' : ''}">
                    <div class="anki-lib-group-hdr" onclick="window.ankiV2LibToggleGrp('${esc(gk)}')" role="button" tabindex="0">
                      <span class="anki-lib-chevron">${grpOpen ? '▼' : '▶'}</span>
                      <span class="anki-lib-grp-t">${esc(grpTitle)}</span>
                      <span class="anki-mut" style="margin-left:auto;">${cards.length}</span>
                    </div>
                    <div class="anki-lib-items"${grpOpen ? '' : ' hidden'}>
                      ${grpOpen ? cards.map(c => renderLibRow(c)).join('') : ''}
                    </div>
                  </div>
                `;
              }).join('')}
            </div>
          </div>
        `;
      }).join('');
    }
    html += '</div></div>';
    return html;
  }

  function renderLibRow(c) {
    const m = mat(c.mat);
    return `
      <div class="anki-lib-row">
        ${cardTypeBadge(c)}
        <span class="uid-badge anki-lib-id">${c.id}</span>
        <div class="anki-lib-text">
          <div class="anki-lib-title">${esc(c.titre || (c.question || '').substring(0, 70))}</div>
          <div class="anki-lib-meta">
            <span class="anki-tag" style="border-color:${m.color}80;color:${m.color};">${profileLabel(c.profil || 'COURS')}</span>
            <span class="anki-mut">${window.iconHtml('timer', 12)} ${window.AnkiAlgoV2.fmtDur(c.tempsCible || 60)}${isQuickCard(c) ? '' : ' · ' + stars(c)}</span>
            <span class="anki-card-stats">${cardAlgoStatsLine(c)}</span>
          </div>
        </div>
        <div class="anki-lib-acts">
          ${window.iconBtn('play', 'Réviser', `onclick="window.startAnkiV2Single('${c.id}')"`)}
          ${typeof window.iconEditBtn === 'function' ? window.iconEditBtn(`window.ankiV2EditExo('${c.id}')`) : window.iconBtn('pencil', 'Modifier', `onclick="window.ankiV2EditExo('${c.id}')"`)}
          ${window.iconBtn('calendar', 'Décaler', `onclick="event.stopPropagation();window.ankiV2AdjustNext('${c.id}')"`)}
          ${typeof window.iconDeleteBtn === 'function' ? window.iconDeleteBtn(`window.ankiV2DelExo('${c.id}')`, { stopPropagation: true }) : window.iconBtn('trash-2', 'Supprimer', `style="color:var(--red);border-color:var(--red);" onclick="event.stopPropagation();window.ankiV2DelExo('${c.id}')"`)}
        </div>
      </div>
    `;
  }
  window.ankiV2LibFilter = function (k, v) {
    const restoreLibSearchFocus = function () {
      const input = $('ankiLibSearch');
      if (!input) return;
      const q = S.libFilter.q || '';
      if (input.value !== q) input.value = q;
      input.focus();
      try { input.setSelectionRange(q.length, q.length); } catch (err) { /* ignore */ }
    };
    const apply = function () {
      S.libFilter[k] = v;
      keepPageScroll(function () {
        renderActiveView();
        if (k === 'q') restoreLibSearchFocus();
      });
    };
    if (k === 'q') {
      S.libFilter.q = v;
      clearTimeout(S.libFilterTimer);
      S.libFilterTimer = setTimeout(function () {
        keepPageScroll(function () {
          renderActiveView();
          restoreLibSearchFocus();
        });
      }, 280);
      return;
    }
    if (k === 'mat' && v) S.libOpenMat.add(v);
    apply();
  };
  window.ankiV2LibToggleMat = function (matId) {
    keepPageScroll(function () {
      if (S.libOpenMat.has(matId)) S.libOpenMat.delete(matId);
      else S.libOpenMat.add(matId);
      renderActiveView();
    });
  };
  window.ankiV2LibToggleGrp = function (gk) {
    keepPageScroll(function () {
      if (S.libOpenGrp.has(gk)) S.libOpenGrp.delete(gk);
      else S.libOpenGrp.add(gk);
      renderActiveView();
    });
  };
  window.ankiV2AdjustNext = function (id) {
    if (typeof window.refuseSecondaryFullMutation === 'function'
        && window.refuseSecondaryFullMutation('Appareil secondaire : décalage de date indisponible.')) {
      return;
    }
    const c = ankFind(cardBaseId(id));
    if (!c) return;
    const cur = c.dateProchaineRevision || window.AnkiAlgoV2.todayISO();
    if (typeof window.fcOpenShiftDate === 'function') {
      window.fcOpenShiftDate({
        subtitle: (c.titre || c.id) + ' — prochaine révision',
        current: cur,
        onApply: function (newDate) {
          const from = cur;
          c.dateProchaineRevision = newDate;
          window.AnkiAlgoV2.log('manual-shift', { id, from, to: newDate });
          window.save();
          renderActiveView();
        }
      });
      return;
    }
    const d = prompt(`Décale de combien de jours ? (négatif = avancer)\nDate actuelle : ${cur}`, '0');
    if (d === null) return;
    c.dateProchaineRevision = window.AnkiAlgoV2.addDays(cur, parseInt(d) || 0);
    window.AnkiAlgoV2.log('manual-shift', { id, from: cur, to: c.dateProchaineRevision });
    window.save();
    renderActiveView();
  };

  // ====== VUE PRÉVISIONS (barres + calendrier jour par jour) ======
  function viewForecast() {
    const mode = S.forecastMode || 'days';
    const modeBtn = (id, label, icon) =>
      `<button type="button" class="bs fc-mode-btn ${mode === id ? 'on-bs' : ''}" onclick="window.ankiV2ForecastMode('${id}')">${window.iconLabel(icon, label)}</button>`;

    return `
      <div class="anki-card-block fc-root" data-testid="forecast-root">
        <div class="anki-block-hdr">
          <div>
            <h3>${window.iconLabel('calendar', 'Prévisions')}</h3>
            <p class="anki-mut" style="font-size:12px;margin:4px 0 0;">Cartes <b>X-</b> uniquement · charge à venir · par cours · et « si tu notes X, ça tombe quand ? »</p>
          </div>
          <div class="anki-block-actions fc-horizon">
            <button class="bs ${S.forecastDays === 7 ? 'on-bs' : ''}" onclick="window.ankiV2ForecastDays(7)">7j</button>
            <button class="bs ${S.forecastDays === 14 ? 'on-bs' : ''}" onclick="window.ankiV2ForecastDays(14)">14j</button>
            <button class="bs ${S.forecastDays === 30 ? 'on-bs' : ''}" onclick="window.ankiV2ForecastDays(30)">30j</button>
            <button class="bs ${S.forecastDays === 60 ? 'on-bs' : ''}" onclick="window.ankiV2ForecastDays(60)">60j</button>
          </div>
        </div>
        <div class="fc-modes">
          ${modeBtn('days', 'Jours', 'calendar')}
          ${modeBtn('cours', 'Par cours', 'book-open')}
          ${modeBtn('grade', 'Selon la note', 'target')}
        </div>
        ${mode === 'cours' ? viewForecastByCours() : mode === 'grade' ? viewForecastByGrade() : viewForecastByDays()}
      </div>
    `;
  }

  /** Champs lus par forecastSchedule (simulation) et renderCalCard (copies affichées). */
  const FORECAST_FP_FIELDS = [
    'id', 'statut', 'type', 'profil', 'mat', 'tempsCible', 'importance', 'priorite',
    'intervalle', 'ease', 'repetitions', 'dateProchaineRevision', '_v2WindowOpen', '_v2WindowClose',
    '_blocageActif', '_blocageRevCount', '_devoirChunkOf', 'titre'
  ];
  let _forecastMemo = null;

  function fpVal(v) {
    if (v === undefined) return 'u';
    if (v === null) return 'N';
    if (typeof v === 'number') return 'n' + String(v);
    if (typeof v === 'boolean') return v ? 'T' : 'F';
    if (typeof v === 'string') return 's' + v.length + ':' + v;
    return 'j' + JSON.stringify(v);
  }

  function forecastMemoKey(pool, days, today) {
    try {
      const D = window.D || {};
      const parts = [
        fpVal(days), fpVal(today),
        fpVal(D.meta && D.meta.revision),
        'j' + JSON.stringify(D.settings || null)
      ];
      pool.forEach(c => {
        if (!c || typeof c !== 'object') { parts.push('p' + fpVal(c)); return; }
        parts.push('o');
        FORECAST_FP_FIELDS.forEach(k => parts.push(fpVal(c[k])));
        if (!c.titre) parts.push(fpVal(c.question));
      });
      return parts.join('|');
    } catch (e) {
      return null;
    }
  }

  function forecastScheduleCached(pool, days) {
    const today = window.AnkiAlgoV2.todayISO();
    const key = forecastMemoKey(pool, days, today);
    if (key !== null && _forecastMemo && _forecastMemo.D === window.D && _forecastMemo.key === key) {
      return _forecastMemo.sch;
    }
    const sch = window.AnkiAlgoV2.forecastSchedule(pool, days);
    _forecastMemo = key !== null ? { D: window.D, key, sch } : null;
    return sch;
  }

  function viewForecastByDays() {
    const sch = forecastScheduleCached(forecastPoolX(), S.forecastDays);
    const dates = Object.keys(sch).sort();
    const charges = dates.map(d => sch[d].reduce((s, c) => s + (c.tempsCible || 60), 0));
    const max = Math.max(1, ...charges);
    const maxPerDay = (window.D.settings && window.D.settings.ankiMaxPerDay) || 75;
    const maxDay = maxPerDay * 60;
    const today = window.AnkiAlgoV2.todayISO();

    return `
      <div class="anki-forecast-bars">
        ${dates.map((d, i) => {
          const total = charges[i];
          const pct = Math.round((total / max) * 100);
          const over = total > maxDay;
          const dd = d.substring(5).replace('-', '/');
          const isToday = d === today;
          return `<div class="anki-fc-col ${isToday ? 'today' : ''} ${S.expandedDay === d ? 'sel' : ''}" onclick="window.ankiV2ToggleDay('${d}')" title="${d} — ${sch[d].length} cartes · ${window.AnkiAlgoV2.fmtDur(total)}">
            <div class="anki-fc-n">${sch[d].length || ''}</div>
            <div class="anki-fc-bar ${over ? 'over' : ''}" style="height:${Math.max(2, pct)}%;"></div>
            <div class="anki-fc-lbl">${dd}</div>
          </div>`;
        }).join('')}
      </div>
      <p class="anki-mut fc-hint">Simulation V2 sur cartes <b>X-</b> (note moyenne 7/10) · barre rouge = au-dessus de ta charge max/jour (${maxPerDay} min)</p>
      <div class="anki-cal-list" style="margin-top:14px;">
        ${dates.map(d => {
          const cards = sch[d];
          if (!cards.length) return '';
          const total = cards.reduce((s, c) => s + (c.tempsCible || 60), 0);
          const isToday = d === today;
          const open = S.expandedDay === d;
          return `
            <div class="anki-cal-day ${isToday ? 'today' : ''}">
              <div class="anki-cal-day-hdr" onclick="window.ankiV2ToggleDay('${d}')">
                <strong>${isToday ? window.iconLabel('map-pin', "Aujourd'hui") : d}</strong>
                <span class="anki-mut">${cards.length} cartes · ${window.AnkiAlgoV2.fmtDur(total)}${total > maxDay ? ' · <span style="color:var(--red);">surcharge</span>' : ''}</span>
                <span class="anki-mut" data-icon="${open ? 'chevron-down' : 'chevron-right'}" data-icon-size="12"></span>
              </div>
              ${open ? `<div class="anki-cal-day-list">${cards.map((c, i) => renderCalCard(c, i)).join('')}</div>` : ''}
            </div>`;
        }).join('') || '<div class="anki-empty">Aucune révision prévue sur cette période.</div>'}
      </div>
    `;
  }

  function _forecastCardsByCours() {
    const pool = forecastPoolX().filter(c => window.AnkiAlgoV2.isActive(c));
    const today = window.AnkiAlgoV2.todayISO();
    const horizonEnd = window.AnkiAlgoV2.addDays(today, S.forecastDays - 1);
    const byCours = {};
    const noCours = [];

    pool.forEach(c => {
      const ids = c.coursIds || (c.coursId ? [c.coursId] : []);
      const due = c.dateProchaineRevision || today;
      const open = c._v2WindowOpen;
      let nextTouch = due;
      if (c._v2WindowOpen && window.AnkiAlgoV2.getPhase(c) === 'mature') {
        const ws = window.AnkiAlgoV2.windowState(c, today);
        if (ws === 'later' || ws === 'soon') nextTouch = open;
        else nextTouch = due < today ? today : due;
      }
      if (nextTouch < today) nextTouch = today;
      const entry = { card: c, nextTouch, inHorizon: nextTouch <= horizonEnd };
      if (!ids.length) { noCours.push(entry); return; }
      ids.forEach(uid => {
        if (!byCours[uid]) byCours[uid] = [];
        byCours[uid].push(entry);
      });
    });

    Object.keys(byCours).forEach(uid => {
      byCours[uid].sort((a, b) => (a.nextTouch < b.nextTouch ? -1 : a.nextTouch > b.nextTouch ? 1 : 0));
    });
    noCours.sort((a, b) => (a.nextTouch < b.nextTouch ? -1 : 1));
    return { byCours, noCours, today, horizonEnd };
  }

  function viewForecastByCours() {
    const { byCours, noCours, today } = _forecastCardsByCours();
    const uids = Object.keys(byCours);
    const q = (S.forecastCoursFilter || '').trim().toLowerCase();

    const rows = uids.map(uid => {
      const co = (window.D.cours || []).find(x => x.uid === uid) || { uid, title: uid, mat: '?' };
      const m = mat(co.mat);
      const list = byCours[uid];
      const inH = list.filter(x => x.inHorizon);
      const next = list[0] ? list[0].nextTouch : '—';
      const charge = inH.reduce((s, x) => s + (x.card.tempsCible || 60), 0);
      const hay = ((co.uid || '') + ' ' + (co.title || '') + ' ' + (m.label || '') + ' ' + (m.name || '')).toLowerCase();
      if (q && !hay.includes(q)) return '';
      const open = S.expandedDay === 'cours:' + uid;
      const daysUntil = list[0] ? window.AnkiAlgoV2.daysBetween(today, list[0].nextTouch) : null;
      const when = daysUntil == null ? '—'
        : daysUntil <= 0 ? "aujourd'hui"
        : daysUntil === 1 ? 'demain'
        : 'dans ' + daysUntil + ' j';
      return `
        <div class="fc-cours-card ${open ? 'open' : ''}">
          <div class="fc-cours-hdr" onclick="window.ankiV2ToggleDay('cours:${esc(uid)}')" role="button" tabindex="0">
            <span class="anki-q-mat" style="background:${m.color};">${esc(m.label)}</span>
            <div class="fc-cours-main">
              <div class="fc-cours-title">${esc(co.uid)} · ${esc(co.title || 'Sans titre')}</div>
              <div class="anki-mut fc-cours-meta">${list.length} carte${list.length > 1 ? 's' : ''} · ${inH.length} dans ${S.forecastDays}j · prochaine ${when} (${esc(next)})</div>
            </div>
            <div class="fc-cours-charge">${window.AnkiAlgoV2.fmtDur(charge)}</div>
            <span class="anki-mut" data-icon="${open ? 'chevron-down' : 'chevron-right'}" data-icon-size="14"></span>
          </div>
          ${open ? `
            <div class="fc-cours-body">
              <div class="fc-cours-actions">
                <button type="button" class="bp" onclick="event.stopPropagation();window.ankiV2PlayChapter('${esc(uid)}')">${window.iconLabel('play', 'Réviser le chapitre')}</button>
              </div>
              ${list.map(x => renderForecastCardRow(x.card, x.nextTouch)).join('')}
            </div>` : ''}
        </div>`;
    }).filter(Boolean).join('');

    const orphanBlock = noCours.length ? `
      <div class="fc-cours-card">
        <div class="fc-cours-hdr" onclick="window.ankiV2ToggleDay('cours:__none__')">
          <span class="anki-q-mat" style="background:#666;">—</span>
          <div class="fc-cours-main">
            <div class="fc-cours-title">Sans cours lié</div>
            <div class="anki-mut fc-cours-meta">${noCours.length} carte${noCours.length > 1 ? 's' : ''}</div>
          </div>
          <span class="anki-mut" data-icon="${S.expandedDay === 'cours:__none__' ? 'chevron-down' : 'chevron-right'}" data-icon-size="14"></span>
        </div>
        ${S.expandedDay === 'cours:__none__' ? `<div class="fc-cours-body">${noCours.map(x => renderForecastCardRow(x.card, x.nextTouch)).join('')}</div>` : ''}
      </div>` : '';

    return `
      <div class="fc-cours-toolbar">
        ${searchField('Filtrer un cours (code, titre, matière)…', `id="fcCoursSearch" value="${esc(S.forecastCoursFilter || '')}" oninput="window.ankiV2ForecastCoursFilter(this.value)"`)}
      </div>
      <div class="fc-cours-list">
        ${rows || '<div class="anki-empty">Aucune carte liée à un cours.</div>'}
        ${orphanBlock}
      </div>
    `;
  }

  function renderForecastCardRow(c, nextTouch) {
    const m = mat(c.mat);
    const today = window.AnkiAlgoV2.todayISO();
    const days = window.AnkiAlgoV2.daysBetween(today, nextTouch || c.dateProchaineRevision || today);
    const phase = window.AnkiAlgoV2.getPhase(c);
    const ws = window.AnkiAlgoV2.windowState(c, today);
    const win = (c._v2WindowOpen && c._v2WindowClose)
      ? `fenêtre ${c._v2WindowOpen} → ${c._v2WindowClose}`
      : '';
    return `
      <div class="fc-card-row">
        ${window.cardTypeBadgeHtml ? window.cardTypeBadgeHtml(window.cardTypeKind ? window.cardTypeKind(c) : 'main') : ''}
        <span class="anki-q-mat" style="background:${m.color};">${esc(m.label)}</span>
        <span class="uid-badge">${esc(c.id)}</span>
        <span class="fc-card-title">${esc(c.titre || (c.question || '').substring(0, 70))}</span>
        <span class="fc-card-when" title="${esc(win)}">${days <= 0 ? "aujourd'hui" : 'J+' + days} · ★${window.AnkiAlgoV2.getImportance(c)} · ${esc(phase)}/${esc(ws)}</span>
        <span class="anki-mut">${window.iconHtml('timer', 12)} ${window.AnkiAlgoV2.fmtDur(c.tempsCible || 60)}</span>
        ${window.iconBtn('target', 'Projeter note', `onclick="event.stopPropagation();window.ankiV2ForecastPickCard('${esc(c.id)}')"`)}
        ${window.iconBtn('play', 'Réviser', `onclick="event.stopPropagation();window.startAnkiV2Single('${esc(c.id)}')"`)}
      </div>`;
  }

  function viewForecastByGrade() {
    const pool = forecastPoolX().filter(c => window.AnkiAlgoV2.isActive(c));
    const today = window.AnkiAlgoV2.todayISO();
    pool.sort((a, b) => {
      const da = a.dateProchaineRevision || today;
      const db = b.dateProchaineRevision || today;
      return da < db ? -1 : da > db ? 1 : 0;
    });

    if (!S.forecastGradeCardId && pool.length) S.forecastGradeCardId = pool[0].id;
    // Si une Y- était encore sélectionnée, basculer sur une X-
    if (S.forecastGradeCardId && !pool.some(c => c.id === S.forecastGradeCardId)) {
      S.forecastGradeCardId = pool.length ? pool[0].id : '';
    }
    const card = pool.find(c => c.id === S.forecastGradeCardId) || pool[0] || null;

    // Toujours inclure la carte sélectionnée même si hors des 80 premières
    let optPool = pool.slice(0, 80);
    if (card && !optPool.some(c => c.id === card.id)) optPool = [card].concat(optPool);
    const opts = optPool.map(c => {
      const m = mat(c.mat);
      const label = `${c.id} · ${m.label} · ${(c.titre || c.question || '').substring(0, 40)}`;
      return `<option value="${esc(c.id)}" ${card && c.id === card.id ? 'selected' : ''}>${esc(label)}</option>`;
    }).join('');

    if (!card) {
      return `<div class="anki-empty">Aucune carte X- active à projeter. Active des cartes principales d'abord.</div>`;
    }

    const m = mat(card.mat);
    const phase = window.AnkiAlgoV2.getPhase(card);
    const ws = window.AnkiAlgoV2.windowState(card, today);
    const scores = S.forecastSimScores || [3, 5, 7, 8, 9, 10];
    const projs = scores.map(q => window.AnkiAlgoV2.projectAfterScore(card, q));
    const scoreLabel = (q) => q + '/10';

    const rows = projs.map(p => {
      const when = p.daysUntil <= 0 ? "aujourd'hui / immédiat"
        : p.daysUntil === 1 ? 'demain'
        : 'dans ' + p.daysUntil + ' jours';
      const win = (p.windowOpen && p.windowClose)
        ? `fenêtre ${p.windowOpen} → ${p.windowClose} (${window.AnkiAlgoV2.daysBetween(p.windowOpen, p.windowClose)} j)`
        : 'pas de fenêtre (phase ' + (p.phase || '—') + ')';
      const tone = p.qScore <= 3 ? 'bad' : p.qScore >= 8 ? 'good' : 'mid';
      return `
        <tr class="fc-grade-row fc-grade-${tone}">
          <td><b>${esc(scoreLabel(p.qScore))}</b></td>
          <td>${esc(when)}</td>
          <td><code>${esc(p.dateProchaineRevision)}</code></td>
          <td>${p.intervalle} j</td>
          <td>ease ${Number(p.ease).toFixed(2)}</td>
          <td class="anki-mut">${esc(win)}</td>
        </tr>`;
    }).join('');

    // Mini barre visuelle relative aux daysUntil
    const maxD = Math.max(1, ...projs.map(p => Math.max(0, p.daysUntil)));
    const bars = projs.map(p => {
      const pct = Math.round((Math.max(0, p.daysUntil) / maxD) * 100);
      const tone = p.qScore <= 3 ? 'bad' : p.qScore >= 8 ? 'good' : 'mid';
      return `<div class="fc-grade-barcol" title="${scoreLabel(p.qScore)} → J+${p.daysUntil}">
        <div class="fc-grade-bar fc-grade-${tone}" style="height:${Math.max(8, pct)}%;"></div>
        <div class="fc-grade-barlbl">${esc(String(p.qScore))}</div>
      </div>`;
    }).join('');

    return `
      <div class="fc-grade-pick">
        <label class="anki-mut">Carte X-</label>
        <select class="fi" onchange="window.ankiV2ForecastPickCard(this.value)">${opts}</select>
      </div>
      <div class="fc-grade-current">
        <span class="anki-q-mat" style="background:${m.color};">${esc(m.label)}</span>
        <div>
          <div class="fc-cours-title">${esc(card.id)} · ${esc(card.titre || (card.question || '').substring(0, 60))}</div>
          <div class="anki-mut">État actuel · ★${window.AnkiAlgoV2.getImportance(card)} · phase ${esc(phase)} · fenêtre ${esc(ws)} · due ${esc(card.dateProchaineRevision || '—')} · ease ${(card.ease || 2.5).toFixed(2)} · intervalle ${card.intervalle || 0} j</div>
        </div>
        <button type="button" class="bs" onclick="window.startAnkiV2Single('${esc(card.id)}')">${window.iconLabel('play', 'Réviser')}</button>
      </div>
      <p class="anki-mut fc-hint">Si tu notes cette carte X- maintenant, quand revient-elle ? (simulation V2 · fenêtres ★ en mature)</p>
      <div class="fc-grade-bars">${bars}</div>
      <div class="fc-grade-table-wrap">
        <table class="fc-grade-table">
          <thead><tr><th>Note</th><th>Tombe</th><th>Date</th><th>Intervalle</th><th>Ease</th><th>Fenêtre ★</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    `;
  }

  function renderCalCard(c, i) {
    const m = mat(c.mat);
    const win = (c._projWindowOpen && c._projWindowClose)
      ? `<span class="fc-win-tag" title="Fenêtre projetée">↕ ${esc(c._projWindowOpen.substring(5))}→${esc(c._projWindowClose.substring(5))}</span>`
      : '';
    const devoirTag = c._projKind === 'devoir' && c._projSessionIdx
      ? `<span class="fc-win-tag" title="Session devoir">DM ${c._projSessionIdx}/${c._projSessionTotal || '?'}</span>`
      : '';
    return `
      <div class="anki-cal-row">
        <span class="anki-day-num">${i + 1}</span>
        ${window.cardTypeBadgeHtml ? window.cardTypeBadgeHtml(window.cardTypeKind ? window.cardTypeKind(c) : 'main') : ''}
        <span class="anki-q-mat" style="background:${m.color};">${esc(m.label)}</span>
        <span class="uid-badge">${esc(c.id)}</span>
        <span class="anki-day-title">${esc(c.titre || (c.question || '').substring(0, 80))}</span>
        ${devoirTag}${win}
        <span class="anki-mut">${window.iconHtml('timer', 12)} ${window.AnkiAlgoV2.fmtDur(c.tempsCible || 60)}</span>
        ${window.iconBtn('target', 'Selon la note', `onclick="event.stopPropagation();window.ankiV2ForecastPickCard('${esc(c.id)}')"`)}
        ${window.iconBtn('calendar', 'Décaler', `onclick="event.stopPropagation();window.ankiV2AdjustNext('${esc(c.id)}')"`)}
        ${window.iconBtn('play', 'Réviser', `onclick="event.stopPropagation();window.startAnkiV2Single('${esc(c.id)}')"`)}
      </div>
    `;
  }
  window.ankiV2ForecastDays = function (n) { S.forecastDays = n; renderActiveView(); };
  window.ankiV2ForecastMode = function (mode) {
    S.forecastMode = mode === 'cours' || mode === 'grade' ? mode : 'days';
    renderActiveView();
  };
  window.ankiV2ForecastCoursFilter = function (q) {
    S.forecastCoursFilter = q || '';
    renderActiveView();
    const input = document.getElementById('fcCoursSearch');
    if (input) {
      input.focus();
      const len = (S.forecastCoursFilter || '').length;
      try { input.setSelectionRange(len, len); } catch (e) { /* ignore */ }
    }
  };
  window.ankiV2ForecastPickCard = function (id) {
    S.forecastGradeCardId = id || '';
    S.forecastMode = 'grade';
    renderActiveView();
  };
  window.ankiV2ToggleDay = function (d) { S.expandedDay = S.expandedDay === d ? null : d; renderActiveView(); };

  // SVG line chart pour stats hebdo
  function renderStatsCurve(week, byDay) {
    const W = 600, H = 180, PAD_L = 32, PAD_R = 32, PAD_T = 14, PAD_B = 24;
    const innerW = W - PAD_L - PAD_R;
    const innerH = H - PAD_T - PAD_B;
    const maxN = Math.max(1, ...week.map(d => byDay[d].total));
    const xStep = innerW / Math.max(1, week.length - 1);
    // Courbe quantité (échelle gauche, max=maxN)
    const ptsN = week.map((d, i) => {
      const x = PAD_L + i * xStep;
      const y = PAD_T + innerH - (byDay[d].total / maxN) * innerH;
      return { x, y, val: byDay[d].total, d };
    });
    // Courbe qualité moyenne (échelle droite, 0-10)
    const ptsQ = week.map((d, i) => {
      const x = PAD_L + i * xStep;
      const q = byDay[d].total ? byDay[d].sumQ / byDay[d].total : null;
      const y = q === null ? null : PAD_T + innerH - (q / 10) * innerH;
      return { x, y, q, d };
    });
    const pathN = ptsN.map((p, i) => (i === 0 ? 'M' : 'L') + p.x + ',' + p.y).join(' ');
    const pathQ = ptsQ.filter(p => p.y !== null).map((p, i) => (i === 0 ? 'M' : 'L') + p.x + ',' + p.y).join(' ');
    // Aire sous la courbe quantité
    const areaN = `${pathN} L ${ptsN[ptsN.length-1].x},${PAD_T + innerH} L ${ptsN[0].x},${PAD_T + innerH} Z`;
    return `
      <div class="anki-curve-wrap">
        <svg viewBox="0 0 ${W} ${H}" class="anki-curve" preserveAspectRatio="none">
          <defs>
            <linearGradient id="gradN" x1="0" x2="0" y1="0" y2="1">
              <stop offset="0%" stop-color="var(--acc)" stop-opacity="0.4"/>
              <stop offset="100%" stop-color="var(--acc)" stop-opacity="0"/>
            </linearGradient>
          </defs>
          ${[0,0.25,0.5,0.75,1].map(t => `<line x1="${PAD_L}" x2="${W-PAD_R}" y1="${PAD_T + innerH * t}" y2="${PAD_T + innerH * t}" stroke="var(--bd)" stroke-width="1" stroke-dasharray="2,3"/>`).join('')}
          <path d="${areaN}" fill="url(#gradN)"/>
          <path d="${pathN}" fill="none" stroke="var(--acc)" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>
          ${pathQ ? `<path d="${pathQ}" fill="none" stroke="var(--gold)" stroke-width="2" stroke-dasharray="4,3" stroke-linejoin="round"/>` : ''}
          ${ptsN.map(p => `<circle cx="${p.x}" cy="${p.y}" r="4" fill="var(--bg)" stroke="var(--acc)" stroke-width="2"/>`).join('')}
          ${ptsQ.filter(p => p.y !== null).map(p => `<circle cx="${p.x}" cy="${p.y}" r="3" fill="var(--gold)"/>`).join('')}
          ${ptsN.map(p => `<text x="${p.x}" y="${H-6}" text-anchor="middle" fill="var(--mut)" font-size="10" font-family="DM Mono, monospace">${p.d.substring(8) + '/' + p.d.substring(5,7)}</text>`).join('')}
          ${ptsN.map(p => p.val ? `<text x="${p.x}" y="${p.y - 10}" text-anchor="middle" fill="var(--acc)" font-size="11" font-weight="700">${p.val}</text>` : '').join('')}
        </svg>
        <div class="anki-curve-legend">
          <span><span class="anki-leg-dot" style="background:var(--acc);"></span> Nombre de cartes</span>
          <span><span class="anki-leg-dot" style="background:var(--gold);"></span> Qualité moy. (0-10)</span>
        </div>
      </div>
    `;
  }

  // ====== VUE STATS ======
  function statsTodayBundle(cards, today) {
    const todayEvals = [];
    (cards || []).forEach(c => {
      (c.historique || []).forEach(h => {
        if (h.date && h.date.substring(0, 10) === today) todayEvals.push({ card: c, h });
      });
    });
    return statsTodayFromEvals(todayEvals);
  }

  /** Même résultat que statsTodayBundle + statsWeekByDay + statsByMat + statsByStars, en un seul parcours de l’historique. */
  function statsCollect(cards, today, week) {
    const todayEvals = [];
    const byDay = {};
    week.forEach(d => { byDay[d] = { ok: 0, mid: 0, bad: 0, total: 0, sumQ: 0 }; });
    const matStats = {};
    const by = {};
    for (let i = 1; i <= 5; i++) by[i] = { cards: 0, actif: 0, reservoir: 0, total: 0, ok: 0, bad: 0, easeSum: 0, easeN: 0 };
    (cards || []).forEach(c => {
      const k = c.mat || '?';
      if (!matStats[k]) matStats[k] = { total: 0, ok: 0, bad: 0, easeSum: 0, easeN: 0, cards: 0 };
      matStats[k].cards++;
      matStats[k].easeSum += c.ease || 2.5;
      matStats[k].easeN++;
      const imp = window.AnkiAlgoV2.getImportance(c);
      const bucket = by[imp] || by[3];
      bucket.cards++;
      if (c.statut === 'actif') bucket.actif++;
      else bucket.reservoir++;
      bucket.easeSum += c.ease || 2.5;
      bucket.easeN++;
      (c.historique || []).forEach(h => {
        if (h.date && h.date.substring(0, 10) === today) todayEvals.push({ card: c, h });
        const d = h.date && h.date.substring(0, 10);
        if (byDay[d]) {
          byDay[d].total++;
          byDay[d].sumQ += (h.qScore || 0);
          if ((h.qScore || 0) >= 8) byDay[d].ok++;
          else if ((h.qScore || 0) >= 4) byDay[d].mid++;
          else byDay[d].bad++;
        }
        matStats[k].total++;
        if ((h.qScore || 0) >= 8) matStats[k].ok++;
        if ((h.qScore || 0) < 4) matStats[k].bad++;
        bucket.total++;
        if ((h.qScore || 0) >= 8) bucket.ok++;
        if ((h.qScore || 0) < 4) bucket.bad++;
      });
    });
    return { today: statsTodayFromEvals(todayEvals), week: byDay, mat: matStats, stars: by };
  }

  function statsTodayFromEvals(todayEvals) {
    const nOk = todayEvals.filter(e => e.h.qScore >= 8).length;
    const nMid = todayEvals.filter(e => e.h.qScore >= 4 && e.h.qScore < 8).length;
    const nBad = todayEvals.filter(e => e.h.qScore < 4).length;
    const total = todayEvals.length;
    const tempsReel = todayEvals.reduce((s, e) => s + (e.h.tempsReel || 0), 0);
    const tempsPrevu = todayEvals.reduce((s, e) => s + (e.card.tempsCible || 0), 0);
    const moyQ = total ? todayEvals.reduce((s, e) => s + (e.h.qScore || 0), 0) / total : 0;
    const factExact = moyQ / 10;
    const factVit = tempsPrevu && tempsReel ? Math.min(1.2, tempsPrevu / tempsReel) : 1;
    const factVol = total ? Math.min(1, total / 10) : 0;
    const note = Math.round((factExact * 0.5 + (factVit / 1.2) * 0.25 + factVol * 0.25) * 100);
    const noteColor = note >= 75 ? 'var(--grn)' : note >= 50 ? 'var(--gold)' : 'var(--red)';
    return { nOk, nMid, nBad, total, tempsReel, tempsPrevu, moyQ, factExact, factVit, factVol, note, noteColor };
  }

  function statsWeekByDay(cards, week) {
    const byDay = {};
    week.forEach(d => { byDay[d] = { ok: 0, mid: 0, bad: 0, total: 0, sumQ: 0 }; });
    (cards || []).forEach(c => {
      (c.historique || []).forEach(h => {
        const d = h.date && h.date.substring(0, 10);
        if (!byDay[d]) return;
        byDay[d].total++;
        byDay[d].sumQ += (h.qScore || 0);
        if ((h.qScore || 0) >= 8) byDay[d].ok++;
        else if ((h.qScore || 0) >= 4) byDay[d].mid++;
        else byDay[d].bad++;
      });
    });
    return byDay;
  }

  function statsByMat(cards) {
    const matStats = {};
    (cards || []).forEach(c => {
      const k = c.mat || '?';
      if (!matStats[k]) matStats[k] = { total: 0, ok: 0, bad: 0, easeSum: 0, easeN: 0, cards: 0 };
      matStats[k].cards++;
      matStats[k].easeSum += c.ease || 2.5;
      matStats[k].easeN++;
      (c.historique || []).forEach(h => {
        matStats[k].total++;
        if ((h.qScore || 0) >= 8) matStats[k].ok++;
        if ((h.qScore || 0) < 4) matStats[k].bad++;
      });
    });
    return matStats;
  }

  function statsByStars(cards) {
    const by = {};
    for (let i = 1; i <= 5; i++) by[i] = { cards: 0, actif: 0, reservoir: 0, total: 0, ok: 0, bad: 0, easeSum: 0, easeN: 0 };
    (cards || []).forEach(c => {
      const imp = window.AnkiAlgoV2.getImportance(c);
      const bucket = by[imp] || by[3];
      bucket.cards++;
      if (c.statut === 'actif') bucket.actif++;
      else bucket.reservoir++;
      bucket.easeSum += c.ease || 2.5;
      bucket.easeN++;
      (c.historique || []).forEach(h => {
        bucket.total++;
        if ((h.qScore || 0) >= 8) bucket.ok++;
        if ((h.qScore || 0) < 4) bucket.bad++;
      });
    });
    return by;
  }

  function statsOverdueBundle(cards, today) {
    const ref = today || window.AnkiAlgoV2.todayISO();
    const actifs = (cards || []).filter(c => c && c.statut === 'actif');
    const overdue = actifs.filter(c => window.AnkiAlgoV2.isOverdue(c, ref));
    let sumDays = 0;
    let maxDays = 0;
    const buckets = { d1: 0, d2_3: 0, d4_7: 0, d8: 0 };
    overdue.forEach(c => {
      const due = c.dateProchaineRevision;
      const d = Math.max(1, window.AnkiAlgoV2.daysBetween(due, ref));
      sumDays += d;
      if (d > maxDays) maxDays = d;
      if (d <= 1) buckets.d1++;
      else if (d <= 3) buckets.d2_3++;
      else if (d <= 7) buckets.d4_7++;
      else buckets.d8++;
    });
    const n = overdue.length;
    return {
      count: n,
      actifTotal: actifs.length,
      sumDays,
      maxDays,
      avgDays: n ? sumDays / n : 0,
      buckets
    };
  }

  function fmtDaysLate(n) {
    const v = Math.round((n || 0) * 10) / 10;
    if (v === 0) return '0 j';
    if (v === 1) return '1 j';
    return (Number.isInteger(v) ? String(v) : v.toFixed(1).replace('.', ',')) + ' j';
  }

  function renderOverdueBlock(titleHtml, b) {
    const has = b.count > 0;
    const tone = has ? 'var(--red)' : 'var(--grn)';
    const pct = b.actifTotal ? Math.min(100, Math.round((b.count / b.actifTotal) * 100)) : 0;
    const bk = b.buckets || { d1: 0, d2_3: 0, d4_7: 0, d8: 0 };
    return `
      <div class="anki-stat-kind-pane">
        <h4 class="anki-stat-kind-title">${titleHtml}</h4>
        <div class="anki-stat-hero anki-stat-hero--compact">
          <div class="anki-stat-note" style="color:${tone};">${b.count}</div>
          <div class="anki-mut">${has ? 'carte(s) en retard' : 'Aucune carte en retard'}</div>
        </div>
        <div class="anki-stat-bars">
          <div class="anki-stat-bar-row">
            <span class="anki-stat-lbl">Sur actives</span>
            <div class="anki-stat-bar-bg"><div class="anki-stat-bar-fill" style="width:${pct}%;background:var(--red);"></div></div>
            <span class="anki-stat-val">${b.count}/${b.actifTotal}</span>
          </div>
        </div>
        <div class="anki-stat-grid">
          <div class="kpi"><div class="kpi-n" style="color:${tone};">${fmtDaysLate(b.avgDays)}</div><div class="kpi-l">Retard moyen</div></div>
          <div class="kpi"><div class="kpi-n" style="color:${tone};">${fmtDaysLate(b.maxDays)}</div><div class="kpi-l">Plus long</div></div>
          <div class="kpi"><div class="kpi-n">${fmtDaysLate(b.sumDays)}</div><div class="kpi-l">Cumul (j·cartes)</div></div>
          <div class="kpi"><div class="kpi-n anki-mut">${b.actifTotal}</div><div class="kpi-l">Actives</div></div>
        </div>
        ${has ? `
        <div class="anki-stat-overdue-buckets anki-mut" style="font-size:11px;margin-top:10px;display:flex;flex-wrap:wrap;gap:8px 14px;">
          <span><b style="color:var(--txt);">${bk.d1}</b> · 1 j</span>
          <span><b style="color:var(--txt);">${bk.d2_3}</b> · 2–3 j</span>
          <span><b style="color:var(--txt);">${bk.d4_7}</b> · 4–7 j</span>
          <span><b style="color:var(--txt);">${bk.d8}</b> · ≥8 j</span>
        </div>` : ''}
      </div>`;
  }

  function renderTodayEfficacyBlock(titleHtml, b, emptyHint) {
    return `
      <div class="anki-stat-kind-pane">
        <h4 class="anki-stat-kind-title">${titleHtml}</h4>
        <div class="anki-stat-hero anki-stat-hero--compact">
          <div class="anki-stat-note" style="color:${b.noteColor};">${b.total ? b.note + '/100' : '—'}</div>
          <div class="anki-mut">${b.total ? "Note d&apos;efficacité" : (emptyHint || "Aucune révision aujourd&apos;hui")}</div>
        </div>
        <div class="anki-stat-bars">
          <div class="anki-stat-bar-row">
            <span class="anki-stat-lbl">Exactitude</span>
            <div class="anki-stat-bar-bg"><div class="anki-stat-bar-fill" style="width:${b.factExact * 100}%;background:var(--grn);"></div></div>
            <span class="anki-stat-val">${(b.factExact * 100).toFixed(0)}%</span>
          </div>
          <div class="anki-stat-bar-row">
            <span class="anki-stat-lbl">Vitesse</span>
            <div class="anki-stat-bar-bg"><div class="anki-stat-bar-fill" style="width:${Math.min(100, (b.factVit / 1.2) * 100)}%;background:var(--acc);"></div></div>
            <span class="anki-stat-val">${(b.factVit * 100).toFixed(0)}%</span>
          </div>
          <div class="anki-stat-bar-row">
            <span class="anki-stat-lbl">Volume</span>
            <div class="anki-stat-bar-bg"><div class="anki-stat-bar-fill" style="width:${b.factVol * 100}%;background:var(--gold);"></div></div>
            <span class="anki-stat-val">${b.total}/10</span>
          </div>
        </div>
        <div class="anki-stat-grid">
          <div class="kpi"><div class="kpi-n" style="color:var(--grn);">${b.nOk}</div><div class="kpi-l">Parfait ≥8</div></div>
          <div class="kpi"><div class="kpi-n" style="color:var(--gold);">${b.nMid}</div><div class="kpi-l">Étourderie 4-7</div></div>
          <div class="kpi"><div class="kpi-n" style="color:var(--red);">${b.nBad}</div><div class="kpi-l">Blocage &lt;4</div></div>
          <div class="kpi"><div class="kpi-n">${window.AnkiAlgoV2.fmtDur(b.tempsReel)}</div><div class="kpi-l">Temps réel</div></div>
          <div class="kpi"><div class="kpi-n anki-mut">${window.AnkiAlgoV2.fmtDur(b.tempsPrevu)}</div><div class="kpi-l">Temps prévu</div></div>
        </div>
        <details class="anki-stat-details">
          <summary class="anki-mut" style="cursor:pointer;font-size:12px;">${window.iconLabel('scale', 'Calcul de la note')}</summary>
          <pre class="anki-formula" style="white-space:pre-wrap;font-size:11px;">note = 50% × exactitude(moyQ/10) + 25% × vitesse(prévu/réel, max 1.2) + 25% × volume(min(1, n/10))
moyQ = ${b.moyQ.toFixed(1)} · prévu/réel = ${b.tempsPrevu && b.tempsReel ? (b.tempsPrevu / b.tempsReel).toFixed(2) : '—'} · n = ${b.total}</pre>
        </details>
      </div>`;
  }

  function renderMatStatsTable(matStats) {
    const keys = Object.keys(matStats);
    if (!keys.length) return '<p class="anki-mut" style="font-size:12px;">Aucune donnée.</p>';
    return `
      <table class="anki-diag-table">
        <thead><tr><th>Matière</th><th>Cartes</th><th>Révisions</th><th>${window.iconHtml('check', 14, 'eval-good')}</th><th>${window.iconHtml('circle-x', 14, 'eval-bad')}</th><th>Ease moy.</th></tr></thead>
        <tbody>
          ${keys.map(k => {
            const m = mat(k);
            const s = matStats[k];
            const easeMoy = (s.easeSum / Math.max(1, s.easeN)).toFixed(2);
            const easeCol = parseFloat(easeMoy) < 2.0 ? 'var(--red)' : parseFloat(easeMoy) < 2.4 ? 'var(--gold)' : 'var(--grn)';
            return `<tr>
              <td><span class="anki-q-mat" style="background:${m.color};">${esc(m.label)}</span> ${esc(m.name)}</td>
              <td>${s.cards}</td>
              <td>${s.total}</td>
              <td>${s.ok}</td>
              <td>${s.bad}</td>
              <td style="color:${easeCol};font-weight:700;">${easeMoy}</td>
            </tr>`;
          }).join('')}
        </tbody>
      </table>`;
  }

  function renderStarStatsTable(starStats) {
    return `
      <table class="anki-diag-table">
        <thead><tr><th>Importance</th><th>Cartes</th><th>Actives</th><th>Réservoir</th><th>Révisions</th><th>${window.iconHtml('check', 14, 'eval-good')}</th><th>${window.iconHtml('circle-x', 14, 'eval-bad')}</th><th>Ease moy.</th></tr></thead>
        <tbody>
          ${[5, 4, 3, 2, 1].map(imp => {
            const s = starStats[imp];
            const easeMoy = s.easeN ? (s.easeSum / s.easeN).toFixed(2) : '—';
            const starsHtml = typeof window.importanceLabel === 'function'
              ? window.importanceLabel(imp)
              : (imp + '★');
            return `<tr>
              <td>${starsHtml}</td>
              <td>${s.cards}</td>
              <td>${s.actif}</td>
              <td>${s.reservoir}</td>
              <td>${s.total}</td>
              <td>${s.ok}</td>
              <td>${s.bad}</td>
              <td>${easeMoy}</td>
            </tr>`;
          }).join('')}
        </tbody>
      </table>`;
  }

  function viewStats() {
    const today = window.AnkiAlgoV2.todayISO();
    const exos = ankAllCards().filter(c => !isDevoirCard(c));
    const mains = exos.filter(c => isMainCard(c) || (!isQuickCard(c) && !isDevoirCard(c)));
    const quicks = exos.filter(c => isQuickCard(c));
    const week = Array.from({ length: 7 }, (_, i) => window.AnkiAlgoV2.addDays(today, -6 + i));
    const statsX = statsCollect(mains, today, week);
    const statsY = statsCollect(quicks, today, week);
    const bx = statsX.today;
    const by = statsY.today;
    const weekX = statsX.week;
    const weekY = statsY.week;
    const matX = statsX.mat;
    const matY = statsY.mat;
    const starX = statsX.stars;
    const starY = statsY.stars;
    const lateX = statsOverdueBundle(mains, today);
    const lateY = statsOverdueBundle(quicks, today);
    const badgeX = window.cardTypeBadgeHtml ? window.cardTypeBadgeHtml('main') : 'X-';
    const badgeY = window.cardTypeBadgeHtml ? window.cardTypeBadgeHtml('quick') : 'Y-';

    return `
      <p class="anki-mut anki-stat-intro">Les cartes <b>X-</b> (Synchrotron) et <b>Y-</b> (Rapide) sont séparées : algos, rythme et usage différents.</p>

      <div class="anki-card-block">
        <h3>${window.iconLabel('alert-triangle', 'Retard actuel')}</h3>
        <p class="anki-mut" style="font-size:11px;margin-bottom:10px;">Cartes <b>actives</b> dont la date due est passée. Le cumul compte chaque jour de retard par carte (ex. 3 cartes à 2 j = 6 j·cartes).</p>
        <div class="anki-stat-kind-grid">
          ${renderOverdueBlock(badgeX + ' <span>Principales X-</span>', lateX)}
          ${renderOverdueBlock(badgeY + ' <span>Rapides Y-</span>', lateY)}
        </div>
      </div>

      <div class="anki-card-block">
        <h3>${window.iconLabel('bar-chart', 'Efficacité du jour')}</h3>
        <div class="anki-stat-kind-grid">
          ${renderTodayEfficacyBlock(badgeX + ' <span>Principales X-</span>', bx, 'Aucune X- révisée aujourd’hui')}
          ${renderTodayEfficacyBlock(badgeY + ' <span>Rapides Y-</span>', by, 'Aucune Y- révisée aujourd’hui')}
        </div>
      </div>

      <div class="anki-card-block">
        <h3>${window.iconLabel('trending-up', 'Évolution sur 7 jours')}</h3>
        <div class="anki-stat-kind-grid">
          <div class="anki-stat-kind-pane">
            <h4 class="anki-stat-kind-title">${badgeX} Principales X-</h4>
            <p class="anki-mut" style="font-size:11px;margin-bottom:8px;">Volume / jour + qualité moy. (0–10).</p>
            ${renderStatsCurve(week, weekX)}
          </div>
          <div class="anki-stat-kind-pane">
            <h4 class="anki-stat-kind-title">${badgeY} Rapides Y-</h4>
            <p class="anki-mut" style="font-size:11px;margin-bottom:8px;">Volume / jour + qualité moy. (0–10).</p>
            ${renderStatsCurve(week, weekY)}
          </div>
        </div>
      </div>

      <div class="anki-card-block">
        <h3>${window.iconLabel('target', 'Par matière')}</h3>
        <div class="anki-stat-kind-grid">
          <div class="anki-stat-kind-pane">
            <h4 class="anki-stat-kind-title">${badgeX} Principales X-</h4>
            ${renderMatStatsTable(matX)}
          </div>
          <div class="anki-stat-kind-pane">
            <h4 class="anki-stat-kind-title">${badgeY} Rapides Y-</h4>
            ${renderMatStatsTable(matY)}
          </div>
        </div>
        <p class="anki-mut" style="font-size:11px;margin-top:8px;">Ease faible (rouge) = matière où tu galères → la carte monte via le terme « difficulté » du score <code>prio</code>.</p>
      </div>

      <div class="anki-card-block">
        <h3>${window.iconLabel('star', 'Par importance (étoiles)')}</h3>
        <p class="anki-mut" style="font-size:11px;margin-bottom:10px;">Répartition du stock et des révisions selon le nombre d’étoiles — utile pour voir si tes ★5 ne monopolisent pas le rythme.</p>
        <div class="anki-stat-kind-grid">
          <div class="anki-stat-kind-pane">
            <h4 class="anki-stat-kind-title">${badgeX} Principales X-</h4>
            ${renderStarStatsTable(starX)}
          </div>
          <div class="anki-stat-kind-pane">
            <h4 class="anki-stat-kind-title">${badgeY} Rapides Y-</h4>
            ${renderStarStatsTable(starY)}
          </div>
        </div>
      </div>
    `;
  }


  // ====== VUE RÉGLAGES ======
  function viewSettings() {
    const st = window.D.settings || {};
    if (!st.ankiCoefs) st.ankiCoefs = Object.assign({}, window.AnkiAlgoV2.DEFAULT_COEFS);
    // Migrer anciens paliers Y- → paliers X- si besoin
    if (!st.ankiMainStarSteps) {
      st.ankiMainStarSteps = JSON.parse(JSON.stringify(
        st.ankiQuickStarSteps || window.AnkiAlgoV2.DEFAULT_MAIN_STAR_STEPS
      ));
    }
    const C = st.ankiCoefs;
    window.AnkiAlgoV2.ensureProfiles();

    const coefRow = (k, label, step) => `
      <div class="anki-set-row">
        <label>${label} <code class="anki-mut">${k}</code></label>
        <input type="number" class="fi" step="${step || 0.1}" value="${C[k]}" onchange="window.D.settings.ankiCoefs.${k}=parseFloat(this.value)||0;window.save();window.renderAnkiV2();">
      </div>
    `;

    const mainStarHtml = [1, 2, 3, 4, 5].map(function (stars) {
      const p = st.ankiMainStarSteps[stars] || st.ankiMainStarSteps[String(stars)] || window.AnkiAlgoV2.DEFAULT_MAIN_STAR_STEPS[stars];
      return `
        <div class="anki-prof">
          <div class="anki-prof-hdr"><strong>${window.importanceLabel(stars)}</strong><span class="anki-mut">X- · principale</span></div>
          <label class="anki-mut" style="font-size:11px;">Étapes (jours)</label>
          <input class="fi" id="mstar_${stars}_steps" value="${(p.steps || []).join(', ')}" oninput="window.ankiV2SaveMainStar(${stars})">
          <label class="anki-mut" style="font-size:11px;">Ease initiale</label>
          <input class="fi" type="number" step="0.1" min="1.3" max="3.0" id="mstar_${stars}_ease" value="${p.ease}" oninput="window.ankiV2SaveMainStar(${stars})">
        </div>
      `;
    }).join('');

    const profilesManageHtml = window.AnkiAlgoV2.listProfiles().map(function (k) {
      const p = window.AnkiAlgoV2.getProfile(k);
      const protectedProf = k === 'COURS';
      return `
        <div class="anki-prof-row" data-prof="${esc(k)}">
          <code class="anki-mut anki-prof-code">${esc(k)}</code>
          <input class="fi anki-prof-label-inp" id="prof_lbl_${esc(k)}" value="${esc(p.label || k)}"
            onchange="window.ankiV2RenameProfile('${esc(k)}', this.value)"
            onkeydown="if(event.key==='Enter'){event.preventDefault();this.blur();}">
          ${protectedProf
            ? '<span class="anki-mut" style="font-size:11px;white-space:nowrap;">fallback</span>'
            : `<button type="button" class="mdel" title="Supprimer" onclick="window.ankiV2DeleteProfile('${esc(k)}')">${window.iconHtml('x', 14, 'icon-sm')}</button>`}
        </div>`;
    }).join('');

    const qDef = st.ankiQuickDefaultSteps || window.AnkiAlgoV2.DEFAULT_QUICK_STEPS;
    const av2 = window.AnkiAlgoV2.getSettings();
    return `
      <div class="anki-card-block" style="border:1px solid var(--gold);">
        <h3>${window.iconLabel('dna', 'Algorithme Synchrotron')}</h3>
        <p class="anki-mut" style="font-size:12px;">Horizon de révision · fenêtres ★ · avance si budget large (pas de quota forcé les soirs DM).</p>
        <div class="anki-set-row">
          <label>Horizon (1 an redouble / 2 ans cycle)</label>
          <select class="fi" onchange="window.D.settings.algoV2=window.D.settings.algoV2||{};window.D.settings.algoV2.horizon=this.value;window.save();window.renderAnkiV2();">
            <option value="1y" ${av2.horizon === '1y' ? 'selected' : ''}>1 an (resserré)</option>
            <option value="2y" ${av2.horizon === '2y' ? 'selected' : ''}>2 ans (cycle complet)</option>
          </select>
        </div>
        <div class="anki-set-row">
          <label>Durée session par défaut (min)</label>
          <input type="number" class="fi" min="5" max="300" step="5" value="${av2.sessionMinDefault || st.ankiSessionMin || 90}" onchange="window.ankiV2ApplySessionMinSetting(this.value)">
          <p class="anki-mut" style="font-size:11px;margin-top:4px;">Même réglage que la barre « Durée session » en haut du Synchrotron (max 5 h).</p>
        </div>
        <div class="anki-set-row">
          <label>Intervalle max de répétition (jours)</label>
          <input type="number" class="fi" data-testid="input-max-interval" min="7" max="730" step="1" value="${st.ankiMaxIntervalDays != null ? st.ankiMaxIntervalDays : (window.AnkiAlgoV2.DEFAULT_MAX_INTERVAL_DAYS || 180)}" onchange="window.ankiV2SetMaxIntervalDays(this.value)">
          <p class="anki-mut" style="font-size:11px;margin-top:4px;">Plafond après les paliers (X- et Y-) : l’écart entre deux révisions ne dépasse pas cette valeur (défaut 180 j). Adapte selon ta période (concours, semestre…).</p>
        </div>
        <label class="anki-check-row">
          <input type="checkbox" ${av2.pullForward !== false ? 'checked' : ''} onchange="window.D.settings.algoV2=window.D.settings.algoV2||{};window.D.settings.algoV2.pullForward=this.checked;window.save();window.renderAnkiV2();">
          <span>Avancer des cartes « bientôt due » si la session a du budget (soirées longues)</span>
        </label>
      </div>

      <div class="anki-card-block">
        <h3>Maintenance / Tests</h3>
        <p class="anki-mut" style="font-size:12px;">Outil de test / démo uniquement. Les dates dues ne sont plus recalées automatiquement à l’ouverture — les retards restent visibles dans la file.</p>
        <button type="button" class="bs" onclick="window.ankiV2RecalDates()">${window.iconLabel('calendar', "Recaler toutes les dates sur aujourd'hui")}</button>
      </div>

      <div class="anki-card-block">
        <h3>Session</h3>
        <div class="anki-set-row">
          <label>Nouvelles cartes / session</label>
          <p class="anki-mut" style="font-size:12px;margin:0;">Désactivé : les cartes du <b>Réservoir</b> n’entrent jamais seules dans la session. Active-les depuis l’onglet Réservoir (ou choisis « Actif » à la création).</p>
        </div>
        <div class="anki-set-row">
          <label>Charge max / jour (min)</label>
          <input type="number" class="fi" min="15" max="240" value="${st.ankiMaxPerDay || 75}" onchange="window.D.settings.ankiMaxPerDay=parseInt(this.value)||75;window.save();">
        </div>
        <div class="anki-set-row">
          <label>Max cartes Rapide (Y-) par session</label>
          <input type="number" class="fi" min="0" max="200" value="${st.ankiMaxAnglaisFill != null ? st.ankiMaxAnglaisFill : 5}" onchange="window.ankiV2SetMaxQuickFill(this.value)">
          <p class="anki-mut" style="font-size:11px;margin-top:4px;">Plafond de petites cartes tissées dans la session Synchrotron (0 = aucune). Même réglage que « Max Rapide » en haut du Cockpit.</p>
        </div>
        <div class="anki-set-row">
          <label>Marge budget de session <code class="anki-mut">margeBudget</code> (0.5–1.0, défaut 0.92)</label>
          <input type="number" class="fi" data-testid="input-marge-budget" min="0.5" max="1.0" step="0.01" value="${st.margeBudget != null ? st.margeBudget : 0.92}" onchange="window.D.settings.margeBudget=Math.max(0.5,Math.min(1.0,parseFloat(this.value)||0.92));window.save();window.renderAnkiV2();">
        </div>
        <p class="anki-mut" style="font-size:11px;">Exemple : 0.85 → la session se limite à 85% du temps demandé pour garder de la marge.</p>
      </div>

      <div class="anki-card-block">
        <h3>${window.iconLabel('zap', 'Ease élastique (anti-Ease Hell)')}</h3>
        <p class="anki-mut" style="font-size:12px;">En cas d'échec (qScore ≤ seuil), l'ease baisse de <code>EASE_DROP_FAIL</code>. Le flag <code>_blocageActif</code> remonte la carte via le score <b>prio</b> jusqu'à validation.</p>
        <div class="anki-set-row">
          <label>Baisse de l'ease en cas d'échec <code class="anki-mut">EASE_DROP_FAIL</code></label>
          <input type="number" class="fi" data-testid="input-ease-drop" min="0" max="0.5" step="0.01" value="${C.EASE_DROP_FAIL != null ? C.EASE_DROP_FAIL : 0.20}" onchange="window.D.settings.ankiCoefs.EASE_DROP_FAIL=parseFloat(this.value)||0.20;window.save();window.renderAnkiV2();">
        </div>
        <div class="anki-set-row">
          <label>qScore qui déclenche le boost de blocage <code class="anki-mut">BLOCAGE_QSCORE_TRIGGER</code></label>
          <input type="number" class="fi" data-testid="input-bloc-trigger" min="0" max="10" step="1" value="${C.BLOCAGE_QSCORE_TRIGGER != null ? C.BLOCAGE_QSCORE_TRIGGER : 3}" onchange="window.D.settings.ankiCoefs.BLOCAGE_QSCORE_TRIGGER=parseInt(this.value);window.save();window.renderAnkiV2();">
        </div>
        <div class="anki-set-row">
          <label>qScore qui lève le blocage <code class="anki-mut">BLOCAGE_QSCORE_VALIDATE</code></label>
          <input type="number" class="fi" data-testid="input-bloc-validate" min="1" max="10" step="1" value="${C.BLOCAGE_QSCORE_VALIDATE != null ? C.BLOCAGE_QSCORE_VALIDATE : 8}" onchange="window.D.settings.ankiCoefs.BLOCAGE_QSCORE_VALIDATE=parseInt(this.value);window.save();window.renderAnkiV2();">
        </div>
        <div class="anki-set-row">
          <label>Timeout : nb max de révisions sous blocage avant libération auto <code class="anki-mut">BLOCAGE_TIMEOUT_REV</code></label>
          <input type="number" class="fi" data-testid="input-bloc-timeout" min="1" max="50" step="1" value="${C.BLOCAGE_TIMEOUT_REV != null ? C.BLOCAGE_TIMEOUT_REV : 5}" onchange="window.D.settings.ankiCoefs.BLOCAGE_TIMEOUT_REV=parseInt(this.value);window.save();window.renderAnkiV2();">
        </div>
        <div class="anki-set-row">
          <label>Ease "virtuelle" pendant le boost <code class="anki-mut">BLOCAGE_BOOST_EASE_VAL</code></label>
          <input type="number" class="fi" min="1.3" max="3.0" step="0.05" value="${C.BLOCAGE_BOOST_EASE_VAL != null ? C.BLOCAGE_BOOST_EASE_VAL : 1.3}" onchange="window.D.settings.ankiCoefs.BLOCAGE_BOOST_EASE_VAL=parseFloat(this.value)||1.3;window.save();window.renderAnkiV2();">
        </div>
      </div>

      <div class="anki-card-block">
        <h3>${window.iconLabel('tag', 'Profils de cartes')}</h3>
        <p class="anki-mut" style="font-size:12px;">Étiquettes pour filtrer et classer (X- / W-). Le rythme des X- reste piloté par les <b>★</b> ci-dessous — pas par le profil. Renomme, ajoute ou supprime comme les matières Base Doc (le code interne reste stable pour les cartes déjà liées).</p>
        <div class="anki-prof-list">${profilesManageHtml}</div>
        <div class="anki-set-row" style="margin-top:12px;display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
          <input class="fi" id="ankiNewProfLabel" placeholder="Nom du nouveau profil" style="flex:1;min-width:160px;" onkeydown="if(event.key==='Enter'){event.preventDefault();window.ankiV2AddProfile();}">
          <button type="button" class="bp" onclick="window.ankiV2AddProfile()">${window.iconLabel('plus', 'Ajouter')}</button>
          <button type="button" class="bs" onclick="window.ankiV2ResetProfiles()">${window.iconLabel('refresh-cw', 'Profils par défaut')}</button>
        </div>
      </div>

      <div class="anki-card-block">
        <h3>${window.iconLabel('star', 'Importance — fenêtres de révision (X-)')}</h3>
        <p class="anki-mut" style="font-size:12px;">Chaque carte X- a 1 à 5★. En phase <b>mature</b>, l'étoile fixe <b>quand s'ouvre la fenêtre</b> et sa <b>largeur</b> — même modèle que la carte mentale. Les <b>W-</b> restent calendaires (date limite).</p>
        ${window.AnkiAlgoV2.renderStarWindowsEditor({ idPrefix: 'setSw' })}
      </div>

      <div class="anki-card-block">
        <h3>${window.iconLabel('star', 'Cartes principales (X-) — intervalles par ★')}</h3>
        <p class="anki-mut">Chaque carte X- suit le palier SM-2 de son nombre d'étoiles (★1–2 annexes plus larges · ★3–5 plus serrés et écartés). Étapes ★3+ <b>≥ 2 jours</b>. Après <b>5 réussites</b> (+ ease ≥ 2,4) → phase mature / fenêtres ★. Ease initiale 2,5 pour tous.</p>
        <div class="anki-prof-grid">${mainStarHtml}</div>
        <button class="bs" onclick="window.ankiV2ResetMainStarSteps()" style="margin-top:10px;">${window.iconLabel('refresh-cw', 'Intervalles par défaut')}</button>
      </div>

      <div class="anki-card-block">
        <h3>${window.iconLabel('zap', 'Cartes rapides (Y-) — palier unique')}</h3>
        <p class="anki-mut">Style Anki vocabulaire : paliers fixes puis × ease. L’écart est plafonné par l’<b>intervalle max</b> (Réglages → Algorithme Synchrotron).</p>
        <div class="anki-set-row">
          <label>Étapes (jours)</label>
          <input class="fi" id="qdef_steps" value="${(qDef.steps || []).join(', ')}" oninput="window.ankiV2SaveQuickDefaultSteps()">
        </div>
        <div class="anki-set-row">
          <label>Ease initiale</label>
          <input class="fi" type="number" step="0.1" min="1.3" max="3.0" id="qdef_ease" value="${qDef.ease != null ? qDef.ease : 2.3}" oninput="window.ankiV2SaveQuickDefaultSteps()">
        </div>
        <button class="bs" onclick="window.ankiV2ResetQuickDefaultSteps()" style="margin-top:8px;">${window.iconLabel('refresh-cw', 'Palier par défaut')}</button>
      </div>

      <div class="anki-card-block">
        <h3>Auto-évaluation</h3>
        <div class="anki-set-row">
          <label>Afficher le slider 1-10 (cartes X seulement)</label>
          <input type="checkbox" ${st.ankiShowSlider !== false ? 'checked' : ''} onchange="window.D.settings.ankiShowSlider=this.checked;window.save();">
        </div>
        <p class="anki-mut" style="font-size:12px;">Boutons 3-niveaux toujours visibles. Slider 1-10 en complément pour granularité (X- uniquement).</p>
      </div>
    `;
  }
  window.ankiV2SaveMainStar = function (stars) {
    const k = Math.max(1, Math.min(5, parseInt(stars, 10) || 3));
    const stepsRaw = $("mstar_" + k + "_steps").value;
    const easeRaw = parseFloat($("mstar_" + k + "_ease").value);
    const steps = stepsRaw.split(",").map(s => parseInt(s.trim(), 10)).filter(n => !isNaN(n) && n >= 1);
    if (!window.D.settings.ankiMainStarSteps) window.D.settings.ankiMainStarSteps = {};
    const def = window.AnkiAlgoV2.DEFAULT_MAIN_STAR_STEPS[k] || window.AnkiAlgoV2.DEFAULT_MAIN_STAR_STEPS[3];
    window.D.settings.ankiMainStarSteps[k] = {
      steps: steps.length ? steps : def.steps,
      ease: isNaN(easeRaw) ? def.ease : Math.max(1.3, Math.min(3.0, easeRaw)),
      label: def.label
    };
    window.save();
  };
  window.ankiV2RenameProfile = function (key, label) {
    if (typeof window.refuseSecondaryFullMutation === 'function'
        && window.refuseSecondaryFullMutation('Appareil secondaire : modification des profils indisponible.')) {
      return;
    }
    if (!window.AnkiAlgoV2.renameProfile(key, label)) {
      if (typeof window.sysAlert === 'function') window.sysAlert('Le nom du profil ne peut pas être vide.', 'Profils');
      window.renderAnkiV2();
      return;
    }
    window.save();
  };
  window.ankiV2AddProfile = function () {
    if (typeof window.refuseSecondaryFullMutation === 'function'
        && window.refuseSecondaryFullMutation('Appareil secondaire : modification des profils indisponible.')) {
      return;
    }
    const inp = $("ankiNewProfLabel");
    const label = inp ? String(inp.value || '').trim() : '';
    if (!label) {
      if (typeof window.showInlineError === 'function' && inp) window.showInlineError(inp, 'Indique un nom.');
      else if (typeof window.sysAlert === 'function') window.sysAlert('Indique un nom pour le nouveau profil.', 'Profils');
      return;
    }
    const key = window.AnkiAlgoV2.addProfile(label);
    if (!key) return;
    if (inp) inp.value = '';
    window.save();
    window.renderAnkiV2();
  };
  window.ankiV2DeleteProfile = function (key) {
    if (typeof window.refuseSecondaryFullMutation === 'function'
        && window.refuseSecondaryFullMutation('Appareil secondaire : modification des profils indisponible.')) {
      return;
    }
    const p = window.AnkiAlgoV2.getProfile(key);
    const go = function () {
      const res = window.AnkiAlgoV2.deleteProfile(key);
      if (!res || !res.ok) {
        if (typeof window.sysAlert === 'function') {
          window.sysAlert((res && res.error) || 'Suppression impossible.', 'Profils');
        }
        return;
      }
      window.save();
      window.renderAnkiV2();
    };
    const msg = resCountMsg(key, p && p.label);
    if (typeof window.sysConfirm === 'function') {
      window.sysConfirm(msg, go, 'Supprimer le profil');
    } else {
      go();
    }
  };
  function resCountMsg(key, label) {
    const all = window.AnkiAlgoV2.allCards
      ? window.AnkiAlgoV2.allCards(window.D)
      : (window.D.exercices || []).concat(window.D.devoirs || []);
    const n = all.filter(c => (c.profil || 'COURS') === key).length;
    const lab = label || key;
    if (n) {
      return `Supprimer « ${lab} » ? ${n} carte(s) passeront sur le profil Cours.`;
    }
    return `Supprimer le profil « ${lab} » ?`;
  }
  window.ankiV2ResetProfiles = function () {
    if (typeof window.refuseSecondaryFullMutation === 'function'
        && window.refuseSecondaryFullMutation('Appareil secondaire : modification des profils indisponible.')) {
      return;
    }
    const go = function () {
      window.AnkiAlgoV2.resetProfiles();
      window.save();
      window.renderAnkiV2();
    };
    if (typeof window.sysConfirm === 'function') {
      window.sysConfirm(
        'Réinitialiser les profils (Cours, Exo, Formule, Anglais) ? Les cartes sur un profil perso repasseront sur Cours.',
        go,
        'Profils par défaut'
      );
    } else {
      go();
    }
  };
  window.ankiV2ResetMainStarSteps = function () {
    window.D.settings.ankiMainStarSteps = JSON.parse(JSON.stringify(window.AnkiAlgoV2.DEFAULT_MAIN_STAR_STEPS));
    window.save(); renderActiveView();
  };
  window.ankiV2SaveQuickDefaultSteps = function () {
    const stepsRaw = ($("qdef_steps") && $("qdef_steps").value) || '';
    const easeRaw = parseFloat($("qdef_ease") && $("qdef_ease").value);
    const steps = stepsRaw.split(",").map(s => parseInt(s.trim(), 10)).filter(n => !isNaN(n) && n >= 1);
    const def = window.AnkiAlgoV2.DEFAULT_QUICK_STEPS;
    window.D.settings.ankiQuickDefaultSteps = {
      steps: steps.length ? steps : def.steps.slice(),
      ease: isNaN(easeRaw) ? def.ease : Math.max(1.3, Math.min(3.0, easeRaw)),
      label: def.label
    };
    window.save();
  };
  window.ankiV2ResetQuickDefaultSteps = function () {
    window.D.settings.ankiQuickDefaultSteps = JSON.parse(JSON.stringify(window.AnkiAlgoV2.DEFAULT_QUICK_STEPS));
    window.save(); renderActiveView();
  };
  // Compat anciens boutons réglages
  window.ankiV2SaveQuickStar = window.ankiV2SaveMainStar;
  window.ankiV2ResetQuickStarSteps = window.ankiV2ResetMainStarSteps;

  window.ankiV2RecalDates = function () {
    if (typeof window.refuseSecondaryFullMutation === 'function'
        && window.refuseSecondaryFullMutation('Appareil secondaire : recalage de dates indisponible.')) {
      return;
    }
    const go = function () {
      const today = window.AnkiAlgoV2.todayISO();
      let n = 0;
      const all = window.AnkiAlgoV2.allCards
        ? window.AnkiAlgoV2.allCards(window.D)
        : (window.D.exercices || []).concat(window.D.devoirs || []);
      all.forEach(c => {
        if (c.statut !== 'actif') return;
        if (!c.dateProchaineRevision || c.dateProchaineRevision < today) {
          c.dateProchaineRevision = today;
          n++;
        }
      });
      window.AnkiAlgoV2.log("recal-dates", { n });
      window.save();
      window.sysAlert(`${n} carte(s) recalée(s) sur aujourd'hui (${today}).`, "Dates recalées");
      window.renderAnkiV2();
    };
    if (typeof window.sysConfirm === 'function') {
      window.sysConfirm(
        "Recaler toutes les cartes actives en retard (ou sans date) sur aujourd’hui ?\nRéservé aux tests / données démo.",
        go,
        "Maintenance / Tests"
      );
    } else {
      go();
    }
  };

  window.ankiV2RebuildPieces = function () {
    if (typeof window.refuseSecondaryFullMutation === 'function'
        && window.refuseSecondaryFullMutation('Appareil secondaire : nettoyage devoirs indisponible.')) {
      return;
    }
    // Compat : le découpage a été retiré — purge legacy uniquement.
    if (typeof window.migrateDevoirsLegacy === 'function') window.migrateDevoirsLegacy();
    Promise.resolve(window.save()).then(function () {
      if (typeof window.sysAlert === 'function') {
        window.sysAlert('Découpage retiré : les devoirs se gèrent dans l’onglet Agenda (liste simple).', 'Agenda');
      }
      if (typeof window.showTab === 'function') window.showTab('agenda');
    });
  };

  function sessionRemainingCount() {
    if (S.current) return S.queue.length + 1;
    return S.queue ? S.queue.length : 0;
  }

  function flashAnkiBtn(testId) {
    requestAnimationFrame(() => {
      const btn = document.querySelector(`[data-testid="${testId}"]`);
      if (!btn) return;
      btn.classList.remove('anki-btn-conflict-flash');
      void btn.offsetWidth;
      btn.classList.add('anki-btn-conflict-flash');
      setTimeout(() => btn.classList.remove('anki-btn-conflict-flash'), 2000);
    });
  }

  function promptSessionConflict(testId) {
    flashAnkiBtn(testId);
    const n = sessionRemainingCount();
    window.sysConfirm(
      `Une session est déjà en cours (<b>${n} carte(s)</b> restante(s)).<br><br>` +
      `<b>Confirmer</b> → reprendre cette session<br>` +
      `<b>Annuler</b> → rester ici (la session en cours n’est pas abandonnée)`,
      () => window.ankiV2ResumeSession(),
      'Session déjà en cours'
    );
  }

  function clearSessionStateForNew() {
    if (S.chronoInt) clearInterval(S.chronoInt);
    S.chronoInt = null;
    S.chronoRunning = false;
    S.current = null;
    S.queue = [];
    S.stats = { ok: 0, mid: 0, bad: 0, total: 0 };
    S.showAnswer = false;
    S.faceSwapById = Object.create(null);
    S.dernierExerciceModifie = null;
    S.sessionGeneree = false;
    clearPersistedSession();
    setSessionOverlayLock(false);
    const ov = $("ovAnkiSession");
    if (ov) ov.classList.add("hidden");
    renderSyncSessionDock();
  }

  // ====== SESSION ======
  // v4: persistance de la session dans D.sessionEnCoursV2 pour survivre aux changements
  // d'onglet et au refresh du navigateur.
  function buildSessionPlan() {
    return computeCockpitPlan();
  }
  function persistSession() {
    if (!window.D) return Promise.resolve();
    window.D.sessionEnCoursV2 = {
      queueIds:     S.queue.map(c => c.id),
      currentId:    S.current ? S.current.id : null,
      stats:        Object.assign({}, S.stats),
      mode:         S.mode,
      generatedAt:  new Date().toISOString(),
      manualOrder:  S.manualOrder ? S.manualOrder.slice() : null,
      selectedIds:  getSelectedIds(),
      selectionOrder: S.selectionOrder.slice(),
      pinnedIds: Array.from(S.pinnedIds),
      excludedIds: Array.from(S.excludedIds),
      cockpitMode: S.cockpitMode,
      showAnswer:   !!S.showAnswer,
      faceSwapById: S.faceSwapById ? Object.assign({}, S.faceSwapById) : {},
      chronoElapsed: S.chronoElapsed || 0,
      sliderValue:  S.sliderValue,
      sessionTempsManuel: S.sessionTempsManuel,
      practiceNoSrs: !!S.practiceNoSrs,
      sessionUI:    S.sessionUI || 'full'
    };
    // waitCloud:false : la carte suivante ne doit pas attendre le sync ~393 Ko
    // (régression Safari long-polling : 5–6 s / note). Cloud continue en file.
    if (typeof window.save !== 'function') return Promise.resolve();
    return Promise.resolve(window.save({ waitCloud: false }));
  }
  function clearPersistedSession() {
    S.practiceNoSrs = false;
    if (window.D) {
      delete window.D.sessionEnCoursV2;
      window.save();
    }
  }
  // À chaque renderAnki : si une session est persistée mais que S.queue est vide
  // (cas refresh), on prépare la "Reprendre" sans réafficher l'overlay tant que
  // l'utilisateur ne clique pas dessus.
  function restoreSessionFromStorageIfAny() {
    if (!window.D || !window.D.sessionEnCoursV2) return;
    const sec = window.D.sessionEnCoursV2;
    const hasQueue = Array.isArray(sec.queueIds) && sec.queueIds.length;
    const hasCurrent = !!sec.currentId;
    if (!hasQueue && !hasCurrent) {
      delete window.D.sessionEnCoursV2;
      return;
    }
    if (S.current) return;
    if (S.queue && S.queue.length && !hasCurrent) return;

    if (!S.queue || !S.queue.length) {
      S.queue = (sec.queueIds || []).map(id => rehydrateQueueCard(id)).filter(Boolean)
        .filter(c => !isDevoirCard(c));
      // Si tout a disparu (cartes supprimées), nettoyer la session zombie
      if (!S.queue.length && !rehydrateQueueCard(sec.currentId)) {
        delete window.D.sessionEnCoursV2;
        return;
      }
    } else {
      S.queue = S.queue.filter(c => c && !isDevoirCard(c));
    }
    S.stats        = Object.assign({ ok: 0, mid: 0, bad: 0, total: 0 }, sec.stats || {});
    S.mode         = sec.mode || "normal";
    S.manualOrder  = sec.manualOrder ? sec.manualOrder.slice() : null;
    S.selectionIds = new Set(sec.selectedIds || []);
    S.selectionOrder = Array.isArray(sec.selectionOrder) ? sec.selectionOrder.slice() : (sec.selectedIds || []).slice();
    S.pinnedIds = new Set(sec.pinnedIds || []);
    S.excludedIds = new Set(sec.excludedIds || []);
    if (sec.cockpitMode) S.cockpitMode = sec.cockpitMode;
    if (sec.sessionUI) S.sessionUI = sec.sessionUI;
    syncSelectionOrder();

    if (hasCurrent) {
      const cur = rehydrateQueueCard(sec.currentId);
      if (cur && !isDevoirCard(cur)) {
        S.current = cur;
        S.queue = S.queue.filter(c => c.id !== cur.id);
      } else if (cur && isDevoirCard(cur)) {
        S.current = null;
      }
    }
    S.showAnswer = !!sec.showAnswer;
    S.faceSwapById = Object.create(null);
    if (sec.faceSwapById && typeof sec.faceSwapById === 'object') {
      Object.keys(sec.faceSwapById).forEach(function (id) {
        S.faceSwapById[id] = !!sec.faceSwapById[id];
      });
    }
    S.chronoElapsed = typeof sec.chronoElapsed === 'number' ? sec.chronoElapsed : 0;
    S.chronoRunning = false;
    if (sec.sliderValue != null) S.sliderValue = sec.sliderValue;
    if (sec.sessionTempsManuel != null) S.sessionTempsManuel = sec.sessionTempsManuel;
    S.practiceNoSrs = !!sec.practiceNoSrs;
  }

  // v4: Générer la session du soir = construire la file + la figer en persistance
  window.ankiV2GenererSessionSoir = function () {
    ensure();
    restoreSessionFromStorageIfAny();
    const plan = buildSessionPlan();
    if (!plan.cartes.length) {
      return window.sysAlert("Aucune carte à inclure dans la session du soir.", "Synchrotron");
    }
    const apply = () => {
      plan.cartes.forEach(c => {
        if (window.AnkiAlgoV2.isReservoir(c)) window.AnkiAlgoV2.activateFromReservoir(c);
      });
      clearSessionStateForNew();
      S.queue   = plan.cartes.slice();
      S.mode    = "normal";
      S.current = null;
      S.stats   = { ok: 0, mid: 0, bad: 0, total: plan.cartes.length };
      S.sessionGeneree = true;
      persistSession();
      window.AnkiAlgoV2.log("session-generated", { count: plan.cartes.length, totalSec: plan.tempsTotalPrev });
      window.sysAlert(`Session du soir générée : <b>${plan.cartes.length} cartes</b> (${window.AnkiAlgoV2.fmtDur(plan.tempsTotalPrev)}). Elle est sauvegardée et reprenable après refresh.`, "Session figée");
      window.renderAnkiV2();
    };
    if (sessionIsLive()) {
      flashAnkiBtn('btn-generer-session-soir');
      return window.sysConfirm(
        `Une session est déjà active (${sessionRemainingCount()} carte(s)).<br><b>Confirmer</b> pour la remplacer par la file actuelle du cockpit.`,
        apply,
        'Remplacer la session du soir ?'
      );
    }
    apply();
  };
  // Bouton "Reprendre"
  window.ankiV2ResumeSession = function () {
    restoreSessionFromStorageIfAny();
    if (!S.current && (!S.queue || !S.queue.length)) {
      return window.sysAlert("Aucune session active à reprendre.", "Synchrotron");
    }
    if (!S.current && S.queue.length) {
      S.current = S.queue.shift();
      S.showAnswer = false;
      S.dockShowCardDetail = false;
      resetChronoCard();
    }
    S.sessionUI = "full";
    persistSession();
    renderSessionOverlay();
  };
  window.ankiV2DiscardSession = function () {
    const M = window.APP_MSG || {};
    window.sysConfirm(
      M.ABANDON_EVENING || "Abandonner la session en cours ?<br>La file sera effacée — les cartes déjà notées restent enregistrées.",
      () => {
        S.queue = []; S.current = null; S.stats = { ok: 0, mid: 0, bad: 0, total: 0 };
        S.dernierExerciceModifie = null;
        S.sessionUI = "mini";
        clearPersistedSession();
        renderSyncSessionDock();
        window.renderAnkiV2();
      },
      M.ABANDON_SESSION_TITLE || "Abandonner la session"
    );
  };

  window.ankiV2SetPracticeNoSrs = function (on) {
    S.practiceNoSrs = !!on;
  };

  window.startAnkiV2Session = function () {
    ensure();
    restoreSessionFromStorageIfAny();
    if (sessionIsLive()) {
      return promptSessionConflict('btn-commencer-session');
    }
    const plan = buildSessionPlan();
    if (!plan.cartes.length) return window.sysAlert((window.APP_MSG && window.APP_MSG.QUEUE_EMPTY) || "Aucune carte à réviser.", "Synchrotron");
    plan.cartes.forEach(c => {
      if (window.AnkiAlgoV2.isReservoir(c)) window.AnkiAlgoV2.activateFromReservoir(c);
    });
    if (S.chronoInt) clearInterval(S.chronoInt);
    S.chronoInt = null;
    S.chronoRunning = false;
    S.current = null;
    S.queue = plan.cartes.slice();
    S.mode = (S.selectionIds.size > 0 || S.manualOrder) ? "custom" : "normal";
    S.stats = { ok: 0, mid: 0, bad: 0, total: plan.cartes.length };
    S.sessionUI = 'full';
    /* Option « sans SRS » : uniquement depuis l’onglet Manuel (case cochée au lancement). */
    if (S.cockpitMode === 'manual') {
      const el = document.getElementById('ankiPracticeNoSrs');
      if (el) S.practiceNoSrs = !!el.checked;
    } else {
      S.practiceNoSrs = false;
    }
    persistSession();
    nextCard();
  };
  window.startAnkiV2Single = function (id) {
    ensure();
    restoreSessionFromStorageIfAny();
    if (sessionIsLive()) {
      return promptSessionConflict('btn-commencer-session');
    }
    const c = rehydrateQueueCard(id) || ankFind(id);
    if (!c) return;
    if (isDevoirCard(c)) {
      if (typeof window.showTab === 'function') window.showTab('agenda');
      else if (typeof window.sysAlert === 'function') {
        window.sysAlert('Les devoirs se gèrent dans l’onglet Agenda (plus dans le Synchrotron).', 'Agenda');
      }
      return;
    }
    const parent = c;
    if (parent.statut !== "actif") {
      parent.statut = "actif";
      if (!parent.dateProchaineRevision) parent.dateProchaineRevision = window.AnkiAlgoV2.todayISO();
    }
    S.queue = [c]; S.mode = "single";
    S.stats = { ok: 0, mid: 0, bad: 0, total: 1 };
    S.sessionUI = 'full';
    nextCard();
  };
  window.startAnkiV2Colle = function (coursId) {
    ensure();
    restoreSessionFromStorageIfAny();
    if (sessionIsLive()) {
      return promptSessionConflict('btn-commencer-session');
    }
    const q = (window.D.exercices || []).filter(c =>
      window.AnkiAlgoV2.isActive(c) &&
      ((c.coursIds || []).includes(coursId) || c.coursId === coursId)
    );
    if (!q.length) return window.sysAlert("Aucune carte active liée à ce cours.", "Mode Colle");
    S.queue = window.AnkiAlgoV2.smartOrder(q.slice());
    S.mode = "colle"; S.stats = { ok: 0, mid: 0, bad: 0, total: q.length };
    S.sessionUI = 'full';
    nextCard();
  };
  window.ankiV2SetQuickQueue = function (ids) {
    if (!Array.isArray(ids) || !ids.length) return;
    if (typeof window.refuseSecondaryFullMutation === 'function'
        && window.refuseSecondaryFullMutation('Appareil secondaire : démarrage de session indisponible.')) {
      return;
    }
    if (sessionIsLive()) {
      return promptSessionConflict('btn-quick-start');
    }
    const cards = ids.map(id => ankFind(id)).filter(Boolean);
    if (!cards.length) return;
    cards.forEach(c => { if (c.statut !== 'actif') { c.statut = 'actif'; if (!c.dateProchaineRevision) c.dateProchaineRevision = window.AnkiAlgoV2.todayISO(); } });
    const quickOnly = cards.filter(c => window.AnkiAlgoV2.cardKind(c) === 'quick');
    if (!quickOnly.length) return window.sysAlert("Aucune carte rapide (Y-) dans la sélection.", "Rapide");
    S.queue = window.AnkiAlgoV2.buildQuickSession(quickOnly);
    S.mode = "quick";
    S.stats = { ok: 0, mid: 0, bad: 0, total: quickOnly.length };
    S.sessionUI = 'full';
    window.save(); nextCard();
  };

  function renderDeckProgressHtml(accentColor) {
    const total = Math.max(1, S.stats.total || 1);
    const done = (S.stats.ok || 0) + (S.stats.mid || 0) + (S.stats.bad || 0);
    const remaining = S.queue.length + 1;
    const pct = Math.min(100, Math.round((done / total) * 100));
    const hiddenExtra = S.queue.length > 4 ? S.queue.length - 4 : 0;
    const pileMeta = hiddenExtra
      ? `${remaining} restante(s) · <span class="anki-deck-progress-more">+${hiddenExtra} sous la pile</span>`
      : `${remaining} restante(s)`;
    return `
      <div class="anki-deck-progress" style="--deck-accent:${accentColor}">
        <div class="anki-deck-progress-label">
          <span>${window.iconLabel('layers', `Pile · <b>${pileMeta}</b>`)}</span>
          <span>${done}/${total} faites · ${pct}%</span>
        </div>
        <div class="anki-deck-progress-track">
          <div class="anki-deck-progress-fill" style="width:${pct}%"></div>
        </div>
      </div>
    `;
  }

  function runDeckExitThen(fn) {
    const el = document.querySelector('#ovAnkiSession .anki-deck-card');
    if (!el || S.sessionUI !== 'full') { fn(); return; }
    el.classList.remove('anki-deck-enter');
    el.classList.add('anki-deck-exit');
    let done = false;
    const finish = () => { if (done) return; done = true; fn(); };
    el.addEventListener('animationend', finish, { once: true });
    setTimeout(finish, 340);
  }

  function applyNextCardState(opts) {
    S._evalBusy = false;
    S.showAnswer = false;
    S.sliderValue = 7;
    S.sessionTempsManuel = null;
    S.dockShowCardDetail = false;
    resetChronoCard();
    S.sessionUI = S.sessionUI === "mini" || S.sessionUI === "dock" ? S.sessionUI : "full";
    // skipPersist : caller a déjà sauvé APRÈS l’avance (eval) — évite 2× ~393 Ko
    if (!(opts && opts.skipPersist)) persistSession();
    renderSessionOverlay();
  }

  /** Avance file/current en mémoire (sans render ni save). true = encore une carte. */
  function advanceSessionQueueInMemory(opts) {
    opts = opts || {};
    const skipCurrent = opts.skipCurrent;
    if (skipCurrent && !isDevoirCard(skipCurrent)) S.queue.push(skipCurrent);
    S.queue = (S.queue || []).filter(c => c && !isDevoirCard(c));
    if (!S.queue.length) {
      S.current = null;
      return false;
    }
    S.current = S.queue.shift();
    S.showAnswer = false;
    S.sliderValue = 7;
    S.sessionTempsManuel = null;
    S.dockShowCardDetail = false;
    resetChronoCard();
    S.sessionUI = S.sessionUI === "mini" || S.sessionUI === "dock" ? S.sessionUI : "full";
    return true;
  }

  function nextCard(animate, opts) {
    const skipCurrent = opts && opts.skipCurrent;
    if (!skipCurrent && !S.queue.length) return endSession();

    const advance = () => {
      S._evalBusy = false;
      if (!advanceSessionQueueInMemory(opts)) return endSession();
      applyNextCardState(opts);
    };

    if (animate && S.current && S.sessionUI === 'full') {
      runDeckExitThen(advance);
      return;
    }
    advance();
  }

  function sessionIsLive() {
    if (S.current) return true;
    if (S.queue && S.queue.length) return true;
    const sec = window.D && window.D.sessionEnCoursV2;
    if (!sec) return false;
    // Ignorer une session persistée dont toutes les cartes ont disparu
    const ids = [];
    if (sec.currentId) ids.push(sec.currentId);
    if (Array.isArray(sec.queueIds)) ids.push.apply(ids, sec.queueIds);
    const anyAlive = ids.some(qid => !!rehydrateQueueCard(qid));
    if (!anyAlive) {
      delete window.D.sessionEnCoursV2;
      if (typeof window.save === 'function') window.save();
      return false;
    }
    if (sec.currentId) return true;
    return !!(Array.isArray(sec.queueIds) && sec.queueIds.length);
  }

  function firstLinkedCoursId(c) {
    if (!c) return null;
    const ids = c.coursIds || (c.coursId ? [c.coursId] : []);
    return ids.length ? ids[0] : null;
  }

  function renderDockSources(c) {
    if (!c) return '';
    const parts = [];
    [['sourceEnonce', 'Énoncé', 'book-open', 'var(--gold)'], ['sourceCorrection', 'Corrigé', 'check', 'var(--grn)']].forEach(([key, label, icon, color]) => {
      const src = c[key];
      if (!src || (!src.nom && !src.details && !src.coursUid)) return;
      const d = formatSrcDisplay(src);
      parts.push(`
        <div class="sync-dock-src" style="--src-color:${color}">
          <div class="sync-dock-src-label">${window.iconLabel(icon, label)} · ${esc(d.type || 'livre')}</div>
          <div class="sync-dock-src-body"><b>${esc(d.nom || '')}</b>${d.details ? `<span class="sync-dock-src-det">${esc(d.details)}</span>` : ''}</div>
        </div>
      `);
    });
    return parts.length ? `<div class="sync-dock-sources">${parts.join('')}</div>` : '';
  }

  function renderDockCardDetail(c) {
    if (!c) return '';
    const faces = sessionFaces(c);
    const titre = (!isQuickCard(c) && c.titre) ? c.titre : '';
    return `
      <div class="sync-dock-detail">
        ${titre ? `<div class="sync-dock-detail-titre">${esc(titre)}</div>` : ''}
        <div class="sync-dock-detail-q">${formatSessFace(faces.prompt || '')}</div>
        ${renderDockSources(c)}
        ${(c.coursIds || []).length ? `<div class="sync-dock-detail-links anki-mut">${(c.coursIds || []).map(uid => {
          const co = (window.D.cours || []).find(x => x.uid === uid);
          return co ? `<button type="button" class="av-tag sync-dock-cours-link" onclick="window.doLocate('${window.escapeJsStr ? window.escapeJsStr(uid) : esc(uid)}')">${esc(co.uid)}</button>` : '';
        }).join(' ')}</div>` : ''}
      </div>
    `;
  }

  function dockPillSubline(c, paused, rest) {
    if (c) return `${fmtSec(S.chronoElapsed)} · ${c.id}`;
    if (paused) return `${rest} carte(s) · en pause`;
    if (sessionIsLive()) return `${rest} carte(s) en file`;
    return 'Prêt pour ce soir ?';
  }

  function renderDockPill(c, paused, rest, matColor) {
    const sub = dockPillSubline(c, paused, rest);
    const live = sessionIsLive();
    return `
      <button type="button" class="sync-dock-pill${live ? ' live' : ''}" onclick="window.ankiV2DockToggle()" style="--pill-accent:${matColor || 'var(--gold)'}">
        <span class="sync-dock-pill-icon-wrap">${window.iconHtml('dna', 22, 'icon-md')}</span>
        <span class="sync-dock-pill-body">
          <span class="sync-dock-pill-title">Synchrotron</span>
          <span class="sync-dock-pill-sub">${esc(sub)}</span>
        </span>
        ${c && cardUsesSessionTiming(c) ? `<span class="sync-dock-pill-chrono" id="syncDockChrono">${fmtSec(S.chronoElapsed)}</span>` : ''}
        <span class="sync-dock-pill-chevron">${window.iconHtml('chevron-up', 16)}</span>
      </button>
    `;
  }

  window.ankiV2DockLaunch = function () {
    ensure();
    restoreSessionFromStorageIfAny();
    if (sessionIsLive()) {
      window.switchTab('ankiV2');
      if (S.current) {
        window.ankiV2SessionSetUI('full');
      } else if (S.queue && S.queue.length) {
        S.sessionUI = 'dock';
        window.renderAnkiV2 && window.renderAnkiV2();
        renderSyncSessionDock();
      }
      return;
    }
    window.switchTab('ankiV2');
    if (typeof window.ankiV2SetView === 'function') window.ankiV2SetView('cockpit');
    S.sessionUI = 'dock';
    window.renderAnkiV2 && window.renderAnkiV2();
    renderSyncSessionDock();
  };

  window.ankiV2DockToggle = function () {
    if (S.sessionUI === 'dock') {
      S.sessionUI = 'mini';
      renderSessionOverlay();
      renderSyncSessionDock();
      return;
    }
    if (!sessionIsLive()) {
      window.ankiV2DockLaunch();
      return;
    }
    S.sessionUI = 'dock';
    renderSessionOverlay();
    renderSyncSessionDock();
  };

  window.ankiV2DockToggleCardDetail = function () {
    S.dockShowCardDetail = !S.dockShowCardDetail;
    renderSyncSessionDock();
  };

  function renderSyncSessionDock() {
    const dock = $("syncSessionDock");
    if (!dock) return;
    ensure();
    restoreSessionFromStorageIfAny();

    const live = sessionIsLive();
    const ui = S.sessionUI || 'mini';
    const c = S.current;
    const rest = (S.queue ? S.queue.length : 0) + (c ? 1 : 0);
    const done = S.stats ? Math.max(0, (S.stats.total || 0) - (S.queue ? S.queue.length : 0) - (c ? 1 : 0)) : 0;
    const paused = live && !c && S.queue && S.queue.length;
    const matColor = c ? (mat(c.mat).color || "var(--acc)") : "var(--gold)";
    const showExpanded = ui === 'dock' || (ui === 'full' && !c && live);

    dock.className = "sync-dock " + (showExpanded ? "expanded" : "mini") + (live ? " live" : " idle");
    document.body.classList.toggle("sync-session-mini", !showExpanded);
    document.body.classList.toggle("sync-session-dock-open", showExpanded);

    if (!showExpanded) {
      dock.innerHTML = renderDockPill(c, paused, rest, matColor);
      window.hydrateIcons && window.hydrateIcons(dock);
      paintChronoDisplays();
      return;
    }

    const locBtn = c && firstLinkedCoursId(c)
      ? `<button type="button" class="sync-dock-btn sync-dock-btn-ghost" onclick="window.doLocate('${esc(firstLinkedCoursId(c))}')">${window.iconLabel('map-pin', 'Où est le cours ?')}</button>`
      : "";

    const idleBlock = !live ? `
      <div class="sync-dock-idle-msg">
        <p>Lance ta session du soir depuis le Cockpit — mode <b>Automatique</b> ou choisis tes cartes.</p>
      </div>
      <div class="sync-dock-actions sync-dock-actions-row">
        <button type="button" class="bp sync-dock-btn sync-dock-btn-primary" onclick="window.switchTab('ankiV2');window.ankiV2SetView('cockpit');">${window.iconLabel('sliders', 'Ouvrir Cockpit')}</button>
        <button type="button" class="bp sync-dock-btn sync-dock-btn-gold" onclick="window.switchTab('ankiV2');window.ankiV2SetView('cockpit');window.startAnkiV2Session && window.startAnkiV2Session();">${window.iconLabel('play', 'Session auto')}</button>
      </div>
    ` : (c ? `
      <div class="sync-dock-card">
        <div class="sync-dock-card-top">
          <span class="uid-badge">${esc(c.id)}</span>
          <span class="anki-tag" style="background:${matColor}22;color:${matColor};border:1px solid ${matColor}">${esc(mat(c.mat).label)}</span>
          ${cardUsesSessionTiming(c) ? renderChronoBlock(true) : ''}
        </div>
        <div class="sync-dock-title">${esc((!isQuickCard(c) && c.titre) || sessionFaces(c).prompt || c.id)}</div>
        <div class="sync-dock-meta anki-mut">${sessStatsHtml(S.stats.ok, S.stats.mid, S.stats.bad)} · reste ${S.queue.length}</div>
        ${S.dockShowCardDetail ? renderDockCardDetail(c) : `
          <div class="sync-dock-preview anki-mut">${formatSessFace((sessionFaces(c).prompt || '').slice(0, 120))}${(sessionFaces(c).prompt || '').length > 120 ? '…' : ''}</div>
          ${renderDockSources(c)}
        `}
        <button type="button" class="sync-dock-link-btn" onclick="window.ankiV2DockToggleCardDetail()">${S.dockShowCardDetail ? window.iconLabel('chevron-down', 'Réduire') : window.iconLabel('book-open', 'Énoncé complet & sources livre')}</button>
      </div>
      <div class="sync-dock-actions">
        <button type="button" class="bp sync-dock-btn sync-dock-btn-primary" onclick="window.ankiV2SessionSetUI('full')">${window.iconLabel('square', 'Carte plein écran')}</button>
        <button type="button" class="sync-dock-btn sync-dock-btn-ghost" onclick="window.ankiV2SkipCard()">${window.iconLabel('skip-forward', 'Passer cette carte')}</button>
        ${locBtn}
        <button type="button" class="sync-dock-btn sync-dock-btn-ghost" onclick="window.ankiV2PauseSession()">${window.iconLabel('pause', 'Pause session')}</button>
      </div>
    ` : `
      <div class="sync-dock-card">
        <div class="sync-dock-title">${paused ? "Session en pause" : "Session en cours"}</div>
        <div class="sync-dock-meta anki-mut">${done}/${S.stats.total || rest} faites · <b>${S.queue ? S.queue.length : 0}</b> restante(s)</div>
      </div>
      <div class="sync-dock-actions sync-dock-actions-row">
        <button type="button" class="bp sync-dock-btn sync-dock-btn-primary" onclick="window.ankiV2ResumeSession()">${window.iconLabel('play', 'Reprendre')}</button>
        <button type="button" class="sync-dock-btn sync-dock-btn-ghost" onclick="window.ankiV2DiscardSession()">${window.iconLabel('trash-2', 'Abandonner')}</button>
      </div>
    `);

    dock.innerHTML = `
      <div class="sync-dock-panel" style="--dock-accent:${matColor}">
        <div class="sync-dock-panel-accent"></div>
        <div class="sync-dock-head">
          <span class="sync-dock-brand">${window.iconLabel('dna', 'Synchrotron')}</span>
          <button type="button" class="sync-dock-icon" onclick="window.ankiV2DockToggle()" title="Réduire">${window.iconHtml('chevron-down', 16)}</button>
        </div>
        ${idleBlock}
      </div>
    `;
    window.hydrateIcons && window.hydrateIcons(dock);
    paintChronoDisplays();
  }

  window.ankiV2SessionSetUI = function (mode) {
    S.sessionUI = mode === "mini" || mode === "dock" ? mode : "full";
    persistSession();
    renderSessionOverlay();
    renderSyncSessionDock();
  };

  window.ankiV2SessionMinimize = function () {
    S.sessionUI = 'mini';
    persistSession();
    renderSessionOverlay();
    renderSyncSessionDock();
  };

  function setSessionOverlayLock(on) {
    document.body.classList.toggle('anki-session-lock', !!on);
  }

  function renderSessionOverlay() {
    renderSyncSessionDock();
    const c = S.current;
    if (!c) {
      setSessionOverlayLock(false);
      const ov = $("ovAnkiSession");
      if (ov) ov.classList.add("hidden");
      return;
    }
    if (S.sessionUI === "mini" || S.sessionUI === "dock") {
      setSessionOverlayLock(false);
      const ov = $("ovAnkiSession");
      if (ov) ov.classList.add("hidden");
      return;
    }
    setSessionOverlayLock(true);
    let ov = $("ovAnkiSession");
    if (!ov) { ov = document.createElement("div"); ov.id = "ovAnkiSession"; ov.className = "ov anki-deck-ov"; document.body.appendChild(ov); }
    ov.classList.add("anki-deck-ov");
    ov.classList.remove("hidden");
    const m = mat(c.mat);
    const linkedTitle = (c.coursIds || []).map(uid => {
      const co = (window.D.cours || []).find(x => x.uid === uid);
      return co ? co.uid + " · " + co.title : uid;
    }).join(' · ');
    const faces = sessionFaces(c);
    const hasReponse = faces.hasAnswer;
    const isQuick = isQuickCard(c);
    // Y- : 3 boutons seulement (pas de note /10)
    const showSlider = !isQuick && (window.D.settings && window.D.settings.ankiShowSlider !== false);
    const isDevoir = isDevoirCard(c);
    const useTiming = cardUsesSessionTiming(c);
    const evalBadLbl = isQuick ? 'Raté' : 'Blocage';
    const evalGoodLbl = isQuick ? 'Bon' : 'Parfait';
    const answerLbl = faces.swapped ? 'Recto (réponse)' : 'Réponse';

    const isNewDeckCard = S._deckLastCardId !== c.id;
    S._deckLastCardId = c.id;
    const qText = (faces.prompt || '').trim();
    const tText = (c.titre || '').trim();
    const showTitre = !isQuick && tText && tText.toLowerCase() !== qText.toLowerCase();

    ov.innerHTML = `
      <div class="anki-deck-scene" style="--deck-accent:${m.color}">
        <div class="anki-deck-card modal anki-session${isNewDeckCard ? ' anki-deck-enter' : ''}" style="--deck-accent:${m.color};border-top:5px solid ${m.color};">
          ${renderDeckProgressHtml(m.color)}
          <div class="anki-sess-top">
          <div class="anki-sess-tags">
            ${cardTypeBadge(c)}
            <span class="uid-badge">${c.id}</span>
            <span class="anki-tag" style="background:${m.color}20;color:${m.color};border:1px solid ${m.color};">${esc(m.label)}</span>
            ${isQuick ? '' : `<span class="anki-tag">${stars(c)}</span>`}
          </div>
          <div class="anki-sess-chrono-col">
            ${useTiming ? `${renderChronoBlock(false, true)}
            <p class="anki-chrono-hint anki-mut" id="ankiChronoHint">${S.showAnswer ? 'Chrono arrêté · auto-évalue ci-dessous' : (S.chronoRunning ? 'Chrono en cours' : 'Lance le chrono quand tu es prêt(e)')}</p>` : ''}
          </div>
        </div>
        ${sessMetaHtml(c, useTiming, linkedTitle)}
        ${S.practiceNoSrs ? `<p class="anki-practice-banner" data-testid="session-practice-banner">${window.iconLabel('refresh-cw', 'Entraînement — temps enregistré, SRS / priorité inchangés')}</p>` : ''}
        ${showTitre ? `<div class="anki-sess-titre">${esc(c.titre)}</div>
        <div class="anki-sess-q">${formatSessFace(faces.prompt || '')}</div>` : `<div class="anki-sess-q anki-sess-q--solo">${formatSessFace(faces.prompt || '')}</div>`}
        ${renderSourcesBox(c, false)}
        ${S.showAnswer ? `
          <div class="anki-eval-zone">
          ${hasReponse ? `<div class="anki-sess-r anki-sess-r-compact"><span class="anki-sess-r-label">${answerLbl}</span><div class="anki-sess-r-body">${formatSessFace(faces.answer)}</div></div>` : '<p class="anki-mut anki-no-rep-hint">Auto-éval · pas de réponse enregistrée</p>'}
          ${renderSourcesBox(c, true)}
          ${useTiming ? renderSessionTimingPanel(c) : ''}
          <div class="anki-evals anki-evals-compact">
              <button class="anki-eval bad" data-testid="eval-bad" onclick="window.evalCardV2(2)"><span class="eval-bad">${window.iconHtml('circle-x', 22, 'icon-lg')}</span><small>${evalBadLbl}</small></button>
              <button class="anki-eval mid" data-testid="eval-mid" onclick="window.evalCardV2(6)"><span class="eval-mid">${window.iconHtml('circle-minus', 22, 'icon-lg')}</span><small>Étourderie</small></button>
              <button class="anki-eval good" data-testid="eval-good" onclick="window.evalCardV2(9)"><span class="eval-good">${window.iconHtml('check', 22, 'icon-lg')}</span><small>${evalGoodLbl}</small></button>
            </div>
            ${showSlider ? `
              <div class="anki-slider-wrap anki-slider-compact">
                <span class="anki-mut anki-slider-lbl">Précision</span>
                <span class="anki-slider-val" id="ankiSliderVal">${S.sliderValue}</span><span class="anki-mut">/10</span>
                <input type="range" min="1" max="10" value="${S.sliderValue}" class="anki-slider" id="ankiSlider"
                  oninput="document.getElementById('ankiSliderVal').textContent=this.value;window._ankiSlider=parseInt(this.value);">
                <button class="bp anki-slider-btn" data-testid="btn-eval-slider" onclick="window.evalCardV2(parseInt(document.getElementById('ankiSlider').value))">Valider</button>
              </div>
            ` : ''}
          </div>
        ` : `<button class="bp anki-reveal" data-testid="btn-reveal" onclick="window.revealAnkiV2()">${hasReponse ? 'Afficher la réponse' : "J'ai fini · m'auto-évaluer"}</button>`}
        <div class="anki-sess-foot">
          <span class="anki-mut anki-sess-foot-stats">Reste : ${S.queue.length} · ${sessStatsHtml(S.stats.ok, S.stats.mid, S.stats.bad)}</span>
          <div class="anki-sess-foot-actions">
            ${S.dernierExerciceModifie ? `<button class="bs" data-testid="btn-undo-notation" style="border-color:var(--gold);color:var(--gold);" onclick="window.ankiV2UndoLastEval()" title="Revenir à la carte précédente">${window.iconLabel('arrow-left', 'Carte précédente')}</button>` : ''}
            <button class="bs" data-testid="btn-skip-card" onclick="window.ankiV2SkipCard()">${window.iconLabel('skip-forward', 'Passer')}</button>
            ${S.showAnswer ? `<button type="button" class="bs" data-testid="btn-restart-card" onclick="window.ankiV2RestartCurrentCard()">${window.iconLabel('refresh-cw', 'Recommencer')}</button>` : ''}
            <button class="bs" data-testid="btn-pause-session" onclick="window.ankiV2PauseSession()">${window.iconLabel('pause', 'Pause')}</button>
            <button class="bs" onclick="window.ankiV2SessionMinimize()">${window.iconLabel('layout-list', 'Réduire')}</button>
            <button class="bs anki-quit" data-testid="btn-abandon-session-active" onclick="window.ankiV2AbandonActiveSession()">${window.iconLabel('trash-2', 'Abandonner')}</button>
          </div>
        </div>
        </div>
      </div>
    `;
    window.hydrateIcons(ov);
    paintChronoDisplays();
    if (isNewDeckCard) ov.scrollTop = 0;
    hydrateSessionLatex(ov);
  }

  function renderSourcesBox(c, isAnswerSide) {
    if (!c) return '';
    const src = isAnswerSide ? c.sourceCorrection : c.sourceEnonce;
    if (!src) return '';
    const hasContent = (src.nom || src.details || src.coursUid);
    if (!hasContent) return '';
    const d = formatSrcDisplay(src);
    const labelTitle = isAnswerSide ? window.iconLabel('check', 'Corrigé') : window.iconLabel('book-open', 'Énoncé');
    const color = isAnswerSide ? 'var(--grn)' : 'var(--gold)';
    return `
      <div class="anki-src-box" data-testid="src-box-${isAnswerSide ? 'cor' : 'enon'}" style="border:1px dashed ${color};background:rgba(0,0,0,0.04);padding:8px 10px;border-radius:6px;margin:6px 0;">
        <div style="font-size:11px;color:${color};font-weight:700;letter-spacing:.4px;text-transform:uppercase;">${labelTitle} · ${esc(d.type || '')}</div>
        <div style="font-size:13px;margin-top:2px;"><b>${esc(d.nom || '')}</b> ${d.details ? ' — ' + esc(d.details) : ''}</div>
      </div>
    `;
  }

  window.revealAnkiV2 = function () {
    if (cardUsesSessionTiming(S.current)) {
      if (S.chronoRunning) {
        syncChronoElapsed();
        pauseChrono(false);
      }
      if (S.chronoElapsed > 0) {
        S.sessionTempsManuel = parseFloat((S.chronoElapsed / 60).toFixed(1));
      }
    }
    S.showAnswer = true;
    renderSessionOverlay();
  };

  // v4: helper deep clone (snapshot complet d'une carte pour Undo)
  function cloneCard(c) {
    if (!c) return null;
    try { return JSON.parse(JSON.stringify(c)); }
    catch (e) { return Object.assign({}, c); }
  }

  // v4: revient à la carte précédente pour re-noter (comme Rapide) — sans double notation ni carte sautée
  window.ankiV2UndoLastEval = function () {
    if (typeof window.refuseSecondaryFullMutation === 'function'
        && window.refuseSecondaryFullMutation('Appareil secondaire : annulation indisponible.')) {
      return;
    }
    const snap = S.dernierExerciceModifie;
    if (!snap || !snap.card) return window.sysAlert('Aucune carte précédente à reprendre.', 'Synchrotron');
    if (S._evalBusy) return;

    const go = function () {
      S._evalBusy = true;
      try {
        const parentId = snap.card.id;
        const loc = ankLocate(parentId);
        if (!loc || loc.idx < 0) {
          (isDevoirCard(snap.card) ? window.D.devoirs : window.D.exercices).unshift(cloneCard(snap.card));
        } else {
          // Restauration complète pré-note (pas d’entrée « undo » : la prochaine note remplace vraiment)
          loc.list[loc.idx] = cloneCard(snap.card);
        }

        if (snap.statBucket === 'ok') S.stats.ok = Math.max(0, S.stats.ok - 1);
        if (snap.statBucket === 'mid') S.stats.mid = Math.max(0, S.stats.mid - 1);
        if (snap.statBucket === 'bad') S.stats.bad = Math.max(0, S.stats.bad - 1);
        if (snap.requeued) S.stats.total = Math.max(0, (S.stats.total || 0) - 1);

        const requeueId = snap.chunkId || parentId;
        const restoredCard = rehydrateQueueCard(requeueId) || ankFind(parentId) || cloneCard(snap.card);
        if (!restoredCard) {
          S._evalBusy = false;
          return window.sysAlert('Carte introuvable après annulation.', 'Synchrotron');
        }

        // Ne pas perdre la carte actuellement affichée (bug « saute une carte »)
        const interrupted = S.current
          && S.current.id
          && S.current.id !== restoredCard.id
          && S.current.id !== parentId
          && !(S.current._devoirChunkOf === parentId)
          ? S.current
          : null;

        S.queue = (S.queue || []).filter(function (c) {
          if (!c) return false;
          if (c.id === restoredCard.id || c.id === parentId) return false;
          if (c._devoirChunkOf === parentId) return false;
          if ((snap.siblingChunkIds || []).indexOf(c.id) >= 0) return false;
          return true;
        });

        const siblings = (snap.siblingChunkIds || [])
          .filter(function (id) { return id && id !== restoredCard.id; })
          .map(function (id) { return rehydrateQueueCard(id); })
          .filter(Boolean);

        // File : [siblings…] puis la carte interrompue en tête du reste
        siblings.reverse().forEach(function (ch) { S.queue.unshift(ch); });
        if (interrupted) {
          S.queue = S.queue.filter(function (c) { return c && c.id !== interrupted.id; });
          S.queue.unshift(interrupted);
        }

        S.current = restoredCard;
        S.showAnswer = true;
        S.sliderValue = 7;
        S.dockShowCardDetail = false;
        S.chronoRunning = false;
        if (S.chronoInt) { clearInterval(S.chronoInt); S.chronoInt = null; }
        if (snap.tps != null && Number.isFinite(Number(snap.tps))) {
          S.chronoElapsed = Math.max(0, Number(snap.tps));
          S.sessionTempsManuel = parseFloat((S.chronoElapsed / 60).toFixed(1));
        } else {
          S.chronoElapsed = 0;
          S.sessionTempsManuel = null;
        }
        S.dernierExerciceModifie = null;
        window.AnkiAlgoV2.log('undo-eval', {
          id: parentId,
          statBucket: snap.statBucket,
          backToGrade: true,
          interruptedId: interrupted ? interrupted.id : null
        });

        Promise.resolve(persistSession()).then(function () {
          S._evalBusy = false;
          S.sessionUI = S.sessionUI === 'mini' || S.sessionUI === 'dock' ? 'full' : (S.sessionUI || 'full');
          renderSessionOverlay();
        }).catch(function (e) {
          console.error('ankiV2UndoLastEval save:', e);
          S._evalBusy = false;
          try { renderSessionOverlay(); } catch (e2) { /* ignore */ }
          if (typeof window.sysAlert === 'function'
              && !/SECONDARY_READ_ONLY|synchronisation cloud/i.test(String(e && e.message))) {
            window.sysAlert('Retour local OK, mais la sauvegarde a échoué — réessaie.', 'Synchrotron');
          }
        });
      } catch (err) {
        S._evalBusy = false;
        console.error('ankiV2UndoLastEval:', err);
        if (typeof window.sysAlert === 'function') {
          window.sysAlert('Erreur en revenant à la carte précédente.', 'Synchrotron');
        }
      }
    };

    const titre = (snap.card.titre || snap.card.id || 'carte précédente');
    const msg = 'Revenir à <b>' + esc(titre) + '</b> pour modifier la note ?<br><br>'
      + 'La notation précédente est annulée (pas de double note). '
      + 'Tu retrouves l’écran de notation avec le temps enregistré.';
    if (typeof window.sysConfirm === 'function') {
      window.sysConfirm(msg, go, 'Carte précédente');
    } else if (window.confirm('Revenir à la carte précédente pour modifier la note ?')) {
      go();
    }
  };

  /** Remet la carte courante au début (chrono / réponse), sans toucher au SRS. */
  window.ankiV2RestartCurrentCard = function () {
    if (!S.current || !S.showAnswer) return;
    if (S._evalBusy) return;
    const go = function () {
      S.showAnswer = false;
      S.sessionTempsManuel = null;
      S.sliderValue = 7;
      if (typeof resetChronoCard === 'function') resetChronoCard();
      else {
        S.chronoElapsed = 0;
        S.chronoRunning = false;
        if (S.chronoInt) { clearInterval(S.chronoInt); S.chronoInt = null; }
      }
      renderSessionOverlay();
    };
    const msg = 'Recommencer cette carte ?<br><br>Chrono et réponse seront remis à zéro. '
      + 'Aucune note n’est enregistrée tant que tu n’as pas re-noté.';
    if (typeof window.sysConfirm === 'function') {
      window.sysConfirm(msg, go, 'Recommencer');
    } else if (window.confirm('Recommencer cette carte ?')) {
      go();
    }
  };

  window.evalCardV2 = function (qScore) {
    if (!S.current) return;
    if (S._evalBusy) return;
    if (typeof window.refuseSecondaryFullMutation === 'function'
        && window.refuseSecondaryFullMutation('Appareil secondaire : les réponses se font sur le Principal.')) {
      return;
    }
    S._evalBusy = true;
    try {
    qScore = Math.max(0, Math.min(10, qScore));
    const usesTiming = cardUsesSessionTiming(S.current);
    if (S.chronoInt) { clearInterval(S.chronoInt); S.chronoInt = null; }
    syncChronoElapsed();
    S.chronoRunning = false;

    // temps réel : cartes X uniquement (pas Y rapides)
    let tps = null;
    if (usesTiming) {
      const inputManuel = document.getElementById('ankiTempsManuel');
      tps = S.chronoElapsed;
      if (inputManuel && inputManuel.value !== '' && !isNaN(parseFloat(inputManuel.value))) {
        const min = Math.max(0, parseFloat(inputManuel.value));
        tps = min * 60;
        S.sessionTempsManuel = min;
      }
    }

    const cibleInput = document.getElementById('ankiTempsCibleNext');
    /* En entraînement : ne pas toucher l’objectif temps (sinon la prio bouge). */
    if (!S.practiceNoSrs && usesTiming && cibleInput && cibleInput.value !== '' && !isNaN(parseFloat(cibleInput.value))) {
      const cibleMin = Math.max(0.5, parseFloat(cibleInput.value));
      S.current.tempsCible = Math.round(cibleMin * 60);
    }

    const isDevoir = isDevoirCard(S.current);

    // Les devoirs ne sont plus évalués dans le Synchrotron (onglet Agenda).
    if (isDevoir) {
      const dmId = (resolveDevoirRef(S.current) || S.current).id;
      S.queue = (S.queue || []).filter(x => !(x && (x._devoirChunkOf === dmId || x.id === dmId || (x.id && String(x.id).indexOf(dmId + '#') === 0))));
      // Avance mémoire puis 1 save (currentId à jour) — pas de skipPersist stale
      const cont = advanceSessionQueueInMemory();
      Promise.resolve(persistSession()).then(function () {
        if (!cont) {
          S._evalBusy = false;
          return endSession();
        }
        // Garder _evalBusy jusqu’après render : sinon double-clic pendant l’anim note la carte suivante
        const finish = function () {
          renderSessionOverlay();
          S._evalBusy = false;
        };
        if (S.sessionUI === 'full') runDeckExitThen(finish);
        else finish();
      }).catch(function (err) {
        console.error('evalCardV2 devoir save:', err);
        S._evalBusy = false;
        try {
          if (!cont) endSession();
          else renderSessionOverlay();
        } catch (e2) { /* ignore */ }
      });
      return;
    }

    // v4: SNAPSHOT AVANT modification (pour Undo)
    const snapSource = S.current;
    const snapshot = {
      card: cloneCard(snapSource),
      chunkId: null,
      siblingChunkIds: [],
      tps,
      qScore,
      isDevoir: false,
      statBucket: null,
      timestamp: new Date().toISOString()
    };

    {
      const practice = !!S.practiceNoSrs;
      const easeAvant = S.current.ease || 2.5;
      const intAvant = S.current.intervalle || 0;
      const dueAvant = S.current.dateProchaineRevision || '—';
      let out = null;
      if (!practice) {
        out = window.AnkiAlgoV2.computeNextInterval(S.current, qScore, tps);
        if (S.mode !== "colle") {
          S.current.intervalle = out.intervalle;
          S.current.ease = out.ease;
          S.current.repetitions = out.repetitions;
          S.current.dateProchaineRevision = out.dateProchaineRevision;
          S.current._blocageActif    = out._blocageActif;
          S.current._blocageRevCount = out._blocageRevCount;
          S.current._lastReviewDate  = out._lastReviewDate;
          S.current._v2WindowOpen = (out._v2WindowOpen != null) ? out._v2WindowOpen : null;
          S.current._v2WindowClose = (out._v2WindowClose != null) ? out._v2WindowClose : null;
          if (out._v2Phase) S.current._v2Phase = out._v2Phase;
        }
      }
      S.current.historique = S.current.historique || [];
      const histEntry = {
        date: new Date().toISOString(),
        qScore,
        pen: practice ? 1 : (out ? out.penaliteVitesse : 1),
        mode: S.mode
      };
      if (practice) histEntry.practice = true;
      if (usesTiming && tps != null) histEntry.tempsReel = Math.round(tps);
      S.current.historique.push(histEntry);
      if (!practice && window.XpLab && typeof window.XpLab.onReview === 'function') {
        try { window.XpLab.onReview(S.current, qScore); } catch (eXp) { /* lab non bloquant */ }
      }
      window.AnkiAlgoV2.log(practice ? "eval-practice" : "eval", {
        id: S.current.id,
        qScore,
        practice: practice || undefined,
        ease: practice ? easeAvant.toFixed(2) + " (inchangé)" : easeAvant.toFixed(2) + "→" + out.ease,
        intervalle: practice ? intAvant + "j (inchangé)" : intAvant + "→" + out.intervalle + "j",
        next: practice ? dueAvant : out.dateProchaineRevision,
        blocage: practice ? undefined : (out._blocageActif ? `actif(${out._blocageRevCount})` : 'levé')
      });
      if (S.mode === 'single' || S.queue.length === 0) {
        if (practice) {
          S._endCardSummaryHtml =
            `<b>${esc(S.current.titre || S.current.id)}</b><br>` +
            `${window.iconLabel('target', `Entraînement · score <b>${qScore}/10</b> (SRS inchangé)`)}<br>` +
            `${window.iconLabel('calendar', `Prochaine révision : <b>${dueAvant}</b>`)}`;
        } else {
          const deltaEase = out.ease - easeAvant;
          const easeArrow = deltaEase > 0 ? '↑' : deltaEase < 0 ? '↓' : '=';
          const easeColor = deltaEase > 0 ? 'var(--grn)' : deltaEase < 0 ? 'var(--red)' : 'var(--mut)';
          const blocageLine = out._blocageActif
            ? `<br>${window.iconLabel('zap', `<b style="color:var(--red);">Blocage actif</b> (tentative ${out._blocageRevCount}) — la carte sera boostée jusqu'à note ≥ ${(window.AnkiAlgoV2.getCoefs().BLOCAGE_QSCORE_VALIDATE || 8)}.`)}`
            : (snapshot.card._blocageActif ? `<br>${window.iconLabel('check', '<b style="color:var(--grn);">Blocage levé</b>')}` : '');
          S._endCardSummaryHtml =
            `<b>${esc(S.current.titre || S.current.id)}</b><br>` +
            `${window.iconLabel('target', `Score : <b>${qScore}/10</b>${usesTiming ? ` (vitesse ×${out.penaliteVitesse})` : ''}`)}<br>` +
            `${window.iconLabel('bar-chart', `Ease : ${easeAvant.toFixed(2)} → <b style="color:${easeColor};">${out.ease} ${easeArrow}</b>`)}<br>` +
            `${window.iconLabel('calendar', `Intervalle : ${intAvant}j → <b>${out.intervalle}j</b>`)}<br>` +
            `${window.iconLabel('calendar', `Prochaine révision : <b>${out.dateProchaineRevision}</b>`)}${blocageLine}`;
        }
      } else {
        S._endCardSummaryHtml = null;
      }
    }

    const btn = window.AnkiAlgoV2.qScoreToButton(qScore);
    if (btn === 0)      { S.stats.bad++; snapshot.statBucket = 'bad'; }
    else if (btn === 1) { S.stats.mid++; snapshot.statBucket = 'mid'; }
    else                { S.stats.ok++;  snapshot.statBucket = 'ok';  }

    // v4: conserve le snapshot pour Undo
    S.dernierExerciceModifie = snapshot;

    /* En entraînement (sans SRS), pas de refile auto sur échec — on parcourt le chapitre. */
    if (!S.practiceNoSrs && qScore <= 3 && S.mode !== "colle" && S.mode !== "single" && !isDevoir) {
      S.queue.push(S.current);
      // La carte revient : incrémenter total pour éviter done > total (ex. 12/10)
      S.stats.total = (S.stats.total || 0) + 1;
      snapshot.requeued = true;
    }
    if (window.D.settings) window.D.settings.ankiLastSession = window.AnkiAlgoV2.todayISO();
    // Avance file EN MÉMOIRE puis 1 seule save (currentId = carte suivante).
    // Évite skipPersist qui laissait sessionEnCoursV2 sur la carte déjà notée.
    const cont = advanceSessionQueueInMemory();
    Promise.resolve(persistSession()).then(function () {
      if (!cont) {
        S._evalBusy = false;
        return endSession();
      }
      // DOM montre encore l’ancienne carte → anim puis render.
      // _evalBusy reste true jusqu’au render (évite de noter B pendant l’anim de A).
      const finish = function () {
        renderSessionOverlay();
        S._evalBusy = false;
      };
      if (S.sessionUI === 'full') runDeckExitThen(finish);
      else finish();
    }).catch(function (err) {
      console.error('evalCardV2 save:', err);
      // Note déjà mutée sur la carte en mémoire ; UI avance pour éviter double saisie.
      S._evalBusy = false;
      try {
        if (!cont) endSession();
        else renderSessionOverlay();
      } catch (e2) { /* ignore */ }
    });
    } catch (e) {
      S._evalBusy = false;
      console.error('evalCardV2:', e);
      if (typeof window.sysAlert === 'function') {
        window.sysAlert('Erreur lors de l’évaluation — réessaie.', 'Synchrotron');
      }
    }
  };
  window.ankiV2SkipCard = function () {
    if (!S.current || S._evalBusy) return;
    S._evalBusy = true;
    try {
    if (S.chronoInt) { clearInterval(S.chronoInt); S.chronoInt = null; }
    S.chronoRunning = false;
    nextCard(true, { skipCurrent: S.current });
    } catch (err) {
      S._evalBusy = false;
      console.error('ankiV2SkipCard:', err);
      if (typeof window.sysAlert === 'function') {
        window.sysAlert('Erreur en passant la carte — réessaie.', 'Synchrotron');
      }
    }
  };

  window.ankiV2PauseSession = function () {
    syncChronoElapsed();
    pauseChrono(false);
    const ov = $("ovAnkiSession");
    if (ov) ov.classList.add("hidden");
    S.sessionUI = "dock";
    setSessionOverlayLock(false);
    persistSession();
    renderSyncSessionDock();
    window.renderAnkiV2 && window.renderAnkiV2();
  };

  window.ankiV2AbandonActiveSession = function () {
    const M = window.APP_MSG || {};
    window.sysConfirm(
      M.ABANDON_ACTIVE || "Abandonner cette session ? La file en cours sera effacée (les cartes déjà notées restent enregistrées).",
      function () {
        S._evalBusy = false;
        if (S.chronoInt) clearInterval(S.chronoInt);
        S.chronoInt = null;
        const ov = $("ovAnkiSession");
        if (ov) ov.classList.add("hidden");
        S.queue = [];
        S.current = null;
        S.stats = { ok: 0, mid: 0, bad: 0, total: 0 };
        S.selectionIds.clear();
        S.selectionOrder = [];
        S.manualOrder = null;
        S.dernierExerciceModifie = null;
        S.sessionUI = "full";
        setSessionOverlayLock(false);
        clearPersistedSession();
        renderSyncSessionDock();
        window.renderAnkiV2();
      },
      M.ABANDON_SESSION_TITLE || "Abandonner la session"
    );
  };

  window.abortAnkiV2Session = function () {
    S._evalBusy = false;
    if (S.chronoInt) clearInterval(S.chronoInt);
    S.chronoInt = null;
    setSessionOverlayLock(false);
    const ov = $("ovAnkiSession"); if (ov) ov.classList.add("hidden");
    const s = S.stats || { ok: 0, mid: 0, bad: 0, total: 0 };
    const done = (s.ok || 0) + (s.mid || 0) + (s.bad || 0);
    const fini = !S.queue.length;
    const cardBit = S._endCardSummaryHtml || '';
    S._endCardSummaryHtml = null;
    if (fini && (s.total || done)) {
      const totalLabel = s.total || done;
      const msg =
        `Session terminée !<br>${sessStatsHtml(s.ok, s.mid, s.bad)}<br>` +
        `<b>${done}/${totalLabel}</b> carte${done > 1 ? 's' : ''} faite${done > 1 ? 's' : ''}.` +
        (cardBit ? `<br><br>${cardBit}` : '');
      S.queue = [];
      S.current = null;
      S.selectionIds.clear();
      S.selectionOrder = [];
      S.manualOrder = null;
      S.dernierExerciceModifie = null;
      S.sessionUI = "mini";
      clearPersistedSession();
      renderSyncSessionDock();
      window.renderAnkiV2();
      /* sticky + léger délai : évite qu’un clic « Valider » fantôme ferme le bilan */
      setTimeout(function () {
        window.sysAlert(msg, 'Synchrotron', { sticky: true });
        if (window.hydrateIcons && window.$('ovSysDialog')) window.hydrateIcons(window.$('ovSysDialog'));
      }, 80);
      return;
    } else {
      window.ankiV2PauseSession();
      return;
    }
  };
  function endSession() { window.abortAnkiV2Session(); }

  // ====== CRUD ======
  let editingExoId = null;
  let editingQuickId = null;

  window.ankiV2OpenExoModal = function (opts) {
    if (typeof window.refuseSecondaryFullMutation === 'function'
        && window.refuseSecondaryFullMutation('Appareil secondaire : création de carte indisponible.')) {
      return;
    }
    opts = opts && typeof opts === 'object' ? opts : {};
    ensure(); editingExoId = null;
    const preset = {};
    if (opts.mat) preset.mat = opts.mat;
    if (opts.coursId) {
      S.coursLinkSelection = new Set([opts.coursId]);
      if (!preset.mat) {
        const co = (window.D.cours || []).find(x => x.uid === opts.coursId);
        if (co) preset.mat = co.mat;
      }
    } else {
      S.coursLinkSelection = new Set();
    }
    S.coursLinkQuery = "";
    const ovD = $("ovDevoir"); if (ovD) ovD.classList.add("hidden");
    showExoModal(preset);
  };
  window.ankiV2OpenDevoirModal = function (opts) {
    opts = opts && typeof opts === 'object' ? opts : {};
    const open = function () {
      if (typeof window.showTab === 'function') {
        try { window.showTab('agenda'); } catch (e) { /* ignore */ }
      }
      if (typeof window.agendaOpenModal === 'function') {
        window.agendaOpenModal(opts);
      }
    };
    if (typeof window.ensureScriptsForTab === 'function') {
      window.ensureScriptsForTab('agenda').then(open).catch(open);
    } else {
      open();
    }
  };
  window.ankiV2EditExo = function (id) {
    if (typeof window.refuseSecondaryFullMutation === 'function'
        && window.refuseSecondaryFullMutation('Appareil secondaire : édition de carte indisponible.')) {
      return;
    }
    const c = ankFind(id); if (!c) return;
    if (isDevoirCard(c)) {
      if (typeof window.agendaOpenModal === 'function') {
        window.agendaOpenModal({ id: c.id });
      } else if (typeof window.ankiV2OpenDevoirModal === 'function') {
        window.ankiV2OpenDevoirModal({ id: c.id });
      }
      return;
    }
    if (isQuickCard(c)) {
      editingQuickId = id;
      editingExoId = null;
      S.coursLinkSelection = new Set(c.coursIds || (c.coursId ? [c.coursId] : []));
      S.coursLinkQuery = "";
      window._quickCreateMode = 'single';
      showQuickCreateModal(c);
      return;
    }
    editingExoId = id;
    editingQuickId = null;
    S.coursLinkSelection = new Set(c.coursIds || (c.coursId ? [c.coursId] : []));
    S.coursLinkQuery = "";
    const ovD = $("ovDevoir"); if (ovD) ovD.classList.add("hidden");
    showExoModal(c);
  };
  window.ankiV2DelExo = function (id) {
    if (typeof window.refuseSecondaryFullMutation === 'function'
        && window.refuseSecondaryFullMutation('Appareil secondaire : suppression de carte indisponible.')) {
      return;
    }
    window.sysConfirm("Supprimer la carte " + esc(id) + " ?", () => {
      const baseId = String(id).split('#')[0];
      const before = (window.D.exercices || []).find(c => c && (c.id === id || c.id === baseId));
      const dirtyGroupId = before && before.groupId ? before.groupId : '';
      window.D.exercices = (window.D.exercices || []).filter(c => c.id !== id && c.id !== baseId && c._morceauOf !== id && c._morceauOf !== baseId);
      window.D.devoirs = (window.D.devoirs || []).filter(c => c.id !== id && c.id !== baseId && c._morceauOf !== id && c._morceauOf !== baseId);
      // Purger la session live / persistée des références à cette carte
      if (S.current && ((S.current.id === id || S.current.id === baseId) || S.current._devoirChunkOf === baseId)) {
        S.current = null;
      }
      if (S.queue && S.queue.length) {
        S.queue = S.queue.filter(c => c && c.id !== id && c.id !== baseId && c._devoirChunkOf !== baseId);
      }
      if (window.D.sessionEnCoursV2) {
        const sec = window.D.sessionEnCoursV2;
        if (sec.currentId && (sec.currentId === id || sec.currentId === baseId || String(sec.currentId).startsWith(baseId + '#'))) {
          sec.currentId = null;
        }
        if (Array.isArray(sec.queueIds)) {
          sec.queueIds = sec.queueIds.filter(qid => {
            const b = String(qid).split('#')[0];
            return b !== baseId && qid !== id;
          });
        }
        if (!sec.currentId && !(sec.queueIds && sec.queueIds.length)) {
          delete window.D.sessionEnCoursV2;
        }
      }
      if (dirtyGroupId && typeof window.quickMarkGroupLocalDirty === 'function') {
        window.quickMarkGroupLocalDirty(dirtyGroupId);
      }
      window.save();
      window.renderAnkiV2();
      if (typeof window.renderFlashcards === 'function') {
        try { window.renderFlashcards(); } catch (e) { /* onglet Rapide optionnel */ }
      }
    }, "Suppression");
  };

  function fieldVal(id) {
    const el = $(id);
    if (!el || el.value == null) return '';
    return String(el.value).trim();
  }

  function showFormError(elId, msg) {
    // Délègue au helper global (core-utils) — ne pas appeler le local (pas de récursion)
    if (typeof window.showFormError === 'function' && window.showFormError !== showFormError) {
      return window.showFormError(elId, msg);
    }
    const el = $(elId);
    if (!el) return;
    if (msg) { el.textContent = msg; el.classList.add('visible'); }
    else { el.textContent = ''; el.classList.remove('visible'); }
  }

  function autoGrowTextarea(el, maxPx) {
    if (!el || el.tagName !== 'TEXTAREA') return;
    const max = maxPx || 280;
    el.style.overflowY = 'hidden';
    el.style.height = 'auto';
    const full = el.scrollHeight;
    if (full > max) {
      el.style.height = max + 'px';
      el.style.overflowY = 'auto';
    } else {
      el.style.height = full + 'px';
      el.style.overflowY = 'hidden';
    }
  }

  function bindAutoGrowTextareas(root, maxPx) {
    const scope = root || document;
    scope.querySelectorAll('textarea').forEach(function (ta) {
      if (ta.dataset.autoGrowBound) return;
      ta.dataset.autoGrowBound = '1';
      autoGrowTextarea(ta, maxPx);
      ta.addEventListener('input', function () { autoGrowTextarea(ta, maxPx); });
    });
  }

  function cardHasSrcGuidance(c) {
    return !!(
      (c.sourceEnonce && (c.sourceEnonce.type || c.sourceEnonce.nom || c.sourceEnonce.details || c.sourceEnonce.coursUid))
      || (c.sourceCorrection && (c.sourceCorrection.type || c.sourceCorrection.nom || c.sourceCorrection.details || c.sourceCorrection.coursUid))
    );
  }

  function srcCoursLabel(uid) {
    if (!uid) return '';
    const co = (window.D.cours || []).find(function (x) { return x.uid === uid; });
    if (!co) return String(uid);
    return (co.uid || '') + (co.title ? ' · ' + co.title : '');
  }

  function formatSrcDisplay(src) {
    if (!src) return { type: '', nom: '', details: '' };
    let nom = src.nom || '';
    let details = src.details || '';
    const type = src.type || '';
    if (src.coursUid) {
      const co = (window.D.cours || []).find(function (x) { return x.uid === src.coursUid; });
      if (co) {
        nom = co.title || co.uid;
        const matObj = (window.D.matieres || []).find(function (m) { return m && m.id === co.mat; });
        const matLab = matObj ? (matObj.label || matObj.name || co.mat) : (co.mat || '');
        const clObj = (window.D.classeurs || []).find(function (c) { return c && c.id === co.cl; });
        const clLab = clObj ? (clObj.name || co.cl) : (co.cl || '');
        const interLab = co.inter
          ? (typeof window.getInterName === 'function' && clObj
            ? window.getInterName(clObj, co.inter)
            : String(co.inter))
          : '';
        const path = [matLab, clLab, interLab].filter(Boolean).join(' › ');
        const bits = [co.uid];
        if (path) bits.push(path);
        if (details) bits.push(details);
        details = bits.join(' · ');
      } else {
        nom = nom || src.coursUid;
      }
    }
    return { type: type, nom: nom, details: details };
  }

  function srcArianeKey(prefix, side) {
    return String(prefix || 'exo') + String(side || 'Enonce');
  }

  function ensureSrcArianeState(prefix, side, seedUid) {
    if (!S.srcAriane) S.srcAriane = Object.create(null);
    const key = srcArianeKey(prefix, side);
    if (!S.srcAriane[key]) S.srcAriane[key] = { mat: '', cl: '', inter: '' };
    if (seedUid) {
      const co = (window.D.cours || []).find(function (x) { return x.uid === seedUid; });
      if (co) {
        S.srcAriane[key] = {
          mat: String(co.mat || ''),
          cl: String(co.cl || ''),
          inter: String(co.inter || '')
        };
      }
    }
    return S.srcAriane[key];
  }

  function renderSrcArianeBody(prefix, side) {
    const key = srcArianeKey(prefix, side);
    const nav = ensureSrcArianeState(prefix, side);
    const list = (window.D.cours || []).filter(function (c) {
      if (!c) return false;
      if (typeof window.isCoursUnite === 'function' ? window.isCoursUnite(c) : (c.role === 'unite' || c.isUnite)) return false;
      return true;
    });
    const tree = typeof window.buildCoursBrowseTree === 'function'
      ? window.buildCoursBrowseTree(list)
      : [];
    const mats = window.D.matieres || [];
    const cls = window.D.classeurs || [];
    const js = window.escapeJsStr || function (s) { return String(s || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'"); };
    const p = esc(prefix);
    const s = esc(side);

    const matNode = nav.mat ? tree.find(function (m) { return m.id === nav.mat; }) : null;
    let matNodeEff = matNode;
    if (nav.mat && !matNodeEff) {
      const matExists = mats.some(function (m) { return m.id === nav.mat; });
      const linked = typeof window.listClasseursForArianeMat === 'function'
        ? window.listClasseursForArianeMat(nav.mat, null) : [];
      if (matExists && linked.length) matNodeEff = { id: nav.mat, count: 0, classeurs: linked };
    }
    let clNode = matNodeEff && nav.cl ? matNodeEff.classeurs.find(function (c) { return c.id === nav.cl; }) : null;
    if (nav.mat && nav.cl && !clNode) {
      const clObj = cls.find(function (x) { return x.id === nav.cl; });
      if (clObj && typeof window.classeurVisibleForMat === 'function'
          && window.classeurVisibleForMat(clObj, nav.mat, 0)) {
        clNode = { id: nav.cl, count: 0, inters: [] };
      }
    }
    let interNode = clNode && nav.inter ? (clNode.inters || []).find(function (i) { return i.id === nav.inter; }) : null;
    if (clNode && nav.inter && !interNode) {
      const clObj = cls.find(function (x) { return x.id === clNode.id; });
      const max = (clObj && clObj.maxInter) || 12;
      const n = parseInt(nav.inter, 10);
      if (!isNaN(n) && n >= 1 && n <= max) {
        interNode = { id: String(n).padStart(2, '0'), count: 0, cours: [] };
      }
    }

    if (nav.mat && !matNodeEff) { nav.mat = ''; nav.cl = ''; nav.inter = ''; }
    else if (nav.cl && !clNode) { nav.cl = ''; nav.inter = ''; }
    else if (nav.inter && !interNode) { nav.inter = ''; }

    const mo = matNodeEff ? (mats.find(function (x) { return x.id === matNodeEff.id; }) || { name: matNodeEff.id, color: '#6a6a88' }) : null;
    const co = clNode ? (cls.find(function (x) { return x.id === clNode.id; }) || { name: clNode.id, color: '#5b8df7', interNames: {} }) : null;
    const chev = window.iconHtml ? window.iconHtml('chevron-right', 12) : '›';

    let crumbs = '<button type="button" class="cours-bc-crumb' + (!nav.mat ? ' is-current' : '') +
      '" onclick="window.ankiV2SrcArianeNav(\'' + p + '\',\'' + s + '\',\'reset\')">' +
      (window.iconHtml ? window.iconHtml('home', 12) : '') + ' Docs</button>';
    if (nav.mat && mo) {
      crumbs += '<span class="cours-bc-sep" aria-hidden="true">' + chev + '</span>';
      crumbs += '<button type="button" class="cours-bc-crumb' + (!nav.cl ? ' is-current' : '') +
        '" onclick="window.ankiV2SrcArianeNav(\'' + p + '\',\'' + s + '\',\'mat\',\'' + js(nav.mat) + '\')">' + esc(mo.name) + '</button>';
    }
    if (nav.cl && co) {
      crumbs += '<span class="cours-bc-sep" aria-hidden="true">' + chev + '</span>';
      crumbs += '<button type="button" class="cours-bc-crumb' + (!nav.inter ? ' is-current' : '') +
        '" onclick="window.ankiV2SrcArianeNav(\'' + p + '\',\'' + s + '\',\'cl\',\'' + js(nav.cl) + '\')">' + esc(co.name) + '</button>';
    }
    if (nav.inter && interNode) {
      const interLabel = typeof window.getInterName === 'function' ? window.getInterName(co, interNode.id) : interNode.id;
      crumbs += '<span class="cours-bc-sep" aria-hidden="true">' + chev + '</span>';
      crumbs += '<span class="cours-bc-crumb is-current">' + esc(interLabel) + '</span>';
    }

    let body = '';
    if (!nav.mat) {
      const matList = typeof window.listMatsForAriane === 'function'
        ? window.listMatsForAriane(tree)
        : tree;
      if (!matList.length) {
        body = '<div class="cours-bc-empty">Aucun document.</div>';
      } else {
        body = '<div class="cours-bc-grid anki-src-ariane-grid">' + matList.map(function (m) {
          const mat = mats.find(function (x) { return x.id === m.id; }) || { name: m.id, color: '#6a6a88' };
          const meta = m.count ? (m.count + ' doc' + (m.count > 1 ? 's' : '')) : 'lié';
          return '<button type="button" class="cours-bc-tile" style="--mat-color:' + esc(mat.color) + '" onclick="window.ankiV2SrcArianeNav(\'' + p + '\',\'' + s + '\',\'mat\',\'' + js(m.id) + '\')">' +
            '<span class="cours-bc-tile-name">' + esc(mat.name) + '</span>' +
            '<span class="cours-bc-tile-meta">' + esc(meta) + '</span></button>';
        }).join('') + '</div>';
      }
    } else if (!nav.cl) {
      const clList = typeof window.listClasseursForArianeMat === 'function'
        ? window.listClasseursForArianeMat(nav.mat, matNodeEff)
        : ((matNodeEff && matNodeEff.classeurs) || []);
      if (!clList.length) {
        body = '<div class="cours-bc-empty">Aucun classeur lié à cette matière.</div>';
      } else {
        body = '<div class="cours-bc-grid anki-src-ariane-grid">' + clList.map(function (c) {
          const cl = cls.find(function (x) { return x.id === c.id; }) || { name: c.id, color: mo.color };
          const meta = c.count ? String(c.count) : 'vide';
          return '<button type="button" class="cours-bc-tile" style="--mat-color:' + esc(cl.color || mo.color) + '" onclick="window.ankiV2SrcArianeNav(\'' + p + '\',\'' + s + '\',\'cl\',\'' + js(c.id) + '\')">' +
            '<span class="cours-bc-tile-name">' + esc(cl.name) + '</span>' +
            '<span class="cours-bc-tile-meta">' + esc(meta) + '</span></button>';
        }).join('') + '</div>';
      }
    } else if (!nav.inter) {
      let inters = (clNode.inters || []).slice();
      if (!inters.length && co) {
        const max = co.maxInter || 12;
        inters = [];
        for (let i = 1; i <= max; i++) {
          inters.push({ id: String(i).padStart(2, '0'), count: 0, cours: [] });
        }
      }
      body = '<div class="cours-bc-grid anki-src-ariane-grid">' + inters.map(function (i) {
        const label = typeof window.getInterName === 'function' ? window.getInterName(co, i.id) : i.id;
        const meta = i.count ? String(i.count) : 'vide';
        return '<button type="button" class="cours-bc-tile" style="--mat-color:' + esc(mo.color) + '" onclick="window.ankiV2SrcArianeNav(\'' + p + '\',\'' + s + '\',\'inter\',\'' + js(i.id) + '\')">' +
          '<span class="cours-bc-tile-name">' + esc(label) + '</span>' +
          '<span class="cours-bc-tile-meta">' + esc(meta) + '</span></button>';
      }).join('') + '</div>';
    } else {
      const docs = interNode.cours || [];
      if (!docs.length) {
        body = '<div class="cours-bc-empty">Aucun document ici.</div>';
      } else {
        body = '<div class="anki-src-ariane-docs">' + docs.map(function (doc) {
          return '<button type="button" class="anki-src-ariane-doc" onclick="window.ankiV2SrcArianeSelect(\'' + p + '\',\'' + s + '\',\'' + js(doc.uid) + '\')">' +
            '<span class="mono">' + esc(doc.uid) + '</span>' +
            '<span>' + esc(doc.title || '') + '</span></button>';
        }).join('') + '</div>';
      }
    }

    return '<nav class="cours-bc-bar anki-src-ariane-bar" aria-label="Fil d’Ariane guidage">' + crumbs + '</nav>' +
      '<div class="anki-src-ariane-body">' + body + '</div>';
  }

  function refreshSrcArianeUI(prefix, side) {
    const wrap = $(prefix + 'Src' + side + 'Ariane');
    if (!wrap) return;
    wrap.innerHTML = renderSrcArianeBody(prefix, side);
    window.hydrateIcons(wrap);
  }

  function syncSrcModeVisibility(prefix, side) {
    const typeEl = $(prefix + 'Src' + side + 'Type');
    const livre = $(prefix + 'Src' + side + 'LivreFields');
    const cours = $(prefix + 'Src' + side + 'CoursFields');
    if (!typeEl) return;
    const isCours = typeEl.value === 'cours';
    if (livre) livre.classList.toggle('hidden', isCours);
    if (cours) cours.classList.toggle('hidden', !isCours);
    if (isCours) refreshSrcArianeUI(prefix, side);
    refreshSrcLivrePick(prefix, side);
  }

  function getSrcCardMat(prefix) {
    const el = $(prefix + 'Mat');
    return el ? String(el.value || '').trim() : '';
  }

  /** Select livres (matière) pour type=livre — catalogue uniquement, pas de saisie libre. */
  function refreshSrcLivrePick(prefix, side) {
    if (prefix !== 'exo' && prefix !== 'xlab') return;
    const typeEl = $(prefix + 'Src' + side + 'Type');
    const pickWrap = $(prefix + 'Src' + side + 'LivrePick');
    const nomWrap = $(prefix + 'Src' + side + 'NomWrap');
    const nomEl = $(prefix + 'Src' + side + 'Nom');
    const nomLab = $(prefix + 'Src' + side + 'NomLab');
    if (!typeEl) return;
    const type = typeEl.value;
    const isLivre = type === 'livre';
    if (nomLab) {
      nomLab.textContent = isLivre ? 'Livre' : (type === 'classeur' ? 'Nom (classeur)' : 'Nom (livre / classeur)');
    }
    if (!isLivre) {
      if (pickWrap) { pickWrap.classList.add('hidden'); pickWrap.innerHTML = ''; }
      if (nomWrap) nomWrap.classList.remove('hidden');
      return;
    }
    const matId = getSrcCardMat(prefix);
    const livres = (typeof window.listLivresForMat === 'function' && matId)
      ? window.listLivresForMat(matId)
      : [];
    const curNom = nomEl ? String(nomEl.value || '').trim() : '';
    const curLivreId = nomEl && nomEl.dataset ? String(nomEl.dataset.livreId || '') : '';

    if (nomWrap) nomWrap.classList.add('hidden');

    if (!matId) {
      if (pickWrap) {
        pickWrap.classList.remove('hidden');
        pickWrap.innerHTML = '<p class="anki-mut anki-livre-pick-empty">Choisis d’abord une matière pour lister les livres.</p>' +
          '<input type="hidden" id="' + prefix + 'Src' + side + 'LivreId" value="">';
      }
      return;
    }
    if (!livres.length) {
      if (pickWrap) {
        pickWrap.classList.remove('hidden');
        pickWrap.innerHTML = '<p class="anki-mut anki-livre-pick-empty">Aucun livre pour cette matière — crée-en dans Organisation → Classeurs.</p>' +
          '<input type="hidden" id="' + prefix + 'Src' + side + 'LivreId" value="">';
      }
      if (nomEl) {
        nomEl.value = '';
        if (nomEl.dataset) delete nomEl.dataset.livreId;
      }
      return;
    }

    let selected = '';
    if (curLivreId && livres.some(function (l) { return l.id === curLivreId; })) {
      selected = curLivreId;
    } else if (curNom) {
      const byName = livres.find(function (l) {
        return String(l.name || '').trim().toLowerCase() === curNom.toLowerCase();
      });
      selected = byName ? byName.id : '';
    }

    const tiles = livres.map(function (l) {
      const on = selected === l.id;
      const col = l.color || '#5b8df7';
      return (
        '<button type="button" class="anki-livre-pick-btn' + (on ? ' is-on' : '') + '" role="option" ' +
          'aria-selected="' + (on ? 'true' : 'false') + '" data-livre-id="' + esc(l.id) + '" ' +
          'style="--livre-color:' + esc(col) + '" ' +
          'onclick="window.ankiV2SrcLivrePick(\'' + prefix + '\',\'' + side + '\',\'' +
          (typeof window.escapeJsStr === 'function' ? window.escapeJsStr(l.id) : String(l.id).replace(/'/g, "\\'")) +
          '\')">' +
          '<span class="anki-livre-pick-name">' + esc(l.name || l.id) + '</span>' +
        '</button>'
      );
    }).join('');

    if (pickWrap) {
      pickWrap.classList.remove('hidden');
      pickWrap.innerHTML =
        '<div class="fg anki-livre-pick-fg"><label>Livre</label>' +
          '<div class="anki-livre-pick-grid" role="listbox" aria-label="Livres de la matière">' + tiles + '</div>' +
          '<input type="hidden" id="' + prefix + 'Src' + side + 'LivreId" value="' + esc(selected) + '">' +
        '</div>';
    }
    if (selected && nomEl) {
      const lv = livres.find(function (l) { return l.id === selected; });
      if (lv) {
        nomEl.value = lv.name || '';
        if (nomEl.dataset) nomEl.dataset.livreId = lv.id;
      }
    } else if (nomEl) {
      nomEl.value = '';
      if (nomEl.dataset) delete nomEl.dataset.livreId;
    }
  }

  window.ankiV2SrcLivrePick = function (prefix, side, livreId) {
    const hid = $(prefix + 'Src' + side + 'LivreId');
    const nomEl = $(prefix + 'Src' + side + 'Nom');
    const nomWrap = $(prefix + 'Src' + side + 'NomWrap');
    const pickWrap = $(prefix + 'Src' + side + 'LivrePick');
    const v = livreId != null ? String(livreId) : (hid ? hid.value : '');
    if (nomWrap) nomWrap.classList.add('hidden');
    if (!v) {
      if (hid) hid.value = '';
      if (nomEl) {
        nomEl.value = '';
        if (nomEl.dataset) delete nomEl.dataset.livreId;
      }
      if (pickWrap) {
        pickWrap.querySelectorAll('.anki-livre-pick-btn').forEach(function (btn) {
          btn.classList.remove('is-on');
          btn.setAttribute('aria-selected', 'false');
        });
      }
      return;
    }
    const livres = typeof window.listLivresForMat === 'function'
      ? window.listLivresForMat(getSrcCardMat(prefix))
      : [];
    const lv = livres.find(function (l) { return l.id === v; });
    if (!lv) return;
    if (hid) hid.value = lv.id;
    if (nomEl) {
      nomEl.value = lv.name || '';
      if (nomEl.dataset) nomEl.dataset.livreId = lv.id;
    }
    if (pickWrap) {
      pickWrap.querySelectorAll('.anki-livre-pick-btn').forEach(function (btn) {
        const on = btn.getAttribute('data-livre-id') === lv.id;
        btn.classList.toggle('is-on', on);
        btn.setAttribute('aria-selected', on ? 'true' : 'false');
      });
    }
  };

  window.ankiV2SrcTypeChange = function (prefix, side) {
    syncSrcModeVisibility(prefix, side);
  };

  window.ankiV2SrcArianeNav = function (prefix, side, level, id) {
    const nav = ensureSrcArianeState(prefix, side);
    if (level === 'reset') {
      nav.mat = ''; nav.cl = ''; nav.inter = '';
    } else if (level === 'mat') {
      nav.mat = String(id || ''); nav.cl = ''; nav.inter = '';
    } else if (level === 'cl') {
      nav.cl = String(id || ''); nav.inter = '';
    } else if (level === 'inter') {
      nav.inter = String(id || '');
    }
    refreshSrcArianeUI(prefix, side);
  };

  window.ankiV2SrcArianeSelect = function (prefix, side, uid) {
    const hid = $(prefix + 'Src' + side + 'CoursUid');
    const chip = $(prefix + 'Src' + side + 'CoursChip');
    if (hid) hid.value = uid || '';
    if (chip) {
      if (uid) {
        chip.classList.remove('hidden');
        chip.innerHTML = '<span class="anki-link-chip" style="cursor:default;">' + esc(srcCoursLabel(uid)) +
          ' <button type="button" class="anki-src-clear" onclick="window.ankiV2SrcArianeClear(\'' + esc(prefix) + '\',\'' + esc(side) + '\')" aria-label="Retirer">' +
          (window.iconHtml ? window.iconHtml('x', 12) : '×') + '</button></span>';
      } else {
        chip.classList.add('hidden');
        chip.innerHTML = '';
      }
    }
  };

  window.ankiV2SrcArianeClear = function (prefix, side) {
    window.ankiV2SrcArianeSelect(prefix, side, '');
  };

  function renderSrcSideFields(c, prefix, side, labels) {
    const src = side === 'Enonce' ? (c.sourceEnonce || {}) : (c.sourceCorrection || {});
    const id = prefix;
    const type = src.type || '';
    const isCours = type === 'cours' || (!!src.coursUid && type !== 'livre' && type !== 'classeur' && type !== 'app');
    const effectiveType = isCours ? 'cours' : type;
    const coursUid = src.coursUid || '';
    ensureSrcArianeState(prefix, side, coursUid);

    const corAppOpt = side === 'Cor'
      ? `<option value="app" ${effectiveType === 'app' ? 'selected' : ''}>Dans l'app</option>`
      : '';

    return `
      <div class="anki-src-side" data-src-side="${side}">
        <div class="anki-modal-row">
          <div class="fg"><label>${labels.typeLabel}</label>
            <select id="${id}Src${side}Type" onchange="window.ankiV2SrcTypeChange('${id}','${side}')">
              <option value="">— Aucun —</option>
              <option value="livre" ${effectiveType === 'livre' ? 'selected' : ''}>Livre</option>
              <option value="classeur" ${effectiveType === 'classeur' ? 'selected' : ''}>Classeur</option>
              <option value="cours" ${effectiveType === 'cours' ? 'selected' : ''}>Cours (fil d’Ariane)</option>
              ${corAppOpt}
            </select>
          </div>
        </div>
        <div id="${id}Src${side}LivreFields" class="anki-src-livre-fields${effectiveType === 'cours' ? ' hidden' : ''}">
          <div id="${id}Src${side}LivrePick" class="anki-src-livre-pick${effectiveType === 'livre' ? '' : ' hidden'}"></div>
          <div class="anki-modal-row${effectiveType === 'livre' ? ' anki-modal-row--livre-det' : ''}">
            <div class="fg${effectiveType === 'livre' ? ' hidden' : ''}" id="${id}Src${side}NomWrap">
              <label id="${id}Src${side}NomLab">${labels.nomLabel}</label>
              <input type="text" id="${id}Src${side}Nom" ${id === 'exo' && side === 'Enonce' ? 'data-testid="src-enonce-nom"' : ''}${id === 'exo' && side === 'Cor' ? 'data-testid="src-cor-nom"' : ''} placeholder="${labels.nomPh}" value="${esc(src.nom || '')}"${src.livreId ? ` data-livre-id="${esc(src.livreId)}"` : ''}>
            </div>
            <div class="fg"><label>${labels.detLabel}</label>
              <input type="text" id="${id}Src${side}Det" ${id === 'exo' && side === 'Enonce' ? 'data-testid="src-enonce-det"' : ''}${id === 'exo' && side === 'Cor' ? 'data-testid="src-cor-det"' : ''} placeholder="${labels.detPh}" value="${esc((!isCours && src.details) || '')}">
            </div>
          </div>
        </div>
        <div id="${id}Src${side}CoursFields" class="anki-src-cours-fields${effectiveType === 'cours' ? '' : ' hidden'}">
          <input type="hidden" id="${id}Src${side}CoursUid" value="${esc(coursUid)}">
          <div id="${id}Src${side}CoursChip" class="anki-src-cours-chip${!coursUid ? ' hidden' : ''}">${coursUid
            ? '<span class="anki-link-chip" style="cursor:default;">' + esc(srcCoursLabel(coursUid)) +
              ' <button type="button" class="anki-src-clear" onclick="window.ankiV2SrcArianeClear(\'' + esc(id) + '\',\'' + side + '\')" aria-label="Retirer">' +
              (window.iconHtml ? window.iconHtml('x', 12) : '×') + '</button></span>'
            : ''}</div>
          <div id="${id}Src${side}Ariane" class="anki-src-ariane cours-bc-page"></div>
          <div class="fg"><label>Remarque <span class="anki-mut" style="font-weight:normal;">(page, exo…)</span></label>
            <input type="text" id="${id}Src${side}Remark" placeholder="Ex: p.12, ex.3b" value="${esc((isCours && src.details) || '')}">
          </div>
        </div>
      </div>`;
  }

  function renderSrcGuidanceBlock(c, prefix, summaryHtml) {
    const open = cardHasSrcGuidance(c) ? ' open' : '';
    const id = prefix;
    const enonceLabels = {
      typeLabel: id === 'devoir' ? 'Sujet · Type' : 'Énoncé · Type',
      nomLabel: id === 'devoir' ? 'Nom' : 'Nom (livre / classeur)',
      nomPh: id === 'devoir' ? 'Ex: Feuille distribuée en cours' : 'Ex: HPrépa MP',
      detLabel: id === 'devoir' ? 'Détails' : 'Détails (page, exo, onglet…)',
      detPh: id === 'devoir' ? 'Ex: p.2 ex.4 à 7' : 'Ex: p.142 ex.7'
    };
    const corLabels = {
      typeLabel: 'Corrigé · Type',
      nomLabel: 'Nom',
      nomPh: id === 'devoir' ? 'Ex: Corrigé prof' : 'Ex: Corrigé HPrépa',
      detLabel: 'Détails',
      detPh: id === 'devoir' ? 'Ex: après rendu' : 'Ex: p.480, vidéo, onglet jaune'
    };
    return `
      <details class="anki-src-block anki-src-fold"${open}>
        <summary class="anki-src-fold-summary">${summaryHtml}</summary>
        <div class="anki-src-fold-body">
          <div class="anki-src-section">
            <h4 class="anki-src-section-title">${id === 'devoir' ? 'Sujet' : 'Énoncé'}</h4>
            ${renderSrcSideFields(c, id, 'Enonce', enonceLabels)}
          </div>
          <div class="anki-src-section">
            <h4 class="anki-src-section-title">Corrigé</h4>
            ${renderSrcSideFields(c, id, 'Cor', corLabels)}
          </div>
        </div>
      </details>`;
  }

  function wireSrcGuidanceBlock(prefix) {
    ['Enonce', 'Cor'].forEach(function (side) {
      syncSrcModeVisibility(prefix, side);
      const typeEl = $(prefix + 'Src' + side + 'Type');
      if (typeEl && typeEl.value === 'cours') refreshSrcArianeUI(prefix, side);
      refreshSrcLivrePick(prefix, side);
    });
    const matEl = $(prefix + 'Mat');
    if (matEl && !matEl._srcLivreMatBound) {
      matEl._srcLivreMatBound = true;
      matEl.addEventListener('change', function () {
        ['Enonce', 'Cor'].forEach(function (side) {
          refreshSrcLivrePick(prefix, side);
        });
      });
    }
  }

  function renderStatutChecks(c, prefix) {
    const isActif = c.statut === 'actif';
    const id = prefix;
    return `
      <div class="anki-statut-encart" id="${id}StatGroup">
        <input type="hidden" id="${id}Stat" value="${isActif ? 'actif' : 'reservoir'}">
        <div class="anki-statut-picker" role="group" aria-label="Statut de la carte">
          <button type="button" class="anki-statut-card${!isActif ? ' is-active' : ''}" data-stat="reservoir" onclick="window.ankiV2SetCardStatut('${id}', 'reservoir')">
            <span class="anki-statut-option-title">Réservoir</span>
            <span class="anki-mut anki-statut-hint">En attente d'activation</span>
          </button>
          <button type="button" class="anki-statut-card${isActif ? ' is-active' : ''}" data-stat="actif" onclick="window.ankiV2SetCardStatut('${id}', 'actif')">
            <span class="anki-statut-option-title">Actif</span>
            <span class="anki-mut anki-statut-hint">Entre dans les révisions</span>
          </button>
        </div>
      </div>`;
  }

  window.ankiV2SetCardStatut = function (prefix, value) {
    const hidden = $(prefix + 'Stat');
    const group = $(prefix + 'StatGroup');
    if (!hidden || !group) return;
    hidden.value = value === 'actif' ? 'actif' : 'reservoir';
    group.querySelectorAll('.anki-statut-card').forEach(function (btn) {
      btn.classList.toggle('is-active', btn.getAttribute('data-stat') === hidden.value);
    });
  };

  function showExoModal(c) {
    let ov = $("ovExo");
    if (!ov) { ov = document.createElement("div"); ov.id = "ovExo"; ov.className = "ov ov-scroll"; document.body.appendChild(ov); }
    ov.classList.add('ov-scroll');
    ov.classList.remove("hidden");
    const matOpts = '<option value="">— Choisir —</option>' + (typeof window.listSelectableMatieres === 'function'
      ? window.listSelectableMatieres({ includeId: c.mat || '' })
      : (window.D.matieres || [])
    ).map(m => `<option value="${m.id}" ${m.id === c.mat ? 'selected' : ''}>${esc(m.label)} — ${esc(m.name)}</option>`).join('');
    const profileOpts = window.AnkiAlgoV2.profileOptionsHtml(c.profil || 'COURS', esc);
    const tempsMin = c.tempsCible ? (c.tempsCible / 60) : 1;
    const initialChapitreId = resolveCardChapitreId(c) || '';

    ov.innerHTML = `
      <div class="modal anki-modal-exo card-type-surface card-type-main">
        <h2>${editingExoId ? window.iconLabel('pencil', 'Modifier') : window.iconLabel('sparkles', 'Nouvelle carte')} ${window.cardTypeBadgeHtml ? window.cardTypeBadgeHtml('main') : ''} <span class="anki-mut" style="font-size:13px;font-weight:normal;">Principale</span></h2>
        <div id="exoFormError" class="anki-form-error" role="alert"></div>
        <div class="fg">
          <label>Titre court *</label>
          <input type="text" id="exoTitre" placeholder="Ex: Théorème énergie cinétique" value="${esc(c.titre || '')}" required>
        </div>
        <div class="fg">
          <label>Énoncé <span class="anki-mut" style="font-weight:normal;">(facultatif · LaTeX Easy)</span></label>
          <div class="quick-face-field">
            <textarea id="exoQ" rows="3" placeholder="Texte libre ou formule…">${esc(c.question || '')}</textarea>
            <button type="button" class="bs" onclick="window.ankiV2ExoOpenLatex('recto')" title="Éditer avec LaTeX Easy">${window.iconLabel('sigma', 'LaTeX')}</button>
          </div>
        </div>
        <div class="fg">
          <label>Réponse <span class="anki-mut" style="font-weight:normal;">(facultatif · LaTeX Easy)</span></label>
          <div class="quick-face-field">
            <textarea id="exoR" rows="2" placeholder="Corrigé court ou formule…">${esc(c.reponse || '')}</textarea>
            <button type="button" class="bs" onclick="window.ankiV2ExoOpenLatex('verso')" title="Éditer avec LaTeX Easy">${window.iconLabel('sigma', 'LaTeX')}</button>
          </div>
        </div>
        <div class="anki-modal-row">
          <div class="fg"><label>Matière *</label><select id="exoMat">${matOpts}</select></div>
          <div class="fg"><label>Profil</label><select id="exoProf">${profileOpts}</select></div>
        </div>
        <div class="fg" id="exoChapitreWrap">
          <label>Chapitre Programme <span class="anki-mut" style="font-weight:normal;">(regroupe la carte dans Synchrotron)</span></label>
          ${renderExoChapitreSelect(c.mat || '', initialChapitreId)}
          <p class="anki-mut" style="font-size:11px;margin:6px 0 0;line-height:1.4;">Si le chapitre a un cours unité, il est aussi ajouté aux cours liés (révisions / Play chapitre).</p>
        </div>
        <div class="anki-modal-row anki-modal-row--meta">
          <div class="fg fg-importance">
            <label>Importance</label>
            <div class="anki-importance-encart">
              ${window.starPickerHtml('exoImportance', cardImportance(c))}
              <p class="anki-mut anki-importance-tip">Plus d'étoiles → monte plus vite en session et revient plus souvent.</p>
            </div>
          </div>
          <div class="fg fg-statut">
            <div class="anki-statut-duration">
              <label>Durée <span class="anki-mut" style="font-weight:normal;">(h:mm)</span></label>
              ${durationPickerHtml(tempsMin, {
                hId: 'exoTimeH',
                mId: 'exoTimeM',
                minTotal: 1,
                maxTotal: 540,
                minuteStep: 1,
                editable: true,
                wrapClass: 'anki-hmm-boxes anki-hmm-boxes--compact'
              })}
            </div>
            <label>Statut</label>
            ${renderStatutChecks(c, 'exo')}
          </div>
        </div>

        ${renderSrcGuidanceBlock(c, 'exo', window.iconLabel('book-open', '<b>Guidage physique</b> <span class="anki-mut" style="font-weight:normal;">— où trouver l\'énoncé et le corrigé (facultatif)</span>'))}

        <div class="fg">
          <label>Cours liés <span class="anki-mut" style="font-weight:normal;">(fil d’Ariane · recherche · plusieurs possibles)</span></label>
          <p class="anki-mut" style="font-size:11px;margin:0 0 8px;line-height:1.4;">Limités à la matière choisie ci-dessus.</p>
          <div id="exoCoursAriane" class="anki-src-ariane anki-cours-link-ariane"></div>
          ${searchField('Titre, classeur, code…', `id="exoCoursSearch" oninput="window.ankiV2CoursLinkSearch(this.value,'exo')"`)}
          <div id="exoCoursSelected" class="anki-link-selected"></div>
          <div id="exoCoursResults" class="anki-link-results"></div>
        </div>

        ${editingExoId ? `<div class="fg"><label>Identifiant</label><div class="uidbox">${c.id}</div></div>` : ''}

        <div class="macts">
          ${typeof window.uiModalActions === 'function'
            ? window.uiModalActions({ overlayId: 'ovExo', saveClick: 'window.ankiV2SaveExo()' })
            : '<button class="bs" onclick="window.hideOverlay(\'ovExo\')">Annuler</button><button class="bp" onclick="window.ankiV2SaveExo()">Enregistrer</button>'}
        </div>
      </div>
    `;
    renderCoursLinkUI('exo');
    wireCoursLinkMat('exo');
    wireExoChapitreMat();
    window.hydrateIcons(ov);
    bindAutoGrowTextareas(ov);
    wireEditableDurationPicker({
      hId: 'exoTimeH',
      mId: 'exoTimeM',
      minTotal: 1,
      maxTotal: 540
    });
    wireSrcGuidanceBlock('exo');
    if (typeof window.ensureFormLibs === 'function') {
      Promise.resolve(window.ensureFormLibs()).then(function () {
        if (typeof window.enhanceFormControls === 'function') window.enhanceFormControls(ov);
        /* Re-applique Choices sur le chapitre (évite le <select> natif Safari) */
        const chapSel = $('exoChapitre');
        if (chapSel && typeof window.fcEnhanceSelect === 'function') window.fcEnhanceSelect(chapSel);
      }).catch(function () {});
    } else if (typeof window.enhanceFormControls === 'function') {
      window.enhanceFormControls(ov);
      const chapSel = $('exoChapitre');
      if (chapSel && typeof window.fcEnhanceSelect === 'function') window.fcEnhanceSelect(chapSel);
    }
  }

  /** Ancien modal découpe — redirige vers l’onglet Agenda. */
  function showDevoirModal(c) {
    var opts = (c && c.id) ? { id: c.id } : {};
    if (c && c.mat && !opts.id) opts.mat = c.mat;
    window.ankiV2OpenDevoirModal(opts);
  }

  function applyDevoirDecoupe() {
    return null;
  }

  window.ankiV2SaveExo = function () {
    if (typeof window.refuseSecondaryFullMutation === 'function'
        && window.refuseSecondaryFullMutation('Appareil secondaire : création de carte indisponible.')) {
      return;
    }
    if (window._exoSaveInFlight) return;
    showFormError('exoFormError', '');
    const titre = fieldVal('exoTitre');
    const q = fieldVal('exoQ');
    const r = fieldVal('exoR');
    const matV = fieldVal('exoMat');
    const profil = fieldVal('exoProf') || 'COURS';
    const tempsMin = readDurationFromPicker('exoTimeH', 'exoTimeM', null, null, 1, 540);
    const temps = Math.round(tempsMin * 60);
    const importance = window.getStarPickerValue('exoImportance');
    const stat = fieldVal('exoStat') || 'reservoir';
    let coursIds = Array.from(S.coursLinkSelection || []);
    const chapitreId = fieldVal('exoChapitre') || '';
    coursIds = ensureUniteInCoursIds(chapitreId, coursIds);

    function readSrc(prefix) {
      const type = fieldVal('exoSrc' + prefix + 'Type');
      if (!type) return null;
      if (type === 'cours') {
        const coursUid = fieldVal('exoSrc' + prefix + 'CoursUid');
        const remark = fieldVal('exoSrc' + prefix + 'Remark');
        if (!coursUid) return null;
        const co = (window.D.cours || []).find(function (x) { return x.uid === coursUid; });
        return {
          type: 'cours',
          coursUid: coursUid,
          nom: co ? (co.title || co.uid) : coursUid,
          details: remark || ''
        };
      }
      const nom = fieldVal('exoSrc' + prefix + 'Nom');
      const det = fieldVal('exoSrc' + prefix + 'Det');
      if (type === 'livre') {
        const livreSel = fieldVal('exoSrc' + prefix + 'LivreId');
        const nomEl = $('exoSrc' + prefix + 'Nom');
        let livreId = '';
        if (livreSel && livreSel !== '__free__') livreId = livreSel;
        else if (nomEl && nomEl.dataset && nomEl.dataset.livreId) livreId = nomEl.dataset.livreId;
        if (!livreId) return null;
        const lv = ((window.D && window.D.classeurs) || []).find(function (x) {
          return x && x.id === livreId
            && (typeof window.isLivreClasseur !== 'function' || window.isLivreClasseur(x));
        });
        if (!lv) return null;
        return {
          type: 'livre',
          livreId: lv.id,
          nom: lv.name || '',
          details: det || ''
        };
      }
      if (!nom && !det) return null;
      return { type: type || 'livre', nom: nom, details: det };
    }
    const sourceEnonce = readSrc('Enonce');
    const sourceCorrection = readSrc('Cor');

    if (!titre || !matV) {
      showFormError('exoFormError', 'Titre et matière sont obligatoires.');
      return;
    }

    let createdCard = null;
    let editSnapshot = null;
    const editId = editingExoId;

    if (!editId && typeof window.findAnkiMainDuplicate === 'function') {
      const dup = window.findAnkiMainDuplicate({ titre: titre, question: q, reponse: r, mat: matV });
      if (dup) {
        showFormError('exoFormError',
          'Une carte X- identique existe déjà (' + dup.id + '). Modifie-la plutôt que d’en créer une seconde.');
        return;
      }
    }

    window._exoSaveInFlight = true;

    if (editId) {
      const c = ankFind(editId);
      if (!c || isDevoirCard(c)) return;
      editSnapshot = Object.assign({}, c);
      Object.assign(c, {
        titre: titre,
        question: q,
        reponse: r,
        mat: matV,
        profil: profil,
        tempsCible: temps,
        importance: importance,
        statut: stat,
        coursIds: coursIds,
        chapitreId: chapitreId || ''
      });
      if (!c.chapitreId) delete c.chapitreId;
      delete c.priorite;
      if (sourceEnonce) c.sourceEnonce = sourceEnonce;
      else delete c.sourceEnonce;
      if (sourceCorrection) c.sourceCorrection = sourceCorrection;
      else delete c.sourceCorrection;
      delete c.type;
      delete c.dateLimite;
      delete c._morceauxTotal;
      delete c._morceauxFaits;
      delete c._dureeTotaleMin;
      delete c.coursId;
      if (stat === 'actif' && !c.dateProchaineRevision) {
        c.dateProchaineRevision = window.AnkiAlgoV2.todayISO();
      }
    } else {
      const existing = ankExistingIds();
      const newId = window.AnkiAlgoV2.genExoUid('X', existing);
      const easeProf = window.AnkiAlgoV2.getProfile(profil);
      createdCard = {
        id: newId,
        titre: titre,
        question: q,
        reponse: r,
        mat: matV,
        profil: profil,
        tempsCible: temps,
        importance: importance,
        statut: stat,
        coursIds: coursIds,
        intervalle: 0,
        ease: easeProf && easeProf.ease != null ? easeProf.ease : 2.5,
        repetitions: 0,
        dateProchaineRevision: stat === 'actif' ? window.AnkiAlgoV2.todayISO() : null,
        historique: [],
        epinglee: false,
        dateCreation: new Date().toISOString()
      };
      if (chapitreId) createdCard.chapitreId = chapitreId;
      if (sourceEnonce) createdCard.sourceEnonce = sourceEnonce;
      if (sourceCorrection) createdCard.sourceCorrection = sourceCorrection;
      window.D.exercices.unshift(createdCard);
    }

    // waitCloud:false : fermer le modal dès le local (même file cloud coalesce que Synchrotron)
    Promise.resolve(window.save({ waitCloud: false })).then(function () {
      editingExoId = null;
      const ov = $('ovExo');
      if (ov) ov.classList.add('hidden');
      window.renderAnkiV2();
      if (typeof window.showToast === 'function') {
        window.showToast(editId ? 'Carte mise à jour.' : ('Carte ' + (createdCard && createdCard.id) + ' créée.'), { type: 'ok' });
      }
    }).catch(function (err) {
      if (window.isPersistHardFail && window.isPersistHardFail(err)) {
        if (createdCard) {
          window.D.exercices = (window.D.exercices || []).filter(function (x) {
            return x !== createdCard && x.id !== createdCard.id;
          });
        } else if (editId && editSnapshot) {
          const live = ankFind(editId);
          if (live) Object.assign(live, editSnapshot);
        }
      }
      showFormError('exoFormError', 'Enregistrement impossible — la carte n’a pas été sauvegardée.');
    }).finally(function () {
      window._exoSaveInFlight = false;
    });
  };

  window.ankiV2SaveDevoir = function () {
    if (typeof window.sysAlert === 'function') {
      window.sysAlert('Utilise l’onglet Agenda pour enregistrer un devoir.', 'Agenda');
    }
    var ov = document.getElementById('ovDevoir');
    if (ov) ov.classList.add('hidden');
    if (typeof window.showTab === 'function') window.showTab('agenda');
  };

  window.ankiV2PlayChapter = function (chapterOrCoursId) {
    ensure();
    if (!chapterOrCoursId) return;
    restoreSessionFromStorageIfAny();
    if (sessionIsLive()) {
      return promptSessionConflict('btn-commencer-session');
    }
    const sessionMin = getSessionMinutesV2();
    const key = String(chapterOrCoursId);
    const plan = window.AnkiAlgoV2.buildChapterSession(ankSessionPool(), key, sessionMin);
    if (!plan.cartes.length) return window.sysAlert("Aucune carte active pour ce chapitre.", "Synchrotron V2");
    S.queue = plan.cartes.slice();
    // Mode custom : applique bien le SRS (contrairement au mode « colle » d'entraînement)
    S.mode = "custom";
    S.stats = { ok: 0, mid: 0, bad: 0, total: plan.cartes.length };
    S.sessionUI = 'full';
    nextCard();
  };

  function getCoursLinkMat(kind) {
    const prefix = kind === 'quick' ? 'quick' : 'exo';
    const el = $(prefix + 'Mat');
    return el ? String(el.value || '').trim() : '';
  }

  function ensureCoursLinkAriane(matId) {
    if (!S.coursLinkAriane || typeof S.coursLinkAriane !== 'object') {
      S.coursLinkAriane = { mat: '', cl: '', inter: '' };
    }
    const want = String(matId || '');
    if (S.coursLinkAriane.mat !== want) {
      S.coursLinkAriane = { mat: want, cl: '', inter: '' };
    }
    return S.coursLinkAriane;
  }

  function renderCoursLinkArianeBody(kind) {
    const k = kind === 'quick' ? 'quick' : 'exo';
    const matId = getCoursLinkMat(k);
    const nav = ensureCoursLinkAriane(matId);
    const js = window.escapeJsStr || function (s) {
      return String(s || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    };
    if (!matId) {
      return '<div class="cours-bc-empty">Choisis d’abord une matière pour parcourir les cours.</div>';
    }

    const list = (window.D.cours || []).filter(function (c) {
      if (!c || c.mat !== matId) return false;
      if (typeof window.isCoursUnite === 'function' ? window.isCoursUnite(c) : (c.role === 'unite' || c.isUnite)) return false;
      return true;
    });
    const tree = typeof window.buildCoursBrowseTree === 'function'
      ? window.buildCoursBrowseTree(list)
      : [];
    const mats = window.D.matieres || [];
    const cls = window.D.classeurs || [];
    const mo = mats.find(function (x) { return x.id === matId; }) || { id: matId, name: matId, color: '#6a6a88' };

    let matNode = tree.find(function (m) { return m.id === matId; }) || null;
    if (!matNode) {
      const linked = typeof window.listClasseursForArianeMat === 'function'
        ? window.listClasseursForArianeMat(matId, null) : [];
      matNode = { id: matId, count: list.length, classeurs: linked };
    }
    let clNode = nav.cl ? (matNode.classeurs || []).find(function (c) { return c.id === nav.cl; }) : null;
    if (nav.cl && !clNode) {
      const clObj = cls.find(function (x) { return x.id === nav.cl; });
      if (clObj && typeof window.classeurVisibleForMat === 'function'
          && window.classeurVisibleForMat(clObj, matId, 0)) {
        clNode = { id: nav.cl, count: 0, inters: [] };
      } else {
        nav.cl = '';
        nav.inter = '';
      }
    }
    let interNode = clNode && nav.inter
      ? (clNode.inters || []).find(function (i) { return i.id === nav.inter; })
      : null;
    if (clNode && nav.inter && !interNode) {
      const clObj = cls.find(function (x) { return x.id === clNode.id; });
      const max = (clObj && clObj.maxInter) || 12;
      const n = parseInt(nav.inter, 10);
      if (!isNaN(n) && n >= 1 && n <= max) {
        interNode = { id: String(n).padStart(2, '0'), count: 0, cours: [] };
      } else {
        nav.inter = '';
      }
    }

    const chev = window.iconHtml ? window.iconHtml('chevron-right', 12) : '›';
    const co = clNode
      ? (cls.find(function (x) { return x.id === clNode.id; }) || { name: clNode.id, color: mo.color, interNames: {} })
      : null;

    let crumbs = '<button type="button" class="cours-bc-crumb' + (!nav.cl ? ' is-current' : '') +
      '" onclick="window.ankiV2CoursLinkArianeNav(\'' + k + '\',\'mat\')">' +
      esc(mo.name || matId) + '</button>';
    if (nav.cl && co) {
      crumbs += '<span class="cours-bc-sep" aria-hidden="true">' + chev + '</span>';
      crumbs += '<button type="button" class="cours-bc-crumb' + (!nav.inter ? ' is-current' : '') +
        '" onclick="window.ankiV2CoursLinkArianeNav(\'' + k + '\',\'cl\',\'' + js(nav.cl) + '\')">' +
        esc(co.name) + '</button>';
    }
    if (nav.inter && interNode) {
      const interLabel = typeof window.getInterName === 'function' ? window.getInterName(co, interNode.id) : interNode.id;
      crumbs += '<span class="cours-bc-sep" aria-hidden="true">' + chev + '</span>';
      crumbs += '<span class="cours-bc-crumb is-current">' + esc(interLabel) + '</span>';
    }

    let body = '';
    if (!nav.cl) {
      const clList = typeof window.listClasseursForArianeMat === 'function'
        ? window.listClasseursForArianeMat(matId, matNode)
        : ((matNode && matNode.classeurs) || []);
      if (!clList.length) {
        body = '<div class="cours-bc-empty">Aucun classeur pour cette matière.</div>';
      } else {
        body = '<div class="cours-bc-grid anki-src-ariane-grid">' + clList.map(function (c) {
          const cl = cls.find(function (x) { return x.id === c.id; }) || { name: c.id, color: mo.color };
          const meta = c.count ? String(c.count) : 'vide';
          return '<button type="button" class="cours-bc-tile" style="--mat-color:' + esc(cl.color || mo.color) +
            '" onclick="window.ankiV2CoursLinkArianeNav(\'' + k + '\',\'cl\',\'' + js(c.id) + '\')">' +
            '<span class="cours-bc-tile-name">' + esc(cl.name) + '</span>' +
            '<span class="cours-bc-tile-meta">' + esc(meta) + '</span></button>';
        }).join('') + '</div>';
      }
    } else if (!nav.inter) {
      let inters = (clNode && clNode.inters) ? clNode.inters.slice() : [];
      if (!inters.length && co) {
        const max = co.maxInter || 12;
        inters = [];
        for (let i = 1; i <= max; i++) {
          inters.push({ id: String(i).padStart(2, '0'), count: 0, cours: [] });
        }
      }
      body = '<div class="cours-bc-grid anki-src-ariane-grid">' + inters.map(function (i) {
        const label = typeof window.getInterName === 'function' ? window.getInterName(co, i.id) : i.id;
        const meta = i.count ? String(i.count) : 'vide';
        return '<button type="button" class="cours-bc-tile" style="--mat-color:' + esc(mo.color) +
          '" onclick="window.ankiV2CoursLinkArianeNav(\'' + k + '\',\'inter\',\'' + js(i.id) + '\')">' +
          '<span class="cours-bc-tile-name">' + esc(label) + '</span>' +
          '<span class="cours-bc-tile-meta">' + esc(meta) + '</span></button>';
      }).join('') + '</div>';
    } else {
      const docs = (interNode && interNode.cours) ? interNode.cours.slice() : [];
      if (!docs.length) {
        body = '<div class="cours-bc-empty">Aucun document ici.</div>';
      } else {
        if (!S.coursLinkSelection) S.coursLinkSelection = new Set();
        body = '<div class="anki-src-ariane-docs">' + docs.map(function (doc) {
          const on = S.coursLinkSelection.has(doc.uid);
          return '<button type="button" class="anki-src-ariane-doc' + (on ? ' is-linked' : '') +
            '" onclick="window.ankiV2CoursLinkToggle(\'' + js(doc.uid) + '\',\'' + k + '\')">' +
            '<span class="mono">' + esc(doc.uid) + '</span>' +
            '<span>' + esc(doc.title || '') + '</span>' +
            (on ? '<span class="anki-mut" style="margin-left:auto;font-size:11px;">lié</span>' : '') +
            '</button>';
        }).join('') + '</div>';
      }
    }

    return '<nav class="cours-bc-bar anki-src-ariane-bar" aria-label="Fil d’Ariane cours liés">' + crumbs + '</nav>' +
      '<div class="anki-src-ariane-body">' + body + '</div>';
  }

  function refreshCoursLinkAriane(kind) {
    const k = kind === 'quick' ? 'quick' : 'exo';
    const wrap = $(k + 'CoursAriane');
    if (!wrap) return;
    wrap.innerHTML = renderCoursLinkArianeBody(k);
    if (typeof window.hydrateIcons === 'function') window.hydrateIcons(wrap);
  }

  function wireCoursLinkMat(kind) {
    const k = kind === 'quick' ? 'quick' : 'exo';
    const matEl = $(k + 'Mat');
    if (!matEl || matEl._coursLinkMatBound) return;
    matEl._coursLinkMatBound = true;
    matEl.addEventListener('change', function () {
      ensureCoursLinkAriane(getCoursLinkMat(k));
      renderCoursLinkUI(k);
    });
  }

  function refreshChapitreSelectByIds(matSelectId, chapSelectId, opts) {
    const sel = $(chapSelectId);
    if (!sel) return;
    const matId = fieldVal(matSelectId);
    const prev = fieldVal(chapSelectId);
    const stillOk = (window.D.chapitres || []).some(function (ch) {
      return ch && ch.id === prev && ch.mat === matId;
    });
    const selected = stillOk ? prev : '';
    const tmp = document.createElement('div');
    tmp.innerHTML = renderExoChapitreSelect(matId, selected, Object.assign({ id: chapSelectId }, opts || {}));
    const fresh = tmp.querySelector('select');
    const optsHtml = fresh ? fresh.innerHTML : '<option value="">— Aucun chapitre —</option>';
    if (typeof window.fcRefreshSelect === 'function') {
      window.fcRefreshSelect(sel, optsHtml);
      if (typeof window.fcSetSelectValue === 'function') window.fcSetSelectValue(sel, selected);
      else sel.value = selected;
    } else {
      sel.innerHTML = optsHtml;
      sel.value = selected;
      if (typeof window.fcEnhanceSelect === 'function') window.fcEnhanceSelect(sel);
    }
  }

  function refreshExoChapitreSelect() {
    refreshChapitreSelectByIds('exoMat', 'exoChapitre');
  }

  function wireExoChapitreMat() {
    const matEl = $('exoMat');
    if (!matEl || matEl._exoChapitreMatBound) return;
    matEl._exoChapitreMatBound = true;
    matEl.addEventListener('change', function () {
      refreshExoChapitreSelect();
    });
  }

  window.ankiV2OnExoChapitreChange = function () {
    const chapId = fieldVal('exoChapitre');
    if (!chapId) return;
    if (!S.coursLinkSelection) S.coursLinkSelection = new Set();
    const withUnite = ensureUniteInCoursIds(chapId, Array.from(S.coursLinkSelection));
    S.coursLinkSelection = new Set(withUnite);
    renderCoursLinkUI('exo');
  };

  window.ankiV2CoursLinkArianeNav = function (kind, level, id) {
    const k = kind === 'quick' ? 'quick' : 'exo';
    const matId = getCoursLinkMat(k);
    const nav = ensureCoursLinkAriane(matId);
    if (!matId) {
      refreshCoursLinkAriane(k);
      return;
    }
    if (level === 'mat') {
      nav.cl = '';
      nav.inter = '';
    } else if (level === 'cl') {
      nav.cl = String(id || '');
      nav.inter = '';
    } else if (level === 'inter') {
      nav.inter = String(id || '');
    }
    refreshCoursLinkAriane(k);
  };

  function renderCoursLinkUI(kind) {
    const prefix = kind === 'quick' ? 'quick' : 'exo';
    const sel = $(prefix + 'CoursSelected');
    const res = $(prefix + 'CoursResults');
    refreshCoursLinkAriane(prefix);
    if (!sel || !res) return;
    if (!S.coursLinkSelection) S.coursLinkSelection = new Set();

    sel.innerHTML = Array.from(S.coursLinkSelection).map(uid => {
      const co = (window.D.cours || []).find(x => x.uid === uid);
      const safeUid = String(uid).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
      if (!co) {
        return `<span class="anki-link-chip" onclick="window.ankiV2CoursLinkToggle('${safeUid}','${prefix}')">${esc(uid)} ${window.iconHtml('x', 12)}</span>`;
      }
      const m = mat(co.mat);
      const unite = typeof window.isCoursUnite === 'function' ? window.isCoursUnite(co) : !!(co.role === 'unite');
      const badge = unite ? ' · Unité' : '';
      return `<span class="anki-link-chip" style="background:${m.color}20;border:1px solid ${m.color};color:${m.color};" onclick="window.ankiV2CoursLinkToggle('${safeUid}','${prefix}')">${esc(co.uid)}${badge} · ${esc(co.title)} ${window.iconHtml('x', 12)}</span>`;
    }).join('') || '<span class="anki-mut" style="font-size:11px;">Aucun cours lié.</span>';

    const matId = getCoursLinkMat(prefix);
    const q = (S.coursLinkQuery || '').toLowerCase().trim();
    if (!matId) {
      res.innerHTML = '<div class="anki-mut" style="padding:8px;font-size:12px;">Choisis une matière pour chercher des cours.</div>';
      return;
    }
    if (!q) { res.innerHTML = ''; return; }
    const list = (window.D.cours || []).filter(c => {
      if (!c || c.mat !== matId) return false;
      if (S.coursLinkSelection.has(c.uid)) return false;
      const matObj = mat(c.mat);
      const cl = (window.D.classeurs || []).find(x => x.id === c.cl) || {};
      const unite = typeof window.isCoursUnite === 'function' ? window.isCoursUnite(c) : !!(c.role === 'unite');
      const hay = ((c.uid || '') + ' ' + (c.title || '') + ' ' + (matObj.name || '') + ' ' + (matObj.label || '') + ' ' + (cl.name || '') + (unite ? ' unite unité chapitre' : '')).toLowerCase();
      return hay.includes(q);
    }).sort((a, b) => {
      const ua = typeof window.isCoursUnite === 'function' ? window.isCoursUnite(a) : !!(a.role === 'unite');
      const ub = typeof window.isCoursUnite === 'function' ? window.isCoursUnite(b) : !!(b.role === 'unite');
      if (ua !== ub) return ua ? -1 : 1;
      return String(a.title || '').localeCompare(String(b.title || ''), 'fr');
    }).slice(0, 12);
    if (!list.length) {
      res.innerHTML = '<div class="anki-mut" style="padding:8px;font-size:12px;">Aucun cours trouvé dans cette matière.</div>';
      return;
    }
    res.innerHTML = list.map(c => {
      const m = mat(c.mat);
      const cl = (window.D.classeurs || []).find(x => x.id === c.cl) || {};
      const safeUid = String(c.uid).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
      const unite = typeof window.isCoursUnite === 'function' ? window.isCoursUnite(c) : !!(c.role === 'unite');
      return `<div class="anki-link-row" onclick="window.ankiV2CoursLinkToggle('${safeUid}','${prefix}')">
        <span class="anki-link-mat" style="background:${m.color}20;color:${m.color};">${esc(m.label)}</span>
        <span class="anki-link-id">${esc(c.uid)}${unite ? ' · Unité' : ''}</span>
        <span class="anki-link-title">${esc(c.title)}</span>
        <span class="anki-mut">${esc(cl.name || '')}</span>
      </div>`;
    }).join('');
  }

  window.ankiV2CoursLinkSearch = function (v, kind) {
    S.coursLinkQuery = v || '';
    renderCoursLinkUI(kind === 'quick' ? 'quick' : 'exo');
  };

  window.ankiV2CoursLinkToggle = function (uid, kind) {
    if (!S.coursLinkSelection) S.coursLinkSelection = new Set();
    if (S.coursLinkSelection.has(uid)) S.coursLinkSelection.delete(uid);
    else S.coursLinkSelection.add(uid);
    const k = kind === 'quick' || kind === 'exo'
      ? kind
      : (document.getElementById('quickCoursSelected') ? 'quick' : 'exo');
    renderCoursLinkUI(k);
  };

  window.ankiV2OpenQuickModal = function (opts) {
    if (typeof window.refuseSecondaryFullMutation === 'function'
        && window.refuseSecondaryFullMutation('Appareil secondaire : création de carte indisponible.')) {
      return;
    }
    opts = opts && typeof opts === 'object' ? opts : {};
    ensure();
    editingExoId = null;
    editingQuickId = null;
    if (opts.mode === 'batch' || opts.mode === 'single') {
      window._quickCreateMode = opts.mode;
    } else if (!window._quickCreateMode) {
      window._quickCreateMode = 'single';
    }
    if (window._quickCreateMode === 'batch' && window._quickCreateCount == null) {
      window._quickCreateCount = 0;
    }
    const preset = { profil: 'ANGLAIS', statut: 'actif', tempsCible: 30 };
    if (opts.mat) preset.mat = opts.mat;
    if (opts.groupId) preset.groupId = opts.groupId;
    if (opts.question) preset.question = opts.question;
    if (opts.reponse) preset.reponse = opts.reponse;
    if (opts.coursId) {
      S.coursLinkSelection = new Set([opts.coursId]);
      if (!preset.mat) {
        const co = (window.D.cours || []).find(x => x.uid === opts.coursId);
        if (co) preset.mat = co.mat;
      }
    } else if (!opts.keepCoursSelection) {
      S.coursLinkSelection = new Set();
    }
    S.coursLinkQuery = "";
    showQuickCreateModal(preset);
  };

  window.ankiV2CloseQuickModal = function () {
    window._quickCreateMode = 'single';
    window._quickCreateCount = 0;
    editingQuickId = null;
    const ov = $("ovQuickCreate");
    if (ov) ov.classList.add('hidden');
  };

  function showQuickCreateModal(c) {
    let ov = $("ovQuickCreate");
    if (!ov) { ov = document.createElement("div"); ov.id = "ovQuickCreate"; ov.className = "ov ov-scroll"; document.body.appendChild(ov); }
    ov.classList.remove("hidden");
    const batch = !editingQuickId && window._quickCreateMode === 'batch';
    const count = Number(window._quickCreateCount) || 0;
    const matOpts = '<option value="">— Choisir —</option>' + (typeof window.listSelectableMatieres === 'function'
      ? window.listSelectableMatieres({ includeId: c.mat || '' })
      : (window.D.matieres || [])
    ).map(m => `<option value="${m.id}" ${m.id === c.mat ? 'selected' : ''}>${esc(m.label)} — ${esc(m.name)}</option>`).join('');
    const groupOpts = typeof window.quickGroupOptionsHtml === 'function'
      ? window.quickGroupOptionsHtml(c.groupId || '', { noneLabel: 'Sans dossier', matFilter: c.mat || '' })
      : '<option value="">Sans dossier</option>' + ((window.D.quickGroups || []).map(g =>
          `<option value="${esc(g.id)}" ${c.groupId === g.id ? 'selected' : ''}>${esc(g.name)}</option>`
        ).join(''));
    const modePill = batch
      ? `<span class="anki-quick-mode-pill is-batch">${window.iconLabel('layers', 'À la suite')}${count ? ' · ' + count + ' créée' + (count > 1 ? 's' : '') : ''}</span>`
      : '';
    const sub = editingQuickId
      ? 'Modifie la carte rapide · matière + groupe + chapitre · LaTeX optionnel'
      : (batch
        ? 'Après chaque création, le formulaire reste ouvert (matière / groupe / chapitre conservés). Termine quand tu as fini.'
        : 'Active directement · matière + groupe + chapitre · LaTeX optionnel');
    const cancelLabel = batch ? 'Terminer' : ((window.APP_MSG && window.APP_MSG.CANCEL) || 'Annuler');
    const saveLabel = editingQuickId
      ? ((window.APP_MSG && window.APP_MSG.SAVE) || 'Enregistrer')
      : (batch
        ? (count ? 'Créer la suivante' : 'Créer')
        : ((window.APP_MSG && window.APP_MSG.CREATE) || 'Créer'));
    const title = editingQuickId
      ? window.iconLabel('pencil', 'Modifier la carte')
      : window.iconLabel('zap', 'Nouvelle carte');
    ov.innerHTML = `
      <div class="modal card-type-surface card-type-quick">
        <h2>${title} ${window.cardTypeBadgeHtml ? window.cardTypeBadgeHtml('quick') : ''} <span class="anki-mut" style="font-size:13px;font-weight:normal;">Rapide</span> ${modePill}</h2>
        <p class="anki-mut" style="font-size:12px;margin-top:-4px;">${sub}</p>
        <div id="quickFormError" class="anki-form-error" role="alert"></div>
        <div class="fg">
          <label>Question / recto *</label>
          <div class="quick-face-field">
            <textarea id="quickQ" rows="1" placeholder="Ex: « to elicit »">${esc(c.question || '')}</textarea>
            <button type="button" class="bs quick-nl-btn" title="Saut de ligne (Maj+Entrée)" aria-label="Saut de ligne" onclick="window.ankiV2QuickInsertNewline('quickQ')">↵</button>
            <button type="button" class="bs" onclick="window.ankiV2QuickOpenLatex('recto')">${window.iconLabel('sigma', 'LaTeX')}</button>
          </div>
        </div>
        <div class="fg">
          <label>Réponse / verso <span class="anki-mut" style="font-weight:normal;">(facultatif)</span></label>
          <div class="quick-face-field">
            <textarea id="quickR" rows="1" placeholder="Traduction ou rappel court">${esc(c.reponse || '')}</textarea>
            <button type="button" class="bs quick-nl-btn" title="Saut de ligne (Maj+Entrée)" aria-label="Saut de ligne" onclick="window.ankiV2QuickInsertNewline('quickR')">↵</button>
            <button type="button" class="bs" onclick="window.ankiV2QuickOpenLatex('verso')">${window.iconLabel('sigma', 'LaTeX')}</button>
          </div>
          <p class="anki-mut quick-face-hint">Entrée = créer · Maj+Entrée ou ↵ = nouvelle ligne · Tab = champ suivant</p>
        </div>
        <div class="anki-modal-row">
          <div class="fg"><label>Matière *</label><select id="quickMat" onchange="window.quickRefreshGroupSelect&&window.quickRefreshGroupSelect()">${matOpts}</select></div>
          <div class="fg"><label>Dossier <span class="anki-mut" style="font-weight:normal;">(optionnel)</span></label><select id="quickGroup">${groupOpts}</select></div>
        </div>
        <div class="fg">
          <label>Chapitre / cours <span class="anki-mut" style="font-weight:normal;">(optionnel)</span></label>
          ${searchField('Titre, matière, classeur, code...', `id="quickCoursSearch" oninput="window.ankiV2CoursLinkSearch(this.value,'quick')"`)}
          <div id="quickCoursSelected" class="anki-link-selected"></div>
          <div id="quickCoursResults" class="anki-link-results"></div>
        </div>
        ${editingQuickId ? `<div class="fg"><label>Identifiant</label><div class="uidbox">${esc(editingQuickId)}</div></div>` : ''}
        <div class="macts">
          <button type="button" class="bs" onclick="window.ankiV2QuickOpenLatex('both')">${window.iconLabel('sigma', 'Carte LaTeX')}</button>
          ${typeof window.uiModalActions === 'function'
            ? window.uiModalActions({
                overlayId: 'ovQuickCreate',
                cancelClick: 'window.ankiV2CloseQuickModal()',
                cancelLabel,
                saveClick: 'window.ankiV2SaveQuick()',
                saveLabel
              })
            : '<button type="button" class="bs" onclick="window.ankiV2CloseQuickModal()">' + cancelLabel + '</button><button type="button" class="bp" onclick="window.ankiV2SaveQuick()">' + saveLabel + '</button>'}
        </div>
      </div>`;
    window.hydrateIcons(ov);
    bindAutoGrowTextareas(ov);
    renderCoursLinkUI('quick');
    const qEl = $("quickQ");
    const rEl = $("quickR");
    function bindQuickFaceEnter(el, onPlainEnter) {
      if (!el) return;
      el.onkeydown = function (e) {
        if (e.key !== 'Enter' && e.key !== 'NumpadEnter') return;
        if (e.isComposing || e.repeat) return;
        /* Maj+Entrée (ou Ctrl/Cmd) : saut de ligne natif */
        if (e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
        e.preventDefault();
        onPlainEnter();
      };
    }
    bindQuickFaceEnter(qEl, function () {
      window.ankiV2SaveQuick();
    });
    bindQuickFaceEnter(rEl, function () {
      window.ankiV2SaveQuick();
    });
    if (qEl) qEl.focus();
  }

  /** Insère un saut de ligne dans recto/verso (Entrée seule valide la carte). */
  window.ankiV2QuickInsertNewline = function (fieldId) {
    const el = $(fieldId);
    if (!el) return;
    const start = typeof el.selectionStart === 'number' ? el.selectionStart : (el.value || '').length;
    const end = typeof el.selectionEnd === 'number' ? el.selectionEnd : start;
    const val = el.value || '';
    el.value = val.slice(0, start) + '\n' + val.slice(end);
    try {
      el.selectionStart = el.selectionEnd = start + 1;
    } catch (e) { /* ignore */ }
    el.dispatchEvent(new Event('input', { bubbles: true }));
    try { el.focus(); } catch (e2) { /* ignore */ }
  };

  window.ankiV2ExoOpenLatex = function (side) {
    const q = fieldVal('exoQ');
    const r = fieldVal('exoR');
    const go = function () {
      if (typeof window.openQuickLatexCard !== 'function') {
        window.sysAlert('Éditeur LaTeX non chargé.', 'Erreur');
        return;
      }
      window.openQuickLatexCard({
        latexRecto: side === 'recto' || side === 'both',
        latexVerso: side === 'verso' || side === 'both',
        focusSide: side === 'verso' ? 'verso' : 'recto',
        question: q,
        reponse: r,
        restoreOverlay: 'ovExo',
        fieldQ: 'exoQ',
        fieldR: 'exoR'
      });
    };
    if (typeof window.ensureScriptsForTab === 'function') {
      window.ensureScriptsForTab('quickLatex').then(go).catch(function () {
        window.sysAlert('Impossible de charger l’éditeur LaTeX.', 'Erreur');
      });
    } else go();
  };

  window.ankiV2QuickOpenLatex = function (side) {
    const mat = fieldVal('quickMat');
    const q = fieldVal('quickQ');
    const r = fieldVal('quickR');
    const groupId = fieldVal('quickGroup');
    const coursIds = Array.from(S.coursLinkSelection || []);
    const go = function () {
      if (typeof window.openQuickLatexCard !== 'function') {
        window.sysAlert('Éditeur LaTeX non chargé.', 'Erreur');
        return;
      }
      // Popup LaTeX Easy remplace temporairement ovQuickCreate (même modèle que le labo)
      window.openQuickLatexCard({
        latexRecto: side === 'recto' || side === 'both',
        latexVerso: side === 'verso' || side === 'both',
        focusSide: side === 'verso' ? 'verso' : 'recto',
        mat,
        groupId,
        coursIds,
        question: q,
        reponse: r,
        restoreOverlay: 'ovQuickCreate',
        fieldQ: 'quickQ',
        fieldR: 'quickR'
      });
    };
    if (typeof window.ensureScriptsForTab === 'function') {
      window.ensureScriptsForTab('quickLatex').then(go).catch(function () {
        window.sysAlert('Impossible de charger l’éditeur LaTeX.', 'Erreur');
      });
    } else go();
  };

  function setQuickSaveBusy(busy) {
    const ov = $('ovQuickCreate');
    if (!ov) return;
    ov.querySelectorAll('.macts .bp, .macts .ui-btn-accent').forEach(function (btn) {
      btn.disabled = !!busy;
      btn.setAttribute('aria-busy', busy ? 'true' : 'false');
    });
  }

  window.ankiV2SaveQuick = function () {
    if (window._quickSaveInFlight) return;
    showFormError('quickFormError', '');
    const q = fieldVal('quickQ');
    const r = fieldVal('quickR');
    const mat = fieldVal('quickMat');
    const groupId = fieldVal('quickGroup');
    if (!q) return showFormError('quickFormError', 'La question est obligatoire.');
    if (!mat) return showFormError('quickFormError', 'Choisis une matière.');
    const coursIds = Array.from(S.coursLinkSelection || []);
    window._quickSaveInFlight = true;
    setQuickSaveBusy(true);

    const finishOk = function (card, isEdit) {
      const batch = !isEdit && window._quickCreateMode === 'batch';
      window.renderAnkiV2();
      if (typeof window.renderFlashcards === 'function') window.renderFlashcards();

      if (batch) {
        window._quickCreateCount = (Number(window._quickCreateCount) || 0) + 1;
        showQuickCreateModal({ mat, groupId: groupId || '', question: '', reponse: '' });
        if (typeof window.showToast === 'function') {
          window.showToast('Carte ' + window._quickCreateCount + ' créée — continue ou Termine.', { type: 'ok' });
        }
        return;
      }

      window._quickCreateMode = 'single';
      window._quickCreateCount = 0;
      editingQuickId = null;
      const ov = $("ovQuickCreate");
      if (ov) ov.classList.add('hidden');
      if (typeof window.showToast === 'function') {
        window.showToast(isEdit ? ('Carte ' + card.id + ' mise à jour.') : ('Carte ' + card.id + ' créée et active.'), { type: 'ok' });
      } else if (!isEdit) {
        window.sysAlert(window.iconLabel('check', 'Carte rapide créée et active.'), 'Rapide Y-');
      }
    };

    if (editingQuickId) {
      const card = ankFind(editingQuickId);
      if (!card) {
        window._quickSaveInFlight = false;
        setQuickSaveBusy(false);
        return showFormError('quickFormError', 'Carte introuvable.');
      }
      const prevGroup = card.groupId || '';
      card.question = q;
      card.reponse = r;
      card.mat = mat;
      card.coursIds = coursIds;
      if (groupId) card.groupId = groupId;
      else delete card.groupId;
      if (typeof window.quickMarkGroupLocalDirty === 'function') {
        if (groupId) window.quickMarkGroupLocalDirty(groupId);
        if (prevGroup && prevGroup !== groupId) window.quickMarkGroupLocalDirty(prevGroup);
      }
      // waitCloud:false = UI dès local OK ; cloud (assert+transaction) continue dans la file
      Promise.resolve(window.save({ waitCloud: false })).then(function () {
        finishOk(card, true);
      }).catch(function (err) {
        const msg = String(err && err.message || err || '');
        if (/SECONDARY_READ_ONLY|NO_DATA/i.test(msg)) return;
        showFormError('quickFormError', 'Enregistrement local impossible.');
      }).finally(function () {
        window._quickSaveInFlight = false;
        setQuickSaveBusy(false);
      });
      return;
    }

    Promise.resolve(window.quickAddAnkiCard({
      question: q,
      reponse: r,
      mat,
      groupId: groupId || '',
      profil: 'ANGLAIS',
      tempsCible: 30,
      statut: 'actif',
      importance: 3,
      coursIds
    })).then(function (card) {
      if (!card) return;
      if (groupId && typeof window.quickMarkGroupLocalDirty === 'function') {
        window.quickMarkGroupLocalDirty(groupId);
      }
      finishOk(card, false);
    }).catch(function (err) {
      const msg = String(err && err.message || err || '');
      if (/SECONDARY_READ_ONLY|NO_DATA/i.test(msg)) return;
      // Ne jamais dire « non créée » si seule la sync cloud a échoué (carte déjà en local)
      showFormError('quickFormError', 'Enregistrement local impossible — la carte n’a pas été créée.');
    }).finally(function () {
      window._quickSaveInFlight = false;
      setQuickSaveBusy(false);
    });
  };

  window.quickAddAnkiCard = function (data) {
    ensure();
    if (!window.D) {
      if (typeof window.sysAlert === 'function') {
        window.sysAlert('Données non chargées — impossible de créer la carte.', 'Erreur');
      }
      return Promise.reject(new Error('NO_DATA'));
    }
    if (window.DeviceSession && typeof window.DeviceSession.canFullSave === 'function'
        && !window.DeviceSession.canFullSave()) {
      if (typeof window.showToast === 'function') {
        window.showToast('Appareil secondaire : création de carte indisponible (lecture seule).');
      } else if (typeof window.sysAlert === 'function') {
        window.sysAlert('Appareil secondaire : création de carte indisponible.', 'Lecture seule');
      }
      return Promise.reject(new Error('SECONDARY_READ_ONLY'));
    }
    if (!Array.isArray(window.D.exercices)) window.D.exercices = [];
    if (!Array.isArray(window.D.quickGroups)) window.D.quickGroups = [];
    const mats = Array.isArray(window.D.matieres) ? window.D.matieres : [];
    const matV = data.mat || ((mats[0] && mats[0].id) || 'XX');
    if (!window._pendingExoIds) window._pendingExoIds = new Set();
    // Anti double-carte : id réservé jusqu’au local OK (+ clics concurrents)
    const existing = ankExistingIds().concat(Array.from(window._pendingExoIds));
    const id = window.AnkiAlgoV2.genExoUid('Y', existing);
    window._pendingExoIds.add(id);
    const profil = data.profil || 'ANGLAIS';
    const statut = data.statut || 'actif';
    const importance = data.importance != null ? data.importance : 3;
    const card = {
      id,
      titre: data.titre || '',
      question: data.question || '',
      reponse: data.reponse || '',
      mat: matV,
      profil,
      tempsCible: data.tempsCible != null ? data.tempsCible : 30,
      importance,
      statut,
      coursIds: data.coursIds || [],
      intervalle: 0,
      ease: window.AnkiAlgoV2.getQuickDefaultProfile().ease,
      repetitions: 0,
      dateProchaineRevision: statut === 'actif' ? window.AnkiAlgoV2.todayISO() : null,
      historique: [],
      epinglee: false,
      dateCreation: new Date().toISOString()
    };
    if (data.groupId) card.groupId = data.groupId;
    window.D.exercices.unshift(card);
    // Local d’abord → UI ; cloud (toutes gardes) en file, sans faux échec « non créée »
    return Promise.resolve(window.save({ waitCloud: false })).then(function () {
      window._pendingExoIds.delete(id);
      return card;
    }).catch(function (err) {
      window._pendingExoIds.delete(id);
      const msg = String(err && err.message || err || '');
      if (/SECONDARY_READ_ONLY|localStorage save failed|Sauvegarde refusée|corrompues|anti-wipe|SAVE_DISABLED|NO_DATA/i.test(msg)) {
        window.D.exercices = (window.D.exercices || []).filter(c => c !== card && c.id !== id);
      }
      throw err;
    });
  };

  /**
   * Applique une notation hors overlay session (ex. onglet Rapide).
   * Met à jour SRS + historique, retire la carte de la file Synchrotron si présente.
   * @returns {{ ok: boolean, out?: object, card?: object, error?: string }}
   */
  window.ankiV2EvalBusy = function () {
    return !!S._evalBusy;
  };

  function holdEvalBusyUntilSaved(result) {
    function release() { S._evalBusy = false; }
    var p = (result && result.ok && typeof window.save === 'function')
      ? Promise.resolve(window.save({ waitCloud: false }))
      : Promise.resolve();
    Promise.resolve(p).then(release, release);
    return result;
  }

  window.ankiV2ApplyStandaloneEval = function (cardOrId, qScore, opts) {
    if (S._evalBusy) return { ok: false, error: 'EVAL_BUSY' };
    S._evalBusy = true;
    try {
      return holdEvalBusyUntilSaved(applyStandaloneEvalNow(cardOrId, qScore, opts));
    } catch (e) {
      S._evalBusy = false;
      throw e;
    }
  };

  function applyStandaloneEvalNow(cardOrId, qScore, opts) {
    opts = opts || {};
    if (typeof window.refuseSecondaryFullMutation === 'function'
        && window.refuseSecondaryFullMutation('Appareil secondaire : les réponses se font sur le Principal.')) {
      return { ok: false, error: 'SECONDARY_READ_ONLY' };
    }
    if (!window.D || !window.AnkiAlgoV2) return { ok: false, error: 'NO_ENGINE' };
    const id = typeof cardOrId === 'string' ? cardOrId : (cardOrId && cardOrId.id);
    if (!id) return { ok: false, error: 'NO_ID' };
    const loc = ankLocate(id);
    if (!loc) return { ok: false, error: 'NOT_FOUND' };
    let card = loc.list[loc.idx];
    if (!card || isDevoirCard(card)) return { ok: false, error: 'UNSUPPORTED' };

    qScore = Math.max(0, Math.min(10, Number(qScore)));
    if (!Number.isFinite(qScore)) return { ok: false, error: 'BAD_SCORE' };

    // Écraser une note précédente (Rapide undo / re-note) sans empiler 2 révisions
    if (opts.replacePrevious) {
      revertStandaloneEvalNow(id, { silent: true });
      const loc2 = ankLocate(id);
      if (!loc2) return { ok: false, error: 'NOT_FOUND' };
      card = loc2.list[loc2.idx];
    }

    if (!S._standaloneSnaps) S._standaloneSnaps = {};
    S._standaloneSnaps[id] = {
      card: cloneCard(card),
      qScore: qScore,
      statBucket: null,
      removedFromSession: false
    };

    const easeAvant = card.ease || 2.5;
    const intAvant = card.intervalle || 0;
    const out = window.AnkiAlgoV2.computeNextInterval(card, qScore, opts.tempsReel != null ? opts.tempsReel : null);
    card.intervalle = out.intervalle;
    card.ease = out.ease;
    card.repetitions = out.repetitions;
    card.dateProchaineRevision = out.dateProchaineRevision;
    card._blocageActif = out._blocageActif;
    card._blocageRevCount = out._blocageRevCount;
    card._lastReviewDate = out._lastReviewDate;
    card._v2WindowOpen = (out._v2WindowOpen != null) ? out._v2WindowOpen : null;
    card._v2WindowClose = (out._v2WindowClose != null) ? out._v2WindowClose : null;
    if (out._v2Phase) card._v2Phase = out._v2Phase;

    card.historique = card.historique || [];
    const histEntry = {
      date: new Date().toISOString(),
      qScore,
      pen: out.penaliteVitesse,
      mode: opts.mode || 'rapide'
    };
    if (opts.tempsReel != null) histEntry.tempsReel = Math.round(opts.tempsReel);
    card.historique.push(histEntry);

    window.AnkiAlgoV2.log('eval-rapide', {
      id: card.id,
      qScore,
      ease: easeAvant.toFixed(2) + '→' + out.ease,
      intervalle: intAvant + '→' + out.intervalle + 'j',
      next: out.dateProchaineRevision,
      source: opts.source || 'quick-drill'
    });

    // Retirer de la session Synchrotron en cours (déjà révisée) + compter dans S.stats
    let removedFromSession = false;
    if (S.current && S.current.id === card.id) {
      S.current = null;
      removedFromSession = true;
    }
    if (S.queue && S.queue.length) {
      const before = S.queue.length;
      S.queue = S.queue.filter(c => c && c.id !== card.id);
      if (S.queue.length !== before) removedFromSession = true;
    }
    let statBucket = null;
    if (removedFromSession && S.stats) {
      const btn = window.AnkiAlgoV2.qScoreToButton(qScore);
      if (btn === 0) { S.stats.bad++; statBucket = 'bad'; }
      else if (btn === 1) { S.stats.mid++; statBucket = 'mid'; }
      else { S.stats.ok++; statBucket = 'ok'; }
    }
    if (S._standaloneSnaps[id]) {
      S._standaloneSnaps[id].removedFromSession = removedFromSession;
      S._standaloneSnaps[id].statBucket = statBucket;
    }
    if (removedFromSession) {
      try { persistSession(); } catch (e) { /* non bloquant */ }
      try { renderSyncSessionDock(); } catch (e2) { /* dock optionnel */ }
    }

    if (window.D.settings) window.D.settings.ankiLastSession = window.AnkiAlgoV2.todayISO();
    return { ok: true, out: out, card: card, removedFromSession: removedFromSession };
  }

  /**
   * Annule une notation standalone (Rapide) en restaurant l’état pré-note.
   * N’ajoute pas d’entrée « undo » dans l’historique : la prochaine note remplace vraiment.
   */
  window.ankiV2RevertStandaloneEval = function (cardId, opts) {
    if (S._evalBusy) return { ok: false, error: 'EVAL_BUSY' };
    S._evalBusy = true;
    try {
      return holdEvalBusyUntilSaved(revertStandaloneEvalNow(cardId, opts));
    } catch (e) {
      S._evalBusy = false;
      throw e;
    }
  };

  function revertStandaloneEvalNow(cardId, opts) {
    opts = opts || {};
    if (!cardId || !S._standaloneSnaps || !S._standaloneSnaps[cardId]) {
      return { ok: false, error: 'NO_SNAP' };
    }
    if (typeof window.refuseSecondaryFullMutation === 'function'
        && window.refuseSecondaryFullMutation('Appareil secondaire : annulation indisponible.')) {
      return { ok: false, error: 'SECONDARY_READ_ONLY' };
    }
    const meta = S._standaloneSnaps[cardId];
    const loc = ankLocate(cardId);
    if (!loc || !meta.card) {
      delete S._standaloneSnaps[cardId];
      return { ok: false, error: 'NOT_FOUND' };
    }
    const restored = cloneCard(meta.card);
    loc.list[loc.idx] = restored;

    if (meta.removedFromSession && S.stats && meta.statBucket) {
      if (meta.statBucket === 'ok') S.stats.ok = Math.max(0, S.stats.ok - 1);
      if (meta.statBucket === 'mid') S.stats.mid = Math.max(0, S.stats.mid - 1);
      if (meta.statBucket === 'bad') S.stats.bad = Math.max(0, S.stats.bad - 1);
      try { persistSession(); } catch (e) { /* ignore */ }
      try { renderSyncSessionDock(); } catch (e2) { /* ignore */ }
    }

    delete S._standaloneSnaps[cardId];
    if (S.dernierExerciceModifie && S.dernierExerciceModifie.card && S.dernierExerciceModifie.card.id === cardId) {
      S.dernierExerciceModifie = null;
    }
    window.AnkiAlgoV2.log('revert-rapide', { id: cardId, silent: !!opts.silent });
    return { ok: true, card: restored };
  }

  window.editExo = window.ankiV2EditExo;
  window.delExo = window.ankiV2DelExo;
  window.startAnkiSingle = window.startAnkiV2Single;

  window.cardAlgoStatsLineV2 = cardAlgoStatsLine;
  window.cardAlgoStatsLine = cardAlgoStatsLine; /* alias Rapide / rétrocompat */
  window.renderSyncSessionDock = renderSyncSessionDock;

  /** Modules formulaire carte X (labo / réutilisation hors modal) */
  window.ankiV2FormHelpers = {
    durationPickerHtml: durationPickerHtml,
    readDurationFromPicker: readDurationFromPicker,
    wireEditableDurationPicker: wireEditableDurationPicker,
    renderStatutChecks: renderStatutChecks,
    renderSrcGuidanceBlock: renderSrcGuidanceBlock,
    wireSrcGuidanceBlock: wireSrcGuidanceBlock,
    cardImportance: cardImportance,
    renderExoChapitreSelect: renderExoChapitreSelect,
    refreshChapitreSelectByIds: refreshChapitreSelectByIds,
    resolveCardChapitreId: resolveCardChapitreId,
    ensureUniteInCoursIds: ensureUniteInCoursIds
  };
})();
