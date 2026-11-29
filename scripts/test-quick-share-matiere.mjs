/**
 * Partage : une 1ʳᵉ publication ne doit jamais devenir v5 d’un autre pack
 * (surtout après qu’un tiers a publié une version), et un pack ANGL ne se
 * lie pas à un dossier PHYS.
 * Usage: node scripts/test-quick-share-matiere.mjs
 */
import fs from 'fs';
import path from 'path';
import vm from 'vm';
import { fileURLToPath } from 'url';
import { checkBootCacheVersion } from './_cache-version.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

let passed = 0;
let failed = 0;
const failures = [];
function assert(cond, msg) {
  if (cond) { passed++; console.log('  ✓', msg); }
  else { failed++; failures.push(msg); console.error('  ✗', msg); }
}

function makeStore() {
  const map = new Map();
  return {
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { map.set(String(k), String(v)); },
    removeItem(k) { map.delete(k); }
  };
}

function loadQuickShare(env) {
  const sandbox = {
    window: env,
    localStorage: env.localStorage,
    document: { getElementById() { return null; }, querySelectorAll() { return []; } },
    console, Date, JSON, Object, Array, String, Number, Math, Promise, Set, Map,
    setTimeout, clearTimeout, Error
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(
    fs.readFileSync(path.join(root, 'quick-share.js'), 'utf8'),
    sandbox,
    { filename: 'quick-share.js' }
  );
  return env.QuickShare;
}

function card(id, groupId, n, extra) {
  return Object.assign({
    id,
    groupId,
    contentId: 'c-' + n,
    titre: 'q' + n,
    question: 'q' + n,
    reponse: 'r' + n,
    profil: 'ANGLAIS',
    tempsCible: 30,
    importance: 3
  }, extra || {});
}

function seedLocalPack(env, meta, versions) {
  env.localStorage.setItem('mes_cours_shared_packs_v1', JSON.stringify({
    packs: {
      [meta.packId]: { meta: Object.assign({ visibility: 'public', schema: 2 }, meta), versions }
    }
  }));
}

function liaisonMeta(over) {
  return Object.assign({
    packId: 'P-P5U85F38A',
    name: 'Liaison, arguments et descriptions (IA+)',
    latestVersion: 4,
    cardCount: 38,
    suggestedMat: 'ANGL',
    sourceGroupId: 'QG-ANEL',
    createdBy: { uid: 'anel', name: 'Anel' },
    lastPublishedBy: { uid: 'solal', name: 'Solal Dieng de Darassus' },
    createdAt: '2026-09-19T13:24:00.000Z',
    updatedAt: '2026-11-15T20:13:00.000Z'
  }, over || {});
}

function envBase(over) {
  const env = {
    localStorage: makeStore(),
    isLocalMode: true,
    auth: { currentUser: { uid: 'anel', displayName: 'Anel' } },
    D: {
      settings: {},
      matieres: [
        { id: 'ANGL', name: 'Anglais' },
        { id: 'PHYS', name: 'Physique' }
      ],
      quickGroups: [],
      exercices: []
    },
    save() { return Promise.resolve({ local: true }); }
  };
  env.localStorage.setItem('active_mode', 'local');
  Object.assign(env, over || {});
  return env;
}

function vCards(n, prefix) {
  prefix = prefix || 'old';
  return Array.from({ length: n }, (_, i) => ({
    contentId: prefix + i,
    question: prefix + 'q' + i,
    reponse: prefix + 'r' + i,
    profil: 'ANGLAIS',
    tempsCible: 30,
    importance: 3
  }));
}

async function testFirstPublishSameNameIsV1NotV5() {
  console.log('\n· 1ʳᵉ publication (même nom, après v4 d’un tiers) → pack neuf v1, pas v5');
  const env = envBase();
  env.D.quickGroups = [
    {
      id: 'QG-ANEL',
      name: 'Liaison, arguments et descriptions (IA+)',
      mat: 'ANGL',
      shared: { packId: 'P-P5U85F38A', installedVersion: 3, publishedVersion: 3, imported: false }
    },
    {
      id: 'QG-NEW',
      name: 'Liaison, arguments et descriptions (IA+)',
      mat: 'ANGL',
      shared: null
    }
  ];
  env.D.exercices = Array.from({ length: 100 }, (_, i) => card('Y-N' + i, 'QG-NEW', 1000 + i));
  seedLocalPack(env, liaisonMeta(), {
    1: { version: 1, cards: vCards(20) },
    4: { version: 4, cards: vCards(38, 's') }
  });
  const QS = loadQuickShare(env);
  const result = await QS.publishGroup('QG-NEW');
  assert(result.meta.packId !== 'P-P5U85F38A', 'nouveau pack, pas P-P5U85F38A');
  assert(Number(result.version) === 1, 'première publication = v1');
  assert(Number(result.meta.latestVersion) === 1, 'meta du nouveau pack en v1');
  assert(Number(result.meta.cardCount) === 100, '100 cartes sur le nouveau pack');
  const old = await QS.getMeta('P-P5U85F38A');
  assert(old && Number(old.latestVersion) === 4, 'pack Liaison toujours v4');
  assert(Number(old.cardCount) === 38, '38 cartes du pack Liaison intactes');
  assert(old.sourceGroupId === 'QG-ANEL', 'source du vieux pack inchangée');
  assert(env.D.quickGroups[0].shared.packId === 'P-P5U85F38A', 'dossier d’origine toujours lié au vieux pack');
  assert(env.D.quickGroups[1].shared.packId === result.meta.packId, 'nouveau dossier lié au nouveau pack');
}

async function testCollaboratorDoesNotStealSource() {
  console.log('\n· contributeur : nouvelle version sans voler sourceGroupId / nom / matière');
  const env = envBase({
    auth: { currentUser: { uid: 'solal', displayName: 'Solal Dieng de Darassus' } }
  });
  env.D.quickGroups = [{
    id: 'QG-SOLAL',
    name: 'Ma copie Liaison',
    mat: 'PHYS',
    shared: {
      packId: 'P-P5U85F38A',
      installedVersion: 3,
      imported: true
    }
  }];
  env.D.exercices = Array.from({ length: 38 }, (_, i) => card('Y-S' + i, 'QG-SOLAL', 200 + i));
  seedLocalPack(env, liaisonMeta({ latestVersion: 3, cardCount: 20 }), {
    1: { version: 1, cards: vCards(20) },
    3: { version: 3, cards: vCards(20) }
  });
  const QS = loadQuickShare(env);
  const result = await QS.publishGroup('QG-SOLAL');
  assert(result.meta.packId === 'P-P5U85F38A', 'contributeur publie sur le même pack');
  assert(Number(result.version) === 4, 'devient v4');
  assert(result.meta.sourceGroupId === 'QG-ANEL', 'source reste le dossier du créateur');
  assert(result.meta.name === 'Liaison, arguments et descriptions (IA+)', 'nom du pack inchangé');
  assert(result.meta.suggestedMat === 'ANGL', 'matière du pack inchangée (pas PHYS)');
  assert(result.meta.createdBy && result.meta.createdBy.uid === 'anel', 'créateur initial figé');
  assert(result.meta.lastPublishedBy && result.meta.lastPublishedBy.uid === 'solal', 'lastPublishedBy = contributeur');
}

async function testOwnerRepublishOriginalStillIncrements() {
  console.log('\n· créateur republie LE dossier source (lien déjà là) → v5 du même pack');
  const env = envBase();
  env.D.quickGroups = [{
    id: 'QG-ANEL',
    name: 'Liaison, arguments et descriptions (IA+)',
    mat: 'ANGL',
    shared: {
      packId: 'P-P5U85F38A',
      installedVersion: 4,
      publishedVersion: 3,
      imported: false
    }
  }];
  env.D.exercices = Array.from({ length: 40 }, (_, i) => card('Y-A' + i, 'QG-ANEL', 10 + i));
  seedLocalPack(env, liaisonMeta(), {
    4: { version: 4, cards: vCards(38, 's') }
  });
  const QS = loadQuickShare(env);
  const result = await QS.publishGroup('QG-ANEL');
  assert(result.meta.packId === 'P-P5U85F38A', 'même pack');
  assert(Number(result.version) === 5, 'v5 = mise à jour volontaire du dossier source');
  assert(result.meta.sourceGroupId === 'QG-ANEL', 'source = ce dossier');
}

async function testLostLinkSameFolderReusesPack() {
  console.log('\n· lien local perdu, même sourceGroupId → réutilise le pack (pas un doublon)');
  const env = envBase();
  env.D.quickGroups = [{
    id: 'QG-ANEL',
    name: 'Liaison, arguments et descriptions (IA+)',
    mat: 'ANGL',
    shared: null
  }];
  env.D.exercices = [card('Y-A1', 'QG-ANEL', 1), card('Y-A2', 'QG-ANEL', 2)];
  seedLocalPack(env, liaisonMeta({ latestVersion: 2, cardCount: 20 }), {
    2: { version: 2, cards: vCards(20) }
  });
  const QS = loadQuickShare(env);
  const result = await QS.publishGroup('QG-ANEL');
  assert(result.meta.packId === 'P-P5U85F38A', 'même dossier source → même pack');
  assert(Number(result.version) === 3, 'incrémente la version');
}

function testPruneCrossMatShareLinks() {
  console.log('\n· prune : lien ANGL↔PHYS retiré, cartes intactes, source du pack intacte');
  const env = envBase();
  env.D.quickGroups = [
    {
      id: 'QG-ANEL',
      name: 'Liaison',
      mat: 'ANGL',
      shared: { packId: 'P-P5U85F38A', installedVersion: 4 }
    },
    {
      id: 'QG-PHYS',
      name: 'Liaison',
      mat: 'PHYS',
      shared: { packId: 'P-P5U85F38A', installedVersion: 1 }
    }
  ];
  env.D.exercices = [
    card('Y-A1', 'QG-ANEL', 1),
    card('Y-P1', 'QG-PHYS', 99)
  ];
  const QS = loadQuickShare(env);
  const n = QS.pruneCrossMatShareLinks([liaisonMeta()]);
  assert(n === 1, 'un lien croisé retiré');
  assert(env.D.quickGroups[0].shared && env.D.quickGroups[0].shared.packId === 'P-P5U85F38A',
    'dossier source ANGL toujours lié');
  assert(!env.D.quickGroups[1].shared, 'dossier PHYS détaché');
  assert(env.D.exercices.length === 2, 'aucune carte supprimée');
}

function testOverlapSkipsOtherMat() {
  console.log('\n· recouvrement contenu : pack ANGL ne choisit pas un dossier PHYS');
  const env = envBase();
  const packCards = [
    { contentId: 'c-1', question: 'q1', reponse: 'r1' },
    { contentId: 'c-2', question: 'q2', reponse: 'r2' },
    { contentId: 'c-3', question: 'q3', reponse: 'r3' }
  ];
  env.D.quickGroups = [
    { id: 'QG-PHYS', name: 'Liaison', mat: 'PHYS' },
    { id: 'QG-ANGL', name: 'Autre', mat: 'ANGL' }
  ];
  env.D.exercices = [
    card('Y-P1', 'QG-PHYS', 1),
    card('Y-P2', 'QG-PHYS', 2),
    card('Y-P3', 'QG-PHYS', 3),
    card('Y-A1', 'QG-ANGL', 1),
    card('Y-A2', 'QG-ANGL', 2),
    card('Y-A3', 'QG-ANGL', 3)
  ];
  const QS = loadQuickShare(env);
  const found = QS.findLocalGroupForPack('P-P5U85F38A', { cards: packCards }, 'ANGL', liaisonMeta());
  assert(found && found.id === 'QG-ANGL', 'pack ANGL → dossier ANGL (pas PHYS malgré overlap)');
}

async function testDiagnosticFourFoldersOnePack() {
  console.log('\n· diagnostic réel : Fourier/Vectorielle/Référentiels/Liaison → un seul pack, 1ʳᵉ pub Liaison = v1 neuf');
  const env = envBase({ auth: { currentUser: { uid: 'local', displayName: 'Anel' } } });
  env.D.quickGroups = [
    {
      id: 'QG-EPX',
      name: 'Analyse de Fourier',
      mat: 'PHYS',
      shared: { packId: 'P-P5U85F38A', installedVersion: 1, publishedVersion: 1, imported: false }
    },
    {
      id: 'QG-364RBF',
      name: 'Référentiels non galiléens (IA)',
      mat: 'PHYS',
      shared: { packId: 'P-P5U85F38A', installedVersion: 2, publishedVersion: 2, imported: false }
    },
    {
      id: 'QG-23UYUQ',
      name: 'Analyse Vectorielle',
      mat: 'PHYS',
      shared: { packId: 'P-P5U85F38A', installedVersion: 3, publishedVersion: 3, imported: false }
    },
    {
      id: 'QG-PGS24A',
      name: 'Liaison, arguments et descriptions (IA+)',
      mat: 'ANGL',
      shared: { packId: 'P-P5U85F38A', installedVersion: 5, publishedVersion: 5, imported: false }
    }
  ];
  env.D.exercices = [
    card('Y-F1', 'QG-EPX', 1),
    card('Y-R1', 'QG-364RBF', 2),
    card('Y-V1', 'QG-23UYUQ', 3),
    card('Y-L1', 'QG-PGS24A', 4),
    card('Y-L2', 'QG-PGS24A', 5)
  ];
  const stolen = liaisonMeta({
    latestVersion: 5,
    cardCount: 100,
    suggestedMat: 'ANGL',
    sourceGroupId: 'QG-PGS24A',
    createdBy: { uid: 'local', name: 'Anel' },
    lastPublishedBy: { uid: 'local', name: 'Anel' }
  });
  seedLocalPack(env, stolen, {
    1: { version: 1, name: 'Analyse de Fourier', cards: vCards(20) },
    4: { version: 4, name: 'Analyse Vectorielle', cards: vCards(38, 's') },
    5: { version: 5, name: 'Liaison, arguments et descriptions (IA+)', cards: vCards(100, 'n') }
  });
  const cardsBefore = JSON.stringify(env.D.exercices);
  const QS = loadQuickShare(env);
  const pruned = QS.pruneCrossMatShareLinks([stolen]);
  assert(pruned >= 3, 'au moins 3 liens fantômes retirés');
  assert(env.D.quickGroups.find((g) => g.id === 'QG-EPX').shared
    && env.D.quickGroups.find((g) => g.id === 'QG-EPX').shared.packId === 'P-P5U85F38A',
    'Fourier (v1, le plus ancien) reste le dossier du pack');
  assert(!env.D.quickGroups.find((g) => g.id === 'QG-PGS24A').shared,
    'Liaison n’est plus collée au pack Fourier');
  assert(!env.D.quickGroups.find((g) => g.id === 'QG-23UYUQ').shared,
    'Vectorielle détachée');
  assert(!env.D.quickGroups.find((g) => g.id === 'QG-364RBF').shared,
    'Référentiels détaché');
  assert(JSON.stringify(env.D.exercices) === cardsBefore, 'aucune carte supprimée');

  const result = await QS.publishGroup('QG-PGS24A');
  assert(result.meta.packId !== 'P-P5U85F38A', 'Liaison publie un pack neuf');
  assert(Number(result.version) === 1, 'Liaison = v1, pas v6');
  const old = await QS.getMeta('P-P5U85F38A');
  assert(old && Number(old.latestVersion) === 5, 'l’ancien pack n’est pas réécrit');
}

async function testPublishLiaisonWhileStillLinkedCreatesNewPack() {
  console.log('\n· sans prune : publier Liaison alors que Fourier est encore lié → pack neuf (pas v6)');
  const env = envBase({ auth: { currentUser: { uid: 'local', displayName: 'Anel' } } });
  env.D.quickGroups = [
    {
      id: 'QG-EPX',
      name: 'Analyse de Fourier',
      mat: 'PHYS',
      shared: { packId: 'P-P5U85F38A', installedVersion: 1, imported: false }
    },
    {
      id: 'QG-PGS24A',
      name: 'Liaison, arguments et descriptions (IA+)',
      mat: 'ANGL',
      shared: { packId: 'P-P5U85F38A', installedVersion: 5, publishedVersion: 5, imported: false, localDirty: true }
    }
  ];
  env.D.exercices = [card('Y-L1', 'QG-PGS24A', 1), card('Y-L2', 'QG-PGS24A', 2)];
  seedLocalPack(env, liaisonMeta({
    latestVersion: 5,
    cardCount: 100,
    suggestedMat: 'ANGL',
    sourceGroupId: 'QG-PGS24A',
    createdBy: { uid: 'local', name: 'Anel' }
  }), { 5: { version: 5, cards: vCards(100, 'n') } });
  const QS = loadQuickShare(env);
  assert(QS.wouldOverwriteOtherFolder(env.D.quickGroups[1], {
    packId: 'P-P5U85F38A', sourceGroupId: 'QG-PGS24A', suggestedMat: 'ANGL'
  }) === true, 'Liaison n’est pas le dossier canonique (Fourier plus ancien)');
  const result = await QS.publishGroup('QG-PGS24A');
  assert(result.detached === true, 'publication détachée');
  assert(result.meta.packId !== 'P-P5U85F38A', 'nouveau packId');
  assert(Number(result.version) === 1, 'v1');
}

function testCrossPackMagnetNtq() {
  console.log('\n· diagnostic : The world\'s population (ANGL) et Moments (PHYS) ne partagent plus P-NTVQQ39QUH');
  const env = envBase();
  env.D.quickGroups = [
    {
      id: 'QG-VFB',
      name: "The world's population",
      mat: 'ANGL',
      shared: { packId: 'P-NTVQQ39QUH', installedVersion: 1, imported: false }
    },
    {
      id: 'QG-VRF',
      name: 'Moments',
      mat: 'PHYS',
      shared: { packId: 'P-NTVQQ39QUH', installedVersion: 1, imported: false }
    }
  ];
  env.D.exercices = [card('Y-A', 'QG-VFB', 1), card('Y-P', 'QG-VRF', 2)];
  const QS = loadQuickShare(env);
  const n = QS.pruneCrossMatShareLinks([{
    packId: 'P-NTVQQ39QUH',
    name: "The world's population",
    suggestedMat: 'ANGL',
    sourceGroupId: 'QG-VFB',
    latestVersion: 1
  }]);
  assert(n === 1, 'un lien fantôme retiré');
  assert(env.D.quickGroups[0].shared && env.D.quickGroups[0].shared.packId === 'P-NTVQQ39QUH',
    'dossier ANGL conservé');
  assert(!env.D.quickGroups[1].shared, 'Moments PHYS détaché');
  assert(env.D.exercices.length === 2, 'cartes intactes');
}

async function testOwnerCanDeletePackKeepsCards() {
  console.log('\n· créateur : supprimer du catalogue retire le pack, pas les cartes');
  const env = envBase();
  env.D.quickGroups = [{
    id: 'QG-ANEL',
    name: 'Liaison, arguments et descriptions (IA+)',
    mat: 'ANGL',
    shared: { packId: 'P-P5U85F38A', installedVersion: 5, publishedVersion: 5 }
  }];
  env.D.exercices = [card('Y-L1', 'QG-ANEL', 1), card('Y-L2', 'QG-ANEL', 2)];
  seedLocalPack(env, liaisonMeta({
    latestVersion: 5,
    createdBy: { uid: 'anel', name: 'Anel' }
  }), { 5: { version: 5, cards: vCards(2, 'n') } });
  const cardsBefore = JSON.stringify(env.D.exercices);
  const QS = loadQuickShare(env);
  const ok = await QS.deletePack('P-P5U85F38A');
  assert(ok === true, 'deletePack réussit pour le créateur');
  const gone = await QS.getMeta('P-P5U85F38A');
  assert(!gone, 'pack retiré du catalogue local');
  assert(JSON.stringify(env.D.exercices) === cardsBefore, 'cartes locales intactes');
  assert(!env.D.quickGroups[0].shared, 'lien catalogue retiré du dossier');
}

async function testNonOwnerDeleteDenied() {
  console.log('\n· autre compte : suppression catalogue refusée, pack et cartes intacts');
  const env = envBase({
    auth: { currentUser: { uid: 'solal', displayName: 'Solal' } }
  });
  env.D.quickGroups = [{
    id: 'QG-SOLAL',
    name: 'Ma copie',
    mat: 'ANGL',
    shared: { packId: 'P-P5U85F38A', installedVersion: 4, imported: true }
  }];
  env.D.exercices = [card('Y-S1', 'QG-SOLAL', 1)];
  seedLocalPack(env, liaisonMeta({
    createdBy: { uid: 'anel', name: 'Anel' }
  }), { 4: { version: 4, cards: vCards(2, 's') } });
  const QS = loadQuickShare(env);
  let err = '';
  try {
    await QS.deletePack('P-P5U85F38A');
  } catch (e) {
    err = String(e && e.message || e);
  }
  assert(/pas d['’]autorisation/i.test(err), 'message « pas d’autorisation »');
  const still = await QS.getMeta('P-P5U85F38A');
  assert(still && still.packId === 'P-P5U85F38A', 'pack toujours là');
  assert(env.D.exercices.length === 1, 'carte locale intacte');
  assert(env.D.quickGroups[0].shared && env.D.quickGroups[0].shared.packId === 'P-P5U85F38A',
    'lien local inchangé');
}

function testRulesPassPackIdToVersionDelete() {
  console.log('\n· règles Firestore : delete versions avec packId explicite');
  const src = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
  assert(/canWritePackVersions\(packId\)/.test(src), 'canWritePackVersions(packId) sur versions');
  assert(/function packCreatorUid\(id\)/.test(src), 'packCreatorUid(id) — plus de get() sans argument');
  assert(/Pas d.autorisation|shareDeleteDeniedMessage/.test(
    fs.readFileSync(path.join(root, 'quick-share.js'), 'utf8')
  ), 'message français Pas d’autorisation côté client');
}

function testNoNameReuseInSource() {
  console.log('\n· plus de matching par nom dans findReusablePackMeta');
  const src = fs.readFileSync(path.join(root, 'quick-share.js'), 'utf8');
  const fn = src.match(/async function findReusablePackMeta[\s\S]*?\n  \}/);
  assert(!!fn, 'fonction findReusablePackMeta trouvée');
  assert(fn && !/byName/.test(fn[0]), 'plus de repli byName');
  assert(fn && /sourceGroupId/.test(fn[0]), 'uniquement sourceGroupId');
}

function testCacheBumped() {
  console.log('\n· cache boot');
  const chk = checkBootCacheVersion(root);
  assert(chk.ok, 'window.__BOOT_CACHE_V bien formé et lu par boot-loader');
}

async function main() {
  console.log('=== Partage : 1ʳᵉ publication ≠ v5 d’un autre pack ===');
  await testFirstPublishSameNameIsV1NotV5();
  await testCollaboratorDoesNotStealSource();
  await testOwnerRepublishOriginalStillIncrements();
  await testLostLinkSameFolderReusesPack();
  testPruneCrossMatShareLinks();
  testOverlapSkipsOtherMat();
  await testDiagnosticFourFoldersOnePack();
  await testPublishLiaisonWhileStillLinkedCreatesNewPack();
  testCrossPackMagnetNtq();
  await testOwnerCanDeletePackKeepsCards();
  await testNonOwnerDeleteDenied();
  testRulesPassPackIdToVersionDelete();
  testNoNameReuseInSource();
  testCacheBumped();
  console.log(`\n=== ${passed} passed, ${failed} failed ===`);
  if (failures.length) console.error('Échecs:\n' + failures.map((f) => ' - ' + f).join('\n'));
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
