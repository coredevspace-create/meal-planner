// Interface : rendu des vues, fenetres, gestes tactiles, reglages, synchro.

import {
  DAY_NAMES, MEAL_SLOTS, SLOT_LABELS, CATEGORY_LABELS, CATEGORY_ORDER,
  SHOPPING_CATEGORY_ORDER, SHOPPING_CATEGORIES,
  fmtISO, getMonday, addDays, fmtLong, isSameDay, slotKey, escapeHtml, parseISODate, today0,
  weekdayIndexOf, normalizeSearch, tokenize, wordMatchesToken
} from './utils.js';
import {
  state, save, commit, onChange, replaceState, setCloudPusher, seedIfEmpty,
  mealAt, mealIdAt, newMeal, assignSlot, unassignSlot, swapSlots, removeMealEverywhere,
  mealNameUsedElsewhereInWeek, libraryMeals, findMealByName, findIngredientByName, addIngredient,
  isTemporary, nameKey
} from './store.js';
import {
  autofillWeek, repairWeekClashes, maintainHorizon, generateMealFromIngredients,
  ingredientsPoolViable, recentTypesBefore
} from './generator.js';
import {
  aggregateShopping, categorizedKeys, shoppingRangeForWeek, buildShoppingText, buildShoppingCsv
} from './shopping.js';
import { snapshot, dailySnapshot, listSnapshots, getSnapshot, summarize, askPersistentStorage } from './backup.js';
import { setPhotoCloud, resizeImage, savePhoto, removePhoto, loadPhoto, cachedPhoto } from './photos.js';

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

const SHOP_ICONS = { vegetable: 'veg', protein: 'protein', dairy: 'dairy', starch: 'starch', pulse: 'pulse', sauce: 'sauce', other: 'bag' };
const CATEGORY_PLURALS = { protein: 'Protéines', starch: 'Féculents', pulse: 'Légumineuses', vegetable: 'Légumes', dairy: 'Laitiers', sauce: 'Sauces' };

// Icone SVG du sprite (index.html).
const ico = (name) => `<svg class="ico" aria-hidden="true"><use href="#i-${name}"/></svg>`;

function tagIcons(tags) {
  let out = '';
  if (tags.protein) out += `<span class="tg tg-protein" title="Protéine">${ico('protein')}</span>`;
  if (tags.starch) out += `<span class="tg tg-starch" title="Féculent">${ico('starch')}</span>`;
  if (tags.veg) out += `<span class="tg tg-veg" title="Légume">${ico('veg')}</span>`;
  return out;
}
function tagBadges(tags) {
  let out = '';
  if (tags.protein) out += `<span class="tag tag-protein">${ico('protein')}Protéine</span>`;
  if (tags.starch) out += `<span class="tag tag-starch">${ico('starch')}Féculent</span>`;
  if (tags.veg) out += `<span class="tag tag-veg">${ico('veg')}Légume</span>`;
  return out;
}
const iconButton = (action, icon, label) =>
  `<button type="button" class="icon-btn" data-action="${action}" aria-label="${label}" title="${label}">${ico(icon)}</button>`;

// Barre de recherche avec une croix pour tout effacer.
const searchField = (placeholder, extraClass = '') =>
  `<div class="search-field ${extraClass}"><input type="search" placeholder="${placeholder}" aria-label="${placeholder}" autocomplete="off" />` +
  `<button type="button" class="search-clear" aria-label="Effacer la recherche">${ico('xmark')}</button></div>`;
document.addEventListener('click', (e) => {
  const clear = e.target.closest('.search-clear');
  if (!clear) return;
  const input = clear.parentElement.querySelector('input');
  input.value = '';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.focus();
});

let toastTimer = null;
function toast(msg, long = false) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), long ? 5000 : 2600);
}

/* =====================================================================
 * Etat d'affichage
 * =================================================================== */
let viewingMonday = getMonday(new Date());
let currentTab = 'planning';
let mealSearchQuery = '';
let ingredientFilter = 'all';
const expandedShopping = new Set();
const viewingWeekKey = () => fmtISO(viewingMonday);
const isViewingCurrentWeek = () => viewingWeekKey() === fmtISO(getMonday(new Date()));

/* =====================================================================
 * Reglages d'apparence
 * =================================================================== */
const PREF_VALUES = {
  theme: ['dark', 'light'],
  design: ['glass', 'classic', 'round', 'compact'],
  layout: ['rows', 'columns', 'list']
};
function pref(name) {
  const v = state.meta[name];
  return PREF_VALUES[name].includes(v) ? v : PREF_VALUES[name][0];
}

function applyPrefs() {
  const root = document.documentElement;
  root.dataset.theme = pref('theme');
  root.dataset.design = pref('design');
  $('meta[name=theme-color]').setAttribute('content', pref('design') === 'glass' ? (pref('theme') === 'light' ? '#e6ebf1' : '#161a20') : pref('theme') === 'light' ? '#f9f9fb' : '#161618');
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
  const temp = isTemporary(meal);
  const cls = ['slot', isToday && 'is-today', !meal && 'is-empty', temp && 'is-temp', meal && !temp && meal.photo && 'has-photo'].filter(Boolean).join(' ');
  const pill = temp ? '<span class="temp-pill">temporaire</span>'
    : meal && meal.source === 'generated' ? '<span class="auto-pill">auto</span>' : '';
  const photo = meal && !temp && meal.photo ? photoImg(meal, 'slot-photo') : '';
  const body = !meal ? `<span class="slot-add">${ico('plus')}Ajouter</span>`
    : temp ? `<span class="slot-name">${escapeHtml(meal.name)}</span>`
      : `<span class="slot-name">${escapeHtml(meal.name)}</span><span class="slot-tags">${tagIcons(meal.tags)}</span>`;
  const label = `${DAY_NAMES[dayIndex]} ${SLOT_LABELS[slot]} : ${meal ? meal.name : 'vide'}`;
  return `<div class="${cls}" role="button" tabindex="0" aria-label="${escapeHtml(label)}" data-day="${dayIndex}" data-slot="${slot}">` +
    `<span class="slot-top"><span class="slot-caption">${SLOT_LABELS[slot]}</span>${pill}</span>${photo}${body}</div>`;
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
  hydrateThumbnails(grid);
}

function scrollToToday() {
  if (!isViewingCurrentWeek()) return;
  const block = $('#planning-grid .day.is-today');
  // Inutile de defiler pour lundi/mardi : on reste en haut.
  if (!block || Number(block.dataset.dayBlock) <= 1) return;
  // Calcul a la main (scrollIntoView peut aussi faire defiler la page entiere
  // et cacher le haut) ; on s'arrete juste sous la barre du haut.
  const views = $('#views');
  const offset = block.getBoundingClientRect().top - views.getBoundingClientRect().top;
  views.scrollTop += offset - parseFloat(getComputedStyle(views).paddingTop);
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

// Balise <img> d'une photo de repas : affichee tout de suite si elle est deja
// en memoire, sinon remplie ensuite par hydrateThumbnails.
function photoImg(meal, cls) {
  const url = cachedPhoto(meal);
  return url
    ? `<img class="${cls}" alt="" draggable="false" src="${url}" />`
    : `<img class="${cls}" alt="" draggable="false" data-photo-for="${meal.id}" hidden />`;
}

// Remplit les miniatures <img data-photo-for="id"> une fois la liste dessinee.
function hydrateThumbnails(root) {
  for (const img of $$('img[data-photo-for]', root)) {
    const meal = state.meals.find((m) => m.id === img.dataset.photoFor);
    loadPhoto(meal).then((url) => {
      if (url && img.isConnected) { img.src = url; img.hidden = false; }
    });
  }
}

function renderLibrary() {
  const list = $('#meal-list');
  const all = libraryMeals();
  $('#meal-count').textContent = all.length ? `${all.length} repas` : '';
  if (!all.length) {
    list.innerHTML = '<p class="empty-hint">Aucun repas pour le moment. Ajoutes-en un !</p>';
    return;
  }
  const meals = all.filter((m) => mealMatchesQuery(m, mealSearchQuery)).sort(byName);
  if (!meals.length) {
    list.innerHTML = '<p class="empty-hint">Aucun repas ne correspond à cette recherche.</p>';
    return;
  }
  list.innerHTML = meals.map((m) => `
    <article class="card" data-meal-id="${m.id}">
      ${m.photo ? photoImg(m, 'thumb') : ''}
      <div class="card-main" data-action="view" role="button" tabindex="0">
        <div class="card-title">${escapeHtml(m.name)}</div>
        <div class="card-tags">${tagBadges(m.tags)}</div>
        <div class="card-sub">${m.ingredients.map((i) => escapeHtml(i.name)).join(', ') || '—'}</div>
      </div>
      <div class="card-actions">${iconButton('edit', 'pencil', 'Modifier')}${iconButton('delete', 'trash', 'Supprimer')}</div>
    </article>`).join('');
  hydrateThumbnails(list);
}

/* =====================================================================
 * Rendu : ingredients (filtre par categorie en haut)
 * =================================================================== */
function renderIngredientFilters() {
  const counts = Object.fromEntries(CATEGORY_ORDER.map((c) => [c, state.ingredients.filter((i) => i.category === c).length]));
  const btn = (value, label, n) =>
    `<button type="button" class="filter-chip" data-filter="${value}" aria-pressed="${ingredientFilter === value}">${label} <span class="filter-count">${n}</span></button>`;
  $('#ingredient-filters').innerHTML = btn('all', 'Tout', state.ingredients.length) +
    CATEGORY_ORDER.map((c) => btn(c, CATEGORY_PLURALS[c], counts[c])).join('');
}

function renderIngredients() {
  renderIngredientFilters();
  const list = $('#ingredient-list');
  if (!state.ingredients.length) {
    list.innerHTML = '<p class="empty-hint">Aucun ingrédient. Ajoutes-en avec le bouton + pour permettre la génération automatique de repas.</p>';
    return;
  }
  const cats = ingredientFilter === 'all' ? CATEGORY_ORDER : [ingredientFilter];
  const html = cats.map((cat) => {
    const items = state.ingredients.filter((i) => i.category === cat).sort(byName);
    if (!items.length) return '';
    const title = ingredientFilter === 'all'
      ? `<h3 class="group-title">${CATEGORY_LABELS[cat]} <span class="muted">${items.length}</span></h3>` : '';
    return title + items.map((ing) => `
        <article class="card card-compact" data-ing-id="${ing.id}">
          <div class="card-main"><div class="card-title">${escapeHtml(ing.name)}</div></div>
          <div class="card-actions">${iconButton('edit', 'pencil', 'Modifier')}${iconButton('delete', 'trash', 'Supprimer')}</div>
        </article>`).join('');
  }).join('');
  list.innerHTML = html || `<p class="empty-hint">Aucun ingrédient dans « ${CATEGORY_PLURALS[ingredientFilter]} ».</p>`;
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
      <div><button type="button" class="btn btn-primary" data-action="next-week">Voir la semaine prochaine ${ico('chevron-right')}</button></div></div>`;
    return;
  }
  note.textContent = `Repas du ${fmtLong(range.start)} au ${fmtLong(range.end)} (les jours passés et aujourd'hui ne sont pas comptés). Touche un article pour voir à quels repas il sert.`;
  const counts = aggregateShopping(range.start, range.end, false);
  if (!Object.keys(counts).length) {
    list.innerHTML = '<p class="empty-hint">Aucun repas planifié pour les jours à venir cette semaine.</p>';
    return;
  }
  const weekKey = viewingWeekKey();
  const checked = state.shoppingChecked[weekKey] || {};
  const byCat = categorizedKeys(counts);
  list.innerHTML = SHOPPING_CATEGORY_ORDER.filter((c) => byCat[c].length).map((cat) =>
    `<h3 class="group-title">${ico(SHOP_ICONS[cat] || 'bag')} ${SHOPPING_CATEGORIES[cat].label}</h3>` +
    byCat[cat].map((k) => {
      const item = counts[k];
      const open = expandedShopping.has(`${weekKey}|${k}`);
      const uses = item.uses.map((u) =>
        `<li><span class="use-when">${DAY_NAMES[weekdayIndexOf(u.date)]} ${SLOT_LABELS[u.slot].toLowerCase()}</span> ${escapeHtml(u.mealName)}</li>`).join('');
      return `<div class="card shopping-item${checked[k] ? ' checked' : ''}">
        <div class="shop-row">
          <label class="shop-check"><input type="checkbox" data-key="${escapeHtml(k)}" aria-label="Acheté : ${escapeHtml(item.displayName)}"${checked[k] ? ' checked' : ''} /></label>
          <button type="button" class="shop-name" data-toggle="${escapeHtml(k)}" aria-expanded="${open}">
            <span class="card-title">${escapeHtml(item.displayName)}</span>
            ${item.count > 1 ? `<span class="qty">×${item.count}</span>` : ''}
            <span class="chev">${ico('chevron-down')}</span>
          </button>
        </div>
        <ul class="shop-uses"${open ? '' : ' hidden'}>${uses}</ul>
      </div>`;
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
 * Fenetres (panneau qui monte du bas sur telephone)
 * =================================================================== */
const modalRoot = $('#modal-root');
function openModal(title, content) {
  const backdrop = h(`
    <div class="modal-backdrop">
      <div class="modal" role="dialog" aria-modal="true">
        <header class="modal-head"><h2 class="modal-title"></h2><button type="button" class="modal-close" aria-label="Fermer">${ico('xmark')}</button></header>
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
const focusName = (form) => {
  const i = form.elements.name;
  if (i && matchMedia('(pointer: fine)').matches) i.focus();
};

/* --- Choix des ingredients (zone coloree avec recherche) -------------- */
// initial : [{ name, ingredientId, category }]. onChange recoit la selection.
function ingredientPicker(initial, onChange = () => {}) {
  const fromPool = (ing) => ({ name: ing.name, ingredientId: ing.id, category: ing.category });
  let selected = initial.map((i) => ({ ...i }));
  let query = '';
  const el = h(`<div class="ing-picker">
    <div class="ing-picker-head"><span class="label">Ingrédients</span><span class="ing-count small muted"></span></div>
    <div class="ing-selected"></div>
    ${searchField('Rechercher ou créer un ingrédient…')}
    <div class="ing-results"></div>
  </div>`);
  const selectedEl = $('.ing-selected', el);
  const resultsEl = $('.ing-results', el);
  const searchEl = $('input', el);

  const matches = (sel, ing) => (sel.ingredientId && sel.ingredientId === ing.id) || nameKey(sel.name) === nameKey(ing.name);
  const isSelected = (ing) => selected.some((s) => matches(s, ing));

  function renderSelected() {
    $('.ing-count', el).textContent = selected.length ? `${selected.length} choisi${selected.length > 1 ? 's' : ''}` : '';
    selectedEl.innerHTML = selected.length
      ? selected.map((s, i) => `<button type="button" class="chip chip-on" data-remove="${i}" aria-label="Retirer ${escapeHtml(s.name)}">${escapeHtml(s.name)} ${ico('xmark')}</button>`).join('')
      : '<span class="muted small">Aucun ingrédient choisi pour l\'instant. Touche-les ci-dessous.</span>';
  }

  function renderResults() {
    const q = nameKey(query);
    const words = q.split(' ').filter(Boolean);
    const visible = (ing) => !words.length || words.every((w) => tokenize(nameKey(ing.name)).some((t) => wordMatchesToken(w, t)));
    let html = '';
    for (const cat of CATEGORY_ORDER) {
      const items = state.ingredients.filter((i) => i.category === cat && visible(i)).sort(byName);
      if (!items.length) continue;
      html += `<div class="ing-group-title">${CATEGORY_PLURALS[cat]}</div><div class="chips">` +
        items.map((i) => `<button type="button" class="chip${isSelected(i) ? ' chip-on' : ''}" data-id="${i.id}" aria-pressed="${isSelected(i)}">${escapeHtml(i.name)}</button>`).join('') +
        '</div>';
    }
    if (q && !findIngredientByName(query)) {
      html += `<div class="ing-create"><div class="small">Créer « <strong>${escapeHtml(trim(query))}</strong> » dans :</div><div class="chips">` +
        CATEGORY_ORDER.map((c) => `<button type="button" class="chip chip-create" data-create="${c}">+ ${CATEGORY_LABELS[c]}</button>`).join('') +
        '</div></div>';
    }
    resultsEl.innerHTML = html || '<p class="muted small">Aucun ingrédient pour l\'instant : tape un nom pour en créer un.</p>';
  }

  function changed() {
    renderSelected();
    renderResults();
    onChange(selected.slice());
  }

  searchEl.addEventListener('input', () => { query = searchEl.value; renderResults(); });
  selectedEl.addEventListener('click', (e) => {
    const b = e.target.closest('[data-remove]');
    if (!b) return;
    selected.splice(Number(b.dataset.remove), 1);
    changed();
  });
  resultsEl.addEventListener('click', (e) => {
    const chip = e.target.closest('[data-id]');
    if (chip) {
      const ing = state.ingredients.find((i) => i.id === chip.dataset.id);
      if (!ing) return;
      if (isSelected(ing)) selected = selected.filter((s) => !matches(s, ing));
      else selected.push(fromPool(ing));
      changed();
      return;
    }
    const create = e.target.closest('[data-create]');
    if (create) {
      const name = trim(query);
      if (!name) return;
      const { ingredient, existed } = addIngredient(name, create.dataset.create);
      if (existed) toast(`« ${ingredient.name} » existe déjà : il a été sélectionné.`);
      else toast(`« ${ingredient.name} » ajouté aux ingrédients.`);
      commit();
      if (!isSelected(ingredient)) selected.push(fromPool(ingredient));
      searchEl.value = '';
      query = '';
      changed();
    }
  });
  renderSelected();
  renderResults();
  return { el, get: () => selected.map((s) => {
    const pool = state.ingredients.find((i) => i.id === s.ingredientId) || findIngredientByName(s.name);
    return pool ? fromPool(pool) : { name: s.name, ingredientId: null, category: s.category || null };
  }) };
}

/* --- Champ photo ------------------------------------------------------ */
// pending : undefined = pas de changement, string = nouvelle photo, null = retirer.
function photoField(meal) {
  let pending;
  const el = h(`<div class="field photo-field">
    <span class="label">Photo</span>
    <div class="photo-box"><img alt="" hidden /><span class="photo-empty muted small">Aucune photo</span></div>
    <div class="photo-actions">
      <label class="btn btn-secondary">${ico('camera')} <span class="photo-pick-label">Ajouter une photo</span><input type="file" accept="image/*" hidden /></label>
      <button type="button" class="btn btn-ghost photo-remove" hidden>Retirer</button>
    </div>
  </div>`);
  const img = $('img', el);
  const show = (url) => {
    img.hidden = !url;
    if (url) img.src = url; else img.removeAttribute('src');
    $('.photo-empty', el).hidden = !!url;
    $('.photo-remove', el).hidden = !url;
    $('.photo-pick-label', el).textContent = url ? 'Changer la photo' : 'Ajouter une photo';
  };
  if (meal && meal.photo) loadPhoto(meal).then((url) => { if (pending === undefined) show(url); });
  $('input', el).addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    try {
      pending = await resizeImage(file);
      show(pending);
    } catch (err) {
      alert(err.message);
    }
    e.target.value = '';
  });
  $('.photo-remove', el).addEventListener('click', () => { pending = null; show(null); });
  return {
    el,
    // Applique le changement de photo au repas ; renvoie un avertissement eventuel.
    async apply(target) {
      if (pending === undefined) return null;
      if (pending === null) { await removePhoto(target); return null; }
      return savePhoto(target, pending);
    }
  };
}

/* --- Fiche d'un repas (boutons en haut) ------------------------------- */
function openRecipeView(meal, slotCtx) {
  const temp = isTemporary(meal);
  const wrap = h(`<div>
    <div class="modal-actions modal-actions-top"></div>
    ${!temp && meal.photo ? '<img class="recipe-photo" alt="" hidden />' : ''}
    ${temp ? `<div class="field"><div class="recipe-text">${escapeHtml(meal.name)}</div></div>
      <p class="muted small">Repas temporaire : il n'est pas enregistré dans tes repas et disparaît quand tu le remplaces.</p>` : `
    <div class="field">${tagBadges(meal.tags) || '<span class="muted">Aucun tag</span>'}</div>
    <div class="field"><div class="label">Ingrédients</div>
      <ul class="ingredient-bullets">${meal.ingredients.map((i) => `<li>${escapeHtml(i.name)}</li>`).join('') || '<li class="muted">—</li>'}</ul></div>
    <div class="field"><div class="label">Recette</div>
      <div class="recipe-text">${meal.recipe ? escapeHtml(meal.recipe) : '<span class="muted">Aucune recette renseignée pour le moment.</span>'}</div></div>`}
  </div>`);
  const actions = $('.modal-actions', wrap);
  actions.append(button('btn-secondary', `${ico('pencil')} Modifier`, () => (temp ? openTempMealModal(slotCtx, meal) : openMealModal(meal))));
  if (slotCtx) {
    actions.append(button('btn-secondary', `${ico('swap')} Changer de repas`, () => openMealPicker(slotCtx.dayIndex, slotCtx.slot)));
  }
  const photoImg = $('.recipe-photo', wrap);
  if (photoImg) loadPhoto(meal).then((url) => { if (url) { photoImg.src = url; photoImg.hidden = false; } });
  const title = slotCtx
    ? `${DAY_NAMES[slotCtx.dayIndex]} ${SLOT_LABELS[slotCtx.slot].toLowerCase()} · ${temp ? 'Repas temporaire' : meal.name}`
    : meal.name;
  openModal(title, wrap);
}

/* --- Verification des doublons a l'enregistrement d'un repas ----------
 * Renvoie true si l'enregistrement peut continuer. Si un repas du meme nom
 * existe deja, on propose de l'utiliser pour la case (ou on bloque). */
function checkMealName(name, excludeId, slotCtx) {
  const existing = findMealByName(name, excludeId);
  if (existing) {
    if (slotCtx && !excludeId) {
      if (confirm(`« ${existing.name} » existe déjà dans tes repas.\n\nLe mettre dans cette case ?`)) {
        assignSlot(slotCtx.weekKey, slotCtx.key, existing.id);
        commit();
        closeModal();
      }
    } else {
      alert(`Un repas nommé « ${existing.name} » existe déjà. Choisis un autre nom.`);
    }
    return false;
  }
  if (slotCtx && mealNameUsedElsewhereInWeek(name, slotCtx.weekKey, slotCtx.key) &&
    !confirm('Ce repas est déjà prévu ailleurs cette semaine.\n\nContinuer quand même ?')) return false;
  return true;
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
    <div class="field picker-slot"></div>
    <fieldset class="field"><legend class="label">Tags nutrition</legend>
      <label class="check"><input type="checkbox" name="protein"${isEdit && meal.tags.protein ? ' checked' : ''}/>Contient une protéine (viande / poisson / œuf)</label>
      <label class="check"><input type="checkbox" name="starch"${isEdit && meal.tags.starch ? ' checked' : ''}/>Contient un féculent</label>
      <label class="check"><input type="checkbox" name="veg"${isEdit && meal.tags.veg ? ' checked' : ''}/>Contient des légumes</label>
    </fieldset>
    <label class="field"><span class="label">Recette (étapes de préparation)</span>
      <textarea name="recipe" rows="5" placeholder="Étape 1 : ...">${isEdit && meal.recipe ? escapeHtml(meal.recipe) : ''}</textarea></label>
    <div class="photo-slot"></div>
    <details class="field avoid-details"${excluded.length ? ' open' : ''}>
      <summary>${ico('nosign')}<span>Jours à éviter (<span class="avoid-count">${excluded.length}</span>)</span></summary>
      <p class="muted small">Le remplissage automatique ne placera pas ce repas sur ces cases.</p>
      ${avoidRows}
    </details>
    <div class="modal-actions"></div>
  </form>`);
  const f = wrap.elements;
  // Coche automatiquement les tags selon les categories des ingredients choisis.
  const picker = ingredientPicker(isEdit ? meal.ingredients : [], (sel) => {
    if (sel.some((i) => i.category === 'protein')) f.protein.checked = true;
    if (sel.some((i) => i.category === 'starch')) f.starch.checked = true;
    if (sel.some((i) => i.category === 'vegetable')) f.veg.checked = true;
  });
  $('.picker-slot', wrap).append(picker.el);
  const photo = photoField(meal);
  $('.photo-slot', wrap).append(photo.el);
  wrap.addEventListener('change', (e) => {
    if (e.target.classList.contains('f-avoid')) $('.avoid-count', wrap).textContent = $$('.f-avoid:checked', wrap).length;
  });

  const actions = $('.modal-actions', wrap);
  if (isEdit) {
    actions.append(button('btn-danger', 'Supprimer', () => {
      if (!confirm(`Supprimer "${meal.name}" ?`)) return;
      removePhoto(meal);
      removeMealEverywhere(meal.id);
      commit();
      closeModal();
    }));
  }
  actions.append(button('btn-ghost', 'Annuler', closeModal));
  actions.append(h('<button type="submit" class="btn btn-primary">Enregistrer</button>'));

  wrap.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = trim(f.name.value);
    if (!name) { alert('Le nom du plat est obligatoire.'); return; }
    if (!checkMealName(name, isEdit ? meal.id : null, slotCtx)) return;
    const fields = {
      name,
      ingredients: picker.get(),
      tags: { protein: f.protein.checked, starch: f.starch.checked, veg: f.veg.checked },
      recipe: trim(f.recipe.value),
      excludedSlots: $$('.f-avoid:checked', wrap).map((c) => c.dataset.key)
    };
    let saved = meal;
    if (isEdit) {
      Object.assign(meal, fields);
    } else {
      saved = newMeal({ ...fields, source: 'manual' });
      state.meals.push(saved);
    }
    if (slotCtx) assignSlot(slotCtx.weekKey, slotCtx.key, saved.id);
    const warning = await photo.apply(saved);
    commit();
    closeModal();
    if (warning) toast(warning, true);
  });

  openModal(isEdit ? 'Modifier le repas' : 'Nouveau repas', wrap);
  if (!isEdit) setTimeout(() => focusName(wrap), 50);
}

/* --- Repas temporaire : juste une description, pas dans la bibliotheque */
function openTempMealModal(slotCtx, meal = null) {
  const wrap = h(`<form class="form" novalidate>
    <p class="muted small">Pour un soir de restes, un resto, une pizza… Le repas est mis dans la case mais n'est pas enregistré dans tes repas.</p>
    <label class="field"><span class="label">Description</span>
      <textarea name="name" rows="3" placeholder="Ex. : restes de lasagnes">${meal ? escapeHtml(meal.name) : ''}</textarea></label>
    <div class="modal-actions"></div>
  </form>`);
  const actions = $('.modal-actions', wrap);
  actions.append(button('btn-ghost', 'Annuler', closeModal));
  actions.append(h('<button type="submit" class="btn btn-primary">Mettre dans la case</button>'));
  wrap.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = trim(wrap.elements.name.value);
    if (!text) { alert('Écris une petite description.'); return; }
    if (meal) {
      meal.name = text;
    } else {
      const temp = newMeal({ name: text, temporary: true, source: 'temporary' });
      state.meals.push(temp);
      assignSlot(slotCtx.weekKey, slotCtx.key, temp.id);
    }
    commit();
    closeModal();
  });
  openModal(meal ? 'Modifier le repas temporaire' : 'Repas temporaire', wrap);
  setTimeout(() => { if (matchMedia('(pointer: fine)').matches) wrap.elements.name.focus(); }, 50);
}

/* --- Ajout / modification d'un ingredient ----------------------------- */
function openIngredientModal(ingredient = null) {
  const isEdit = !!ingredient;
  const preset = isEdit ? ingredient.category : (ingredientFilter !== 'all' ? ingredientFilter : 'protein');
  const wrap = h(`<form class="form" novalidate>
    <label class="field"><span class="label">Nom</span>
      <input type="text" name="name" autocomplete="off" value="${isEdit ? escapeHtml(ingredient.name) : ''}" /></label>
    <label class="field"><span class="label">Catégorie</span>
      <select name="category">${CATEGORY_ORDER.map((c) => `<option value="${c}"${preset === c ? ' selected' : ''}>${CATEGORY_LABELS[c]}</option>`).join('')}</select></label>
    <p class="field-error small" hidden></p>
    <div class="modal-actions"></div>
  </form>`);
  const errorEl = $('.field-error', wrap);
  const nameInput = wrap.elements.name;
  // Previent des la saisie si l'ingredient existe deja.
  nameInput.addEventListener('input', () => {
    const existing = trim(nameInput.value) && findIngredientByName(trim(nameInput.value), isEdit ? ingredient.id : null);
    errorEl.hidden = !existing;
    if (existing) errorEl.textContent = `« ${existing.name} » existe déjà (${CATEGORY_LABELS[existing.category] || 'sans catégorie'}).`;
  });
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
    const name = trim(nameInput.value);
    if (!name) { alert("Le nom de l'ingrédient est obligatoire."); return; }
    const existing = findIngredientByName(name, isEdit ? ingredient.id : null);
    if (existing) {
      alert(`L'ingrédient « ${existing.name} » existe déjà (${CATEGORY_LABELS[existing.category] || 'sans catégorie'}).`);
      return;
    }
    const category = wrap.elements.category.value;
    if (isEdit) {
      Object.assign(ingredient, { name, category });
      // Les repas qui utilisent cet ingredient suivent le changement.
      for (const m of state.meals) {
        for (const ing of m.ingredients) {
          if (ing.ingredientId === ingredient.id) Object.assign(ing, { name, category });
        }
      }
    } else {
      addIngredient(name, category);
    }
    commit();
    closeModal();
    if (!isEdit) toast(`« ${name} » ajouté.`);
  });
  openModal(isEdit ? "Modifier l'ingrédient" : 'Nouvel ingrédient', wrap);
  if (!isEdit) setTimeout(() => focusName(wrap), 50);
}

/* --- Creer un repas en choisissant des ingredients -------------------- */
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
  const wrap = h(`<form class="form" novalidate>
    <div class="field picker-slot"></div>
    <label class="field"><span class="label">Nom du plat (modifiable)</span><input type="text" name="name" autocomplete="off" /></label>
    <div class="modal-actions"></div>
  </form>`);
  const nameInput = wrap.elements.name;
  let nameEdited = false;
  nameInput.addEventListener('input', () => { nameEdited = true; });
  const picker = ingredientPicker([], (sel) => {
    if (!nameEdited) nameInput.value = sel.length ? buildMealNameFromSelection(sel) : '';
  });
  $('.picker-slot', wrap).append(picker.el);

  const actions = $('.modal-actions', wrap);
  actions.append(button('btn-ghost', 'Annuler', closeModal));
  actions.append(h('<button type="submit" class="btn btn-primary">Créer ce repas</button>'));
  wrap.addEventListener('submit', (e) => {
    e.preventDefault();
    const sel = picker.get();
    if (!sel.length) { alert('Sélectionne au moins un ingrédient.'); return; }
    const name = trim(nameInput.value) || buildMealNameFromSelection(sel);
    if (!checkMealName(name, null, slotCtx)) return;
    const meal = newMeal({
      name,
      ingredients: sel,
      tags: {
        protein: sel.some((i) => i.category === 'protein'),
        starch: sel.some((i) => i.category === 'starch' || i.category === 'pulse'),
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

/* --- Choisir le repas d'une case (recherche en premier) --------------- */
function openMealPicker(dayIndex, slot) {
  const weekKey = viewingWeekKey();
  const key = slotKey(dayIndex, slot);
  const slotCtx = { weekKey, key };
  const wrap = h(`<div>
    ${searchField('Rechercher un repas…', 'picker-search')}
    <div class="picker-actions"></div>
    <div class="generate-zone"></div>
    <div class="picker-list"></div>
  </div>`);
  const listEl = $('.picker-list', wrap);
  const searchEl = $('input[type=search]', wrap);
  const genZone = $('.generate-zone', wrap);

  const assignAndClose = (meal) => {
    if (mealNameUsedElsewhereInWeek(meal.name, weekKey, key) &&
      !confirm(`"${meal.name}" est déjà prévu ailleurs cette semaine.\n\nContinuer quand même ?`)) return;
    if (!state.meals.includes(meal)) state.meals.push(meal);
    assignSlot(weekKey, key, meal.id);
    commit();
    closeModal();
  };

  function renderList() {
    const items = libraryMeals().filter((m) => mealMatchesQuery(m, searchEl.value)).sort(byName);
    listEl.innerHTML = items.length
      ? items.map((m) => `<button type="button" class="picker-item" data-id="${m.id}"><span>${escapeHtml(m.name)}</span><span class="slot-tags">${tagIcons(m.tags)}</span></button>`).join('')
      : '<p class="empty-hint">Aucun repas trouvé.</p>';
  }
  listEl.addEventListener('click', (e) => {
    const item = e.target.closest('.picker-item');
    if (item) assignAndClose(state.meals.find((m) => m.id === item.dataset.id));
  });
  searchEl.addEventListener('input', renderList);
  renderList();

  function showGeneratedPreview() {
    if (!ingredientsPoolViable()) {
      genZone.innerHTML = '<p class="empty-hint">Ajoute au moins une protéine et un féculent dans l\'onglet Ingrédients pour pouvoir générer un repas.</p>';
      return;
    }
    const generated = generateMealFromIngredients(
      recentTypesBefore(weekKey, dayIndex, slot, 2, 'protein').map((r) => r.type),
      recentTypesBefore(weekKey, dayIndex, slot, 2, 'starch').map((r) => r.type)
    );
    // Si ce repas existe deja dans la bibliotheque, on reutilise l'existant.
    const preview = findMealByName(generated.name) || generated;
    genZone.innerHTML = `<div class="card preview-card"><div class="card-main"><div class="card-title">${escapeHtml(preview.name)}</div><div class="card-tags">${tagBadges(preview.tags)}</div></div></div>`;
    const row = h('<div class="modal-actions"></div>');
    row.append(button('btn-secondary', `${ico('refresh')} Une autre idée`, showGeneratedPreview));
    row.append(button('btn-primary', `${ico('check')} Utiliser ce repas`, () => assignAndClose(preview)));
    genZone.append(row);
  }

  const actions = $('.picker-actions', wrap);
  actions.append(button('btn-secondary', `${ico('sparkles')} Générer`, showGeneratedPreview));
  actions.append(button('btn-secondary', `${ico('carrot')} Par ingrédients`, () => openIngredientSelectModal(slotCtx)));
  actions.append(button('btn-secondary', `${ico('plus')} Nouveau repas`, () => openMealModal(null, slotCtx)));
  actions.append(button('btn-secondary', `${ico('clock')} Repas temporaire`, () => openTempMealModal(slotCtx)));
  if (mealIdAt(weekKey, key)) {
    actions.append(button('btn-ghost picker-clear', `${ico('trash')} Vider cette case`, () => {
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
      setStatus(`Document créé dans ton Drive : <a href="${escapeHtml(file.webViewLink)}" target="_blank" rel="noopener">${escapeHtml(file.name)}</a>`);
    } catch (err) {
      setStatus(`Échec : ${escapeHtml(err.message || String(err))}`);
    }
  }

  if (cloud && cloud.isSignedIn()) {
    actions.append(button('btn-primary', `${ico('doc')} Créer un Google Doc`, () => createOnDrive('doc')));
    actions.append(button('btn-primary', `${ico('table')} Créer un Google Sheets`, () => createOnDrive('sheet')));
  } else {
    setStatus(cloud
      ? 'Connecte-toi avec Google (page Réglages) pour créer directement un Google Doc ou un Google Sheets.'
      : "La création de documents Google n'est pas disponible pour l'instant (hors ligne ?). Les autres options fonctionnent.");
  }

  const fileBase = (r, ext) => `liste-de-courses-${fmtISO(r.start)}.${ext}`;
  if (navigator.share) {
    actions.append(button('btn-secondary', `${ico('share')} Partager`, async () => {
      const r = getRange();
      if (!r) return;
      try { await navigator.share({ title: 'Liste de courses', text: buildShoppingText(r.counts, r.start, r.end) }); }
      catch { /* partage annule */ }
    }));
  }
  actions.append(button('btn-secondary', `${ico('copy')} Copier le texte (Keep)`, async () => {
    const r = getRange();
    if (!r) return;
    try {
      await navigator.clipboard.writeText(buildShoppingText(r.counts, r.start, r.end));
      setStatus('Liste copiée. Ouvre Google Keep, crée une note et colle-la.');
    } catch {
      setStatus('Copie impossible sur ce navigateur — utilise le téléchargement en texte.');
    }
  }));
  actions.append(button('btn-secondary', `${ico('download')} Fichier texte`, () => {
    const r = getRange();
    if (r) downloadFile(fileBase(r, 'txt'), buildShoppingText(r.counts, r.start, r.end), 'text/plain;charset=utf-8');
  }));
  actions.append(button('btn-secondary', `${ico('download')} Fichier CSV`, () => {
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
    removePhoto(meal);
    removeMealEverywhere(meal.id);
    commit();
  }
});
$('#meal-list').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.matches('[data-action=view]')) e.target.click();
});

$('#ingredient-filters').addEventListener('click', (e) => {
  const chip = e.target.closest('[data-filter]');
  if (!chip) return;
  ingredientFilter = chip.dataset.filter;
  renderIngredients();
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
  if (e.target.closest('[data-action=next-week]')) { navigateWeek(1); return; }
  const toggle = e.target.closest('[data-toggle]');
  if (!toggle) return;
  const id = `${viewingWeekKey()}|${toggle.dataset.toggle}`;
  const open = !expandedShopping.has(id);
  if (open) expandedShopping.add(id); else expandedShopping.delete(id);
  toggle.setAttribute('aria-expanded', String(open));
  toggle.closest('.shopping-item').querySelector('.shop-uses').hidden = !open;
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

// Filtres d'ingredients figes en haut : fond depoli seulement une fois colles.
const viewsEl = $('#views');
const filterBar = $('#ingredient-filters');
viewsEl.addEventListener('scroll', () => {
  if (currentTab !== 'ingredients') return;
  filterBar.classList.toggle('stuck', filterBar.getBoundingClientRect().top <= viewsEl.getBoundingClientRect().top + 1 && viewsEl.scrollTop > 0);
}, { passive: true });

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

/* =====================================================================
 * Sauvegardes (copies automatiques, fichier de secours)
 * =================================================================== */
const BACKUP_REASONS = {
  auto: 'Copie du jour',
  update: 'Avant une mise à jour de l\'application',
  sync: 'Avant synchronisation',
  restore: 'Avant restauration',
  import: 'Avant import d\'un fichier'
};
let lastSyncSnapshot = 0;

// Donnees recues du cloud : copie de l'etat actuel avant de le remplacer
// (au plus une fois par heure).
function replaceFromCloud(json) {
  const current = JSON.stringify(state);
  if (json !== current && Date.now() - lastSyncSnapshot > 3600000) {
    lastSyncSnapshot = Date.now();
    snapshot(current, 'sync');
  }
  replaceState(json);
}

async function restoreData(json, reason) {
  await snapshot(JSON.stringify(state), reason);
  replaceState(json);
  save(); // renvoie aussi les donnees restaurees au cloud
  renderAll();
}

const fmtDateTime = (ms) => {
  const d = new Date(ms);
  return `${fmtLong(d)} à ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};
const describe = (json) => {
  const s = summarize(json);
  return `${s.meals} repas · ${s.ingredients} ingrédients`;
};

async function openBackupsModal() {
  const wrap = h('<div><p class="muted small">Touche « Restaurer » pour revenir à cette version. Tes données actuelles sont copiées avant, tu peux donc annuler.</p><div class="picker-list backup-list"></div></div>');
  const list = $('.backup-list', wrap);
  const items = await listSnapshots();
  list.innerHTML = items.length
    ? items.map((b) => `<div class="card backup-item"><div class="card-main"><div class="card-title">${fmtDateTime(b.at)}</div>` +
      `<div class="card-sub">${BACKUP_REASONS[b.reason] || 'Copie'} · ${describe(b.json)}</div></div>` +
      `<button type="button" class="btn btn-secondary" data-at="${b.at}">Restaurer</button></div>`).join('')
    : '<p class="empty-hint">Aucune copie pour le moment. La première sera faite automatiquement.</p>';
  list.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-at]');
    if (!btn) return;
    const b = await getSnapshot(Number(btn.dataset.at));
    if (!b) return;
    if (!confirm(`Revenir à la copie du ${fmtDateTime(b.at)} (${describe(b.json)}) ?`)) return;
    await restoreData(b.json, 'restore');
    closeModal();
    toast('Données restaurées.');
  });
  openModal('Revenir à une copie', wrap);
}

$('#btn-backups').addEventListener('click', openBackupsModal);
$('#btn-export-data').addEventListener('click', () => {
  downloadFile(`repas-sauvegarde-${fmtISO(new Date())}.json`, JSON.stringify(state, null, 1), 'application/json');
  toast('Fichier de sauvegarde téléchargé.');
});
$('#btn-import-data').addEventListener('click', () => $('#import-data-file').click());
$('#import-data-file').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const json = await file.text();
    const parsed = JSON.parse(json);
    if (!parsed || !Array.isArray(parsed.meals)) throw new Error('format');
    if (!confirm(`Remplacer tes données actuelles par ce fichier (${describe(json)}) ? Une copie de tes données actuelles est gardée.`)) return;
    await restoreData(json, 'import');
    toast('Fichier importé.');
  } catch {
    alert("Ce fichier n'est pas une sauvegarde de l'application.");
  }
});

function initCloudSync(sync) {
  cloud = sync;
  setPhotoCloud(sync);
  updateAuthUI(null);
  setCloudPusher((json) => sync.pushState(json));
  $('#btn-google-signin').addEventListener('click', () => {
    sync.signIn().catch((err) => alert(`Connexion Google impossible : ${err.message}`));
  });
  $('#btn-google-signout').addEventListener('click', () => sync.signOut());
  sync.onStatusChange((msg) => { $('#auth-debug-info').textContent = msg; });
  sync.onRemoteChange(replaceFromCloud);
  sync.onAuthChange(async (user) => {
    updateAuthUI(user);
    if (!user) return;
    const json = await sync.fetchOnce(user.uid);
    if (json) replaceFromCloud(json);
    else sync.pushState(JSON.stringify(state));
    renderPlanning(); // les photos peuvent maintenant venir du cloud
    renderLibrary();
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
askPersistentStorage();

// Si le navigateur a quand meme decale la page (clavier, zoom...), on la remet
// en place pour que le haut reste toujours accessible.
const resetPageScroll = () => {
  if (window.scrollY || window.scrollX || document.documentElement.scrollTop) window.scrollTo(0, 0);
};
document.addEventListener('focusout', () => setTimeout(resetPageScroll, 80));
window.addEventListener('orientationchange', () => setTimeout(resetPageScroll, 300));
// Copie de securite a chaque nouvelle version de l'application, puis chaque jour.
const APP_VERSION = '2026-12-06.4';
(async () => {
  const json = JSON.stringify(state);
  if (localStorage.getItem('mealPlanner.appVersion') !== APP_VERSION) {
    await snapshot(json, 'update');
    localStorage.setItem('mealPlanner.appVersion', APP_VERSION);
  }
  await dailySnapshot(json);
})();

import('./firebase-sync.js')
  .then((m) => initCloudSync(m.sync))
  .catch((err) => {
    console.warn('Synchronisation indisponible', err);
    $('#settings-sync-unavailable').hidden = false;
  });

if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
