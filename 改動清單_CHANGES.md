# Pantry Pal 後端改動清單（給 Jay 檢查）
日期：2026-11-29　修改者：Charlene（UI/UX）

## 這個資料夾裡有什麼
| 檔案 | 說明 |
|---|---|
| `recommendation_server.py` | 改好的完整後端 |
| `recommendation_server.diff` | 跟原本 GitHub 版本（`recommendation_server_BEFORE_RANDOM.py`）的逐行比對 |
| `app.js`、`index.html` | 改好的完整前端檔案 |
| `app.js.diff`、`index.html.diff` | 前端改動的比對（參考用，跟原始版本比） |
| `images/` | 14 張 course 插畫（main.jpg、dessert.jpg…、unclassified.jpg），要放在專案根目錄、跟 index.html 同一層 |

## 沒有動到的東西
- **模型完全沒動**：.npz、訓練程式、Q / P / bias、分數公式、ridge 擬合使用者向量的方式都一樣。
- 所有新功能都是「伺服器啟動時在 self.catalog 加欄位」＋「推薦時多一道篩選」，**不需要重新訓練**。
- 原本的 API 欄位都還在，只是多了新欄位。

## 改動內容（照做的順序）

### 1. 第一頁：固定 5 道 + 候補 23 道
- 新增 `FIXED_MENU_IDS`（5 道，course 和 cuisine 都不同）與 `BACKUP_MENU_IDS`（23 道熱門菜）。
- `self.menu` 原本是「10–60 分鐘、評分數前 5 名」，改成這 28 道（多一欄 `fixed`）。不在已訓練 catalog 裡的 id 會印警告並跳過。
- `GET /api/menu` 每道菜多回傳 `fixed: true/false`。前端顯示固定 5 道，按「Show another dish」從候補隨機換。
- `recommend()` 的 `allowed` 仍然是 `self.menu.i`，所以 28 道都能被評分；評分數量限制維持 1–5。
- 新增 `pretty_name()`：只在回傳給網頁時把菜名轉成首字大寫、修正 "denny s" → "Denny's"（catalog 原始資料不變）。

### 2. Cuisine / Course
- `self.catalog` 新增 `courses`、`cuisines`（list，來源 pantry_pal_recipe_course_cuisine.csv，去掉 unclassified / general）。
- `serialize()` 多回傳 `courses`、`cuisines`。
- `recommend()` 接受 `cuisines`、`courses`（list of str），有值就只留下有交集的菜。
- 新增 `GET /api/filters`：回傳 cuisine（≥ 50 道）、course、occasion 選項與道數。

### 3. Course 圖片
- 新增 `GET /images/<檔名>`：只允許 `images/` 資料夾裡、像 `main.jpg` 這種單純檔名（regex 檢查，不能有資料夾或 `..`）。

### 4. What's this meal for?（8 個選項，篩選用）
- `self.catalog` 新增 `nutrition_values`、`n_steps`、`n_ingredients`、`categories`（食材類別 set，`poultry|beef|pork` 會拆開）、`occasions`（啟動時算好每道菜符合哪些選項）。
- 新增 `OCCASIONS`：quick、meat、vegetarian、vegan、nutritious、special、dessert、holiday（規則見程式碼與 CLAUDE.md）。
- `recommend()` 接受 `occasion`（字串），不認識的值回 400。
- 跟組員 Word 檔不同的地方：
  - Vegan 也排除 eggs。
  - Vegetarian / Vegan 另外用 `MEAT_WORDS` 檢查食材文字（例如 chicken broth、fish sauce、gelatin，分類檔沒把它們歸成肉）。
  - Holiday 不用 turkey，另加 new year、lunar、diwali、moon cake、mid autumn、holiday 等字。
  - Carbs & cheese 刪除（超過一半的菜都符合，沒有篩選效果）。
  - 加分排序（11/29 加）：`OCCASION_BOOSTS`。選 vegetarian / vegan / nutritious / special 時，菜裡每有一個「加分類別」，排序分數 +0.05，最多算 3 個（最多 +0.15）。只影響排序，不會刪菜；回傳的 predicted_rating 仍是模型原始分數。結果多回傳 `boost_categories`，前端顯示成「Has vegetables」之類的標籤。

### 5. 可以移除的「Your taste」標籤
- 網頁依使用者給 4–5 顆星的菜，顯示風格／類型標籤。按 × 移除後，會把 `removed_tags`（風格或類型的值）送到 `POST /api/recommend`。
- 新增 `TAG_PENALTY = 0.1`：菜每符合一個被移除的標籤，排序分數 −0.1。只影響排序（跟加分排序一樣），不刪菜、不動模型。

### 6. 食材兩層下拉
- 新增 `self.ingredient_categories` 與 `GET /api/ingredient-categories`：38 個類別（不含 water_ice、non_food_item、unclassified），每類最多 150 個食材，依使用道數排序。

## 新 API 一覽
| 方法 | 路徑 | 新增 / 修改 |
|---|---|---|
| GET | /api/menu | 修改：28 道、多 `fixed`、`courses`、`cuisines` |
| GET | /api/filters | 新增 |
| GET | /api/ingredient-categories | 新增 |
| GET | /images/<file> | 新增 |
| POST | /api/recommend | 修改：可多帶 `cuisines`、`courses`、`occasion`、`removed_tags`；回傳的菜多 `courses`、`cuisines` |

## 前端摘要（app.js / index.html）
- 頁首、第一頁、第二頁照設計圖 v3 重做；食譜詳細頁改成完整的第三頁（不是跳出視窗）；Your taste 標籤可移除；頁尾簡化成「Recipes come from Food.com. Reset」。

## 我測過的
- 伺服器能正常啟動，/api/menu 回傳 28 道（5 道 fixed）。
- 篩選組合測試，例如 asian + main + vegetarian + 45 分鐘 → 688 道；不認識的 occasion → 400 錯誤。
- Vegetarian 結果抽查：沒有 chicken / beef broth / bacon / gelatin / fish sauce。

## 怎麼跑
1. 先備份你原本的檔案。
2. 把 `recommendation_server.py`、`app.js`、`index.html` 和 `images/` 資料夾複製到專案根目錄（`dataset` 連結和 `model/` 不用動）。
3. 執行 `python3 recommendation_server.py`，打開 http://127.0.0.1:8000。

## 12/4 更新（只改前端）
- 網站改名 **Dishcovery**，加上小圖示（images/logo.png）。
- 拿掉「家裡有的食材」和「Only recipes I can make right now」。網頁改送 `pantry_ids: []`、`complete: false`，後端本來就接受，所以**後端和模型都沒改**。
- Must include / Avoid（都是選填）：可以打字，也可以先選類別再選食材。
- 卡片改成顯示食材數量和預覽；食譜頁複製全部食材；排序新增「Fewest ingredients」。
- 食譜步驟顯示時每句開頭大寫（只改顯示，資料不變）。
- Vegetarian / Vegan：`MEAT_WORDS` 補上海鮮和其他肉類（tuna、salmon、crab、clam、steak、lamb、duck、chorizo…）。只改篩選規則，模型沒動。
- 飲食標籤全面檢查（12/4）：Vegetarian 另外排除隱藏的動物性食材（伍斯特醬、牛油、清湯、柴魚高湯、蛤蜊汁、單寫 roast，以及沒寫是蔬菜的 stock/broth/bouillon）；Vegan 另外排除蜂蜜、美乃滋、棉花糖、牛奶／白／半甜巧克力、焦糖、奶油糖、奶酒、奶油濃湯、蛋麵，以及單純的 milk/cream/butter/cheese/egg（花生醬、椰奶、純素美乃滋等植物性版本不受影響）；Meat lovers 也算入分類檔漏掉的肉（spam、雞肝、罐頭鮪魚、鯷魚、牛肉餛飩），但高湯、肉汁、豬油不算。沒有任何一道菜同時是 Meat lovers 和 Vegetarian/Vegan。只改篩選規則，模型沒動。
- 其他標籤檢查（12/4）：Quick & easy 排除時間為 0 的菜（資料缺漏）；Nutritious 改成 100–700 大卡的一餐（不含飲料、醬料、酒類）；Special occasion 排除飲料和醬料；14 道非食物的「食譜」（清潔劑、黏土、寵物零食、香氛包）不會被推薦。網頁上時間為 0 的菜顯示「Time not listed」。只改篩選規則，模型沒動。
