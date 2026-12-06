// Generation de repas depuis les ingredients et remplissage automatique de
// la semaine, en evitant de reservir la meme proteine / le meme feculent
// plusieurs fois de suite et en visant ~50 % de repas avec legumes.

import {
  MEAL_SLOTS, HORIZON_WEEKS, slotKey, normalizeSearch, randPick, shuffledSample,
  parseISODate, getMonday, addWeeks, weekKeyFor
} from './utils.js';
import { state, mealAt, mealById, assignSlot, newMeal, libraryMeals, findMealByName } from './store.js';

const TARGET_VEG_RATIO = 0.5;
const GENERATION_CHANCE = 0.2;

export const ingredientsPoolViable = () =>
  state.ingredients.some((i) => i.category === 'protein') &&
  state.ingredients.some((i) => i.category === 'starch' || i.category === 'pulse');

const typesOf = (meal, category) =>
  meal.ingredients.filter((i) => i.category === category).map((i) => normalizeSearch(i.name));
const proteinTypesOf = (meal) => typesOf(meal, 'protein');
const starchTypesOf = (meal) => typesOf(meal, 'starch');

const linearSlotIndex = (dayIndex, slot) => dayIndex * MEAL_SLOTS.length + MEAL_SLOTS.indexOf(slot);
const slotFromLinearIndex = (i) => ({ dayIndex: Math.floor(i / MEAL_SLOTS.length), slot: MEAL_SLOTS[i % MEAL_SLOTS.length] });

// Types (proteine ou feculent) des {lookback} cases precedentes de la semaine
// (distance 1 = case juste avant).
export function recentTypesBefore(weekKey, dayIndex, slot, lookback, category) {
  const lin = linearSlotIndex(dayIndex, slot);
  const out = [];
  for (let back = 1; back <= lookback; back++) {
    const idx = lin - back;
    if (idx < 0) break;
    const pos = slotFromLinearIndex(idx);
    const m = mealAt(weekKey, slotKey(pos.dayIndex, pos.slot));
    if (!m) continue;
    typesOf(m, category).forEach((type) => out.push({ type, distance: back }));
  }
  return out;
}

export function generateMealFromIngredients(avoidProteinTypes = [], avoidStarchTypes = []) {
  const byCat = (c) => state.ingredients.filter((i) => i.category === c);
  const proteins = byCat('protein');
  const starches = [...byCat('starch'), ...byCat('pulse')];
  if (!proteins.length || !starches.length) return null;
  const vegetables = byCat('vegetable');
  const extras = state.ingredients.filter((i) => i.category === 'dairy' || i.category === 'sauce');

  const avoid = (list, types) => {
    const filtered = list.filter((i) => !types.includes(normalizeSearch(i.name)));
    return filtered.length ? filtered : list;
  };
  const protein = randPick(avoid(proteins, avoidProteinTypes));
  const starch = randPick(avoid(starches, avoidStarchTypes));
  const vegCount = vegetables.length ? Math.floor(Math.random() * Math.min(3, vegetables.length + 1)) : 0;
  // Legumes tries par nom : la meme combinaison donne toujours le meme nom de plat.
  const chosenVeg = shuffledSample(vegetables, vegCount).sort((a, b) => a.name.localeCompare(b.name, 'fr'));
  const extra = extras.length && Math.random() < 0.4 ? randPick(extras) : null;

  let name = `${protein.name} avec ${starch.name}`;
  if (chosenVeg.length) name += ` et ${chosenVeg.map((v) => v.name).join(', ')}`;

  const picked = [protein, starch, ...chosenVeg];
  if (extra) picked.push(extra);

  return newMeal({
    name,
    ingredients: picked.map((i) => ({ name: i.name, ingredientId: i.id, category: i.category })),
    tags: { protein: true, starch: true, veg: vegCount > 0 },
    source: 'generated'
  });
}

const isExcludedFromSlot = (meal, key) => !!(meal.excludedSlots && meal.excludedSlots.includes(key));

function chooseMealForSlot(weekKey, dayIndex, slot, agg) {
  const { usedIds, vegCount, filled, proteinCount, starchCount } = agg;
  const thisKey = slotKey(dayIndex, slot);
  const candidates = libraryMeals().filter((m) => !usedIds[m.id] && !isExcludedFromSlot(m, thisKey));
  const wantsGeneration = candidates.length === 0 || (Math.random() < GENERATION_CHANCE && ingredientsPoolViable());
  const recentProteins = recentTypesBefore(weekKey, dayIndex, slot, 2, 'protein');
  const recentStarches = recentTypesBefore(weekKey, dayIndex, slot, 2, 'starch');

  if (wantsGeneration) {
    const generated = generateMealFromIngredients(
      recentProteins.map((r) => r.type),
      recentStarches.map((r) => r.type)
    );
    if (generated) {
      const dup = findMealByName(generated.name);
      if (!dup) {
        state.meals.push(generated);
        return generated;
      }
      if (!usedIds[dup.id] && !isExcludedFromSlot(dup, thisKey)) return dup;
      // deja utilise cette semaine (ou exclu pour cette case) : tirage normal
    }
  }
  if (!candidates.length) return null;

  const weeksSince = (m) => {
    if (!m.lastUsedWeekKey) return 999;
    return (parseISODate(weekKey) - parseISODate(m.lastUsedWeekKey)) / (7 * 86400000);
  };
  const recencyPenalty = (types, recent, countSoFar) => {
    if (!types.length) return 0;
    let penalty = 0;
    for (const r of recent) if (types.includes(r.type)) penalty += r.distance === 1 ? 8 : 4;
    for (const t of types) penalty += (countSoFar[t] || 0) * 1.5;
    return penalty;
  };
  const score = (m) => {
    let s = Math.min(weeksSince(m), 12);
    const ratio = vegCount / (filled || 1);
    if (m.tags.veg && ratio < TARGET_VEG_RATIO) s += 3;
    if (!m.tags.veg && ratio >= TARGET_VEG_RATIO) s -= 1;
    s -= recencyPenalty(proteinTypesOf(m), recentProteins, proteinCount);
    s -= recencyPenalty(starchTypesOf(m), recentStarches, starchCount);
    return s + Math.random() * 1.5;
  };
  const sorted = candidates.map((m) => ({ m, s: score(m) })).sort((a, b) => b.s - a.s);
  return randPick(sorted.slice(0, 3)).m;
}

function addTypes(countMap, types) {
  for (const t of types) countMap[t] = (countMap[t] || 0) + 1;
}

// Compteurs de la semaine (repas utilises, legumes, proteines, feculents),
// en ignorant eventuellement une case.
function weekAggregates(weekKey, excludeKey = null) {
  const agg = { usedIds: {}, filled: 0, vegCount: 0, proteinCount: {}, starchCount: {} };
  for (const [key, mealId] of Object.entries(state.plan[weekKey] || {})) {
    if (key === excludeKey || !mealId || agg.usedIds[mealId]) continue;
    agg.usedIds[mealId] = true;
    agg.filled++;
    const m = mealById(mealId);
    if (!m) continue;
    if (m.tags.veg) agg.vegCount++;
    addTypes(agg.proteinCount, proteinTypesOf(m));
    addTypes(agg.starchCount, starchTypesOf(m));
  }
  return agg;
}

function recordInAggregates(agg, meal) {
  agg.usedIds[meal.id] = true;
  agg.filled++;
  if (meal.tags.veg) agg.vegCount++;
  addTypes(agg.proteinCount, proteinTypesOf(meal));
  addTypes(agg.starchCount, starchTypesOf(meal));
}

// Remplit les cases vides de la semaine (ne sauvegarde pas : a l'appelant de le faire).
export function autofillWeek(weekKey) {
  if (!state.plan[weekKey]) state.plan[weekKey] = {};
  const agg = weekAggregates(weekKey);
  for (let dayIndex = 0; dayIndex < 7; dayIndex++) {
    for (const slot of MEAL_SLOTS) {
      const key = slotKey(dayIndex, slot);
      if (state.plan[weekKey][key]) continue;
      const meal = chooseMealForSlot(weekKey, dayIndex, slot, agg);
      if (!meal) continue;
      assignSlot(weekKey, key, meal.id);
      recordInAggregates(agg, meal);
    }
  }
}

// Remplace les repas qui reservent la meme proteine OU le meme feculent qu'une
// des deux cases precedentes. Renvoie le nombre de cases corrigees.
export function repairWeekClashes(weekKey) {
  if (!state.plan[weekKey]) return 0;
  let fixed = 0;
  for (let dayIndex = 0; dayIndex < 7; dayIndex++) {
    for (const slot of MEAL_SLOTS) {
      const key = slotKey(dayIndex, slot);
      const meal = mealAt(weekKey, key);
      if (!meal) continue;
      const proteins = proteinTypesOf(meal);
      const starches = starchTypesOf(meal);
      if (!proteins.length && !starches.length) continue;
      const clash =
        recentTypesBefore(weekKey, dayIndex, slot, 2, 'protein').some((r) => proteins.includes(r.type)) ||
        recentTypesBefore(weekKey, dayIndex, slot, 2, 'starch').some((r) => starches.includes(r.type));
      if (!clash) continue;
      const replacement = chooseMealForSlot(weekKey, dayIndex, slot, weekAggregates(weekKey, key));
      if (replacement && replacement.id !== meal.id) {
        assignSlot(weekKey, key, replacement.id);
        fixed++;
      }
    }
  }
  return fixed;
}

// Garde la semaine actuelle + les ~4 suivantes toujours remplies.
export function maintainHorizon() {
  const monday = getMonday(new Date());
  for (let i = 0; i < HORIZON_WEEKS; i++) autofillWeek(weekKeyFor(addWeeks(monday, i)));
}
