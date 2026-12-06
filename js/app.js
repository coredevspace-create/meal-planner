// Interface : rendu des vues, fenetres, gestes tactiles, reglages, synchro.

import {
  DAY_NAMES, MEAL_SLOTS, SLOT_LABELS, CATEGORY_LABELS, CATEGORY_ORDER,
  SHOPPING_CATEGORY_ORDER, SHOPPING_CATEGORIES,
  fmtISO, getMonday, addDays, fmtLong, isSameDay, slotKey, escapeHtml, parseISODate, today0, uid,
  normalizeSearch, tokenize, wordMatchesToken
} from './utils.js';
import {
  state, save, commit, onChange, replaceState, setCloudPusher, seedIfEmpty,
  mealAt, mealIdAt, newMeal, assignSlot, unassignSlot, swapSlots, removeMealEverywhere,
  mealNameUsedElsewhereInWeek, duplicateWarnings
} from './store.js';
import {
  autofillWeek, repairWeekClashes, maintainHorizon, generateMealFromIngredients,
  ingredientsPoolViable, recentTypesBefore
} from './generator.js';
import {
  aggregateShopping, categorizedKeys, shoppingRangeForWeek, buildShoppingText, buildShoppingCsv
} from './shopping.js';

/* =====================================================================
 * Helpers DOM
 * =================================================================== */
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
function h(html) {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild;
}
const trim = (s) => s.replace(/^\s+|\s+$/g, '');

// Emoji decoratif : masque par le CSS quand le mode "Texte" est actif.
const emo = (e) => `<span class="emo" aria-hidden="true">${e}</span>`;

function tagIcons(tags) {
  let e = '', t = '';
  if (tags.protein) { e += '🥩'; t += '<span class="mini mini-protein">P</span>'; }
  if (tags.starch) { e += '🍝'; t += '<span class="mini mini-starch">F</span>'; }
  if (tags.veg) { e += '🥦'; t += '<span class="mini mini-veg">L</span>'; }
  return `<span class="emo" aria-hidden="true">${e}</span><span class="txt-only">${t}</span>`;
}
function tagBadges(tags) {
  let out = '';
  if (tags.protein) out += '<span class="tag tag-protein">Protéine</span>';
  if (tags.starch) out += '<span class="tag tag-starch">Féculent</span>';
  if (tags.veg) out += '<span class="tag tag-veg">Légume</span>';
  return out;
}
const iconButton = (action, emoji, text, label) =>
  `<button type="button" class="icon-btn" data-action="${action}" aria-label="${label}">${emo(emoji)}<span class="txt-only">${text}</span></button>`;

let toastTimer = null;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}

/* =====================================================================
 * Etat d'affichage
 * =================================================================== */
let viewingMonday = getMonday(new Date());
let currentTab = 'planning';
let mealSearchQuery = '';
const viewingWeekKey = () => fmtISO(viewingMonday);
const isViewingCurrentWeek = () => viewingWeekKey() === fmtISO(getMonday(new Date()));

/* =====================================================================
 * Reglages d'apparence
 * =================================================================== */
let recentEmojiSupported = null;
// Detecte si le navigateur sait dessiner un emoji recent (sinon carre vide).
function detectRecentEmojiSupport() {
  try {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 24;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.textBaseline = 'top';
    ctx.font = '20px sans-serif';
    ctx.fillText('🥦', 0, 0);
    const data = ctx.getImageData(0, 0, 24, 24).data;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] && (data[i] !== data[i + 1] || data[i + 1] !== data[i + 2])) return true;
    }
    return false;
  } catch {
    return true;
  }
}

const PREF_VALUES = {
  theme: ['dark', 'light'],
  design: ['classic', 'round', 'compact'],
  layout: ['rows', 'columns', 'list'],
  iconMode: ['auto', 'emoji', 'text']
};
function pref(name) {
  const v = state.meta[name];
  return PREF_VALUES[name].includes(v) ? v : PREF_VALUES[name][0];
}

function applyPrefs() {
  const root = document.documentElement;
  root.dataset.theme = pref('theme');
  root.dataset.design = pref('design');
  const iconMode = pref('iconMode');
  let textIcons = iconMode === 'text';
  if (iconMode === 'auto') {
    if (recentEmojiSupported === null) recentEmojiSupported = detectRecentEmojiSupport();
    textIcons = !recentEmojiSupported;
  }
  root.dataset.icons = textIcons ? 'text' : 'emoji';
  $('meta[name=theme-color]').setAttribute('content', pref('theme') === 'light' ? '#ffffff' : '#17222e');
  for (const btn of $$('[data-pref]')) {
    btn.setAttribute('aria-pressed', String(pref(btn.dataset.pref) === btn.dataset.value));
  }
}

/* =====================================================================
 * Rendu : en-tete de semaine
 * =================================================================== */
function renderWeekLabel() {
  $('#week-label').textContent = `${fmtLong(viewingMonday)} → ${fmtLong(addDays(viewingMonday, 6))}`;
  const current = getMonday(new Date());
  $('#week-sublabel').textContent =
    isViewingCurrentWeek() ? 'Semaine actuelle'
      : viewingMonday < current ? 'Semaine passée · toucher pour revenir'
        : 'Semaine à venir · toucher pour revenir';
}

/* =====================================================================
 * Rendu : planning (3 dispositions, meme contenu de case)
 * =================================================================== */
function mealCell(weekKey, dayIndex, slot, isToday) {
  const meal = mealAt(weekKey, slotKey(dayIndex, slot));
  const cls = ['slot', isToday && 'is-today', !meal && 'is-empty'].filter(Boolean).join(' ');
  const auto = meal && meal.source === 'generated' ? '<span class="auto-pill">auto</span>' : '';
  const body = meal
    ? `<span class="slot-name">${escapeHtml(meal.name)}</span><span class="slot-tags">${tagIcons(meal.tags)}</span>`
    : '<span class="slot-add">+ Ajouter</span>';
  const label = `${DAY_NAMES[dayIndex]} ${SLOT_LABELS[slot]} : ${meal ? meal.name : 'vide'}`;
  return `<div class="${cls}" role="button" tabindex="0" aria-label="${escapeHtml(label)}" data-day="${dayIndex}" data-slot="${slot}">` +
    `<span class="slot-top"><span class="slot-caption">${SLOT_LABELS[slot]}</span>${auto}</span>${body}</div>`;
}

function dayLabel(dayIndex, date, isToday) {
  return `<div class="day-label${isToday ? ' is-today' : ''}"><span class="day-name">${DAY_NAMES[dayIndex]}</span>` +
    `<span class="day-date">${fmtLong(date)}</span>${isToday ? '<span class="today-pill">aujourd\'hui</span>' : ''}</div>`;
}

function renderPlanning() {
  const grid = $('#planning-grid');
  const weekKey = viewingWeekKey();
  const today = new Date();
  const layout = pref('layout');
  let html = layout === 'rows'
    ? `<div class="rows-header" aria-hidden="true"><span></span><span>${SLOT_LABELS.midi}</span><span>${SLOT_LABELS.soir}</span></div>`
    : '';
  for (let d = 0; d < 7; d++) {
    const date = addDays(viewingMonday, d);
    const isToday = isSameDay(date, today);
    const cells = MEAL_SLOTS.map((s) => mealCell(weekKey, d, s, isToday)).join('');
    html += `<section class="day${isToday ? ' is-today' : ''}" data-day-block="${d}">${dayLabel(d, date, isToday)}${cells}</section>`;
  }
  grid.className = `planning layout-${layout}`;
  grid.innerHTML = html;
}

function scrollToToday() {
  if (!isViewingCurrentWeek()) return;
  const block = $('#planning-grid .day.is-today');
  // Inutile de defiler pour lundi/mardi : on reste en haut.
  if (block && Number(block.dataset.dayBlock) > 1) block.scrollIntoView({ block: 'start' });
}

/* =====================================================================
 * Rendu : bibliotheque de repas
 * =================================================================== */
function mealMatchesQuery(meal, query) {
  const words = normalizeSearch(query).split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const tagText = [
    meal.tags.protein && CATEGORY_LABELS.protein,
    meal.tags.starch && CATEGORY_LABELS.starch,
    meal.tags.veg && CATEGORY_LABELS.vegetable
  ].filter(Boolean).join(' ');
  const tokens = tokenize(normalizeSearch([meal.name, tagText, ...meal.ingredients.map((i) => i.name)].join(' ')));
  return words.every((w) => tokens.some((t) => wordMatchesToken(w, t)));
}
const byName = (a, b) => a.name.localeCompare(b.name, 'fr');

function renderLibrary() {
  const list = $('#meal-list');
  $('#meal-count').textContent = state.meals.length ? `${state.meals.length} repas` : '';
  if (!state.meals.length) {
    list.innerHTML = '<p class="empty-hint">Aucun repas pour le moment. Ajoutes-en un !</p>';
    return;
  }
  const meals = state.meals.filter((m) => mealMatchesQuery(m, mealSearchQuery)).sort(byName);
  if (!meals.length) {
    list.innerHTML = '<p class="empty-hint">Aucun repas ne correspond à cette recherche.</p>';
    return;
  }
  list.innerHTML = meals.map((m) => `
    <article class="card" data-meal-id="${m.id}">
      <div class="card-main" data-action="view" role="button" tabindex="0">
        <div class="card-title">${escapeHtml(m.name)}</div>
        <div class="card-tags">${tagBadges(m.tags)}</div>
        <div class="card-sub">${m.ingredients.map((i) => escapeHtml(i.name)).join(', ') || '—'}</div>
      </div>
      <div class="card-actions">${iconButton('edit', '✏️', 'Modif.', 'Modifier')}${iconButton('delete', '🗑️', 'Suppr.', 'Supprimer')}</div>
    </article>`).join('');
}

/* =====================================================================
 * Rendu : ingredients
 * =================================================================== */
function renderIngredients() {
  const list = $('#ingredient-list');
  if (!state.ingredients.length) {
    list.innerHTML = '<p class="empty-hint">Aucun ingrédient. Ajoutes-en pour permettre la génération automatique de repas.</p>';
    return;
  }
  list.innerHTML = CATEGORY_ORDER.map((cat) => {
    const items = state.ingredients.filter((i) => i.category === cat).sort(byName);
    if (!items.length) return '';
    return `<h3 class="group-title">${CATEGORY_LABELS[cat]} <span class="muted">${items.length}</span></h3>` +
      items.map((ing) => `
        <article class="card card-compact" data-ing-id="${ing.id}">
          <div class="card-main"><div class="card-title">${escapeHtml(ing.name)}</div></div>
          <div class="card-actions">${iconButton('edit', '✏️', 'Modif.', 'Modifier')}${iconButton('delete', '🗑️', 'Suppr.', 'Supprimer')}</div>
        </article>`).join('');
  }).join('');
}

/* =====================================================================
 * Rendu : liste de courses (jours a venir de la semaine affichee)
 * =================================================================== */
function renderShopping() {
  const list = $('#shopping-list');
  const note = $('#shopping-range-note');
  const range = shoppingRangeForWeek(viewingMonday);
  if (!range) {
    note.textContent = '';
    list.innerHTML = `<div class="empty-hint">Tous les jours de cette semaine sont déjà passés (ou c'est aujourd'hui) — rien à acheter pour l'instant.
      <div><button type="button" class="btn btn-primary" data-action="next-week">Voir la semaine prochaine ›</button></div></div>`;
    return;
  }
  note.textContent = `Repas du ${fmtLong(range.start)} au ${fmtLong(range.end)} (les jours passés et aujourd'hui ne sont pas comptés).`;
  const counts = aggregateShopping(range.start, range.end, false);
  if (!Object.keys(counts).length) {
    list.innerHTML = '<p class="empty-hint">Aucun repas planifié pour les jours à venir cette semaine.</p>';
    return;
  }
  const weekKey = viewingWeekKey();
  const checked = state.shoppingChecked[weekKey] || {};
  const byCat = categorizedKeys(counts);
  list.innerHTML = SHOPPING_CATEGORY_ORDER.filter((c) => byCat[c].length).map((cat) =>
    `<h3 class="group-title">${emo(SHOPPING_CATEGORIES[cat].emoji)} ${SHOPPING_CATEGORIES[cat].label}</h3>` +
    byCat[cat].map((k) => {
      const item = counts[k];
      return `<label class="card shopping-item${checked[k] ? ' checked' : ''}">
        <input type="checkbox" data-key="${escapeHtml(k)}"${checked[k] ? ' checked' : ''} />
        <span class="card-title">${escapeHtml(item.displayName)}</span>
        ${item.count > 1 ? `<span class="qty">×${item.count}</span>` : ''}
      </label>`;
    }).join('')
  ).join('');
}

function renderAll() {
  renderWeekLabel();
  renderPlanning();
  renderLibrary();
  renderIngredients();
  renderShopping();
}

/* =====================================================================
 * Fenetres (bottom sheet sur telephone)
 * =================================================================== */
const modalRoot = $('#modal-root');
function openModal(title, content) {
  const backdrop = h(`
    <div class="modal-backdrop">
      <div class="modal" role="dialog" aria-modal="true">
        <header class="modal-head"><h2 class="modal-title"></h2><button type="button" class="modal-close" aria-label="Fermer">✕</button></header>
        <div class="modal-scroll"></div>
      </div>
    </div>`);
  $('.modal-title', backdrop).textContent = title;
  $('.modal-scroll', backdrop).append(content);
  backdrop.addEventListener('click', (e) => { if (e.target === backdrop) closeModal(); });
  $('.modal-close', backdrop).addEventListener('click', closeModal);
  modalRoot.replaceChildren(backdrop);
}
function closeModal() { modalRoot.replaceChildren(); }
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });

function button(cls, html, onClick) {
  const b = h(`<button type="button" class="btn ${cls}">${html}</button>`);
  b.addEventListener('click', onClick);
  return b;
}

/* --- Fiche recette ---------------------------------------------------- */
function openRecipeView(meal, slotCtx) {
  const wrap = h(`<div>
    <div class="field">${tagBadges(meal.tags) || '<span class="muted">Aucun tag</span>'}</div>
    <div class="field"><div class="label">Ingrédients</div>
      <ul class="ingredient-bullets">${meal.ingredients.map((i) => `<li>${escapeHtml(i.name)}</li>`).join('') || '<li class="muted">—</li>'}</ul></div>
    <div class="field"><div class="label">Recette</div>
      <div class="recipe-text">${meal.recipe ? escapeHtml(meal.recipe) : '<span class="muted">Aucune recette renseignée pour le moment.</span>'}</div></div>
    <div class="modal-actions"></div>
  </div>`);
  const actions = $('.modal-actions', wrap);
  actions.append(button('btn-secondary', `${emo('✏️')} Modifier`, () => openMealModal(meal)));
  if (slotCtx) {
    actions.append(button('btn-secondary', `${emo('🔁')} Changer de repas`, () => openMealPicker(slotCtx.dayIndex, slotCtx.slot)));
  }
  const title = slotCtx
    ? `${DAY_NAMES[slotCtx.dayIndex]} ${SLOT_LABELS[slotCtx.slot].toLowerCase()} · ${meal.name}`
    : meal.name;
  openModal(title, wrap);
}

/* --- Ajout / modification d'un repas ---------------------------------- */
// meal = null pour un nouveau repas ; slotCtx = {weekKey, key} pour l'assigner a une case.
function openMealModal(meal, slotCtx = null) {
  const isEdit = !!meal;
  const excluded = isEdit ? meal.excludedSlots : [];
  const avoidRows = DAY_NAMES.map((dayName, d) => `
    <div class="avoid-row"><span class="avoid-day">${dayName}</span>
      ${MEAL_SLOTS.map((s) => `<label class="check"><input type="checkbox" class="f-avoid" data-key="${slotKey(d, s)}"${excluded.includes(slotKey(d, s)) ? ' checked' : ''}/>${SLOT_LABELS[s]}</label>`).join('')}
    </div>`).join('');
  const wrap = h(`<form class="form" novalidate>
    <label class="field"><span class="label">Nom du plat</span>
      <input type="text" name="name" required autocomplete="off" value="${isEdit ? escapeHtml(meal.name) : ''}" /></label>
    <label class="field"><span class="label">Ingrédients (un par ligne)</span>
      <textarea name="ingredients" rows="4">${isEdit ? meal.ingredients.map((i) => escapeHtml(i.name)).join('\n') : ''}</textarea></label>
    <fieldset class="field"><legend class="label">Tags nutrition</legend>
      <label class="check"><input type="checkbox" name="protein"${isEdit && meal.tags.protein ? ' checked' : ''}/>Contient une protéine (viande / poisson / œuf)</label>
      <label class="check"><input type="checkbox" name="starch"${isEdit && meal.tags.starch ? ' checked' : ''}/>Contient un féculent</label>
      <label class="check"><input type="checkbox" name="veg"${isEdit && meal.tags.veg ? ' checked' : ''}/>Contient des légumes</label>
    </fieldset>
    <label class="field"><span class="label">Recette (étapes de préparation)</span>
      <textarea name="recipe" rows="5" placeholder="Étape 1 : ...">${isEdit && meal.recipe ? escapeHtml(meal.recipe) : ''}</textarea></label>
    <details class="field avoid-details"${excluded.length ? ' open' : ''}>
      <summary>${emo('🚫')}<span>Jours à éviter (<span class="avoid-count">${excluded.length}</span>)</span></summary>
      <p class="muted small">Le remplissage automatique ne placera pas ce repas sur ces cases.</p>
      ${avoidRows}
    </details>
    <div class="modal-actions"></div>
  </form>`);
  wrap.addEventListener('change', (e) => {
    if (e.target.classList.contains('f-avoid')) $('.avoid-count', wrap).textContent = $$('.f-avoid:checked', wrap).length;
  });

  const actions = $('.modal-actions', wrap);
  if (isEdit) {
    actions.append(button('btn-danger', 'Supprimer', () => {
      if (!confirm(`Supprimer "${meal.name}" ?`)) return;
      removeMealEverywhere(meal.id);
      commit();
      closeModal();
    }));
  }
  actions.append(button('btn-ghost', 'Annuler', closeModal));
  const saveBtn = h('<button type="submit" class="btn btn-primary">Enregistrer</button>');
  actions.append(saveBtn);

  wrap.addEventListener('submit', (e) => {
    e.preventDefault();
    const f = wrap.elements;
    const name = trim(f.name.value);
    if (!name) { alert('Le nom du plat est obligatoire.'); return; }
    const warnings = duplicateWarnings(name, isEdit ? meal.id : null, slotCtx);
    if (warnings.length && !confirm(`${warnings.join('\n')}\n\nContinuer quand même ?`)) return;
    const fields = {
      name,
      ingredients: f.ingredients.value.split('\n').map(trim).filter(Boolean)
        .map((n) => ({ name: n, ingredientId: null, category: null })),
      tags: { protein: f.protein.checked, starch: f.starch.checked, veg: f.veg.checked },
      recipe: trim(f.recipe.value),
      excludedSlots: $$('.f-avoid:checked', wrap).map((c) => c.dataset.key)
    };
    let saved = meal;
    if (isEdit) {
      // Garde la categorie connue des ingredients dont le nom n'a pas change.
      fields.ingredients = fields.ingredients.map((ing) => meal.ingredients.find((old) => old.name === ing.name) || ing);
      Object.assign(meal, fields);
    } else {
      saved = newMeal({ ...fields, source: 'manual' });
      state.meals.push(saved);
    }
    if (slotCtx) assignSlot(slotCtx.weekKey, slotCtx.key, saved.id);
    commit();
    closeModal();
  });

  openModal(isEdit ? 'Modifier le repas' : 'Nouveau repas', wrap);
  if (!isEdit) setTimeout(() => focusName(wrap), 50);
}
const focusName = (form) => { const i = form.elements.name; if (i && matchMedia('(pointer: fine)').matches) i.focus(); };

/* --- Ajout / modification d'un ingredient ----------------------------- */
function openIngredientModal(ingredient = null) {
  const isEdit = !!ingredient;
  const wrap = h(`<form class="form" novalidate>
    <label class="field"><span class="label">Nom</span>
      <input type="text" name="name" autocomplete="off" value="${isEdit ? escapeHtml(ingredient.name) : ''}" /></label>
    <label class="field"><span class="label">Catégorie</span>
      <select name="category">${CATEGORY_ORDER.map((c) => `<option value="${c}"${isEdit && ingredient.category === c ? ' selected' : ''}>${CATEGORY_LABELS[c]}</option>`).join('')}</select></label>
    <div class="modal-actions"></div>
  </form>`);
  const actions = $('.modal-actions', wrap);
  if (isEdit) {
    actions.append(button('btn-danger', 'Supprimer', () => {
      if (!confirm(`Supprimer "${ingredient.name}" ?`)) return;
      state.ingredients = state.ingredients.filter((i) => i.id !== ingredient.id);
      commit();
      closeModal();
    }));
  }
  actions.append(button('btn-ghost', 'Annuler', closeModal));
  actions.append(h('<button type="submit" class="btn btn-primary">Enregistrer</button>'));
  wrap.addEventListener('submit', (e) => {
    e.preventDefault();
    const name = trim(wrap.elements.name.value);
    if (!name) { alert("Le nom de l'ingrédient est obligatoire."); return; }
    const category = wrap.elements.category.value;
    if (isEdit) Object.assign(ingredient, { name, category });
    else state.ingredients.push({ id: uid(), name, category });
    commit();
    closeModal();
  });
  openModal(isEdit ? "Modifier l'ingrédient" : 'Nouvel ingrédient', wrap);
  if (!isEdit) setTimeout(() => focusName(wrap), 50);
}

/* --- Creer un repas en cochant des ingredients ------------------------ */
function buildMealNameFromSelection(selected) {
  const byCat = { protein: [], starch: [], vegetable: [], dairy: [], sauce: [] };
  selected.forEach((i) => byCat[i.category] && byCat[i.category].push(i.name));
  const main = [];
  if (byCat.protein.length) main.push(byCat.protein.join(' et '));
  if (byCat.starch.length) main.push(byCat.starch.join(' et '));
  let name = main.join(' avec ');
  const extras = [...byCat.vegetable, ...byCat.dairy, ...byCat.sauce];
  if (extras.length) name += (name ? ' et ' : '') + extras.join(', ');
  return name || selected.map((i) => i.name).join(', ');
}

function openIngredientSelectModal(slotCtx = null) {
  if (!state.ingredients.length) {
    alert("Ajoute d'abord des ingrédients dans l'onglet Ingrédients pour pouvoir créer un repas à partir d'ingrédients sélectionnés.");
    return;
  }
  const groups = CATEGORY_ORDER.map((cat) => {
    const items = state.ingredients.filter((i) => i.category === cat).sort(byName);
    if (!items.length) return '';
    return `<div class="label">${CATEGORY_LABELS[cat]}</div><div class="chips">` +
      items.map((i) => `<label class="chip"><input type="checkbox" class="f-ing" data-id="${i.id}"/><span>${escapeHtml(i.name)}</span></label>`).join('') +
      '</div>';
  }).join('');
  const wrap = h(`<form class="form" novalidate>
    <div class="field">${groups}</div>
    <label class="field"><span class="label">Nom du plat (modifiable)</span><input type="text" name="name" autocomplete="off" /></label>
    <div class="modal-actions"></div>
  </form>`);
  const nameInput = wrap.elements.name;
  let nameEdited = false;
  nameInput.addEventListener('input', () => { nameEdited = true; });
  const selected = () => $$('.f-ing:checked', wrap).map((c) => state.ingredients.find((i) => i.id === c.dataset.id)).filter(Boolean);
  wrap.addEventListener('change', (e) => {
    if (!e.target.classList.contains('f-ing') || nameEdited) return;
    const sel = selected();
    nameInput.value = sel.length ? buildMealNameFromSelection(sel) : '';
  });

  const actions = $('.modal-actions', wrap);
  actions.append(button('btn-ghost', 'Annuler', closeModal));
  actions.append(h('<button type="submit" class="btn btn-primary">Créer ce repas</button>'));
  wrap.addEventListener('submit', (e) => {
    e.preventDefault();
    const sel = selected();
    if (!sel.length) { alert('Sélectionne au moins un ingrédient.'); return; }
    const name = trim(nameInput.value) || buildMealNameFromSelection(sel);
    const warnings = duplicateWarnings(name, null, slotCtx);
    if (warnings.length && !confirm(`${warnings.join('\n')}\n\nContinuer quand même ?`)) return;
    const meal = newMeal({
      name,
      ingredients: sel.map((i) => ({ name: i.name, ingredientId: i.id, category: i.category })),
      tags: {
        protein: sel.some((i) => i.category === 'protein'),
        starch: sel.some((i) => i.category === 'starch'),
        veg: sel.some((i) => i.category === 'vegetable')
      },
      source: 'generated'
    });
    state.meals.push(meal);
    if (slotCtx) assignSlot(slotCtx.weekKey, slotCtx.key, meal.id);
    commit();
    closeModal();
  });
  openModal('Créer un repas depuis des ingrédients', wrap);
}

/* --- Choisir le repas d'une case -------------------------------------- */
function openMealPicker(dayIndex, slot) {
  const weekKey = viewingWeekKey();
  const key = slotKey(dayIndex, slot);
  const slotCtx = { weekKey, key };
  const wrap = h(`<div>
    <div class="picker-actions"></div>
    <div class="generate-zone"></div>
    <div class="field search-field"><input type="search" placeholder="Rechercher un repas..." aria-label="Rechercher un repas" /></div>
    <div class="picker-list"></div>
  </div>`);
  const listEl = $('.picker-list', wrap);
  const searchEl = $('input[type=search]', wrap);
  const genZone = $('.generate-zone', wrap);

  const assignAndClose = (meal, isNew) => {
    if (mealNameUsedElsewhereInWeek(meal.name, weekKey, key) &&
      !confirm(`"${meal.name}" est déjà prévu ailleurs cette semaine.\n\nContinuer quand même ?`)) return;
    if (isNew) state.meals.push(meal);
    assignSlot(weekKey, key, meal.id);
    commit();
    closeModal();
  };

  function renderList() {
    const items = state.meals.filter((m) => mealMatchesQuery(m, searchEl.value)).sort(byName);
    listEl.innerHTML = items.length
      ? items.map((m) => `<button type="button" class="picker-item" data-id="${m.id}"><span>${escapeHtml(m.name)}</span><span class="slot-tags">${tagIcons(m.tags)}</span></button>`).join('')
      : '<p class="empty-hint">Aucun repas trouvé.</p>';
  }
  listEl.addEventListener('click', (e) => {
    const item = e.target.closest('.picker-item');
    if (item) assignAndClose(state.meals.find((m) => m.id === item.dataset.id), false);
  });
  searchEl.addEventListener('input', renderList);
  renderList();

  function showGeneratedPreview() {
    if (!ingredientsPoolViable()) {
      genZone.innerHTML = '<p class="empty-hint">Ajoute au moins une protéine et un féculent dans l\'onglet Ingrédients pour pouvoir générer un repas.</p>';
      return;
    }
    const preview = generateMealFromIngredients(
      recentTypesBefore(weekKey, dayIndex, slot, 2, 'protein').map((r) => r.type),
      recentTypesBefore(weekKey, dayIndex, slot, 2, 'starch').map((r) => r.type)
    );
    genZone.innerHTML = `<div class="card preview-card"><div class="card-main"><div class="card-title">${escapeHtml(preview.name)}</div><div class="card-tags">${tagBadges(preview.tags)}</div></div></div>`;
    const row = h('<div class="modal-actions"></div>');
    row.append(button('btn-secondary', `${emo('🔁')} Une autre idée`, showGeneratedPreview));
    row.append(button('btn-primary', `${emo('✅')} Utiliser ce repas`, () => assignAndClose(preview, true)));
    genZone.append(row);
  }

  const actions = $('.picker-actions', wrap);
  actions.append(button('btn-secondary', `${emo('🎲')} Générer depuis les ingrédients`, showGeneratedPreview));
  actions.append(button('btn-secondary', `${emo('🥕')} Choisir des ingrédients`, () => openIngredientSelectModal(slotCtx)));
  actions.append(button('btn-secondary', `${emo('➕')} Nouveau repas manuel`, () => openMealModal(null, slotCtx)));
  if (mealIdAt(weekKey, key)) {
    actions.append(button('btn-ghost', `${emo('🗑️')} Vider cette case`, () => {
      unassignSlot(weekKey, key);
      commit();
      closeModal();
    }));
  }
  openModal(`${DAY_NAMES[dayIndex]} ${fmtLong(addDays(viewingMonday, dayIndex))} — ${SLOT_LABELS[slot]}`, wrap);
}

/* --- Export de la liste de courses ------------------------------------ */
let cloud = null; // module de synchro, une fois charge

function downloadFile(filename, content, mimeType) {
  const url = URL.createObjectURL(new Blob([content], { type: mimeType }));
  const a = h(`<a download="${filename}" href="${url}"></a>`);
  document.body.append(a);
  a.click();
  setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 1000);
}

function openShoppingExportModal() {
  const tomorrow = addDays(today0(), 1);
  const wrap = h(`<div class="form">
    <div class="date-row">
      <label class="field"><span class="label">Du</span><input type="date" name="start" value="${fmtISO(tomorrow)}" /></label>
      <label class="field"><span class="label">Au</span><input type="date" name="end" value="${fmtISO(addDays(tomorrow, 6))}" /></label>
    </div>
    <div class="label">Format</div>
    <div class="export-actions"></div>
    <p class="card-sub export-status" aria-live="polite"></p>
    <p class="muted small">Les articles déjà cochés ne sont pas inclus.</p>
  </div>`);
  const startInput = $('[name=start]', wrap);
  const endInput = $('[name=end]', wrap);
  const statusEl = $('.export-status', wrap);
  const actions = $('.export-actions', wrap);
  const setStatus = (html) => { statusEl.innerHTML = html; };

  function getRange() {
    if (!startInput.value || !endInput.value) { alert('Choisis les deux dates.'); return null; }
    const s = parseISODate(startInput.value);
    const e = parseISODate(endInput.value);
    if (e < s) { alert('La date de fin doit être après la date de début.'); return null; }
    return { start: s, end: e, counts: aggregateShopping(s, e, true) };
  }

  async function createOnDrive(kind) {
    const r = getRange();
    if (!r) return;
    const isSheet = kind === 'sheet';
    setStatus('Création du document dans ton Google Drive...');
    try {
      const file = await cloud.createDriveFile(
        `Liste de courses ${fmtLong(r.start)} - ${fmtLong(r.end)}`,
        isSheet ? buildShoppingCsv(r.counts, r.start, r.end) : buildShoppingText(r.counts, r.start, r.end),
        isSheet ? 'text/csv' : 'text/plain',
        isSheet ? 'application/vnd.google-apps.spreadsheet' : 'application/vnd.google-apps.document'
      );
      setStatus(`✅ Document créé dans ton Drive : <a href="${escapeHtml(file.webViewLink)}" target="_blank" rel="noopener">${escapeHtml(file.name)}</a>`);
    } catch (err) {
      setStatus(`❌ Échec : ${escapeHtml(err.message || String(err))}`);
    }
  }

  if (cloud && cloud.isSignedIn()) {
    actions.append(button('btn-primary', `${emo('📄')} Créer un Google Doc`, () => createOnDrive('doc')));
    actions.append(button('btn-primary', `${emo('📊')} Créer un Google Sheets`, () => createOnDrive('sheet')));
  } else {
    setStatus(cloud
      ? 'Connecte-toi avec Google (page Réglages) pour créer directement un Google Doc ou un Google Sheets.'
      : "La création de documents Google n'est pas disponible pour l'instant (hors ligne ?). Les autres options fonctionnent.");
  }

  const fileBase = (r, ext) => `liste-de-courses-${fmtISO(r.start)}.${ext}`;
  if (navigator.share) {
    actions.append(button('btn-secondary', `${emo('📤')} Partager`, async () => {
      const r = getRange();
      if (!r) return;
      try { await navigator.share({ title: 'Liste de courses', text: buildShoppingText(r.counts, r.start, r.end) }); }
      catch { /* partage annule */ }
    }));
  }
  actions.append(button('btn-secondary', `${emo('📋')} Copier le texte (Keep)`, async () => {
    const r = getRange();
    if (!r) return;
    try {
      await navigator.clipboard.writeText(buildShoppingText(r.counts, r.start, r.end));
      setStatus('✅ Liste copiée. Ouvre Google Keep, crée une note et colle-la.');
    } catch {
      setStatus('❌ Copie impossible sur ce navigateur — utilise le téléchargement en texte.');
    }
  }));
  actions.append(button('btn-secondary', `${emo('⬇️')} Fichier texte`, () => {
    const r = getRange();
    if (r) downloadFile(fileBase(r, 'txt'), buildShoppingText(r.counts, r.start, r.end), 'text/plain;charset=utf-8');
  }));
  actions.append(button('btn-secondary', `${emo('⬇️')} Fichier CSV`, () => {
    const r = getRange();
    if (r) downloadFile(fileBase(r, 'csv'), buildShoppingCsv(r.counts, r.start, r.end), 'text/csv;charset=utf-8');
  }));
  openModal('Télécharger la liste de courses', wrap);
}

/* =====================================================================
 * Planning : appui = ouvrir, appui long + glisser = echanger deux repas,
 * balayage horizontal = changer de semaine.
 * =================================================================== */
const grid = $('#planning-grid');
const MOVE_THRESHOLD = 12;
const LONG_PRESS_MS = 450;
let gesture = null;
let ghost = null;
let suppressClickUntil = 0;

function openSlot(dayIndex, slot) {
  const weekKey = viewingWeekKey();
  const key = slotKey(dayIndex, slot);
  const meal = mealAt(weekKey, key);
  if (meal) openRecipeView(meal, { weekKey, key, dayIndex, slot });
  else openMealPicker(dayIndex, slot);
}
const openSlotEl = (el) => openSlot(Number(el.dataset.day), el.dataset.slot);
const slotUnder = (x, y) => {
  const el = document.elementFromPoint(x, y);
  return el && el.closest('#planning-grid .slot');
};
function clearDragUi() {
  $$('.slot.drag-over, .slot.dragging', grid).forEach((s) => s.classList.remove('drag-over', 'dragging'));
  if (ghost) ghost.remove();
  ghost = null;
}

function startDrag() {
  if (!gesture) return;
  gesture.drag = true;
  const src = gesture.slot;
  src.classList.add('dragging');
  ghost = src.cloneNode(true);
  ghost.classList.remove('dragging');
  ghost.classList.add('drag-ghost');
  ghost.style.width = `${src.offsetWidth}px`;
  document.body.append(ghost);
  moveGhost(gesture.lastX, gesture.lastY);
  if (navigator.vibrate) navigator.vibrate(15);
}
function moveGhost(x, y) {
  if (!ghost) return;
  ghost.style.transform = `translate(${x - ghost.offsetWidth / 2}px, ${y - 30}px)`;
}

grid.addEventListener('pointerdown', (e) => {
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  const slot = e.target.closest('.slot');
  gesture = { id: e.pointerId, x: e.clientX, y: e.clientY, lastX: e.clientX, lastY: e.clientY, slot, drag: false, moved: false, timer: null };
  if (slot) gesture.timer = setTimeout(startDrag, LONG_PRESS_MS);
});
window.addEventListener('pointermove', (e) => {
  if (!gesture || e.pointerId !== gesture.id) return;
  gesture.lastX = e.clientX;
  gesture.lastY = e.clientY;
  if (Math.abs(e.clientX - gesture.x) > MOVE_THRESHOLD || Math.abs(e.clientY - gesture.y) > MOVE_THRESHOLD) gesture.moved = true;
  if (!gesture.drag) {
    if (gesture.moved) clearTimeout(gesture.timer);
    return;
  }
  moveGhost(e.clientX, e.clientY);
  $$('.slot.drag-over', grid).forEach((s) => s.classList.remove('drag-over'));
  const target = slotUnder(e.clientX, e.clientY);
  if (target && target !== gesture.slot) target.classList.add('drag-over');
});
window.addEventListener('pointerup', (e) => {
  if (!gesture || e.pointerId !== gesture.id) return;
  clearTimeout(gesture.timer);
  const g = gesture;
  gesture = null;
  if (g.drag) {
    suppressClickUntil = Date.now() + 400;
    const target = slotUnder(e.clientX, e.clientY);
    clearDragUi();
    if (target && target !== g.slot) {
      swapSlots(viewingWeekKey(), slotKey(g.slot.dataset.day, g.slot.dataset.slot), slotKey(target.dataset.day, target.dataset.slot));
      commit();
    } else if (!g.moved) {
      openSlotEl(g.slot); // appui long relache sur place : on ouvre simplement la case
    }
    return;
  }
  const dx = e.clientX - g.x;
  const dy = e.clientY - g.y;
  if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) {
    suppressClickUntil = Date.now() + 400;
    navigateWeek(dx > 0 ? -1 : 1);
  }
});
window.addEventListener('pointercancel', () => {
  if (gesture) clearTimeout(gesture.timer);
  gesture = null;
  clearDragUi();
});
// Pendant un glisser-deposer, la page ne doit pas defiler sous le doigt.
grid.addEventListener('touchmove', (e) => { if (gesture && gesture.drag) e.preventDefault(); }, { passive: false });
grid.addEventListener('contextmenu', (e) => { if (e.target.closest('.slot')) e.preventDefault(); });
grid.addEventListener('click', (e) => {
  if (Date.now() < suppressClickUntil) return;
  const slot = e.target.closest('.slot');
  if (slot) openSlotEl(slot);
});
grid.addEventListener('keydown', (e) => {
  const slot = e.target.closest('.slot');
  if (slot && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openSlotEl(slot); }
});

function navigateWeek(delta) {
  viewingMonday = addDays(viewingMonday, delta * 7);
  renderWeekLabel();
  renderPlanning();
  renderShopping();
  $('#views').scrollTop = 0;
}
function goToCurrentWeek() {
  viewingMonday = getMonday(new Date());
  renderWeekLabel();
  renderPlanning();
  renderShopping();
  if (currentTab === 'planning') scrollToToday();
}

/* =====================================================================
 * Boutons et listes (delegation d'evenements)
 * =================================================================== */
$('#btn-prev-week').addEventListener('click', () => navigateWeek(-1));
$('#btn-next-week').addEventListener('click', () => navigateWeek(1));
$('#btn-today').addEventListener('click', goToCurrentWeek);

$('#btn-fill-week').addEventListener('click', () => {
  autofillWeek(viewingWeekKey());
  commit();
  toast('Cases vides remplies.');
});
$('#btn-repair-week').addEventListener('click', () => {
  const n = repairWeekClashes(viewingWeekKey());
  commit();
  toast(n ? `${n} repas réorganisé${n > 1 ? 's' : ''} pour éviter les répétitions.` : 'Aucune répétition trouvée cette semaine.');
});
$('#btn-clear-week').addEventListener('click', () => {
  if (!confirm('Vider tous les repas de cette semaine ?')) return;
  const weekKey = viewingWeekKey();
  for (let d = 0; d < 7; d++) MEAL_SLOTS.forEach((s) => unassignSlot(weekKey, slotKey(d, s)));
  commit();
});

$('#btn-add-meal').addEventListener('click', () => openMealModal(null));
$('#btn-create-from-ingredients').addEventListener('click', () => openIngredientSelectModal());
$('#btn-add-ingredient').addEventListener('click', () => openIngredientModal());
$('#btn-export-shopping').addEventListener('click', openShoppingExportModal);
$('#f-meal-search').addEventListener('input', (e) => { mealSearchQuery = e.target.value; renderLibrary(); });

$('#meal-list').addEventListener('click', (e) => {
  const card = e.target.closest('[data-meal-id]');
  const action = e.target.closest('[data-action]');
  if (!card || !action) return;
  const meal = state.meals.find((m) => m.id === card.dataset.mealId);
  if (!meal) return;
  if (action.dataset.action === 'view') openRecipeView(meal, null);
  if (action.dataset.action === 'edit') openMealModal(meal);
  if (action.dataset.action === 'delete' && confirm(`Supprimer "${meal.name}" ?`)) {
    removeMealEverywhere(meal.id);
    commit();
  }
});
$('#meal-list').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.matches('[data-action=view]')) e.target.click();
});

$('#ingredient-list').addEventListener('click', (e) => {
  const card = e.target.closest('[data-ing-id]');
  const action = e.target.closest('[data-action]');
  if (!card || !action) return;
  const ing = state.ingredients.find((i) => i.id === card.dataset.ingId);
  if (!ing) return;
  if (action.dataset.action === 'edit') openIngredientModal(ing);
  if (action.dataset.action === 'delete' && confirm(`Supprimer "${ing.name}" ?`)) {
    state.ingredients = state.ingredients.filter((i) => i.id !== ing.id);
    commit();
  }
});

$('#shopping-list').addEventListener('change', (e) => {
  if (e.target.type !== 'checkbox') return;
  const weekKey = viewingWeekKey();
  if (!state.shoppingChecked[weekKey]) state.shoppingChecked[weekKey] = {};
  state.shoppingChecked[weekKey][e.target.dataset.key] = e.target.checked;
  e.target.closest('.shopping-item').classList.toggle('checked', e.target.checked);
  save();
});
$('#shopping-list').addEventListener('click', (e) => {
  if (e.target.closest('[data-action=next-week]')) navigateWeek(1);
});

/* --- Reglages --------------------------------------------------------- */
$('#view-settings').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-pref]');
  if (!btn) return;
  state.meta[btn.dataset.pref] = btn.dataset.value;
  commit();
});

/* --- Onglets ---------------------------------------------------------- */
function selectTab(view) {
  currentTab = view;
  for (const t of $$('.tab')) {
    const active = t.dataset.view === view;
    t.classList.toggle('active', active);
    t.setAttribute('aria-current', active ? 'page' : 'false');
  }
  for (const v of $$('.view')) v.classList.toggle('active', v.id === `view-${view}`);
  $('#topbar').hidden = !(view === 'planning' || view === 'shopping');
  $('#views').scrollTop = 0;
}
for (const t of $$('.tab')) t.addEventListener('click', () => selectTab(t.dataset.view));

/* =====================================================================
 * Passage a un nouveau jour : recentre sur la semaine actuelle et
 * prolonge le remplissage automatique.
 * =================================================================== */
function checkDailyRollover() {
  const today = fmtISO(new Date());
  if (state.meta.lastMaintainedDate === today) return;
  state.meta.lastMaintainedDate = today;
  viewingMonday = getMonday(new Date());
  maintainHorizon();
  commit();
}
setInterval(checkDailyRollover, 60000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkDailyRollover(); });

/* =====================================================================
 * Synchronisation cloud (chargee a part : l'app marche sans)
 * =================================================================== */
function updateAuthUI(user) {
  $('#settings-sync-unavailable').hidden = true;
  $('#auth-user-info').hidden = !user;
  $('#auth-signed-out-hint').hidden = !!user;
  $('#btn-google-signin').hidden = !!user;
  $('#btn-google-signout').hidden = !user;
  if (user) $('#auth-user-name').textContent = user.displayName || user.email || 'Connecté';
}

function initCloudSync(sync) {
  cloud = sync;
  updateAuthUI(null);
  setCloudPusher((json) => sync.pushState(json));
  $('#btn-google-signin').addEventListener('click', () => {
    sync.signIn().catch((err) => alert(`Connexion Google impossible : ${err.message}`));
  });
  $('#btn-google-signout').addEventListener('click', () => sync.signOut());
  sync.onStatusChange((msg) => { $('#auth-debug-info').textContent = msg; });
  sync.onRemoteChange(replaceState);
  sync.onAuthChange(async (user) => {
    updateAuthUI(user);
    if (!user) return;
    const json = await sync.fetchOnce(user.uid);
    if (json) replaceState(json);
    else sync.pushState(JSON.stringify(state));
  });
}

/* =====================================================================
 * Demarrage
 * =================================================================== */
onChange(() => { applyPrefs(); renderAll(); });

seedIfEmpty();
state.meta.lastMaintainedDate = fmtISO(new Date());
maintainHorizon();
save();
applyPrefs();
renderAll();
requestAnimationFrame(scrollToToday);

import('./firebase-sync.js')
  .then((m) => initCloudSync(m.sync))
  .catch((err) => {
    console.warn('Synchronisation indisponible', err);
    $('#settings-sync-unavailable').hidden = false;
  });

if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
