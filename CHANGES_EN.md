# Pantry Pal Backend Change List (for Jay's review)
Date: 2026-11-29  Author: Charlene (UI/UX)

## What's in this folder
| File | Description |
|---|---|
| `recommendation_server.py` | The full updated backend |
| `recommendation_server.diff` | Line-by-line diff against the original GitHub version (`recommendation_server_BEFORE_RANDOM.py`) |
| `app.js`, `index.html` | The full updated frontend files |
| `app.js.diff`, `index.html.diff` | Frontend diffs against the original versions (for reference) |
| `images/` | 14 course illustrations (main.jpg, dessert.jpg, …, unclassified.jpg). Must sit in the project root next to index.html |

## What did NOT change
- **The model is untouched**: the .npz file, training code, Q / P / biases, the score formula, and the ridge fit of the temporary user vector are all the same.
- Every new feature either adds columns to `self.catalog` at server startup or adds a filter step at recommendation time. **No retraining is needed.**
- All existing API fields are still returned; only new fields were added.

## Changes (in the order they were made)

### 1. First page: 5 fixed recipes + 23 backups
- Added `FIXED_MENU_IDS` (5 recipes, each a different course and cuisine) and `BACKUP_MENU_IDS` (23 popular recipes).
- `self.menu` used to be "top 5 by rating count among 10–60 minute recipes". It is now these 28 recipes, with a new `fixed` column. IDs missing from the trained catalog print a warning and are skipped.
- `GET /api/menu` returns `fixed: true/false` for each recipe. The frontend shows the 5 fixed recipes; "Show another dish" swaps one for a random backup.
- `allowed` in `recommend()` is still `self.menu.i`, so all 28 recipes can be rated. The 1–5 ratings limit is unchanged.
- Added `pretty_name()`: title-cases names and fixes split apostrophes ("denny s" → "Denny's") only when sending data to the page. The raw catalog data is unchanged.

### 2. Cuisine / course
- `self.catalog` gets `courses` and `cuisines` (lists from pantry_pal_recipe_course_cuisine.csv, without `unclassified` / `general`).
- `serialize()` also returns `courses` and `cuisines`.
- `recommend()` accepts `cuisines` and `courses` (lists of strings) and keeps only recipes that overlap.
- New `GET /api/filters`: cuisine options (≥ 50 recipes), course options, and occasion options, each with counts.

### 3. Course images
- New `GET /images/<file>`: only serves simple file names like `main.jpg` from the `images/` folder (regex check; no folders or `..`).

### 4. "What's this meal for?" (8 options, used as filters)
- `self.catalog` gets `nutrition_values`, `n_steps`, `n_ingredients`, `categories` (set of ingredient categories; `poultry|beef|pork` is split), and `occasions` (which options each recipe fits, computed once at startup).
- Added `OCCASIONS`: quick, meat, vegetarian, vegan, nutritious, special, dessert, holiday (rules in the code and in CLAUDE.md).
- `recommend()` accepts `occasion` (string). Unknown values return 400.
- Differences from the team's QuickFits Word doc:
  - Vegan also excludes eggs.
  - Vegetarian / Vegan also check ingredient text with `MEAT_WORDS` (e.g. chicken broth, fish sauce, gelatin, which the category file does not tag as meat).
  - Holiday does not use "turkey"; added new year, lunar, diwali, moon cake, mid autumn, holiday, etc.
  - Carbs & cheese was removed (more than half of all recipes matched, so it did not filter anything).

### 5. Bonus ranking ("boost")
- Added `OCCASION_BOOSTS`. For vegetarian / vegan / nutritious / special, each "bonus" ingredient category a recipe has adds +0.05 to its ranking score, counting at most 3 categories (max +0.15). Top-10 model scores are usually within ~0.1–0.3 of each other, so this nudges the order without overriding taste.
- It only affects ranking and never removes recipes. The returned `predicted_rating` still comes from the model score alone.
- Results include a new `boost_categories` field; the frontend shows it as tags like "Has vegetables".

### 6. Removable "Your taste" tags
- The page shows taste tags (cuisine / course of the dishes rated 4–5 stars). Removing one sends `removed_tags` (list of cuisine/course values) to `POST /api/recommend`.
- Added `TAG_PENALTY = 0.1`: each removed tag a recipe has lowers its ranking score by 0.1. Re-ranking only, like the boost; recipes are never removed and the model is unchanged.

### 7. Two-level ingredient dropdown
- Added `self.ingredient_categories` and `GET /api/ingredient-categories`: 38 categories (excluding water_ice, non_food_item, unclassified), up to 150 ingredients each, sorted by number of recipes.

## API summary
| Method | Path | New / changed |
|---|---|---|
| GET | /api/menu | Changed: 28 recipes, plus `fixed`, `courses`, `cuisines` |
| GET | /api/filters | New |
| GET | /api/ingredient-categories | New |
| GET | /images/<file> | New |
| POST | /api/recommend | Changed: accepts `cuisines`, `courses`, `occasion`, `removed_tags`; results add `courses`, `cuisines`, `boost_categories` |

## Frontend summary (app.js / index.html)
- Page 1: 5 fixed dishes with course images and a "Show another dish" button.
- Page 2: Cuisine / Meal dropdowns, two-level ingredient dropdown, "What's this meal for?" buttons (clicking one refreshes picks immediately), course images and cuisine/course tags on cards, and a new no-results screen with tips based on the active filters.
- Recipe detail: a full page (step 3) instead of a pop-up, with a wide two-column layout (image left; title, time / calories / cuisine · course, and "Why it fits you" right), Ingredients and Steps cards, "← Back to your picks", and a "Was this a good pick for you?" Yes / No button (interaction only; nothing is stored on the server).

## What I tested
- The server starts normally; /api/menu returns 28 recipes (5 fixed).
- Filter combinations, e.g. asian + main + vegetarian + 45 min → 688 recipes; an unknown occasion → 400 error.
- Spot-checked Vegetarian results: no chicken / beef broth / bacon / gelatin / fish sauce.

## How to run it
1. Back up your current files first.
2. Copy `recommendation_server.py`, `app.js`, `index.html`, and the `images/` folder into the project root (the `dataset` link and `model/` stay the same).
3. Run `python3 recommendation_server.py` and open http://127.0.0.1:8000.

## Update 2026-12-04 (frontend only)
- Site renamed **Dishcovery**, with a small logo (images/logo.png).
- Removed the "what's in your kitchen" list and "Only recipes I can make right now". The page now sends `pantry_ids: []` and `complete: false`; the backend already accepts this, so **no backend or model change**.
- Must include / Avoid (both optional): type an ingredient, or pick a category then an ingredient.
- Cards show the ingredient count and a preview; the recipe page copies the full ingredient list; sort option "Fewest ingredients".
- Recipe steps are shown with each sentence capitalized (display only; the data is unchanged).
- Vegetarian / Vegan: `MEAT_WORDS` now also catches seafood and other meats (tuna, salmon, crab, clams, steak, lamb, duck, chorizo, …). Filter rule only; the model is unchanged.
- Diet labels audited on all recipes (12/4): Vegetarian also excludes hidden animal ingredients (Worcestershire, suet, consomme, dashi, Clamato, plain "roast", and stock/broth/bouillon not marked vegetable); Vegan also excludes honey, mayonnaise, marshmallows, milk/white/semisweet chocolate, caramel, butterscotch, cream liqueurs, creamed soups, egg noodles and any plain milk/cream/butter/cheese/egg (plant versions such as peanut butter, coconut milk, vegan mayo stay allowed); Meat lovers also counts meat the category file misses (spam, chicken liver, canned tuna, anchovies, beef ravioli), but not broth, gravy, drippings or lard. No recipe is both Meat lovers and Vegetarian/Vegan. Filter rules only; the model is unchanged.
- Other labels checked (12/4): Quick & easy skips recipes with 0 minutes (missing data); Nutritious now means a meal of 100–700 calories (no drinks, condiments or alcohol); Special occasion skips drinks and condiments; 14 non-food "recipes" (cleaners, play dough, pet treats, potpourri) are never recommended. The page shows "Time not listed" instead of "0 min". Filter rules only; the model is unchanged.
