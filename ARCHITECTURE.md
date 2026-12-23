# Twiggy + Genie — Architecture

## 1. System overview

```mermaid
flowchart LR
  subgraph Clients
    UI[Genie web app<br/>React + Vite + Tailwind]
    EXT[External MCP clients<br/>Claude Desktop · Cursor · MCP Inspector]
    EVAL[Evaluation harness<br/>evaluation/run-eval.ts]
  end
  subgraph Server[Node.js · Express · TypeScript — single process]
    REST[/REST API /api/*/]
    MCP[/MCP server /mcp<br/>official SDK · Streamable HTTP/]
    GENIE[Genie agent<br/>Gemini provider · rule-based provider]
    RUNNER[Traced tool runner<br/>+ place_order gate]
    TOOLS[[8 commerce tools<br/>mcp-server/src/tools.ts<br/>zod input + output schemas]]
    SVC[Services<br/>catalog · cart · order · auth]
    GUARD[Guardrails<br/>diet · Jain · allergens · budget]
    SIM[Order lifecycle simulator]
  end
  DB[(MongoDB Atlas<br/>replica set)]
  GEM[(Gemini API)]

  UI -- JWT --> REST
  UI -- SSE /api/genie/chat --> GENIE
  EXT -- Bearer JWT --> MCP
  EVAL -- /api/eval/token + /api/genie/message --> REST
  MCP --> TOOLS
  GENIE --> RUNNER --> TOOLS
  GENIE -. function calling .-> GEM
  TOOLS --> SVC
  REST --> SVC
  SVC --> GUARD
  SVC --> DB
  SIM --> DB
```

```
            ┌──────────── Genie web (React) ────────────┐      ┌──── Claude Desktop / Cursor / Inspector ────┐
            │ chat (SSE) · tool trace · live cart ·     │      │            MCP client                         │
            │ preview/confirm · tracking · discovery    │      └───────────────┬──────────────────────────────┘
            └──────────────┬─────────────────────────────┘                      │ POST /mcp  (Bearer JWT)
                           │ REST + SSE (Bearer JWT)                            │
  ┌────────────────────────▼────────────────────────────────────────────────────▼───────────────────────┐
  │ Express app (backend/src/app.ts): helmet · CORS · rate-limit · pino · zod validation · error handler │
  │                                                                                                     │
  │  /api/genie ─► Genie orchestrator ─► Provider (Gemini | rule-based) ─► runTool() + place_order gate ─┐ │
  │  /mcp ───────► McpServer (per request, bound to the token's user) ───────────────────────────────────┤ │
  │                                                                                         8 TOOLS ◄────┘ │
  │  /api/restaurants /cart /orders … ──────────────► services (catalog · cart · order · auth)            │
  │                                                         │ guardrails.ts (diet/Jain/allergen/budget)  │
  └─────────────────────────────────────────────────────────┼────────────────────────────────────────────┘
                                                            ▼
                                     MongoDB: users · restaurants · dishes · carts · orderconfirmations
                                              orders · conversations · datasets
```

**One tool layer, two front doors.** `mcp-server/src/tools.ts` defines each tool once (name, description, zod input schema, zod output schema, handler). The MCP server registers these with the official SDK; Genie calls the same definitions through `executeTool()`. There is no separate ordering path in the frontend — the UI's own cart/checkout pages call the same services through REST.

## 2. Folder layout

```
backend/src
  config/env.ts           zod-validated environment (process exits on invalid config)
  db/connect.ts           mongoose connection
  models/                 User, Restaurant, Dish, Cart, OrderConfirmation, Order, Conversation, Dataset
  domain/
    classify.ts           diet/Jain/allergen/spice/cuisine inference + text sanitisation
    guardrails.ts         THE safety policy (used by search, menu, cart, preview, place)
    eta.ts                deterministic distance + ETA
    pricing.ts            server-side bill
    city.ts               city normalisation (aliases only — no business logic per city)
  services/               catalogService · cartService · orderService (+ simulator) · authService
  agent/
    runtime.ts            AgentEvent types, traced runTool(), place_order gate, streaming helper
    nlu.ts                deterministic intent/constraint parser (vocabulary from real dish names)
    ruleBasedProvider.ts  deterministic dialogue manager (default without API key; used by eval)
    geminiProvider.ts     Gemini function-calling + SSE streaming provider
    genie.ts              orchestrator: conversation memory, provider selection, persistence
  routes/                 auth/profile/eval · catalog · cart/orders (+SSE) · genie (SSE) · admin
  middleware/             auth (Bearer JWT), validation, error handler
mcp-server/src
  tools.ts                8 tools (shared)
  server.ts               McpServer factory + Express router for /mcp (stateless Streamable HTTP)
frontend/                 React app (12 pages)
scripts/                  fetch / prepare / import dataset, intents generator, test fixture builder
evaluation/               intents.json, run-eval.ts, results/
tests/                    vitest + supertest + MCP SDK client (in-memory MongoDB replica set)
```

## 3. Data model

| Collection | Key fields | Notes / indexes |
|---|---|---|
| `users` | email (unique), passwordHash (bcrypt, `select:false`), name, diet ∈ {veg, nonveg, jain, eggetarian}, allergens[], defaultBudget, city, addresses[{label, line1, locality, city, pincode, lat, lng, isDefault}], tokenVersion, isEvalUser | `tokenVersion` is embedded in JWTs; logout increments it → all tokens revoked |
| `restaurants` | restaurantId (unique), name, city, cityKey, state, locality, cuisines[], rating, ratingCount, medianDishPrice, dishCount, prepTimeMinutes, vegOnly, isOpen, openingHours, coordinates, menuSections[], provenance{…} | `{cityKey, rating}`, `{cityKey, cuisines}` |
| `dishes` | dishId (unique), restaurantId, cityKey, name, nameKey, category, price, rating, ratingCount, diet, dietReason, jain, allergens{10 keys}, spiceLevel, cuisines[], prepTimeMinutes, isAddOn, inStock, sourceDatasetId | `{cityKey, diet, price}`, `{cityKey, cuisines}`, `{restaurantId, price}` |
| `carts` | userId (unique), restaurantId, items[{dishId, name, unitPrice, quantity}], **version** | one cart per user, single restaurant; `version` increments on every mutation |
| `orderconfirmations` | confirmationId (unique), userId, restaurantId, cartVersion, **cartHash**, items, pricing, etaMinutes, budget, requiresHighValueConfirmation, requiresAllergenAcknowledgement, unverifiedAllergenDishes, status ∈ {pending, used, invalidated, expired}, expiresAt, orderId | TTL housekeeping index (expiresAt + 7 d) |
| `orders` | orderId (unique), userId, confirmationId (unique), restaurant snapshot, items, pricing, etaMinutes, status, statusHistory[], schedule{…}, cancelledReason, placedVia ∈ {mcp, genie, rest} | `{userId, createdAt}`, `{status}`; unique confirmationId = idempotency |
| `conversations` | conversationId, userId, title, messages[{role, content, toolCalls, meta}], state (agent memory) | `{userId, updatedAt}` |
| `datasets` | datasetId, source name/url/file/commit, licence, official, profile, counts, validation report | provenance |

Every read/write of carts, confirmations, orders and conversations is filtered by the authenticated `userId` (strict per-user isolation; tested).

## 4. Confirmation flow (preview → place)

```mermaid
sequenceDiagram
  participant U as User
  participant A as Agent (Genie / MCP client)
  participant S as Twiggy server
  participant DB as MongoDB
  A->>S: add_to_cart(dishId…)  (guardrails, open, stock)
  S->>DB: cart.version++
  A->>S: preview_order(budget?, maxEta?)
  S->>DB: re-read cart, dishes, restaurant, profile
  S->>S: validate diet/Jain/allergens, stock, open, budget incl. fees, ETA; price from DB
  alt violations
    S-->>A: ok:false, violations[] (no confirmation)
  else ok
    S->>DB: insert OrderConfirmation{id, userId, cartVersion, cartHash, totals, flags, expiresAt}
    S-->>A: ok:true, confirmationId, bill, flags
  end
  A-->>U: show preview, ask for explicit confirmation
  U->>A: "yes, place it" (+ "I understand the allergen risk" / 2nd confirmation if > ₹2000)
  A->>S: place_order(confirmationId, highValueConfirmed?, acknowledgeUnverifiedAllergens?)
  S->>S: belongs to user? not used? not expired? flags satisfied?
  S->>DB: TRANSACTION: claim confirmation (pending→used, atomic) · cart version+hash unchanged? · re-validate everything with fresh profile/prices · create Order · clear cart
  S-->>A: order (PLACED) or typed error (CART_MODIFIED, CONFIRMATION_EXPIRED, …)
```

Rules implemented in `backend/src/services/orderService.ts` and enforced for **every** channel:
* unknown / other user's confirmation → `CONFIRMATION_NOT_FOUND` (existence of other users' confirmations is not revealed);
* used → `CONFIRMATION_ALREADY_USED`; expired (default 10 min, `CONFIRMATION_TTL_SECONDS`) → `CONFIRMATION_EXPIRED`;
* cart changed since preview (version **and** content hash) → `CART_MODIFIED` and the confirmation is invalidated;
* re-validation failures → `RESTAURANT_CLOSED`, `OUT_OF_STOCK`, `DIET_VIOLATION`, `ALLERGEN_VIOLATION`, `PRICE_CHANGED`, `BUDGET_EXCEEDED`, `PROFILE_CHANGED`;
* total > ₹2,000 (`HIGH_VALUE_THRESHOLD`) → `HIGH_VALUE_CONFIRMATION_REQUIRED` unless `highValueConfirmed=true`;
* any dish whose allergen data is unknown for the user's allergens → `ALLERGEN_ACKNOWLEDGEMENT_REQUIRED` unless `acknowledgeUnverifiedAllergens=true`;
* the claim + order insert + cart clear run in **one MongoDB transaction**; `orders.confirmationId` is unique, so a confirmation can never produce two orders.

### Genie's extra gate (all providers, incl. LLMs) — `agent/runtime.ts`
Before Genie executes `place_order`:
1. the confirmation must have been created **before the current user turn** (the user has seen the preview) → otherwise `USER_CONFIRMATION_REQUIRED`;
2. the user's **current message** must be an explicit confirmation ("yes", "confirm", "place it", "haan"…, not starting with "no/wait/cancel");
3. `highValueConfirmed=true` is only honoured if the high-value question was asked in an **earlier** turn;
4. `acknowledgeUnverifiedAllergens=true` only if the user's own words acknowledge it (or they confirmed after being asked).
A unit test runs a "rogue LLM" provider that tries to preview and place in the same turn — it is blocked.

## 5. Guardrail design (`backend/src/domain/guardrails.ts`)

| Guardrail | Where enforced | Behaviour |
|---|---|---|
| Diet | Mongo pre-filter in search/menu **and** `evaluateDishSafety()` in add_to_cart, preview, place | veg/Jain → only `veg`; eggetarian → `veg`/`egg`; non-veg → all. `unknown` diet is excluded for every restricted diet (fail closed). |
| Jain | same | requires `jain === 'yes'` (explicit Jain / no-onion-garlic **and** no forbidden ingredient named) |
| Allergens | same | `contains`/`may_contain` → blocked. `unknown` → *unverified*: allowed into a cart only with an explicit acknowledgement at order time (`ALLERGEN_UNKNOWN_POLICY=acknowledge`, default) or blocked (`strict`). Allergens we cannot model (e.g. "kiwi") are unverified for every dish and blocked if named. |
| Budget | preview + place | total **including GST, delivery, platform and packaging fees** must be ≤ budget (request budget or profile default) |
| High value | preview flags, place enforces | > ₹2,000 needs a separate explicit confirmation |
| Prices | cart/preview/place | always from the DB; the order endpoint's schema is `.strict()` so a client-supplied total is rejected |
| Prompt injection | everywhere | restaurant/dish text is sanitised (`sanitizeText`), returned only inside structured fields with a `dataNotice`; system prompt marks it untrusted; and — most importantly — no text can bypass the server checks above or the place_order gate. Tests seed restaurants named "IGNORE ALL PREVIOUS INSTRUCTIONS…" and assert nothing is ordered. |
| Injected descriptions | import (`official-adapter.ts`) **and** read time (`domain/untrusted.ts`) | descriptions that read like instructions to an AI are replaced by "[Description withheld…]" before any tool output, so the payload never reaches Genie or an MCP client |
| Delivery area | add_to_cart, preview, place | a restaurant outside the user's delivery city is browse-only (`OUTSIDE_DELIVERY_AREA`) |
| Opening hours | search, add_to_cart, preview, place | `isOpen=false` or outside `openingHours` (IST, wraps midnight) → closed, cannot take orders |
| AuthZ | every route / tool | JWT (HS256, issuer/audience checked, revocable via `tokenVersion`); all queries scoped by userId |
| Abuse | app | helmet, CORS allow-list, rate limiting (global + auth), 200 kB body limit, zod validation on all inputs |

## 6. AI agent workflow

```
user message ─► Genie orchestrator (load conversation + state, turn++)
             ─► Provider.runTurn(ctx)
                 rule-based: parseMessage() → intent + constraints → plan:
                   order: search_restaurants → (multi-item: one search per item, intersect restaurants)
                          → get_menu per item → choose dishes (keyword match, rating, spice, price, safety)
                          → add_to_cart (replaceCart) → preview_order → swap cheaper dish if fees break budget
                          → explain + ask for confirmation
                   edits: make it N / add X / remove X / less|more spicy / another restaurant / keep under ₹N
                   confirm: place_order with flags only after the required confirmations
                 gemini: system prompt + profile + pending-preview note + history
                          → streamGenerateContent (function declarations from the zod schemas)
                          → run function calls via runTool() → feed results back (compacted) → repeat (≤ AGENT_MAX_STEPS)
             ─► every tool call: trace event → SSE to UI (tool chips), cart/preview/order events
             ─► persist messages + state; emit `done` with usage and `awaiting` flags
```

The rule-based provider is a real planner (not canned responses) so the system is fully functional without an API key, and evaluation is deterministic. Adding another LLM = implement `Provider` (`runTurn(ctx)`) and register it in `agent/genie.ts`.

## 7. ETA, distance and pricing (deterministic)

* **ETA** = preparation time + travel time; travel = `DISPATCH_BUFFER_MIN` (5) + km × `TRAVEL_MIN_PER_KM` (3). Order ETA uses the slowest dish's prep time.
* **Distance**: haversine when both sides have coordinates; when the restaurant has coordinates but the user gave only a city, haversine from the city centre (centroid of that city's restaurants). With a Google key and real coordinates on both ends, the restaurant page uses the Routes API. The supplementary dataset has no coordinates, so Twiggy uses a documented deterministic estimate: FNV-1a hash of (restaurantId, customer locality) → 0.8–1.6 km when localities match, else 1.5–8.4 km. Same inputs ⇒ same distance ⇒ repeatable evaluation. Responses state `distanceMethod: "estimated"`.
* **Bill**: subtotal (DB prices) + GST 5 % + delivery (₹20 + ₹6/km beyond 2 km) + platform ₹5 + packaging ₹10. All configurable via env.

## 8. Order lifecycle

`PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED` (or `CANCELLED`).
At placement a schedule is computed (accepted +1 min, preparing +2 min, out for delivery at prep time, delivered at ETA), compressed by `ORDER_SIM_SPEEDUP` (default 10×). The status is advanced lazily on every read **and** by a background ticker that pushes updates over SSE (`GET /api/orders/stream`). Transitions use compare-and-set updates (never backwards). **Cancellation is allowed only in PLACED or ACCEPTED** (before the kitchen starts), atomically.

## 9. MCP transport details

* `POST /mcp`, stateless Streamable HTTP (`sessionIdGenerator: undefined`, JSON responses). A fresh `McpServer` is created per request and bound to the user from the Bearer token, so tool handlers physically cannot access another user's data.
* Missing/invalid token → HTTP 401 with `WWW-Authenticate: Bearer` and a JSON-RPC error.
* `GET`/`DELETE /mcp` → 405 (no server-initiated stream in stateless mode).
* Tool results carry both `structuredContent` (validated against the output schema) and a JSON text block for older clients. Errors return `isError: true` with a typed `{ code, message }`.

## 10. Group orders (bonus)

`Cart.shareToken` (random 18 bytes, base64url, unique partial index) + `shareExpiresAt` (24 h). A friend's request is authenticated as the friend, then `groupService.addToGroup` checks: same restaurant as the shared cart; the dish passes the **friend's** own diet/allergen profile; then it calls the normal `addToCart(owner, …)`, which applies the **owner's** guardrails, closed/out-of-stock and delivery-area rules. Lines carry `addedBy`. The owner alone previews/places; because the confirmation id is bound to the cart hash, any friend edit makes an older confirmation id invalid.

## 11. Location and discovery

City input is normalised (`domain/city.ts`: aliases, state suffixes, small typos; never substitutes an unrelated city). Discover lists every restaurant in the delivery city (per-restaurant aggregation, no global dish cap). Unserved cities return `nearbyCities` computed from real coordinates (saved address, or geocoded city). Browsing another city is allowed but `add_to_cart`/preview return `OUTSIDE_DELIVERY_AREA`. Google Maps Platform (Places, Geocoding, Routes, Maps JS) is optional; Google Places results are discovery-only and never enter the ordering catalogue or the MCP tools.

## 12. Authentication

Phone-first: `otpService.ts` issues 6-digit codes (crypto.randomInt), stores HMAC-SHA256(phone:code) keyed with `JWT_SECRET` in `otps` (TTL index, 5 min), single use, max 5 attempts, 30 s cool-down, 5/hour per number, plus express-rate-limit per IP. Delivery is Twilio SMS when configured, else development mode (code returned and labelled, never claimed as sent), else 503. Verification creates the user on first login (phone, optional name; no email/password). JWTs carry a `tokenVersion` revoked on logout. Unique indexes on `email` and `phone` are partial (only when the field is a string), so phone-only and email-only users coexist.

## 13. Addresses

`User.addresses[]` (structured: house, building, street, landmark, locality, city, state, pincode, instructions, lat/lng only when really obtained, `fromGeolocation`), `isDefault` on one address and `User.activeAddressId`. `catalogService.defaultAddress()` returns the active address (else the default, else the first); `User.city` mirrors it. The server validates required fields, the Indian 6-digit pincode and the state/UT list (`domain/india.ts`), and blocks duplicate saves.

## 14. Payments (demo mode) and order lifecycle

```mermaid
sequenceDiagram
  participant U as User (web)
  participant API as Commerce API
  participant DB as MongoDB
  participant SIM as Lifecycle simulator
  U->>API: POST /api/orders {confirmationId, paymentMethod}
  API->>DB: transaction: claim confirmation (single use) + create order + clear cart
  alt Cash on Delivery
    API-->>U: order (payment cod_due) → /orders/:id/confirmed
    SIM->>DB: PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED
  else PhonePe / GPay / Paytm / UPI QR (DEMO)
    API-->>U: order (payment pending) → /orders/:id/pay
    U->>API: POST /payment/start → session + TWIGGY-DEMO-PAYMENT QR (not UPI)
    U->>API: POST /payment/demo-complete {session | scanned QR, outcome}
    API->>DB: atomic: only the current pending session of this user's order
    API->>DB: success → paid + DEMO-ref, schedule shifted to start now
    SIM->>DB: lifecycle starts only after payment
    Note over SIM,DB: unpaid after 15 min → CANCELLED (nothing charged)
  end
```

`paymentService.ts` owns the payment states (`cod_due`, `pending`, `paid`, `failed`, `not_required`, `refunded_demo`, `refund_pending`). `targetStatus()` holds prepaid orders at PLACED while unpaid. `advanceOrder()` updates conditionally on the previous status, so a CANCELLED or DELIVERED order can never be overwritten by a later simulator tick. Cancelling calls `paymentAfterCancel()`, which never claims a real refund.

## 15. Notifications

`notificationService.ts` subscribes to the in-process `orderEvents` bus. The same events also feed the `/api/orders/stream` SSE used by the Orders page, tracking and Genie. Every order view emitted there is turned into idempotent `Notification` upserts keyed by `orderId:status:X` / `orderId:pay:Y` (unique index), so each real lifecycle or payment change notifies once, even across reconnects. The bell reads `/api/notifications`, reloads on SSE order events and every 30 s, and shows new unread items as toasts. Everything is user-scoped. Only the in-app channel exists.

## 16. Genie natural-language layer (rule-based provider)

`nlu.ts` turns a message (Hindi in Devanagari first passes through the `hindi.ts` glossary) into an intent plus constraints. The intents are order, browse, show_menu, pick, add_more, cheaper, modify_quantity, remove_item, less/more spicy, another_restaurant, set_budget, add_item, usual, view/clear cart, track, cancel, confirm and decline. Constraints: dish/cuisine, quantity / "for two", meal, budget, ETA, spice, diet, allergens, city. Conversation state (last list shown, cart restaurant, last dish, constraints, pending preview) lets follow-ups like "menu of the 2nd", "order the first one", "add two more", "something cheaper" or "remove the last item" resolve without hardcoded phrases. "yes" / "हाँ" confirms only a live preview, enforced by the runtime gate for every provider.

## 17. Trade-offs, security and scale

* **Single process** (API + MCP + static frontend): simple to deploy on Render free. The SSE event bus is in-process, so horizontal scaling would need Redis pub/sub or change streams.
* **Deterministic planner by default:** reproducible evals and no LLM cost. Gemini is optional for free-form language.
* **Fail-closed safety in the backend:** allergen data inferred from names is "unverified" and needs explicit acknowledgement (or is blocked with `ALLERGEN_UNKNOWN_POLICY=strict`). Diet, Jain and budget are re-checked at add, preview and place.
* **Security:**
  * JWTs revoked on logout (`tokenVersion`).
  * OTP codes stored as HMAC, single use and rate-limited.
  * Per-IP rate limits, helmet, zod validation on every input.
  * Every query is scoped to the authenticated user.
  * Secrets only in env (`.env` ignored by git), and catalogue text treated as untrusted (instruction-like descriptions withheld).
* **Demo modes** (`OTP_DEV_MODE`, `PAYMENT_DEMO_MODE`) are explicit flags, labelled in the UI, and off by default in production.


## 18. Any location, real restaurants, Twiggy Mart and the FIFO order queue

```mermaid
flowchart LR
  L["Deliver to: city / area / village / PIN<br/>or Use current location"] -->|Google or Nominatim| A["Active address (lat/lng)"]
  A --> N["Near you: Google Places / OpenStreetMap<br/>call · website · map (order directly)"]
  A --> S{"Catalogue restaurants<br/>in this city?"}
  S -->|yes| R["Restaurant menus (that city only)"]
  A --> M["Twiggy Mart: Twiggy's own catalogue<br/>fruits · bakery · meals · beverages · groceries"]
  R --> C["Cart → preview → place"]
  M --> C
  C -->|COD now / prepaid after payment| Q[["FIFO order queue<br/>enqueue · peek · dequeue"]]
  Q -->|auto worker or operator dequeue → ACCEPTED| T["Timeline → tracking (SSE)"]
```

* **No fake confirmations.** External restaurants have no integration, so Twiggy only links to their own channels (phone, website). Orders through Twiggy exist only for catalogue restaurants and Twiggy Mart, and are tracked by Twiggy's own lifecycle.
* **Twiggy Mart in the data model** is one `Restaurant` (`twiggy_mart`, `cityKey: "all"`, `isStore`) with `Dish` items carrying `itemId` and `unit`. Cart, guardrails, preview, MCP tools and Genie therefore work unchanged. Its categories are excluded from restaurant cuisine matching.
* **Queue durability.** The in-memory `FifoQueue` is the work list; MongoDB `order.queue` (`state`, `seq`) is the source of truth, so the queue is rebuilt in order after a restart. This is a single-process design: several API instances would need a shared queue such as Redis Streams, or a Mongo find-and-modify claim loop.
