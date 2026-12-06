// Calcul et export de la liste de courses.

import {
  MEAL_SLOTS, SHOPPING_CATEGORY_ORDER, SHOPPING_CATEGORIES, slotKey, normalizeSearch,
  weekKeyFor, weekdayIndexOf, addDays, fmtLong, today0
} from './utils.js';
import { state, mealAt } from './store.js';

// Rayon d'un ingredient : sa categorie si connue, sinon celle d'un ingredient
// du meme nom dans le pool (repas saisis a la main), sinon "other".
function resolveCategory(name, explicitCategory) {
  if (explicitCategory) return explicitCategory;
  const n = normalizeSearch(name);
  const found = state.ingredients.find((i) => normalizeSearch(i.name) === n);
  return (found && found.category) || 'other';
}

// Additionne les ingredients jour par jour entre start et end (inclus), en
// traversant au besoin plusieurs semaines. Avec respectChecked, un ingredient
// deja coche pour la semaine d'un jour n'est pas compte pour ce jour-la.
export function aggregateShopping(start, end, respectChecked) {
  const counts = {};
  for (let day = new Date(start); day <= end; day = addDays(day, 1)) {
    const weekKey = weekKeyFor(day);
    const dayIndex = weekdayIndexOf(day);
    const checked = state.shoppingChecked[weekKey] || {};
    for (const slot of MEAL_SLOTS) {
      const meal = mealAt(weekKey, slotKey(dayIndex, slot));
      if (!meal) continue;
      for (const ing of meal.ingredients) {
        const k = ing.name.trim().toLowerCase();
        if (!k || (respectChecked && checked[k])) continue;
        if (!counts[k]) counts[k] = { displayName: ing.name.trim(), count: 0, category: resolveCategory(ing.name, ing.category), uses: [] };
        counts[k].count++;
        counts[k].uses.push({ date: day, slot, mealName: meal.name });
      }
    }
  }
  return counts;
}

export function categorizedKeys(counts) {
  const byCat = Object.fromEntries(SHOPPING_CATEGORY_ORDER.map((c) => [c, []]));
  for (const k of Object.keys(counts)) {
    const cat = byCat[counts[k].category] ? counts[k].category : 'other';
    byCat[cat].push(k);
  }
  for (const cat of SHOPPING_CATEGORY_ORDER) byCat[cat].sort((a, b) => a.localeCompare(b, 'fr'));
  return byCat;
}

// Jours a compter pour la semaine affichee : uniquement ceux a venir
// (aujourd'hui exclu). null si la semaine est entierement passee.
export function shoppingRangeForWeek(monday) {
  const sunday = addDays(monday, 6);
  let start = addDays(today0(), 1);
  if (start < monday) start = monday;
  return start > sunday ? null : { start, end: sunday };
}

const catTitle = (cat) => `${SHOPPING_CATEGORIES[cat].emoji} ${SHOPPING_CATEGORIES[cat].label}`;

export function buildShoppingText(counts, start, end) {
  const lines = ['Liste de courses', `Du ${fmtLong(start)} au ${fmtLong(end)}`, ''];
  if (!Object.keys(counts).length) {
    lines.push('(Rien à acheter : tout est déjà coché, ou aucun repas planifié sur cette période.)');
    return lines.join('\n');
  }
  const byCat = categorizedKeys(counts);
  for (const cat of SHOPPING_CATEGORY_ORDER) {
    if (!byCat[cat].length) continue;
    lines.push(catTitle(cat));
    for (const k of byCat[cat]) {
      const item = counts[k];
      lines.push(`- ${item.displayName}${item.count > 1 ? `  x${item.count}` : ''}`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

const csvEscape = (v) => {
  v = String(v);
  return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
};

export function buildShoppingCsv(counts, start, end) {
  const rows = [
    ['Liste de courses', `Du ${fmtLong(start)} au ${fmtLong(end)}`],
    [],
    ['Catégorie', 'Ingrédient', 'Quantité']
  ];
  const byCat = categorizedKeys(counts);
  for (const cat of SHOPPING_CATEGORY_ORDER) {
    for (const k of byCat[cat]) rows.push([catTitle(cat), counts[k].displayName, `x${counts[k].count}`]);
  }
  return '﻿' + rows.map((r) => r.map(csvEscape).join(',')).join('\r\n');
}
