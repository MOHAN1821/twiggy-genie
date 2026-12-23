# Partner restaurant menus (real data only)

Use this to add restaurants that have agreed to list on Twiggy — for example in **Visakhapatnam**, which has no
restaurants in the public dataset. Never invent restaurants, dishes or prices.

1. Copy `TEMPLATE.csv` to e.g. `visakhapatnam.csv` and fill **one row per dish** with the restaurant's real menu:
   - `restaurant_name`, `city` (one of the served cities), `locality` (area, e.g. MVP Colony)
   - `dish_name`, `category` (menu section), `price` (₹), `veg_nonveg` (`veg` / `nonveg` / `egg`)
   - optional: `restaurant_rating`, `opening_hours` (e.g. `10:00-23:00`), `spice_level` (0–3),
     `allergens` (e.g. `dairy;gluten;peanuts`), `prep_time_minutes`, `is_jain` (`yes`/`no`), `in_stock` (`yes`/`no`)
   - Missing spice / allergen data is inferred from the dish name and marked *inferred*; unknown allergens are
     treated as **unverified**, never as safe.
2. Import (adds/updates only these restaurants; nothing else is deleted):
   ```bash
   npm run partners:import -- --in data/partners/visakhapatnam.csv --dry-run   # check the report first
   npm run partners:import -- --in data/partners/visakhapatnam.csv
   npm run cities:verify
   ```
