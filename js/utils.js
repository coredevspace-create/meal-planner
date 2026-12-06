// Constantes et petites fonctions utilitaires partagees par toute l'app.

export const DAY_NAMES = ['Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi', 'Dimanche'];
export const MONTH_NAMES = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
export const MEAL_SLOTS = ['midi', 'soir'];
export const SLOT_LABELS = { midi: 'Midi', soir: 'Soir' };
export const CATEGORY_LABELS = { protein: 'Protéine', starch: 'Féculent', pulse: 'Légumineuse', vegetable: 'Légume', dairy: 'Laitier', sauce: 'Sauce / condiment' };
export const CATEGORY_ORDER = ['protein', 'starch', 'pulse', 'vegetable', 'dairy', 'sauce'];
export const SHOPPING_CATEGORY_ORDER = ['vegetable', 'protein', 'dairy', 'starch', 'pulse', 'sauce', 'other'];
export const SHOPPING_CATEGORIES = {
  vegetable: { emoji: '🥦', label: 'Fruits et légumes' },
  protein: { emoji: '🥩', label: 'Viandes, poissons, œufs' },
  dairy: { emoji: '🧀', label: 'Produits laitiers' },
  starch: { emoji: '🍝', label: 'Féculents & épicerie' },
  pulse: { emoji: '🫘', label: 'Légumineuses' },
  sauce: { emoji: '🧂', label: 'Sauces & condiments' },
  other: { emoji: '🛒', label: 'Autres' }
};
export const HORIZON_WEEKS = 5; // semaine actuelle + ~1 mois d'avance

/* --- Dates / semaines ------------------------------------------------ */
export const pad2 = (n) => String(n).padStart(2, '0');
export const fmtISO = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
export function getMonday(d) {
  const date = new Date(d.getTime());
  date.setHours(0, 0, 0, 0);
  const day = date.getDay();
  date.setDate(date.getDate() + (day === 0 ? -6 : 1 - day));
  return date;
}
export function addDays(d, n) {
  const nd = new Date(d.getTime());
  nd.setDate(nd.getDate() + n);
  return nd;
}
export const addWeeks = (d, n) => addDays(d, n * 7);
export const weekKeyFor = (date) => fmtISO(getMonday(date));
export function parseISODate(key) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d);
}
export const fmtLong = (d) => `${d.getDate()} ${MONTH_NAMES[d.getMonth()]}`;
export const isSameDay = (a, b) => fmtISO(a) === fmtISO(b);
export const weekdayIndexOf = (day) => Math.round((day.getTime() - getMonday(day).getTime()) / 86400000);
export function today0() {
  const t = new Date();
  t.setHours(0, 0, 0, 0);
  return t;
}

/* --- Divers ---------------------------------------------------------- */
export const uid = () => `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
export const slotKey = (dayIndex, slot) => `${dayIndex}_${slot}`;

const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]);

export const randPick = (arr) => arr[Math.floor(Math.random() * arr.length)];
export function shuffledSample(arr, n) {
  const copy = arr.slice();
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy.slice(0, n);
}

/* --- Recherche tolerante (accents, fautes de frappe) ------------------ */
export const normalizeSearch = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
export const tokenize = (normalized) => normalized.split(/[^a-z0-9]+/).filter(Boolean);

// Distance de Levenshtein : nombre minimal d'ajouts/suppressions/substitutions
// pour passer d'un mot a l'autre.
export function levenshtein(a, b) {
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
    }
    prev = cur;
  }
  return prev[b.length];
}
const typoTolerance = (len) => (len <= 2 ? 0 : len <= 5 ? 1 : 2);
export const wordMatchesToken = (word, token) =>
  token.includes(word) || levenshtein(word, token) <= typoTolerance(word.length);
