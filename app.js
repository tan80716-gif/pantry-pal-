const $ = id => document.getElementById(id);
const KEY = 'pantry-pal-mf-10-epoch-v1';
const escapeHTML = value => String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let state = {ratings: {}, feedback: {}};
try {
  const saved = JSON.parse(localStorage.getItem(KEY));
  if (saved && saved.ratings && saved.feedback) state = saved;
} catch (_) {}
let menu = [], current = [], requestNumber = 0;
// allRecipes: all 25 from /api/menu. menu: the 5 on screen. shownIds: every dish shown so far (no repeats).
let allRecipes = [], shownIds = new Set();
let shown = {requiredNames: [], excludedNames: [], hasPantry: false};
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (_) {} };

async function api(path, options) {
  const response = await fetch(path, options);
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || 'Request failed.');
  return body;
}

class IngredientPicker {
  constructor(id, label) {
    this.root = $(id);
    this.label = label;
    this.selected = new Map();
    this.options = [];
    this.active = -1;
    this.sequence = 0;
    this.root.innerHTML = `<div class="ingredient-chips"></div>
      <input type="text" id="${id}-search" role="combobox" aria-label="${label}"
      aria-autocomplete="list" aria-controls="${id}-options" aria-expanded="false"
      autocomplete="off" placeholder="Search dataset ingredients…">
      <div id="${id}-options" class="ingredient-options hidden" role="listbox" aria-label="${label} suggestions"></div>
      <small class="ingredient-status" aria-live="polite"></small>`;
    this.input = this.root.querySelector('input');
    this.list = this.root.querySelector('[role="listbox"]');
    this.chips = this.root.querySelector('.ingredient-chips');
    this.status = this.root.querySelector('.ingredient-status');
    this.input.onfocus = () => this.search();
    this.input.oninput = () => {
      clearTimeout(this.timer);
      this.sequence++;
      this.close();
      this.timer = setTimeout(() => this.search(), 160);
    };
    this.input.onkeydown = event => {
      if (event.key === 'Escape') { this.close(); return; }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        if (this.list.classList.contains('hidden')) { this.search(); return; }
        if (!this.options.length) return;
        this.active = this.active < 0
          ? (event.key === 'ArrowDown' ? 0 : this.options.length - 1)
          : (this.active + (event.key === 'ArrowDown' ? 1 : -1) + this.options.length) % this.options.length;
        this.updateActive();
      }
      if (event.key === 'Enter') {
        event.preventDefault();
        if (!this.list.classList.contains('hidden') && this.active >= 0) this.add(this.options[this.active]);
      }
      if (event.key === 'Tab') this.close();
    };
    this.list.onclick = event => {
      const option = event.target.closest('[data-ingredient]');
      if (option) this.add(this.options.find(item => item.id === Number(option.dataset.ingredient)));
    };
    this.chips.onclick = event => {
      const button = event.target.closest('[data-remove]');
      if (!button) return;
      this.selected.delete(Number(button.dataset.remove));
      this.renderChips();
      markPending();
    };
    document.addEventListener('click', event => {
      if (!this.root.contains(event.target)) { clearTimeout(this.timer); this.sequence++; this.close(); }
    });
  }
  ids() { return [...this.selected.keys()]; }
  clear() {
    clearTimeout(this.timer); this.sequence++;
    this.selected.clear(); this.input.value = ''; this.close(); this.renderChips();
  }
  close() {
    this.list.classList.add('hidden'); this.input.setAttribute('aria-expanded', 'false');
    this.input.removeAttribute('aria-activedescendant'); this.active = -1;
  }
  updateActive() {
    [...this.list.children].forEach((option, index) => {
      option.setAttribute('aria-selected', String(index === this.active));
      if (index === this.active) {
        this.input.setAttribute('aria-activedescendant', option.id);
        option.scrollIntoView({block:'nearest'});
      }
    });
  }
  async search() {
    const sequence = ++this.sequence;
    this.status.textContent = 'Searching…';
    try {
      const result = await api('/api/ingredients?q=' + encodeURIComponent(this.input.value));
      if (sequence !== this.sequence) return;
      this.options = result.ingredients.filter(item => !this.selected.has(item.id));
      this.active = -1;
      this.list.innerHTML = this.options.map((item, index) =>
        `<button type="button" role="option" aria-selected="false" tabindex="-1"
        id="${this.root.id}-option-${index}" class="ingredient-option" data-ingredient="${item.id}">
        <span>${escapeHTML(item.name)}</span><small>${item.recipes.toLocaleString()} recipes</small></button>`).join('');
      this.list.classList.toggle('hidden', !this.options.length);
      this.input.setAttribute('aria-expanded', String(Boolean(this.options.length)));
      this.status.textContent = this.options.length ? 'Choose a result, or use ↓ and Enter.' : 'No matching ingredients. Try another search.';
    } catch (_) {
      if (sequence !== this.sequence) return;
      this.close(); this.status.textContent = 'Ingredient search unavailable. Please try again.';
    }
  }
  add(item, focusSearch = true) {
    if (!item) return;
    this.sequence++; this.selected.set(item.id, item.name);
    this.input.value = ''; this.close(); this.renderChips();
    if (focusSearch) this.input.focus();
    markPending();
  }
  renderChips() {
    this.chips.innerHTML = [...this.selected].map(([id, name]) =>
      `<button type="button" class="ingredient-chip" data-remove="${id}" aria-label="Remove ${escapeHTML(name)} from ${this.label}">${escapeHTML(name)} <span aria-hidden="true">×</span></button>`).join('');
    this.status.textContent = '';
    if (this.onChange) this.onChange();
  }
}

const ingredientPickers = {
  pantry: new IngredientPicker('pantryPicker', 'Pantry ingredients'),
  required: new IngredientPicker('requiredPicker', 'Required ingredients'),
  excluded: new IngredientPicker('excludedPicker', 'Excluded ingredients'),
};

// Design v3: placeholders, pantry chips shown under "In your kitchen · N selected".
ingredientPickers.pantry.input.placeholder = 'garlic, rice, spinach…';
ingredientPickers.required.input.placeholder = 'Type an ingredient…';
ingredientPickers.excluded.input.placeholder = 'Type an ingredient…';
$('pantryChips').replaceWith(ingredientPickers.pantry.chips);
ingredientPickers.pantry.chips.classList.add('pantry-chips');

// "Your taste, as we read it": tags from the dishes rated 4–5 stars (or all rated dishes).
// Tags are cuisine / course values. Removing one (×) sends removed_tags so the server ranks
// those dishes a little lower (re-ranking only; the model is not changed).
let removedTags = new Set();
function renderTasteBox() {
  const rated = menu.filter(recipe => state.ratings[recipe.i]);
  const liked = rated.filter(recipe => state.ratings[recipe.i] >= 4);
  const basis = liked.length ? liked : rated;
  const tags = [];
  basis.forEach(recipe => {
    [mainCuisine(recipe), (recipe.courses || [])[0]].filter(Boolean).forEach(value => {
      if (!tags.includes(value)) tags.push(value);
    });
  });
  const visible = tags.filter(value => !removedTags.has(value)).slice(0, 6);
  $('tasteTags').innerHTML = visible.map(value =>
    `<button type="button" class="taste-tag" data-remove-tag="${escapeHTML(value)}" aria-label="Remove ${escapeHTML(labelize(value))} from your taste">${escapeHTML(labelize(value))} <span aria-hidden="true">×</span></button>`).join('')
    + (removedTags.size ? `<button type="button" class="link-btn" data-restore-tags="1">Restore removed tags</button>` : '');
  const n = rated.length;
  $('tasteBasis').textContent = n ? `Based on the ${n} dish${n === 1 ? '' : 'es'} you rated. Remove a tag if it doesn’t sound like you.` : '';
}
$('tasteTags').onclick = event => {
  const remove = event.target.closest('[data-remove-tag]');
  if (remove) removedTags.add(remove.dataset.removeTag);
  else if (event.target.closest('[data-restore-tags]')) removedTags.clear();
  else return;
  renderTasteBox();
  recommend(true); // update picks right away, like "What's this meal for?"
};

// 'north_american' -> 'North American', 'soup_stew' -> 'Soup & Stew', 'southern_us' -> 'Southern US'
function labelize(value) {
  if (value === 'soup_stew') return 'Soup & Stew';
  return String(value).split('_').map(word => word === 'us' ? 'US' : word.charAt(0).toUpperCase() + word.slice(1)).join(' ');
}
function courseImage(recipe) {
  return recipe.courses && recipe.courses.length ? `images/${recipe.courses[0]}.jpg` : 'images/unclassified.jpg';
}
// Image failed -> try unclassified.jpg once; if that fails too, remove the image (the wheat background stays).
function imgFallback(img) {
  if (img.dataset.fallback) { img.remove(); return; }
  img.dataset.fallback = '1';
  img.src = 'images/unclassified.jpg';
}
function courseImgHTML(recipe, className) {
  const alt = recipe.courses && recipe.courses.length ? `${labelize(recipe.courses[0])} dish illustration` : 'Dish illustration';
  return `<img class="${className}" src="${escapeHTML(courseImage(recipe))}" alt="${escapeHTML(alt)}" onerror="imgFallback(this)">`;
}

// Broad regions are skipped so a card shows "Italian" rather than "European" when both exist.
const BROAD_CUISINES = new Set(['north_american', 'european', 'asian', 'south_west_pacific', 'african',
  'middle_eastern', 'central_american', 'south_american', 'caribbean', 'scandinavian']);
function mainCuisine(recipe) {
  const list = recipe.cuisines || [];
  return list.find(value => !BROAD_CUISINES.has(value)) || list[0] || '';
}
const ICON_SWAP = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/></svg>';
function tasteSummaryText() {
  const rated = menu.filter(recipe => state.ratings[recipe.i]);
  if (!rated.length) return 'One rating is enough to start.';
  const liked = rated.filter(recipe => state.ratings[recipe.i] >= 4);
  if (!liked.length) return 'Thanks! Rate a dish you enjoy so we can find more like it.';
  const most = values => {
    const counts = {};
    values.filter(Boolean).forEach(v => { counts[v] = (counts[v] || 0) + 1; });
    return Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0] || '';
  };
  const cuisine = most(liked.map(mainCuisine));
  const course = most(liked.map(recipe => (recipe.courses || [])[0]));
  const courseWord = course ? labelize(course).toLowerCase() + (course === 'soup_stew' ? 's' : ' dishes') : 'dishes';
  return `So far you lean toward ${cuisine ? labelize(cuisine) + ' ' : ''}${courseWord}.`;
}
function renderTaste() {
  const canSwap = allRecipes.some(recipe => !shownIds.has(recipe.i));
  $('tasteGrid').innerHTML = menu.map((recipe, position) => {
    const rating = state.ratings[recipe.i] || 0;
    const meta = [`${recipe.minutes} min`, mainCuisine(recipe), (recipe.courses || [])[0]]
      .filter(Boolean).map((v, k) => k ? labelize(v) : v).join(' · ');
    return `<article class="taste">
    ${courseImgHTML(recipe, 'taste-img')}
    <div class="taste-body"><h3>${escapeHTML(recipe.name)}</h3>
    <p class="taste-meta">${escapeHTML(meta)}</p>
    <div class="stars" role="group" aria-label="Rate ${escapeHTML(recipe.name)}">
    ${[1,2,3,4,5].map(n => `<button class="star ${n <= rating ? 'on' : ''}" data-taste="${recipe.i}" data-rating="${n}" aria-label="${n} out of 5" aria-pressed="${rating === n}">★</button>`).join('')}
    </div>
    <span class="rate-text">${rating ? `You rated ${rating} of 5` : 'Tap a star to rate'}</span>
    <button type="button" class="swap" data-swap="${position}" ${canSwap ? '' : 'disabled'}>${canSwap ? ICON_SWAP + 'Show another dish' : 'No more dishes'}</button></div></article>`;
  }).join('');
  $('ratingCount').textContent = `${Object.keys(state.ratings).length} of ${menu.length} recipes rated`;
  $('tasteSummary').textContent = tasteSummaryText();
}

function swapDish(position) {
  const choices = allRecipes.filter(recipe => !shownIds.has(recipe.i));
  if (!choices.length) return;
  const next = choices[Math.floor(Math.random() * choices.length)];
  delete state.ratings[menu[position].i];
  menu[position] = next;
  shownIds.add(next.i);
}

$('tasteGrid').onclick = event => {
  const button = event.target.closest('button');
  if (!button) return;
  if (button.dataset.taste) state.ratings[button.dataset.taste] = Number(button.dataset.rating);
  if (button.dataset.skip) delete state.ratings[button.dataset.skip];
  if (button.dataset.swap) swapDish(Number(button.dataset.swap));
  save(); renderTaste();
};

$('continue').onclick = () => {
  if (!Object.keys(state.ratings).length) {
    $('onboardingError').classList.remove('hidden'); return;
  }
  $('onboardingError').classList.add('hidden');
  $('onboarding').classList.add('hidden');
  $('kitchen').classList.remove('hidden');
  $('step1').classList.remove('active'); $('step1').classList.add('done'); $('step2').classList.add('active');
  renderTasteBox();
  recommend();
};
$('edit').onclick = () => {
  requestNumber++;
  $('details').classList.add('hidden');
  $('onboarding').classList.remove('hidden'); $('kitchen').classList.add('hidden');
  $('step1').classList.add('active'); $('step2').classList.remove('active'); $('step3').classList.remove('active');
  $('step1').classList.remove('done'); $('step2').classList.remove('done');
};
$('time').oninput = () => { $('timeLabel').textContent = $('time').value; markPending(); };
$('calories').oninput = markPending;
$('complete').onchange = markPending;
$('cuisineSelect').onchange = markPending;
$('courseSelect').onchange = markPending;
function markPending() {
  $('recommend').classList.add('pending');
  $('pendingNote').classList.remove('hidden');
}

const icon = shape => `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${shape}</svg>`;
const ICON_CHECK = icon('<path d="M5 12.5l4.5 4.5L19 7.5"/>');
const ICON_NO = icon('<circle cx="12" cy="12" r="8.5"/><path d="M6 6l12 12"/>');
const ICON_CLOCK = icon('<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>');

async function recommend(fromButton = false) {
  const number = ++requestNumber;
  $('recommend').disabled = true;
  $('resultCount').textContent = 'Finding recipes with your trained model…';
  $('results').textContent = '';
  current = [];
  try {
    const calories = $('calories').value.trim();
    const requiredNames = [...ingredientPickers.required.selected.values()];
    const excludedNames = [...ingredientPickers.excluded.selected.values()];
    const cuisine = $('cuisineSelect').value, course = $('courseSelect').value;
    const pickTags = ['Your taste',
      ...ingredientPickers.required.selected.values(),
      ...[...ingredientPickers.excluded.selected.values()].map(name => `No ${name}`),
      ...(cuisine ? [$('cuisineSelect').selectedOptions[0].textContent] : []),
      ...(course ? [$('courseSelect').selectedOptions[0].textContent] : []),
      ...occasionOptions.filter(item => item.value === selectedOccasion).map(item => item.label),
      ...[...removedTags].map(value => `Less ${labelize(value)}`),
      `Under ${$('time').value} min`,
      ...(calories ? [`Under ${calories} kcal`] : [])];
    const result = await api('/api/recommend', {
      method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({ratings: state.ratings, max_minutes: Number($('time').value),
        max_calories: calories ? Number(calories) : null,
        pantry_ids: ingredientPickers.pantry.ids(),
        required_ids: ingredientPickers.required.ids(),
        excluded_ids: ingredientPickers.excluded.ids(), complete: $('complete').checked,
        ...(cuisine ? {cuisines: [cuisine]} : {}),
        ...(course ? {courses: [course]} : {}),
        ...(selectedOccasion ? {occasion: selectedOccasion} : {}),
        ...(removedTags.size ? {removed_tags: [...removedTags]} : {})})
    });
    if (number !== requestNumber) return;
    current = result.recipes;
    $('recommend').classList.remove('pending');
    $('pendingNote').classList.add('hidden');
    $('pickTags').innerHTML =pickTags.map(tag => `<span class="pick-tag">${escapeHTML(tag)}</span>`).join('');
    const showPicks = fromButton && current.length > 0;
    $('step2').classList.toggle('active', !showPicks);
    $('step3').classList.toggle('active', showPicks);
    $('step2').classList.toggle('done', showPicks);
    $('resultCount').textContent = current.length
      ? `Top ${current.length} of ${result.matched.toLocaleString()} recipes that fit your kitchen and filters`
      : '0 recipes fit your kitchen and filters';
    const occasionLabel = (occasionOptions.find(item => item.value === selectedOccasion) || {}).label || '';
    shown = {requiredNames, excludedNames, hasPantry: ingredientPickers.pantry.ids().length > 0,
      minutes: Number($('time').value), calories,
      cuisineLabel: cuisine ? $('cuisineSelect').selectedOptions[0].textContent : '',
      courseLabel: course ? $('courseSelect').selectedOptions[0].textContent : '',
      occasionLabel, complete: $('complete').checked};
    // Hint only while the kitchen is empty (it tells people to add ingredients first).
    $('pickHint').classList.toggle('hidden', current.length === 0 || shown.hasPantry);
    renderResults();
    // No-results screen (design page 4): no sort, summary chips or footnote.
    const none = current.length === 0;
    document.querySelector('.picks-head .sort-by').classList.toggle('hidden', none);
    $('pickSummary').classList.toggle('hidden', none);
    document.querySelector('.picks-foot').classList.toggle('hidden', none);
  } catch (error) {
    if (number !== requestNumber) return;
    $('step2').classList.add('active'); $('step3').classList.remove('active'); $('step2').classList.remove('done');
    $('resultCount').textContent = 'Recommendations unavailable';
    $('pickHint').classList.remove('hidden');
    $('results').innerHTML = `<div class="empty" role="alert">${escapeHTML(error.message)}</div>`;
  } finally {
    $('recommend').disabled = false;
  }
}
$('recommend').onclick = () => recommend(true);

const BOOST_LABELS = {nuts_seeds: 'nuts & seeds', grains_rice: 'grains & rice', lamb_goat_game: 'lamb or game',
  meat_alternatives: 'meat alternatives', leafy_greens: 'leafy greens'};
function iconTagsHTML(recipe) {
  return [
    ...shown.requiredNames.map(name => `<span class="icon-tag yes">${ICON_CHECK}${escapeHTML(name)}</span>`),
    ...shown.excludedNames.map(name => `<span class="icon-tag no">${ICON_NO}No ${escapeHTML(name)}</span>`),
    // Bonus categories for the chosen "What's this meal for?" option (e.g. "Has vegetables"), at most 3.
    ...(recipe.boost_categories || []).slice(0, 3).map(value =>
      `<span class="icon-tag yes">${ICON_CHECK}Has ${escapeHTML(BOOST_LABELS[value] || labelize(value).toLowerCase())}</span>`),
    `<span class="icon-tag time">${ICON_CLOCK}${escapeHTML(recipe.minutes)} min</span>`
  ].join('');
}
// Small cuisine / course tags for result cards (first of each, if any).
function kindTagsHTML(recipe) {
  return [mainCuisine(recipe), (recipe.courses || [])[0]]
    .filter(Boolean)
    .map(value => `<span class="icon-tag kind">${escapeHTML(labelize(value))}</span>`).join('');
}
function matchBadge(recipe, extraClass = '') {
  const top = current.indexOf(recipe) === 0;
  return `<span class="match${top ? ' top' : ''}${extraClass}">${top ? 'Top match' : 'Great match'}</span>`;
}

function renderResults() {
  const sortBy = $('sortBy').value;
  const sorted = [...current];
  if (sortBy === 'missing') sorted.sort((a, b) => a.missing.length - b.missing.length);
  if (sortBy === 'time') sorted.sort((a, b) => a.minutes - b.minutes);
  $('results').innerHTML = current.length ? sorted.map(recipe => {
      const total = recipe.ingredient_count;
      const have = total - recipe.missing.length;
      const percent = total ? Math.round(have / total * 100) : 0;
      const pantryInfo = shown.hasPantry
        ? `<div class="have-row"><strong>You have ${have} of ${total}</strong><span>ingredients</span></div>
      <div class="have-bar" aria-hidden="true"><span style="width:${percent}%"></span></div>
      ${recipe.missing.length ? `<p class="missing">Missing: ${recipe.missing.map(escapeHTML).join(', ')}</p>` : '<p class="missing" style="color:var(--green)">You have everything you need.</p>'}`
        : `<p class="reason muted">Add what’s in your kitchen to see what you still need.</p>`;
      const meta = [`${recipe.minutes} min`, recipe.calories === null ? '' : `${Math.round(recipe.calories)} kcal`,
        mainCuisine(recipe) ? labelize(mainCuisine(recipe)) : ''].filter(Boolean).map(t => `<span>${escapeHTML(t)}</span>`).join('');
      return `<article class="food">
      <div class="food-art">${courseImgHTML(recipe, '')}${matchBadge(recipe)}</div><div class="food-body">
      <h3>${escapeHTML(recipe.name)}</h3>
      <div class="food-meta">${meta}</div>
      <div class="icon-tags">${iconTagsHTML(recipe)}</div>
      ${pantryInfo}
      <button class="view-btn" data-detail="${recipe.id}">View recipe →</button>
      </div></article>`;
  }).join('') : noResultsHTML();
}

// Empty state: list the filters that were used, then suggest which ones to loosen.
const ICON_SEARCH = '<svg class="no-results-icon" viewBox="0 0 24 24" width="44" height="44" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5L20 20"/></svg>';
function noResultsHTML() {
  const mix = [
    ...shown.requiredNames,
    ...shown.excludedNames.map(name => `no ${name}`),
    `under ${shown.minutes} minutes`,
    ...(shown.calories ? [`under ${shown.calories} kcal`] : []),
    ...[shown.cuisineLabel, shown.courseLabel, shown.occasionLabel].filter(Boolean),
    ...(shown.complete ? ['only recipes I can make right now'] : [])
  ].map(escapeHTML).join(', ');
  const tips = [];
  if (shown.requiredNames.length) tips.push('<strong>Remove a must-include ingredient.</strong> Fewer musts means more recipes fit.');
  if (shown.minutes < 90) tips.push('<strong>Allow more cooking time.</strong> Move the slider to the right.');
  if (shown.complete) tips.push('<strong>Add more of what’s in your kitchen,</strong> or uncheck “Only recipes I can make right now”.');
  if (shown.excludedNames.length) tips.push('<strong>Remove an ingredient from Avoid.</strong>');
  if (shown.calories) tips.push('<strong>Raise or clear the calorie limit.</strong>');
  if (shown.cuisineLabel || shown.courseLabel || shown.occasionLabel) tips.push('<strong>Pick another option</strong> under “What’s this meal for?”, or choose any cuisine or meal.');
  if (!tips.length) tips.push('<strong>Try rating a different dish</strong> on the first page.');
  return `<div class="empty no-results">${ICON_SEARCH}
    <h3>No recipes fit all your filters</h3>
    <p>Your current mix is ${mix}. Loosen one filter on the left and press <strong>Update my picks</strong> again.</p></div>
    <div class="more-ways"><h4>Ways to find more dishes</h4><ul>${tips.map(tip => `<li>${tip}</li>`).join('')}</ul></div>`;
}
$('sortBy').onchange = () => { if (!$('recommend').disabled) renderResults(); };
$('results').onclick = event => {
  const button = event.target.closest('[data-detail]');
  if (button) showDetail(Number(button.dataset.detail));
};
function showDetail(id) {
  const recipe = current.find(item => item.id === id);
  if (!recipe) return;
  const missingLower = recipe.missing.map(name => name.toLowerCase());
  const total = recipe.ingredient_count;
  const have = total - recipe.missing.length;
  const ingredientItems = recipe.ingredients.map(item => {
    const text = item.toLowerCase();
    const isMissing = missingLower.some(name => text.includes(name));
    const mark = !shown.hasPantry ? ''
      : isMissing ? '<span class="ing-icon need" aria-label="Missing">+</span>'
      : '<span class="ing-icon got" aria-label="You have this">✓</span>';
    return `<li>${mark}<span>${escapeHTML(item)}</span></li>`;
  }).join('');
  const copyButton = shown.hasPantry && recipe.missing.length
    ? `<button class="secondary copy-list" data-copy="${recipe.id}">Copy shopping list (${recipe.missing.length} item${recipe.missing.length === 1 ? '' : 's'})</button>` : '';
  const kind = [mainCuisine(recipe), (recipe.courses || [])[0]].filter(Boolean).map(labelize).join(' · ');
  const meta = [`${recipe.minutes} min`,
    recipe.calories === null ? 'Calories unavailable' : `${Math.round(recipe.calories)} kcal per serving`,
    ...(kind ? [kind] : [])].map(text => `<span>${escapeHTML(text)}</span>`).join('');
  const verdict = state.feedback[id];
  const thanks = verdict === 'yes' ? 'Thanks! Glad this one fits you.'
    : verdict === 'no' ? 'Thanks for telling us. Try another dish from your picks.' : '';
  $('detailBody').innerHTML = `<div class="detail-top">${courseImgHTML(recipe, 'detail-img')}
    <div class="detail-head">${matchBadge(recipe, ' inline')}
    <h2 class="detail-title">${escapeHTML(recipe.name)}</h2>
    <p class="detail-meta">${meta}</p>
    <div class="fit-box"><h3>Why it fits you</h3><div class="icon-tags">${iconTagsHTML(recipe)}</div></div></div></div>
    <div class="detail-cols">
      <section><div class="col-head"><h3>Ingredients</h3>${shown.hasPantry ? `<small class="muted">You have ${have} of ${total}</small>` : ''}</div>
        <ul class="ing-list${shown.hasPantry ? ' marked' : ''}">${ingredientItems}</ul>
        ${copyButton}
        <p class="allergy">Allergies? This list comes from recipe data and may miss hidden ingredients. Always check labels.</p></section>
      <section><h3>Steps</h3><ol class="step-list">${recipe.steps.map((step, index) => `<li><span class="step-num" aria-hidden="true">${index + 1}</span><span>${escapeHTML(step)}</span></li>`).join('')}</ol>
        <div class="good-pick"><span>Was this a good pick for you?</span>
          <div class="good-pick-buttons">
            <button type="button" class="pick-yes" data-feedback="${id}" data-value="yes" aria-pressed="${verdict === 'yes'}">Yes, more like this</button>
            <button type="button" class="pick-no" data-feedback="${id}" data-value="no" aria-pressed="${verdict === 'no'}">Not for me</button>
          </div>
          ${thanks ? `<p class="good-pick-thanks" role="status">${thanks}</p>` : ''}
        </div></section>
    </div>`;
  // Full page instead of a pop-up: hide the picks page, remember where the user was.
  if ($('details').classList.contains('hidden')) {
    detailReturnY = window.scrollY;
    $('kitchen').classList.add('hidden');
    $('details').classList.remove('hidden');
    window.scrollTo(0, 0);
  }
}
$('detailBody').onclick = event => {
  const copy = event.target.closest('[data-copy]');
  if (copy) {
    const recipe = current.find(item => item.id === Number(copy.dataset.copy));
    if (!recipe) return;
    const label = copy.textContent;
    navigator.clipboard.writeText(recipe.missing.join('\n'))
      .then(() => { copy.textContent = 'Copied!'; })
      .catch(() => { copy.textContent = 'Copy failed. Please try again.'; })
      .finally(() => setTimeout(() => { copy.textContent = label; }, 2000));
    return;
  }
  const button = event.target.closest('[data-feedback]');
  if (!button) return;
  // Simple interaction only: remembered in this browser, does not change recommendations.
  state.feedback[button.dataset.feedback] = button.dataset.value;
  save(); showDetail(Number(button.dataset.feedback));
};
let detailReturnY = 0;
function closeDetail() {
  if ($('details').classList.contains('hidden')) return;
  $('details').classList.add('hidden');
  $('kitchen').classList.remove('hidden');
  window.scrollTo(0, detailReturnY);
}
$('close').onclick = closeDetail;
$('reset').onclick = () => {
  if (!confirm('Clear your local ratings and preferences?')) return;
  state = {ratings: {}, feedback: {}}; save();
  Object.values(ingredientPickers).forEach(picker => picker.clear());
  $('calories').value = '';
  $('complete').checked = false; $('time').value = '60'; $('timeLabel').textContent = '60';
  $('cuisineSelect').value = ''; $('courseSelect').value = '';
  selectedOccasion = ''; renderOccasions();
  $('onboardingError').classList.add('hidden');
  renderTaste(); $('edit').click();
};
// "What's this meal for?": one option at a time; click the selected one again to clear it.
let occasionOptions = [], selectedOccasion = '';
function renderOccasions() {
  $('occasionButtons').innerHTML = occasionOptions.map(item => {
    const on = item.value === selectedOccasion;
    return `<button type="button" class="occasion-btn" data-occasion="${escapeHTML(item.value)}" aria-pressed="${on}">${escapeHTML(item.label)}${on ? ' ✓' : ''}</button>`;
  }).join('');
  const chosen = occasionOptions.find(item => item.value === selectedOccasion);
  $('occasionNote').hidden = !chosen;
  $('occasionNote').innerHTML = chosen ? `<strong>${escapeHTML(chosen.label)}:</strong> ${escapeHTML(chosen.description)}` : '';
}
$('occasionButtons').onclick = event => {
  const button = event.target.closest('[data-occasion]');
  if (!button) return;
  selectedOccasion = selectedOccasion === button.dataset.occasion ? '' : button.dataset.occasion;
  renderOccasions();
  recommend(true); // update picks right away (also applies any other filters already changed)
};

// "Browse by category": pick a category, then an ingredient -> added to the pantry picker.
let ingredientCategories = [];
function renderCategoryIngredients() {
  const select = $('categoryIngredientSelect');
  const category = ingredientCategories.find(item => item.value === $('categorySelect').value);
  select.innerHTML = '<option value="">Add an ingredient…</option>';
  select.disabled = !category;
  if (!category) return;
  const owned = ingredientPickers.pantry.selected;
  category.ingredients.forEach(item => {
    const option = document.createElement('option');
    option.value = String(item.id);
    option.textContent = owned.has(item.id) ? `${item.name} ✓` : item.name;
    option.disabled = owned.has(item.id);
    select.append(option);
  });
}
$('categorySelect').onchange = renderCategoryIngredients;
$('categoryIngredientSelect').onchange = () => {
  const value = $('categoryIngredientSelect').value;
  if (value === '') return;
  const category = ingredientCategories.find(item => item.value === $('categorySelect').value);
  const item = category && category.ingredients.find(ingredient => ingredient.id === Number(value));
  if (item) ingredientPickers.pantry.add(item, false);  // re-renders this list (✓) and resets it
};
// Refresh the ✓ marks whenever pantry chips change (added by search, removed with ×, reset).
ingredientPickers.pantry.onChange = () => {
  $('pantryCount').textContent = `In your kitchen · ${ingredientPickers.pantry.selected.size} selected`;
  renderCategoryIngredients();
};
async function loadIngredientCategories() {
  try {
    const result = await api('/api/ingredient-categories');
    ingredientCategories = result.categories || [];
    ingredientCategories.forEach(category => {
      const option = document.createElement('option');
      option.value = category.value;
      option.textContent = category.label;
      $('categorySelect').append(option);
    });
    $('categoryBrowse').hidden = !ingredientCategories.length;
  } catch (_) {
    $('categoryBrowse').hidden = true;
  }
}

// Fill Cuisine / Meal dropdowns and occasion buttons from /api/filters. On failure only "Any" stays.
async function loadFilters() {
  try {
    const result = await api('/api/filters');
    occasionOptions = result.occasions || [];
    renderOccasions();
    $('occasionBox').hidden = !occasionOptions.length;
    [['cuisineSelect', result.cuisines], ['courseSelect', result.courses]].forEach(([id, options]) => {
      (options || []).forEach(item => {
        const option = document.createElement('option');
        option.value = item.value;
        option.textContent = item.label;
        $(id).append(option);
      });
    });
  } catch (_) {}
}
async function initialize() {
  loadFilters();
  loadIngredientCategories();
  $('continue').disabled = true;
  $('ratingCount').textContent = 'Loading five real recipes…';
  try {
    if (location.protocol === 'file:') throw new Error('Run python3 recommendation_server.py, then open http://127.0.0.1:8000.');
    const result = await api('/api/menu');
    allRecipes = result.recipes;
    menu = allRecipes.filter(recipe => recipe.fixed);
    shownIds = new Set(menu.map(recipe => recipe.i));
    const valid = new Set(menu.map(recipe => String(recipe.i)));
    state.ratings = Object.fromEntries(Object.entries(state.ratings).filter(([key, value]) => valid.has(key) && [1,2,3,4,5].includes(value)));
    save(); renderTaste(); $('continue').disabled = false;
  } catch (error) {
    $('ratingCount').textContent = error.message + ' Make sure the local recommendation server is running.';
  }
}
initialize();
