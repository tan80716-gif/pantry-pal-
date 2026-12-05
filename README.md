# Dishcovery (formerly Pantry Pal)

A recipe recommender for BUS AN 517 (Final Project / Demo Day).
Users rate a few dishes, tell us what they're craving (optional must-include and avoid ingredients, cuisine, meal, time), and a matrix factorization model recommends recipes.

## Files
- `recommendation_server.py` – local Python server that loads the trained model and serves the API
- `index.html`, `app.js` – the web page

## How to run
The dataset (Food.com, from Kaggle) and the trained model are not in this repo because they are too large.
Put the dataset folder at `dataset/` and the model at `model/10_epoch_matrix_factorization.npz`, then run:

```
python3 recommendation_server.py
```

Open http://127.0.0.1:8000

## Latest update (2026-12-04)
See `CHANGES_EN.md` (English) or `改動清單_CHANGES.md` (Chinese) for the full change list.
