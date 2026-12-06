// Synchronisation cloud (connexion Google + Firestore) et creation de
// documents Google Drive. Ce module est charge a la demande par app.js : s'il
// ne peut pas se charger (hors ligne...), l'app continue de fonctionner en local.

import { initializeApp } from 'https://www.gstatic.com/firebasejs/12.18.0/firebase-app.js';
import {
  getAuth, GoogleAuthProvider, signInWithPopup, signOut as fbSignOut, onAuthStateChanged
} from 'https://www.gstatic.com/firebasejs/12.18.0/firebase-auth.js';
import {
  getFirestore, doc, getDoc, setDoc, deleteDoc, onSnapshot
} from 'https://www.gstatic.com/firebasejs/12.18.0/firebase-firestore.js';

const firebaseConfig = {
  apiKey: 'AIzaSyDecCupVdxtTan_AVyhMnL7QcBMDLlzvpM',
  authDomain: 'meal-planner-9c7d5.firebaseapp.com',
  projectId: 'meal-planner-9c7d5',
  storageBucket: 'meal-planner-9c7d5.firebasestorage.app',
  messagingSenderId: '1046211541281',
  appId: '1:1046211541281:web:09990388c691f12f94e660'
};

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);
const provider = new GoogleAuthProvider();
// "drive.file" : l'app ne voit que les fichiers qu'elle a elle-meme crees.
provider.addScope('https://www.googleapis.com/auth/drive.file');

let unsubscribeSnapshot = null;
let authCallback = null;
let remoteCallback = null;
let statusCallback = null;
let driveToken = null;

function report(msg) {
  console.log('[sync]', msg);
  if (statusCallback) statusCallback(msg);
}

const userDoc = (uid) => doc(db, 'users', uid);

function watchUserDoc(uid) {
  if (unsubscribeSnapshot) unsubscribeSnapshot();
  unsubscribeSnapshot = onSnapshot(userDoc(uid), (snap) => {
    // Ignore l'echo de nos propres ecritures pas encore confirmees.
    if (snap.metadata.hasPendingWrites || !snap.exists()) return;
    const data = snap.data();
    if (data && typeof data.json === 'string' && remoteCallback) remoteCallback(data.json);
  }, (err) => report(`Erreur de synchronisation : ${err.message}`));
}

onAuthStateChanged(auth, (user) => {
  if (user) {
    report(`Connecté : ${user.email || user.uid}`);
    watchUserDoc(user.uid);
  } else {
    report('Non connecté.');
    if (unsubscribeSnapshot) unsubscribeSnapshot();
    unsubscribeSnapshot = null;
  }
  if (authCallback) authCallback(user);
});

function rememberDriveToken(result) {
  const cred = GoogleAuthProvider.credentialFromResult(result);
  if (cred && cred.accessToken) driveToken = cred.accessToken;
  return result;
}

export const sync = {
  async signIn() {
    report('Ouverture de la fenêtre de connexion Google...');
    try {
      const result = rememberDriveToken(await signInWithPopup(auth, provider));
      report(`Connexion réussie : ${result.user.email}`);
      return result;
    } catch (err) {
      report(`Échec de connexion (${err.code}) : ${err.message}`);
      throw err;
    }
  },
  signOut: () => fbSignOut(auth),
  isSignedIn: () => !!auth.currentUser,

  onAuthChange(cb) {
    authCallback = cb;
    if (auth.currentUser) cb(auth.currentUser);
  },
  onRemoteChange(cb) { remoteCallback = cb; },
  onStatusChange(cb) { statusCallback = cb; },

  async fetchOnce(uid) {
    const snap = await getDoc(userDoc(uid));
    return snap.exists() ? snap.data().json : null;
  },
  pushState(json) {
    const user = auth.currentUser;
    if (!user) return;
    setDoc(userDoc(user.uid), { json, updatedAt: Date.now() })
      .then(() => report('Données synchronisées.'))
      .catch((err) => report(`Échec de synchronisation : ${err.message}`));
  },

  // Photos des repas : un document par photo (users/{uid}/photos/{mealId}),
  // pour ne pas depasser la limite de 1 Mo du document principal.
  async uploadPhoto(mealId, dataUrl, updatedAt) {
    const user = auth.currentUser;
    if (!user) return;
    await setDoc(doc(db, 'users', user.uid, 'photos', mealId), { dataUrl, updatedAt });
  },
  async fetchPhoto(mealId) {
    const user = auth.currentUser;
    if (!user) return null;
    const snap = await getDoc(doc(db, 'users', user.uid, 'photos', mealId));
    return snap.exists() ? snap.data() : null;
  },
  async deletePhoto(mealId) {
    const user = auth.currentUser;
    if (!user) return;
    await deleteDoc(doc(db, 'users', user.uid, 'photos', mealId));
  },

  // Le jeton Drive ne dure que le temps de la session : s'il manque, on
  // redemande l'autorisation (Google ne redemande pas le mot de passe).
  async ensureDriveToken() {
    if (driveToken) return driveToken;
    rememberDriveToken(await signInWithPopup(auth, provider));
    if (!driveToken) throw new Error('Autorisation Google Drive refusée.');
    return driveToken;
  },

  // Cree un vrai document Google : Drive convertit le contenu (texte ou CSV)
  // vers le format cible (Docs ou Sheets).
  async createDriveFile(name, content, sourceMime, targetMime) {
    const token = await this.ensureDriveToken();
    const boundary = `mealplanner${Date.now()}`;
    const body =
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n` +
      `${JSON.stringify({ name, mimeType: targetMime })}\r\n` +
      `--${boundary}\r\nContent-Type: ${sourceMime}\r\n\r\n${content}\r\n--${boundary}--`;
    const res = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': `multipart/related; boundary=${boundary}` },
      body
    });
    const json = await res.json();
    if (!res.ok) {
      if (res.status === 401 || res.status === 403) driveToken = null; // force une nouvelle autorisation
      throw new Error((json && json.error && json.error.message) || `Erreur ${res.status}`);
    }
    return json;
  }
};

report('Synchronisation prête.');
