// Etat de l'app, sauvegarde locale + envoi vers la synchro cloud, et
// operations sur le planning (qui gardent coherents usageCount / history).
// Le format stocke est identique a l'ancienne version : les donnees deja
// enregistrees (localStorage et Firestore) restent compatibles.

import { uid, normalizeSearch } from './utils.js';

const STORAGE_KEY = 'mealPlanner.v1';
const DEFAULT_META = { lastMaintainedDate: null, theme: 'dark', design: 'classic', layout: 'rows', iconMode: 'auto' };

function normalizeMeal(m) {
  return {
    ingredients: [], recipe: '', excludedSlots: [], source: 'manual',
    usageCount: 0, lastUsedWeekKey: null, history: [],
    ...m,
    tags: { protein: false, starch: false, veg: false, ...(m.tags || {}) }
  };
}

function normalizeState(raw) {
  raw = raw || {};
  return {
    meals: Array.isArray(raw.meals) ? raw.meals.map(normalizeMeal) : [],
    ingredients: Array.isArray(raw.ingredients) ? raw.ingredients : [],
    plan: raw.plan || {},
    shoppingChecked: raw.shoppingChecked || {},
    meta: { ...DEFAULT_META, ...(raw.meta || {}) }
  };
}

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return normalizeState(JSON.parse(raw));
  } catch { /* stockage corrompu : on repart de zero */ }
  return normalizeState(null);
}

// Objet unique, jamais reassigne : les modules qui l'importent voient
// toujours les donnees a jour (meme apres une mise a jour venue du cloud).
export const state = loadState();

/* --- Sauvegarde / notifications ------------------------------------- */
let pushToCloud = null;
const listeners = [];

export function setCloudPusher(fn) { pushToCloud = fn; }
export function onChange(fn) { listeners.push(fn); }

export function save() {
  const json = JSON.stringify(state);
  localStorage.setItem(STORAGE_KEY, json);
  if (pushToCloud) pushToCloud(json);
}

// Sauvegarde puis redessine l'interface.
export function commit() {
  save();
  listeners.forEach((fn) => fn());
}

// Remplace tout l'etat par celui recu du cloud (sans le renvoyer).
export function replaceState(json) {
  if (json === JSON.stringify(state)) return;
  let parsed;
  try { parsed = JSON.parse(json); } catch { return; }
  Object.assign(state, normalizeState(parsed));
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  listeners.forEach((fn) => fn());
}

/* --- Donnees de depart ------------------------------------------------ */
export function seedIfEmpty() {
  if (state.meals.length || state.ingredients.length) return;
  const ing = (name, category) => ({ id: uid(), name, category });
  state.ingredients = [
    ing('Poulet', 'protein'), ing('Boeuf haché', 'protein'), ing('Saumon', 'protein'),
    ing('Oeufs', 'protein'), ing('Tofu', 'protein'),
    ing('Pâtes', 'starch'), ing('Riz', 'starch'), ing('Pommes de terre', 'starch'), ing('Quinoa', 'starch'),
    ing('Courgettes', 'vegetable'), ing('Brocolis', 'vegetable'), ing('Carottes', 'vegetable'),
    ing('Épinards', 'vegetable'), ing('Tomates', 'vegetable'),
    ing('Crème fraîche', 'dairy'), ing('Fromage râpé', 'dairy'),
    ing('Sauce tomate', 'sauce'), ing('Sauce soja', 'sauce')
  ];
  const meal = (name, ingredientNames, tags) => normalizeMeal({
    id: uid(), name, tags,
    ingredients: ingredientNames.map((n) => ({ name: n, ingredientId: null, category: null }))
  });
  state.meals = [
    meal('Salade César au poulet', ['Poulet', 'Salade', 'Parmesan', 'Croûtons'], { protein: true, starch: false, veg: true }),
    meal('Omelette aux légumes', ['Oeufs', 'Poivrons', 'Oignons'], { protein: true, starch: false, veg: true }),
    meal('Steak-frites', ['Steak', 'Pommes de terre'], { protein: true, starch: true, veg: false })
  ];
  save();
}

/* --- Lecture ---------------------------------------------------------- */
export const mealById = (id) => (id ? state.meals.find((m) => m.id === id) || null : null);
export const mealIdAt = (weekKey, key) => (state.plan[weekKey] ? state.plan[weekKey][key] || null : null);
export const mealAt = (weekKey, key) => mealById(mealIdAt(weekKey, key));
export const newMeal = (fields) => normalizeMeal({ id: uid(), ...fields });

/* --- Modifications du planning ---------------------------------------- */
function recomputeLastUsed(meal) {
  const weeks = meal.history.map((h) => h.split(':')[0]).sort();
  meal.lastUsedWeekKey = weeks.length ? weeks[weeks.length - 1] : null;
}

export function unassignSlot(weekKey, key) {
  if (!state.plan[weekKey]) return;
  const meal = mealAt(weekKey, key);
  if (meal) {
    meal.usageCount = Math.max(0, meal.usageCount - 1);
    const histKey = `${weekKey}:${key}`;
    meal.history = meal.history.filter((h) => h !== histKey);
    recomputeLastUsed(meal);
  }
  state.plan[weekKey][key] = null;
}

export function assignSlot(weekKey, key, mealId) {
  if (!state.plan[weekKey]) state.plan[weekKey] = {};
  unassignSlot(weekKey, key);
  const meal = mealById(mealId);
  if (meal) {
    meal.usageCount = (meal.usageCount || 0) + 1;
    meal.history.push(`${weekKey}:${key}`);
    recomputeLastUsed(meal);
  }
  state.plan[weekKey][key] = mealId;
}

export function swapSlots(weekKey, keyA, keyB) {
  const a = mealIdAt(weekKey, keyA);
  const b = mealIdAt(weekKey, keyB);
  unassignSlot(weekKey, keyA);
  unassignSlot(weekKey, keyB);
  if (b) assignSlot(weekKey, keyA, b);
  if (a) assignSlot(weekKey, keyB, a);
}

export function removeMealEverywhere(mealId) {
  for (const week of Object.values(state.plan)) {
    for (const key of Object.keys(week)) {
      if (week[key] === mealId) week[key] = null;
    }
  }
  state.meals = state.meals.filter((m) => m.id !== mealId);
}

/* --- Doublons --------------------------------------------------------- */
const sameName = (a, b) => normalizeSearch(a) === normalizeSearch(b);

export function mealNameUsedElsewhereInWeek(name, weekKey, excludeKey) {
  const week = state.plan[weekKey];
  if (!week) return false;
  return Object.keys(week).some((k) => {
    if (k === excludeKey || !week[k]) return false;
    const m = mealById(week[k]);
    return m && sameName(m.name, name);
  });
}

export function duplicateWarnings(name, excludeMealId, slotContext) {
  const warnings = [];
  if (state.meals.some((m) => m.id !== excludeMealId && sameName(m.name, name))) {
    warnings.push(`Un repas nommé "${name}" existe déjà dans la bibliothèque.`);
  }
  if (slotContext && mealNameUsedElsewhereInWeek(name, slotContext.weekKey, slotContext.key)) {
    warnings.push('Ce repas est déjà prévu ailleurs cette semaine.');
  }
  return warnings;
}
