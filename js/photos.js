// Photos des repas. Chaque photo est reduite (max 900 px) puis gardee :
// - sur l'appareil, dans IndexedDB (pas dans localStorage, trop petit) ;
// - dans le cloud si on est connecte, dans un document a part par photo.
// Le repas ne porte qu'une petite marque `photo: { updatedAt }`, qui permet
// aux autres appareils de savoir qu'il faut aller chercher la photo.

const DB_NAME = 'repas-photos';
const STORE = 'photos';
const MAX_SIZE = 900;
const MAX_BYTES = 700 * 1024; // marge sous la limite de 1 Mo d'un document Firestore

let cloud = null;
export function setPhotoCloud(sync) { cloud = sync; }

const memory = new Map(); // mealId -> { dataUrl, updatedAt }

let dbPromise = null;
function openDb() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve) => {
      try {
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => req.result.createObjectStore(STORE);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }
  return dbPromise;
}
async function idb(mode, fn) {
  const db = await openDb();
  if (!db) return null;
  return new Promise((resolve) => {
    const tx = db.transaction(STORE, mode);
    const req = fn(tx.objectStore(STORE));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
  });
}
const idbGet = (key) => idb('readonly', (s) => s.get(key));
const idbPut = (key, value) => idb('readwrite', (s) => s.put(value, key));
const idbDelete = (key) => idb('readwrite', (s) => s.delete(key));

// Reduit une image choisie par l'utilisateur en JPEG raisonnable.
export async function resizeImage(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error("Impossible de lire cette image."));
      i.src = url;
    });
    let size = MAX_SIZE;
    let quality = 0.78;
    for (let attempt = 0; attempt < 6; attempt++) {
      const scale = Math.min(1, size / Math.max(img.naturalWidth, img.naturalHeight));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(img.naturalWidth * scale);
      canvas.height = Math.round(img.naturalHeight * scale);
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      const dataUrl = canvas.toDataURL('image/jpeg', quality);
      if (dataUrl.length <= MAX_BYTES) return dataUrl;
      size = Math.round(size * 0.8);
      quality = Math.max(0.5, quality - 0.08);
    }
    throw new Error('Image trop lourde, même après réduction.');
  } finally {
    URL.revokeObjectURL(url);
  }
}

// Enregistre la photo d'un repas. Renvoie un message d'avertissement si elle
// n'a pas pu etre envoyee dans le cloud (elle reste alors sur cet appareil).
export async function savePhoto(meal, dataUrl) {
  const updatedAt = Date.now();
  meal.photo = { updatedAt };
  const entry = { dataUrl, updatedAt };
  memory.set(meal.id, entry);
  await idbPut(meal.id, entry);
  if (cloud && cloud.isSignedIn()) {
    try {
      await cloud.uploadPhoto(meal.id, dataUrl, updatedAt);
    } catch (err) {
      console.warn('Photo non synchronisée', err);
      return "Photo gardée sur ce téléphone, mais pas synchronisée avec ton compte (" + (err.code || err.message) + ").";
    }
  }
  return null;
}

export async function removePhoto(meal) {
  const hadPhoto = !!meal.photo;
  delete meal.photo;
  memory.delete(meal.id);
  await idbDelete(meal.id);
  if (hadPhoto && cloud && cloud.isSignedIn()) {
    try { await cloud.deletePhoto(meal.id); } catch (err) { console.warn('Suppression cloud impossible', err); }
  }
}

// Image deja en memoire (affichage immediat, sans clignotement), sinon null.
export function cachedPhoto(meal) {
  if (!meal || !meal.photo) return null;
  const e = memory.get(meal.id);
  return e && e.dataUrl && (e.updatedAt || 0) >= (meal.photo.updatedAt || 0) ? e.dataUrl : null;
}

// Renvoie l'image (data URL) d'un repas, depuis la memoire, l'appareil ou le
// cloud ; null si le repas n'a pas de photo ou si elle est introuvable.
export async function loadPhoto(meal) {
  if (!meal || !meal.photo) return null;
  const wanted = meal.photo.updatedAt || 0;
  const fresh = (e) => e && e.dataUrl && (e.updatedAt || 0) >= wanted;
  let entry = memory.get(meal.id);
  if (fresh(entry)) return entry.dataUrl;
  entry = await idbGet(meal.id);
  if (fresh(entry)) {
    memory.set(meal.id, entry);
    return entry.dataUrl;
  }
  if (cloud && cloud.isSignedIn()) {
    try {
      const remote = await cloud.fetchPhoto(meal.id);
      if (remote && remote.dataUrl) {
        memory.set(meal.id, remote);
        await idbPut(meal.id, remote);
        return remote.dataUrl;
      }
    } catch (err) {
      console.warn('Photo introuvable dans le cloud', err);
    }
  }
  return entry && entry.dataUrl ? entry.dataUrl : null;
}
