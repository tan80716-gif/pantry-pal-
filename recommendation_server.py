"""Local HTTP bridge between index.html and the trained recipe model."""
import argparse
import ast
import json
import re
from collections import Counter
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import numpy as np
import pandas as pd
from scipy import sparse
from sklearn.preprocessing import MultiLabelBinarizer, normalize

ROOT = Path(__file__).resolve().parent
MODEL_PATH = ROOT / 'model' / '10_epoch_matrix_factorization.npz'
DATASET_DIR = ROOT / 'dataset'

# First-page menu: five fixed recipes, then 23 popular backups (Food.com recipe ids).
FIXED_MENU_IDS = [32844, 2496, 90674, 52272, 32321]
BACKUP_MENU_IDS = [30081, 99476, 129926, 39087, 68955, 28148, 67256, 33919, 10744, 150863, 87782, 43509, 135350,
                   31128, 15411, 34382, 43023, 73166, 5170, 50719, 48760, 56103, 38298]


def pretty_name(name):
    """Display-only title: 'denny s style  french toast' -> "Denny's Style French Toast"."""
    text = ' '.join(str(name).split())
    text = re.sub(r"(?<=[A-Za-z]) s(?= |$)", "'s", text)
    return ' '.join(word[:1].upper() + word[1:] for word in text.split(' '))


SKIPPED_LABELS = {'', 'unclassified', 'general'}
LABEL_OVERRIDES = {'soup_stew': 'Soup & Stew'}


# "Browse by category" (pantry): categories left out, and nicer display names.
HIDDEN_INGREDIENT_CATEGORIES = {'water_ice', 'non_food_item', 'unclassified'}
CATEGORY_LABELS = {
    'spices_seasonings': 'Spices & seasonings', 'oils_fats': 'Oils & fats',
    'sugars_sweeteners': 'Sugars & sweeteners', 'nuts_seeds': 'Nuts & seeds',
    'vinegars_acids': 'Vinegars & acids', 'stocks_broths': 'Stocks & broths',
    'sauces_condiments': 'Sauces & condiments', 'grains_rice': 'Grains & rice',
    'pasta_noodles': 'Pasta & noodles', 'lamb_goat_game': 'Lamb, goat & game',
    'butter_margarine': 'Butter & margarine', 'milk_cream': 'Milk & cream',
    'chocolate_cocoa': 'Chocolate & cocoa', 'bread_bakery': 'Bread & bakery',
    'flour_baking_mix': 'Flour & baking mix', 'yogurt_cultured_dairy': 'Yogurt & cultured dairy',
    'pickled_fermented': 'Pickled & fermented', 'soups_prepared_foods': 'Soups & prepared foods',
    'thickeners_gelling': 'Thickeners & gelling', 'additives_supplements': 'Additives & supplements',
    'nonalcoholic_beverages': 'Non-alcoholic drinks', 'meat_alternatives': 'Meat alternatives',
    'leafy_greens': 'Leafy greens', 'baking_agents': 'Baking agents',
}
MAX_INGREDIENTS_PER_CATEGORY = 150


def split_labels(value):
    """'main|soup_stew|general' -> ['main', 'soup_stew'] (keeps order, drops blanks/duplicates)."""
    if not isinstance(value, str):
        return []
    labels = [label.strip() for label in value.split('|')]
    return list(dict.fromkeys(label for label in labels if label not in SKIPPED_LABELS))


def pretty_label(value):
    """'north_american' -> 'North American', 'southern_us' -> 'Southern US'."""
    if value in LABEL_OVERRIDES:
        return LABEL_OVERRIDES[value]
    return ' '.join('US' if word == 'us' else word[:1].upper() + word[1:]
                    for word in value.split('_'))


MEAT_CATEGORIES = frozenset({'beef', 'fish', 'lamb_goat_game', 'pork', 'poultry', 'shellfish'})
NON_VEGAN_CATEGORIES = MEAT_CATEGORIES | {'eggs', 'yogurt_cultured_dairy', 'butter_margarine',
                                          'milk_cream', 'cheese'}
# Ingredient words that mean a dish is not vegetarian even when the category file misses it
# (e.g. "chicken broth" is filed under stocks_broths, "fish sauce" under sauces).
MEAT_WORDS = re.compile(r'\b(chicken|beef|pork|ham|bacon|turkey|sausages?|anchov\w*|fish|shrimps?'
                        r'|gelatin|lard|prosciutto|pepperoni|salami|tuna|salmon|crab|lobsters?|clams?'
                        r'|oysters?|scallops?|mussels?|squid|octopus|sardines?|cod|tilapia|halibut|trout'
                        r'|prawns?|crawfish|steaks?|lamb|veal|venison|duck|chorizo|pancetta|meatballs?'
                        r'|hot dogs?|bratwursts?|kielbasa|spam|ground meat|mince)\b')


def has_meat_words(ingredients):
    return any(MEAT_WORDS.search(str(item).lower()) for item in ingredients)


# Food.com also holds a few non-food "recipes" (cleaners, play dough, pet treats, potpourri).
# They are never recommended. (Matched on the recipe name; "Polish" cuisine is not affected.)
NON_FOOD_NAME = re.compile(
    r'\b(all[- ]purpose cleaner|bathroom cleaner|floor cleaner|glass cleaner|window cleaner|cleaning'
    r'|detergent|play ?dough|playdough|soap|shampoo|potpourri|non[- ]food|dog treats?|dog biscuits?'
    r'|dog food|cat treats?|cat food|bath bombs?|bath salts?|lip balm|body scrub|soft scrub'
    r'|air freshener|bubble solution|finger paint)\b')
NON_FOOD_EXCEPTIONS = re.compile(r'\bpasta potpourri\b|\bhuman cat food\b')  # real dishes with joke names


def is_non_food_name(name):
    text = str(name).lower()
    return bool(NON_FOOD_NAME.search(text)) and not NON_FOOD_EXCEPTIONS.search(text)


NOT_A_MEAL_COURSES = {'drink', 'condiment'}


def first_course(r):
    return r['courses'][0] if len(r['courses']) else ''


# "Meat lovers" also counts meat the category file misses (spam, chicken liver, canned tuna,
# anchovies, beef ravioli...), but not flavourings: broth, stock, gravy, drippings, lard, sauces.
FLAVOURING_WORDS = re.compile(r'\b(broth|stock|bouillon|sauce|gelatin|seasoning|soup|flavou?red|flavou?r|base'
                              r'|paste|granules?|bits|imitation|vegetarian|vegan|meatless|substitute'
                              r'|drippings|gravy|consomm\w*|ramen|buns?|crackers|rice-a-roni|demi-glace|lard)\b')


def has_main_meat_words(ingredients):
    for item in ingredients:
        text = str(item).lower()
        if MEAT_WORDS.search(text) and not FLAVOURING_WORDS.search(text):
            return True
    return False


# Not vegetarian though rarely filed as meat: Worcestershire (anchovies), suet, consomme, dashi
# (bonito), Clamato (clam), a plain "roast"; and stock / broth / bouillon that does not say it is
# vegetable-based (recipes usually mean chicken or beef). "vegetarian/vegan ..." versions are fine.
HIDDEN_ANIMAL_WORDS = re.compile(r'\b(worcestershire|suet|consomm\w*|dashi|bonito|katsuobushi|clamato'
                                 r'|roast|fish sauce|oyster sauce)\b')
UNNAMED_STOCK = re.compile(r'\b(stock|broth|bouillon)\b')
PLANT_STOCK = re.compile(r'\b(vegetable|veggie|vegetarian|vegan|mushroom|miso|kombu|seaweed|no-chicken)\b')


def has_hidden_animal_words(ingredients):
    for item in ingredients:
        text = str(item).lower()
        if re.search(r'\b(vegetarian|vegan|meatless)\b', text):
            continue
        if HIDDEN_ANIMAL_WORDS.search(text):
            return True
        if UNNAMED_STOCK.search(text) and not PLANT_STOCK.search(text):
            return True
    return False


# Not vegan though often filed under other categories: honey, mayonnaise (egg), marshmallows
# (gelatin), milk/white chocolate and chips, caramel, butterscotch, cream liqueurs, creamed soups,
# egg noodles, and any plain milk / cream / butter / cheese / egg. Plant versions are removed first.
PLANT_ALTERNATIVES = re.compile(
    r'\b(vegan|dairy-free|non-dairy|nondairy|plant-based)\b[\w -]*'
    r'|\b(coconut|almond|soy|oat|rice|cashew|hemp)\s+(milk|cream|butter|cheese|yogurt|creamer)'
    r'|\b(peanut|almond|cashew|apple|sunflower|cocoa|shea|seed|nut|pumpkin|sesame)\s+butter'
    r'|\bbutter\s+(beans?|lettuce|bean)|\bcream of tartar|\bcream-style corn|\bcreamed corn')
NON_VEGAN_WORDS = re.compile(
    r'\b(honey|mayonnaise|mayo|marshmallows?|caramels?|butterscotch|white chocolate|milk chocolate'
    r'|chocolate chips?|chocolate chunks?|nutella|irish cream|baileys|egg noodles?|eggs?|ghee|whey'
    r'|casein|custard|meringue|buttermilk|cheeses?|milk|cream|butter|yogurt|yoghurt|gelatin)\b'
    r'|\bcream of (mushroom|chicken|celery|potato) soup')


# Chocolate that usually holds milk or butter: semisweet, plain "chocolate", syrups, frosting, M&M's, drink mixes.
# (Dark, bittersweet and unsweetened chocolate and cocoa are usually dairy-free and stay allowed.)
NON_VEGAN_CHOCOLATE = re.compile(r'\bsemi-?sweet\b|m&m|\bfrosting\b|\bdrink mix\b|\bchocolate syrup\b|^chocolate$')


def has_non_vegan_words(ingredients):
    for item in ingredients:
        text = str(item).lower().strip()
        if re.search(r'\b(vegan|dairy-free|non-dairy|nondairy|plant-based)\b', text):
            continue
        text = PLANT_ALTERNATIVES.sub(' ', text).strip()
        if NON_VEGAN_WORDS.search(text) or NON_VEGAN_CHOCOLATE.search(text):
            return True
    return False


HOLIDAY_PATTERN = re.compile(r'\b(christmas|xmas|thanksgiving|halloween|easter|valentine|new years?'
                             r'|lunar|diwali|moon ?cake|mid autumn|holiday)\b')


def is_nutritious(values):
    # values = nutrition list: [0] calories, [1] total fat PDV, [2] sugar PDV, [4] saturated fat PDV
    return (len(values) >= 5 and values[0] <= 700 and values[1] <= 30
            and values[2] <= 20 and values[4] <= 30)


# "Bonus" ingredient categories per option (from the team's QuickFits doc). They never remove a
# dish; they only move dishes that have them a little higher. Each matching category adds
# BOOST_PER_CATEGORY to the ranking score, counting at most BOOST_MAX_CATEGORIES categories, so the
# biggest bonus is +0.15 (top-10 model scores are usually within ~0.1-0.3 of each other).
OCCASION_BOOSTS = {
    'vegetarian': frozenset({'vegetables', 'legumes', 'leafy_greens', 'meat_alternatives', 'fruit',
                             'nuts_seeds', 'grains_rice'}),
    'vegan': frozenset({'vegetables', 'legumes', 'fruit', 'meat_alternatives', 'grains_rice'}),
    'nutritious': frozenset({'vegetables', 'grains_rice', 'poultry', 'fish', 'leafy_greens',
                             'fruit'}),
    'special': frozenset({'beef', 'shellfish', 'poultry', 'pork', 'lamb_goat_game', 'vegetables',
                          'alcohol'}),
}
BOOST_PER_CATEGORY = 0.05
BOOST_MAX_CATEGORIES = 3
# "Your taste" tags the user removed (cuisine or course values, e.g. 'italian', 'main').
# Each removed tag a recipe has lowers its ranking score by TAG_PENALTY. Like the bonus above,
# this only re-orders the model's results; it never removes recipes or changes the model.
TAG_PENALTY = 0.1


# "What's this meal for?" options, in display order. Each rule gets one recipe row (a dict).
OCCASIONS = {
    'quick': {'label': 'Quick & easy',
              'description': 'Ready in 30 minutes or less, with few steps and ingredients.',
              'rule': lambda r: (0 < r['minutes'] <= 30 and r['n_steps'] <= 10
                                 and r['n_ingredients'] <= 15
                                 and not {'main', 'lunch'}.isdisjoint(r['courses']))},
    'meat': {'label': 'Meat lovers',
             'description': 'Dishes built around beef, pork, poultry, lamb, fish or shellfish.',
             'rule': lambda r: (not MEAT_CATEGORIES.isdisjoint(r['categories'])
                                or has_main_meat_words(r['ingredients']))},
    'vegetarian': {'label': 'Vegetarian',
                   'description': 'No meat, poultry, fish or shellfish.',
                   'rule': lambda r: (MEAT_CATEGORIES.isdisjoint(r['categories'])
                                     and not has_meat_words(r['ingredients'])
                                     and not has_hidden_animal_words(r['ingredients']))},
    'vegan': {'label': 'Vegan',
              'description': 'No meat, fish, eggs or dairy.',
              'rule': lambda r: (NON_VEGAN_CATEGORIES.isdisjoint(r['categories'])
                                and not has_meat_words(r['ingredients'])
                                and not has_hidden_animal_words(r['ingredients'])
                                and not has_non_vegan_words(r['ingredients']))},
    'nutritious': {'label': 'Nutritious',
                   'description': 'Lighter meals: 100 to 700 calories, with moderate fat and sugar.',
                   'rule': lambda r: (is_nutritious(r['nutrition_values'])
                                      and len(r['nutrition_values']) > 0 and r['nutrition_values'][0] >= 100
                                      and first_course(r) not in NOT_A_MEAL_COURSES
                                      and 'alcohol' not in r['categories'])},
    'special': {'label': 'Special occasion',
                'description': 'Bigger dishes worth the extra time for a celebration.',
                'rule': lambda r: (r['minutes'] >= 60 and r['n_steps'] >= 10
                                   and first_course(r) not in NOT_A_MEAL_COURSES)},
    'dessert': {'label': 'Dessert',
                'description': 'Sweet treats and desserts.',
                'rule': lambda r: 'dessert' in r['courses']},
    'holiday': {'label': 'Holiday',
                'description': 'Festive dishes for Christmas, Thanksgiving, New Year and more.',
                'rule': lambda r: bool(HOLIDAY_PATTERN.search(str(r['name']).lower()))},
}


def parse_list(value):
    if not isinstance(value, str):
        return []
    parsed = ast.literal_eval(value)
    return parsed if isinstance(parsed, list) else []


def build_metadata_features(recipes, categories, metadata, n_recipes):
    """Match matrix.ipynb: deduplicate labels, align to Q, normalize jointly."""
    def labels(value):
        if pd.isna(value):
            return []
        return [label.strip() for label in str(value).split('|')
                if label.strip() and label.strip() != 'unclassified']

    category_lookup = dict(zip(categories.ingredient_id,
                               categories.category_label.map(labels)))
    joined = recipes.merge(metadata, left_on='id', right_on='recipe_id',
                           how='left', validate='one_to_one')
    features = []
    for row in joined.itertuples(index=False):
        entries = {f'category:{label}' for ingredient in row.ingredient_ids
                   for label in category_lookup.get(ingredient, [])}
        entries.update(f'course:{label}' for label in labels(row.course_type))
        entries.update(f'cuisine:{label}' for label in labels(row.cuisine_style))
        features.append(sorted(entries))
    encoder = MultiLabelBinarizer(sparse_output=True)
    encoded = encoder.fit_transform(features).astype(np.float64).tocoo()
    indices = joined.i.to_numpy(dtype=np.int64)
    matrix = sparse.csr_matrix(
        (encoded.data, (indices[encoded.row], encoded.col)),
        shape=(n_recipes, len(encoder.classes_)))
    if matrix.shape[1]:
        matrix = normalize(matrix, norm='l2', axis=1)
    return matrix


class RecipeRecommender:
    def __init__(self, model_path=MODEL_PATH, dataset_dir=DATASET_DIR):
        with np.load(model_path, allow_pickle=False) as saved:
            self.Q = saved['Q'].astype(np.float64)
            self.recipe_bias = saved['recipe_bias'].astype(np.float64)
            self.global_mean = float(saved['global_mean'])
            trained = saved['trained_recipes']
        pp = pd.read_csv(dataset_dir / 'PP_recipes.csv', usecols=['id', 'i', 'ingredient_ids'])
        raw = pd.read_csv(dataset_dir / 'RAW_recipes.csv', usecols=[
            'id', 'name', 'minutes', 'ingredients', 'steps', 'nutrition',
        ])
        interactions = pd.read_csv(dataset_dir / 'interactions_train.csv', usecols=['i', 'rating'])
        counts = (interactions.loc[interactions.rating.between(1, 5), 'i']
                  .value_counts().rename_axis('i').reset_index(name='n_ratings'))
        catalog = pp.merge(raw, on='id', validate='one_to_one').merge(
            counts, on='i', validate='one_to_one')
        catalog = catalog.loc[catalog.i.isin(trained)].copy()
        catalog = catalog.loc[catalog.minutes.ge(0) & catalog.name.notna()].copy()
        catalog['ingredients'] = catalog.ingredients.map(parse_list)
        catalog['ingredient_ids'] = catalog.ingredient_ids.map(lambda s: frozenset(parse_list(s)))
        catalog['steps'] = catalog.steps.map(parse_list)
        catalog['calories'] = catalog.nutrition.map(lambda s: float(parse_list(s)[0]))
        # Keep the nutrition numbers as a list before dropping the text column (used by "Nutritious").
        catalog['nutrition_values'] = catalog.nutrition.map(
            lambda s: [float(value) for value in parse_list(s)])
        catalog['n_steps'] = catalog.steps.map(len)
        catalog['n_ingredients'] = catalog.ingredients.map(len)
        self.catalog = catalog.drop(columns='nutrition').reset_index(drop=True)
        categories = pd.read_csv(dataset_dir / 'pantry_pal_ingredient_categories.csv',
                                 usecols=['ingredient_id', 'category_label'])
        metadata = pd.read_csv(dataset_dir / 'pantry_pal_recipe_course_cuisine.csv',
                               usecols=['recipe_id', 'course_type', 'cuisine_style'])
        # Display/filter labels per recipe; recipes missing from the CSV get empty lists.
        course_map = dict(zip(metadata.recipe_id, metadata.course_type.map(split_labels)))
        cuisine_map = dict(zip(metadata.recipe_id, metadata.cuisine_style.map(split_labels)))
        self.catalog['courses'] = self.catalog.id.map(lambda rid: course_map.get(rid, []))
        self.catalog['cuisines'] = self.catalog.id.map(lambda rid: cuisine_map.get(rid, []))
        # Ingredient categories per recipe ('poultry|beef|pork' is split into three labels).
        category_lookup = {}
        for ingredient_id, label_text in zip(categories.ingredient_id, categories.category_label):
            category_lookup[int(ingredient_id)] = frozenset(
                label.strip() for label in str(label_text).split('|') if label.strip())
        self.catalog['categories'] = self.catalog.ingredient_ids.map(
            lambda ids: frozenset(label for ingredient in ids
                                  for label in category_lookup.get(ingredient, ())))
        # Work out once, at startup, which "What's this meal for?" options each recipe fits.
        rule_columns = ['name', 'minutes', 'n_steps', 'n_ingredients', 'courses', 'categories',
                        'nutrition_values', 'ingredients']
        self.catalog['occasions'] = [
            frozenset(key for key, option in OCCASIONS.items() if option['rule'](row))
            for row in self.catalog[rule_columns].to_dict('records')]
        course_counts = Counter(label for labels in self.catalog.courses for label in labels)
        cuisine_counts = Counter(label for labels in self.catalog.cuisines for label in labels)
        occasion_counts = Counter(key for keys in self.catalog.occasions for key in keys)
        self.filter_options = {
            'cuisines': [{'value': value, 'label': pretty_label(value), 'count': count}
                         for value, count in cuisine_counts.most_common() if count >= 50],
            'courses': [{'value': value, 'label': pretty_label(value), 'count': count}
                        for value, count in course_counts.most_common()],
            'occasions': [{'value': key, 'label': option['label'],
                           'description': option['description'], 'count': occasion_counts[key]}
                          for key, option in OCCASIONS.items()],
        }
        # Use every PP recipe for a consistent metadata vocabulary and Q alignment.
        feature_recipes = pp.copy()
        feature_recipes['ingredient_ids'] = feature_recipes.ingredient_ids.map(parse_list)
        self.F = build_metadata_features(feature_recipes, categories, metadata, len(self.Q))
        # This local dataset mapping supplies readable canonical names for PP IDs.
        ingredient_map = pd.read_pickle(dataset_dir / 'ingr_map.pkl')
        names = ingredient_map[['id', 'replaced']].drop_duplicates('id')
        self.ingredient_names = dict(zip(names.id.astype(int), names.replaced.astype(str)))
        counts_by_id = Counter(ingredient for ids in self.catalog.ingredient_ids for ingredient in ids)
        self.ingredient_options = [
            {'id': int(index), 'name': self.ingredient_names[index], 'recipes': count}
            for index, count in counts_by_id.most_common()
        ]
        # "Browse by category": only ingredients the catalog really uses (ingredient_options,
        # already sorted by recipes, most first). An ingredient can sit in several categories.
        grouped = {}
        for item in self.ingredient_options:
            for label in category_lookup.get(item['id'], ()):
                if label not in HIDDEN_INGREDIENT_CATEGORIES:
                    grouped.setdefault(label, []).append(item)
        ordered = sorted(grouped.items(),
                         key=lambda pair: (-sum(item['recipes'] for item in pair[1]), pair[0]))
        self.ingredient_categories = [
            {'value': label, 'label': CATEGORY_LABELS.get(label, pretty_label(label)),
             'ingredients': items[:MAX_INGREDIENTS_PER_CATEGORY]}
            for label, items in ordered]
        indices = self.catalog.i.to_numpy(dtype=np.int64)
        if not (np.isfinite(self.Q[indices]).all()
                and np.isfinite(self.recipe_bias[indices]).all()
                and np.isfinite(self.global_mean)):
            raise ValueError('The model contains non-finite parameters.')
        by_id = self.catalog.set_index('id', drop=False)
        menu_rows = []
        for recipe_id, fixed in ([(rid, True) for rid in FIXED_MENU_IDS]
                                 + [(rid, False) for rid in BACKUP_MENU_IDS]):
            if recipe_id not in by_id.index:
                print(f'Warning: menu recipe {recipe_id} is not in the trained catalog; skipped.',
                      flush=True)
                continue
            row = by_id.loc[recipe_id].copy()
            row['fixed'] = fixed
            menu_rows.append(row)
        self.menu = pd.DataFrame(menu_rows).reset_index(drop=True)
        if len(self.menu) == 0 or self.menu.fixed.sum() < 5:
            raise ValueError('All five fixed menu recipes must be in the trained catalog.')

    @staticmethod
    def serialize(row):
        return {
            'id': int(row['id']), 'i': int(row['i']), 'name': pretty_name(row['name']),
            'minutes': float(row['minutes']), 'ingredients': list(row['ingredients']),
            'steps': list(row['steps']), 'n_ratings': int(row['n_ratings']),
            'calories': float(row['calories']) if np.isfinite(row['calories']) else None,
            'courses': [str(label) for label in row['courses']],
            'cuisines': [str(label) for label in row['cuisines']],
        }

    def get_menu(self):
        return [{**self.serialize(row), 'fixed': bool(row['fixed'])}
                for _, row in self.menu.iterrows()]

    def search_ingredients(self, query):
        query = query.strip().casefold()
        options = [item for item in self.ingredient_options if query in item['name'].casefold()]
        options.sort(key=lambda item: (
            item['name'].casefold() != query,
            not item['name'].casefold().startswith(query), -item['recipes'], item['name']))
        return options[:40]

    def ingredient_selection(self, payload, key):
        values = payload.get(key, [])
        if not isinstance(values, list) or len(values) > 300:
            raise ValueError('Select ingredients from the dropdown.')
        if any(type(value) is not int or value not in self.ingredient_names for value in values):
            raise ValueError('Unknown ingredient selection. Choose a dataset ingredient.')
        return set(values)

    @staticmethod
    def label_selection(payload, key):
        values = payload.get(key)
        if values is None:
            return set()
        if (not isinstance(values, list) or len(values) > 100
                or any(not isinstance(value, str) for value in values)):
            raise ValueError(f'{key} must be a list of text values.')
        return set(values)

    def recommend(self, payload):
        ratings = payload.get('ratings')
        allowed = set(self.menu.i.astype(int))
        if not isinstance(ratings, dict) or not 1 <= len(ratings) <= 5:
            raise ValueError('Rate at least one of the five recipes.')
        indices, values = [], []
        for key, rating in ratings.items():
            try:
                index = int(key)
            except (TypeError, ValueError):
                raise ValueError('Invalid recipe index.') from None
            if index not in allowed or type(rating) not in (int, float) or rating not in (1, 2, 3, 4, 5):
                raise ValueError('Use menu recipes and ratings from 1 to 5.')
            indices.append(index)
            values.append(rating)
        if len(set(indices)) != len(indices):
            raise ValueError('Duplicate recipe indices.')
        # Regularized least squares fits this user only; saved parameters stay fixed.
        indices = np.asarray(indices, dtype=np.int64)
        X = sparse.hstack([sparse.csr_matrix(self.Q[indices]),
                           .5 * self.F[indices],
                           sparse.csr_matrix(np.ones((len(indices), 1)))], format='csr')
        target = np.asarray(values) - self.global_mean - self.recipe_bias[indices]
        # Solve in rated-recipe space (at most five rows), as in the notebook.
        alpha = np.linalg.solve((X @ X.T).toarray() + .1 * np.eye(len(indices)), target)
        parameters = np.asarray(X.T @ alpha).ravel()

        minutes = payload.get('max_minutes', 60)
        calories = payload.get('max_calories')
        if type(minutes) not in (int, float) or not np.isfinite(minutes) or minutes <= 0:
            raise ValueError('Maximum cooking time must be positive.')
        if calories is not None and (type(calories) not in (int, float)
                                    or not np.isfinite(calories) or calories <= 0):
            raise ValueError('Maximum calories must be positive or blank.')
        pantry = self.ingredient_selection(payload, 'pantry_ids')
        required = self.ingredient_selection(payload, 'required_ids')
        excluded = self.ingredient_selection(payload, 'excluded_ids')
        if required & excluded:
            raise ValueError('An ingredient cannot be both required and excluded.')
        wanted_cuisines = self.label_selection(payload, 'cuisines')
        wanted_courses = self.label_selection(payload, 'courses')
        removed_tags = self.label_selection(payload, 'removed_tags')
        occasion = payload.get('occasion')
        if occasion in (None, ''):
            occasion = None
        elif not isinstance(occasion, str) or occasion not in OCCASIONS:
            raise ValueError('Unknown "What\'s this meal for?" option.')
        candidates = self.catalog.loc[
            ~self.catalog.i.isin(indices) & self.catalog.minutes.le(minutes)
        ].copy()
        if calories is not None:
            candidates = candidates.loc[candidates.calories.le(calories)].copy()
        if excluded:
            keep = candidates.ingredient_ids.map(lambda ids: not bool(ids & excluded))
            candidates = candidates.loc[keep].copy()
        if required:
            candidates = candidates.loc[
                candidates.ingredient_ids.map(lambda ids: required.issubset(ids))
            ].copy()
        if wanted_cuisines:
            candidates = candidates.loc[
                candidates.cuisines.map(lambda labels: not wanted_cuisines.isdisjoint(labels))
            ].copy()
        if wanted_courses:
            candidates = candidates.loc[
                candidates.courses.map(lambda labels: not wanted_courses.isdisjoint(labels))
            ].copy()
        if payload.get('complete') and not pantry:
            raise ValueError('Enter pantry ingredients before selecting pantry-only recipes.')
        candidates['missing'] = candidates.ingredient_ids.map(
            lambda ids: [self.ingredient_names[index] for index in sorted(ids - pantry)])
        candidates['ingredient_count'] = candidates.ingredient_ids.map(len)
        if payload.get('complete'):
            candidates = candidates.loc[candidates.missing.map(len).eq(0)].copy()
        candidates = candidates.loc[~candidates.name.map(is_non_food_name)].copy()  # cleaners, pet food...
        if occasion:
            candidates = candidates.loc[
                candidates.occasions.map(lambda keys: occasion in keys)].copy()
        if candidates.empty:
            # Nothing fits the filters: the page shows its no-results screen.
            return {'recipes': [], 'matched': 0}
        ids = candidates.i.to_numpy(dtype=np.int64)
        k = self.Q.shape[1]
        candidates['score'] = (self.global_mean + self.recipe_bias[ids] + parameters[-1]
                               + self.Q[ids] @ parameters[:k]
                               + np.asarray(.5 * self.F[ids] @ parameters[k:-1]).ravel())
        # Ranking score = model score + small bonus for the chosen option's bonus categories.
        # predicted_rating below still comes from the model score alone.
        boost_categories = OCCASION_BOOSTS.get(occasion, frozenset())
        candidates['boost'] = candidates.categories.map(
            lambda labels: BOOST_PER_CATEGORY * min(len(labels & boost_categories),
                                                    BOOST_MAX_CATEGORIES))
        candidates['penalty'] = 0.0
        if removed_tags:
            candidates['penalty'] = [
                TAG_PENALTY * len(removed_tags & (set(cuisines) | set(courses)))
                for cuisines, courses in zip(candidates.cuisines, candidates.courses)]
        candidates['rank_score'] = (candidates.score + candidates.boost.astype(float)
                                    - candidates.penalty.astype(float))
        results = []
        for _, row in candidates.nlargest(10, 'rank_score').iterrows():
            result = self.serialize(row)
            result.update(predicted_rating=float(np.clip(row['score'], 1, 5)),
                          score=float(row['score']), missing=list(row['missing']),
                          ingredient_count=int(row['ingredient_count']),
                          boost_categories=sorted(row['categories'] & boost_categories))
            results.append(result)
        return {'recipes': results, 'matched': len(candidates)}


def make_handler(recommender):
    class Handler(BaseHTTPRequestHandler):
        def respond(self, status, data, content_type='application/json; charset=utf-8'):
            if isinstance(data, (dict, list)):
                data = json.dumps(data, allow_nan=False).encode('utf-8')
            self.send_response(status)
            self.send_header('Content-Type', content_type)
            self.send_header('Content-Length', str(len(data)))
            self.send_header('Cache-Control', 'no-store')
            self.send_header('X-Content-Type-Options', 'nosniff')
            self.end_headers()
            self.wfile.write(data)

        def do_GET(self):
            route = urlparse(self.path).path
            if route == '/api/menu':
                self.respond(200, {'recipes': recommender.get_menu(), 'model': MODEL_PATH.name})
            elif route == '/api/filters':
                self.respond(200, recommender.filter_options)
            elif route == '/api/ingredient-categories':
                self.respond(200, {'categories': recommender.ingredient_categories})
            elif route == '/api/ingredients':
                query = parse_qs(urlparse(self.path).query).get('q', [''])[0]
                self.respond(200, {'ingredients': recommender.search_ingredients(query)})
            elif route.startswith('/images/'):
                # Course pictures: only simple file names like main.jpg (no folders, no '..').
                name = route[len('/images/'):]
                match = re.fullmatch(r'[A-Za-z0-9_-]+\.(jpg|png)', name)
                path = ROOT / 'images' / name
                if match and path.is_file():
                    mime = 'image/jpeg' if match.group(1) == 'jpg' else 'image/png'
                    self.respond(200, path.read_bytes(), mime)
                else:
                    self.respond(404, {'error': 'Not found.'})
            elif route in ('/', '/index.html', '/app.js'):
                name = 'app.js' if route == '/app.js' else 'index.html'
                mime = 'text/javascript' if name.endswith('.js') else 'text/html'
                self.respond(200, (ROOT / name).read_bytes(), mime + '; charset=utf-8')
            else:
                self.respond(404, {'error': 'Not found.'})

        def do_POST(self):
            if urlparse(self.path).path != '/api/recommend':
                self.respond(404, {'error': 'Not found.'})
                return
            try:
                size = int(self.headers.get('Content-Length', '0'))
                if not 0 < size <= 65536:
                    raise ValueError('Invalid request size.')
                payload = json.loads(self.rfile.read(size))
                if not isinstance(payload, dict):
                    raise ValueError('Expected a JSON object.')
                self.respond(200, recommender.recommend(payload))
            except (ValueError, TypeError) as error:
                self.respond(400, {'error': str(error)})
            except Exception:
                self.log_error('Recommendation failed')
                self.respond(500, {'error': 'Could not generate recommendations.'})
    return Handler


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--port', type=int, default=8000)
    args = parser.parse_args()
    print(f'Loading {MODEL_PATH.name} ...', flush=True)
    recommender = RecipeRecommender()
    server = ThreadingHTTPServer(('127.0.0.1', args.port), make_handler(recommender))
    print(f'Pantry Pal: http://127.0.0.1:{args.port}', flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
