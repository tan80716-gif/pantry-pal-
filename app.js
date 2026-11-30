const $ = id => document.getElementById(id);
const KEY = 'pantry-pal-mf-10-epoch-v1';
const escapeHTML = value => String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let state = {ratings: {}, feedback: {}};
try {
  const saved = JSON.parse(localStorage.getItem(KEY));
  if (saved && saved.ratings && saved.feedback) state = saved;
} catch (_) {}
let menu = [], current = [], requestNumber = 0;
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
  add(item) {
    if (!item) return;
    this.sequence++; this.selected.set(item.id, item.name);
    this.input.value = ''; this.close(); this.renderChips();
    this.input.focus();
  }
  renderChips() {
    this.chips.innerHTML = [...this.selected].map(([id, name]) =>
      `<button type="button" class="ingredient-chip" data-remove="${id}" aria-label="Remove ${escapeHTML(name)} from ${this.label}">${escapeHTML(name)} <span aria-hidden="true">×</span></button>`).join('');
    this.status.textContent = `${this.selected.size} selected`;
  }
}

const ingredientPickers = {
  pantry: new IngredientPicker('pantryPicker', 'Pantry ingredients'),
  required: new IngredientPicker('requiredPicker', 'Required ingredients'),
  excluded: new IngredientPicker('excludedPicker', 'Excluded ingredients'),
};

function renderTaste() {
  $('tasteGrid').innerHTML = menu.map(recipe => `<article class="taste">
    <div class="emoji" aria-hidden="true">🍽️</div><h3>${escapeHTML(recipe.name)}</h3>
    <p class="muted">${recipe.minutes} min · ${recipe.n_ratings.toLocaleString()} training ratings</p>
    <small>${recipe.ingredients.map(escapeHTML).join(', ')}</small>
    <div class="stars" role="group" aria-label="Rate ${escapeHTML(recipe.name)}">
    ${[1,2,3,4,5].map(n => `<button class="star ${n <= (state.ratings[recipe.i] || 0) ? 'on' : ''}" data-taste="${recipe.i}" data-rating="${n}" aria-label="${n} out of 5" aria-pressed="${state.ratings[recipe.i] === n}">★</button>`).join('')}
    </div><button class="skip" data-skip="${recipe.i}">Haven’t tried / clear rating</button></article>`).join('');
  $('ratingCount').textContent = `${Object.keys(state.ratings).length} of ${menu.length} recipes rated`;
}

$('tasteGrid').onclick = event => {
  const button = event.target.closest('button');
  if (!button) return;
  if (button.dataset.taste) state.ratings[button.dataset.taste] = Number(button.dataset.rating);
  if (button.dataset.skip) delete state.ratings[button.dataset.skip];
  save(); renderTaste();
};

$('continue').onclick = () => {
  if (!Object.keys(state.ratings).length) {
    $('onboardingError').classList.remove('hidden'); return;
  }
  $('onboardingError').classList.add('hidden');
  $('onboarding').classList.add('hidden');
  $('kitchen').classList.remove('hidden');
  $('step1').classList.remove('active'); $('step2').classList.add('active');
  recommend();
};
$('edit').onclick = () => {
  requestNumber++;
  $('onboarding').classList.remove('hidden'); $('kitchen').classList.add('hidden');
  $('step1').classList.add('active'); $('step2').classList.remove('active');
};
$('time').oninput = () => { $('timeLabel').textContent = $('time').value; };

async function recommend() {
  const number = ++requestNumber;
  $('recommend').disabled = true;
  $('resultCount').textContent = 'Finding recipes with your trained model…';
  $('results').textContent = '';
  current = [];
  try {
    const calories = $('calories').value.trim();
    const result = await api('/api/recommend', {
      method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({ratings: state.ratings, max_minutes: Number($('time').value),
        max_calories: calories ? Number(calories) : null,
        pantry_ids: ingredientPickers.pantry.ids(),
        required_ids: ingredientPickers.required.ids(),
        excluded_ids: ingredientPickers.excluded.ids(), complete: $('complete').checked})
    });
    if (number !== requestNumber) return;
    current = result.recipes;
    $('resultCount').textContent = `Showing ${current.length} of ${result.matched.toLocaleString()} matching recipes`;
    $('results').innerHTML = current.length ? current.map(recipe => `<article class="panel food">
      <div class="food-art" aria-hidden="true">🍽️</div><div class="food-body">
      <span class="score">Estimated rating · ${recipe.predicted_rating.toFixed(2)} / 5</span>
      <h3 style="margin-top:12px">${escapeHTML(recipe.name)}</h3>
      <div class="meta"><span>◷ ${recipe.minutes} min</span><span>${recipe.calories === null ? 'Calories unavailable' : Math.round(recipe.calories) + ' kcal (dataset)'}</span></div>
      <p class="reason">${ingredientPickers.pantry.ids().length ? `${recipe.missing.length} of ${recipe.ingredient_count} ingredients missing from your pantry.` : 'Select pantry ingredients to see what you need.'}</p>
      <button class="secondary" data-detail="${recipe.id}">View recipe →</button>
      </div></article>`).join('') : '<div class="empty"><h3>No matching recipes</h3><p>Try increasing cooking time or adjusting your ingredient conditions.</p></div>';
  } catch (error) {
    if (number !== requestNumber) return;
    $('resultCount').textContent = 'Recommendations unavailable';
    $('results').innerHTML = `<div class="empty" role="alert">${escapeHTML(error.message)}</div>`;
  } finally {
    $('recommend').disabled = false;
  }
}
$('recommend').onclick = recommend;
$('results').onclick = event => {
  const button = event.target.closest('[data-detail]');
  if (button) showDetail(Number(button.dataset.detail));
};
function showDetail(id) {
  const recipe = current.find(item => item.id === id);
  if (!recipe) return;
  $('detailBody').innerHTML = `<h2>${escapeHTML(recipe.name)}</h2>
    <p class="muted">${recipe.minutes} min · Food.com recipe ${recipe.id}</p>
    <h3>Ingredients</h3><ul>${recipe.ingredients.map(item => `<li>${escapeHTML(item)}</li>`).join('')}</ul>
    <h3>Method</h3><ol>${recipe.steps.map(step => `<li>${escapeHTML(step)}</li>`).join('')}</ol>
    <h3>How was it?</h3><div class="stars">${[1,2,3,4,5].map(n => `<button class="star ${n <= (state.feedback[id] || 0) ? 'on' : ''}" data-feedback="${id}" data-value="${n}" aria-label="Rate cooked recipe ${n} out of 5">★</button>`).join('')}</div>
    <small>Feedback stays in this browser and does not retrain the model.</small>`;
  if (!$('details').open) $('details').showModal();
}
$('detailBody').onclick = event => {
  const button = event.target.closest('[data-feedback]');
  if (!button) return;
  state.feedback[button.dataset.feedback] = Number(button.dataset.value);
  save(); showDetail(Number(button.dataset.feedback));
};
$('close').onclick = () => $('details').close();
$('reset').onclick = () => {
  if (!confirm('Clear your local ratings and preferences?')) return;
  state = {ratings: {}, feedback: {}}; save();
  Object.values(ingredientPickers).forEach(picker => picker.clear());
  $('calories').value = '';
  $('complete').checked = false; $('time').value = '60'; $('timeLabel').textContent = '60';
  $('onboardingError').classList.add('hidden');
  renderTaste(); $('edit').click();
};
async function initialize() {
  $('continue').disabled = true;
  $('ratingCount').textContent = 'Loading five real recipes…';
  try {
    if (location.protocol === 'file:') throw new Error('Run python3 recommendation_server.py, then open http://127.0.0.1:8000.');
    const result = await api('/api/menu');
    menu = result.recipes;
    const valid = new Set(menu.map(recipe => String(recipe.i)));
    state.ratings = Object.fromEntries(Object.entries(state.ratings).filter(([key, value]) => valid.has(key) && [1,2,3,4,5].includes(value)));
    save(); renderTaste(); $('continue').disabled = false;
  } catch (error) {
    $('ratingCount').textContent = error.message + ' Make sure the local recommendation server is running.';
  }
}
initialize();
