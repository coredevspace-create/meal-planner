// Etat de l'app, sauvegarde locale + envoi vers la synchro cloud, et
// operations sur le planning (qui gardent coherents usageCount / history).
// Le format stocke reste compatible avec l'ancienne version.

import { uid, normalizeSearch } from './utils.js';

const STORAGE_KEY = 'mealPlanner.v1';
const DEFAULT_META = { lastMaintainedDate: null, theme: 'dark', design: 'glass', layout: 'rows' };
// Nouveau look "Verre" : applique une fois a tout le monde (on peut revenir
// aux anciens styles dans les reglages).
function migrateMeta(meta) {
  if ((meta.uiVersion || 0) < 3) {
    meta.design = 'glass';
    meta.theme = 'dark';
    meta.uiVersion = 3;
  }
  delete meta.iconMode;
  return meta;
}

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
    ...raw, // garde aussi les champs inconnus (ajoutes par une future version)
    meals: Array.isArray(raw.meals) ? raw.meals.filter(Boolean).map(normalizeMeal) : [],
    ingredients: Array.isArray(raw.ingredients) ? raw.ingredients.filter(Boolean) : [],
    plan: raw.plan || {},
    shoppingChecked: raw.shoppingChecked || {},
    meta: migrateMeta({ ...DEFAULT_META, ...(raw.meta || {}) })
  };
}

// Cle de comparaison des noms : sans accents, sans majuscules, espaces simplifies.
export const nameKey = (s) => normalizeSearch(s).replace(/\s+/g, ' ').trim();
export const isTemporary = (m) => !!(m && m.temporary);

/* --- Fusion des doublons ---------------------------------------------
 * Plusieurs repas (ou ingredients) portant le meme nom sont fusionnes en
 * un seul : les cases du planning sont reaffectees au repas garde. Le
 * resultat est deterministe, pour que tous les appareils fusionnent pareil.
 * Renvoie true si quelque chose a change. */
function dedupe(s) {
  let changed = false;

  // Ingredients du pool
  const ingByName = new Map();
  const ingRemap = {};
  const keptIngredients = [];
  for (const ing of s.ingredients) {
    const k = nameKey(ing.name || '');
    if (!k) { changed = true; continue; }
    const kept = ingByName.get(k);
    if (kept) { ingRemap[ing.id] = kept.id; changed = true; continue; }
    ingByName.set(k, ing);
    keptIngredients.push(ing);
  }
  s.ingredients = keptIngredients;

  // Ingredients en double a l'interieur d'un meme repas
  for (const m of s.meals) {
    const seen = new Set();
    const list = [];
    for (const ing of m.ingredients) {
      const k = nameKey(ing.name || '');
      if (!k || seen.has(k)) { changed = true; continue; }
      seen.add(k);
      if (ing.ingredientId && ingRemap[ing.ingredientId]) { ing.ingredientId = ingRemap[ing.ingredientId]; changed = true; }
      list.push(ing);
    }
    m.ingredients = list;
  }

  // Repas de la bibliotheque (les repas temporaires ne sont pas concernes)
  const score = (m) => (m.recipe ? 8 : 0) + (m.photo ? 8 : 0) + (m.source === 'manual' ? 4 : 0) + Math.min(m.ingredients.length, 3);
  const groups = new Map();
  s.meals.forEach((m, index) => {
    if (isTemporary(m)) return;
    const k = nameKey(m.name || '');
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push({ m, index });
  });
  const mealRemap = {};
  const removed = new Set();
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    changed = true;
    group.sort((a, b) => score(b.m) - score(a.m) || a.index - b.index);
    const keeper = group[0].m;
    for (const { m } of group.slice(1)) {
      mealRemap[m.id] = keeper.id;
      removed.add(m.id);
      for (const ex of m.excludedSlots) if (!keeper.excludedSlots.includes(ex)) keeper.excludedSlots.push(ex);
      if (!keeper.recipe && m.recipe) keeper.recipe = m.recipe;
    }
  }
  if (removed.size) {
    s.meals = s.meals.filter((m) => !removed.has(m.id));
    for (const week of Object.values(s.plan)) {
      for (const key of Object.keys(week)) {
        if (mealRemap[week[key]]) week[key] = mealRemap[week[key]];
      }
    }
    // Historique d'utilisation recalcule depuis le planning
    const byId = new Map(s.meals.map((m) => [m.id, m]));
    for (const m of s.meals) { m.history = []; m.usageCount = 0; }
    for (const [weekKey, week] of Object.entries(s.plan)) {
      for (const [key, id] of Object.entries(week)) {
        const m = id && byId.get(id);
        if (m) { m.history.push(`${weekKey}:${key}`); m.usageCount++; }
      }
    }
    for (const m of s.meals) recomputeLastUsed(m);
  }
  return changed;
}

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const s = normalizeState(JSON.parse(raw));
      dedupe(s);
      return s;
    }
  } catch {
    // Stockage illisible : on met la copie de cote au lieu de l'ecraser.
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) localStorage.setItem(`${STORAGE_KEY}.illisible-${Date.now()}`, raw);
    } catch { /* plus de place : tant pis */ }
  }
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

// Remplace tout l'etat par celui recu du cloud. S'il contenait des doublons,
// la version nettoyee est renvoyee au cloud.
export function replaceState(json) {
  if (json === JSON.stringify(state)) return;
  let parsed;
  try { parsed = JSON.parse(json); } catch { return; }
  const next = normalizeState(parsed);
  const cleaned = dedupe(next);
  Object.assign(state, next);
  if (cleaned) save();
  else localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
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
// Repas de la bibliotheque (hors repas temporaires)
export const libraryMeals = () => state.meals.filter((m) => !isTemporary(m));
export const findMealByName = (name, excludeId = null) =>
  libraryMeals().find((m) => m.id !== excludeId && nameKey(m.name) === nameKey(name)) || null;
export const findIngredientByName = (name, excludeId = null) =>
  state.ingredients.find((i) => i.id !== excludeId && nameKey(i.name) === nameKey(name)) || null;

/* --- Ingredients ------------------------------------------------------ */
// Ajoute un ingredient au pool, sauf s'il existe deja (renvoie alors l'existant).
export function addIngredient(name, category) {
  const existing = findIngredientByName(name);
  if (existing) return { ingredient: existing, existed: true };
  const ingredient = { id: uid(), name, category };
  state.ingredients.push(ingredient);
  return { ingredient, existed: false };
}

/* --- Modifications du planning ---------------------------------------- */
function recomputeLastUsed(meal) {
  const weeks = meal.history.map((h) => h.split(':')[0]).sort();
  meal.lastUsedWeekKey = weeks.length ? weeks[weeks.length - 1] : null;
}

function isReferenced(mealId) {
  return Object.values(state.plan).some((week) => Object.values(week).includes(mealId));
}

// keepTemporary : ne pas supprimer un repas temporaire qui quitte sa case
// (utile pendant un echange de cases).
export function unassignSlot(weekKey, key, keepTemporary = false) {
  if (!state.plan[weekKey]) return;
  const meal = mealAt(weekKey, key);
  state.plan[weekKey][key] = null;
  if (!meal) return;
  meal.usageCount = Math.max(0, meal.usageCount - 1);
  const histKey = `${weekKey}:${key}`;
  meal.history = meal.history.filter((h) => h !== histKey);
  recomputeLastUsed(meal);
  // Un repas temporaire n'existe que dans sa case : on le jette quand il en sort.
  if (isTemporary(meal) && !keepTemporary && !isReferenced(meal.id)) {
    state.meals = state.meals.filter((m) => m.id !== meal.id);
  }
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
  unassignSlot(weekKey, keyA, true);
  unassignSlot(weekKey, keyB, true);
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

export function mealNameUsedElsewhereInWeek(name, weekKey, excludeKey) {
  const week = state.plan[weekKey];
  if (!week) return false;
  return Object.keys(week).some((k) => {
    if (k === excludeKey || !week[k]) return false;
    const m = mealById(week[k]);
    return m && !isTemporary(m) && nameKey(m.name) === nameKey(name);
  });
}
