// Sauvegardes automatiques des donnees, gardees sur l'appareil (IndexedDB).
// Une copie est faite chaque jour, avant chaque grosse operation (donnees
// recues du cloud, restauration, import) : on peut toujours revenir en arriere
// depuis Reglages > Sauvegardes, meme apres une mise a jour de l'application.

const DB_NAME = 'repas-sauvegardes';
const STORE = 'snapshots';
const MAX_SNAPSHOTS = 20;
const DAY = 24 * 60 * 60 * 1000;

let dbPromise = null;
function openDb() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve) => {
      try {
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'at' });
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }
  return dbPromise;
}

function run(mode, fn) {
  return openDb().then((db) => {
    if (!db) return null;
    return new Promise((resolve) => {
      const tx = db.transaction(STORE, mode);
      const req = fn(tx.objectStore(STORE));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    });
  });
}

// Resume lisible d'une sauvegarde (nombre de repas / ingredients).
export function summarize(json) {
  try {
    const s = JSON.parse(json);
    const meals = (s.meals || []).filter((m) => m && !m.temporary).length;
    const ingredients = (s.ingredients || []).length;
    const weeks = Object.keys(s.plan || {}).length;
    return { meals, ingredients, weeks };
  } catch {
    return { meals: 0, ingredients: 0, weeks: 0 };
  }
}

// Donnees vides (rien a proteger) ?
const isEmpty = (json) => {
  const s = summarize(json);
  return !s.meals && !s.ingredients;
};

export async function listSnapshots() {
  const all = (await run('readonly', (s) => s.getAll())) || [];
  return all.sort((a, b) => b.at - a.at);
}

export async function getSnapshot(at) {
  return run('readonly', (s) => s.get(at));
}

// Enregistre une copie. Les copies identiques a la plus recente sont ignorees.
export async function snapshot(json, reason) {
  if (!json || isEmpty(json)) return;
  const list = await listSnapshots();
  if (list[0] && list[0].json === json) return;
  await run('readwrite', (s) => s.put({ at: Date.now(), reason, json }));
  for (const old of list.slice(MAX_SNAPSHOTS - 1)) await run('readwrite', (s) => s.delete(old.at));
}

// Copie quotidienne automatique.
export async function dailySnapshot(json) {
  const list = await listSnapshots();
  if (!list[0] || Date.now() - list[0].at > DAY) await snapshot(json, 'auto');
}

// Demande au navigateur de ne jamais effacer les donnees de l'app tout seul
// (sinon il peut le faire quand le telephone manque de place).
export function askPersistentStorage() {
  try {
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  } catch { /* navigateur ancien : rien a faire */ }
}
