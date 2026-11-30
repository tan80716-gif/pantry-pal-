"""Local HTTP bridge between index.html and the trained recipe model."""
import argparse
import ast
import json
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
        self.catalog = catalog.drop(columns='nutrition').reset_index(drop=True)
        categories = pd.read_csv(dataset_dir / 'pantry_pal_ingredient_categories.csv',
                                 usecols=['ingredient_id', 'category_label'])
        metadata = pd.read_csv(dataset_dir / 'pantry_pal_recipe_course_cuisine.csv',
                               usecols=['recipe_id', 'course_type', 'cuisine_style'])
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
        indices = self.catalog.i.to_numpy(dtype=np.int64)
        if not (np.isfinite(self.Q[indices]).all()
                and np.isfinite(self.recipe_bias[indices]).all()
                and np.isfinite(self.global_mean)):
            raise ValueError('The model contains non-finite parameters.')
        self.menu = (self.catalog.loc[self.catalog.minutes.between(10, 60)]
                     .sort_values(['n_ratings', 'i'], ascending=[False, True]).head(5))
        if len(self.menu) < 5:
            raise ValueError('Five trained recipes taking 10–60 minutes are required.')

    @staticmethod
    def serialize(row):
        return {
            'id': int(row['id']), 'i': int(row['i']), 'name': str(row['name']),
            'minutes': float(row['minutes']), 'ingredients': list(row['ingredients']),
            'steps': list(row['steps']), 'n_ratings': int(row['n_ratings']),
            'calories': float(row['calories']) if np.isfinite(row['calories']) else None,
        }

    def get_menu(self):
        return [self.serialize(row) for _, row in self.menu.iterrows()]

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
        if payload.get('complete') and not pantry:
            raise ValueError('Enter pantry ingredients before selecting pantry-only recipes.')
        candidates['missing'] = candidates.ingredient_ids.map(
            lambda ids: [self.ingredient_names[index] for index in sorted(ids - pantry)])
        candidates['ingredient_count'] = candidates.ingredient_ids.map(len)
        if payload.get('complete'):
            candidates = candidates.loc[candidates.missing.map(len).eq(0)].copy()
        ids = candidates.i.to_numpy(dtype=np.int64)
        k = self.Q.shape[1]
        candidates['score'] = (self.global_mean + self.recipe_bias[ids] + parameters[-1]
                               + self.Q[ids] @ parameters[:k]
                               + np.asarray(.5 * self.F[ids] @ parameters[k:-1]).ravel())
        results = []
        for _, row in candidates.nlargest(10, 'score').iterrows():
            result = self.serialize(row)
            result.update(predicted_rating=float(np.clip(row['score'], 1, 5)),
                          score=float(row['score']), missing=list(row['missing']),
                          ingredient_count=int(row['ingredient_count']))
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
            elif route == '/api/ingredients':
                query = parse_qs(urlparse(self.path).query).get('q', [''])[0]
                self.respond(200, {'ingredients': recommender.search_ingredients(query)})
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
