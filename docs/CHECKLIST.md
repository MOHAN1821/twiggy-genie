# Requirement → implementation → verification

Legend: ✅ implemented and verified by an automated test or a run recorded in this repo · 🟡 implemented, verified manually / partially · ⛔ not done (reason given)

## 1. Project & branding
| Requirement | Implementation | Verification |
|---|---|---|
| Name "Twiggy + Genie — AI-First Food Ordering Platform" everywhere | `frontend/index.html`, `components/ui.tsx` (Logo), README, `/api/health` | ✅ screenshots in `docs/screenshots/` |
| Commerce API, MCP server, Genie web app | `backend/`, `mcp-server/`, `backend/src/agent/` + `frontend/` | ✅ tests/*.test.ts |

## 2. Stack
| Requirement | Implementation | Verification |
|---|---|---|
| React + Vite + Tailwind, streaming chat | `frontend/` (React 19, Vite 7, Tailwind 4), `pages/Genie.tsx` (SSE) | ✅ `tsc -b` + `vite build`, headless Chrome walkthrough |
| Node/Express/TS/MongoDB/Mongoose/JWT/Zod | `backend/src/*` | ✅ `npm run typecheck`, tests |
| Gemini tool calling + provider abstraction + streaming | `agent/geminiProvider.ts`, `agent/runtime.ts` (`Provider`), `agent/genie.ts` | 🟡 tool loop tested with mocked HTTP (`genie.test.ts`); **live Gemini not tested** (no key / no network) |
| Official MCP TS SDK, Streamable HTTP, `/mcp`, Bearer, typed schemas | `mcp-server/src/server.ts`, `tools.ts` | ✅ `mcp.test.ts` (SDK client), Inspector CLI run |
| Vitest + Supertest, Inspector compatibility, eval scripts | `tests/`, `evaluation/run-eval.ts` | ✅ 42 tests pass; eval run recorded |
| Render / Vercel / Atlas | `render.yaml`, `frontend/vercel.json`, `Dockerfile`, README › Deployment | ⛔ not deployed (no account access) — config only |

## 3. Dataset
| Requirement | Implementation | Verification |
|---|---|---|
| Inspect dataset, don't invent fields | `scripts/fetch-dataset.mjs` keeps only real columns; formula columns dropped | ✅ `data/raw/source-meta.json`, DATA_SOURCES.md |
| Robust import, validation, all records | `prepare-dataset.ts` (validate, dedupe, report) + `import-dataset.ts` (idempotent upserts, stale cleanup) | ✅ 197,430 rows → 2,198 restaurants / 175,718 dishes, 0 rejected (`validation-report.json`) |
| Preserve IDs when provided | `--map` column mapping keeps `restaurantId`/`dishId` | 🟡 checked manually with a mapped JSON sample (source has no IDs; stable hash IDs otherwise) |
| Exact cuisine count & list, no hardcoded list | derived tags, `GET /api/meta/cuisines`, UI filter from API | ✅ 34 (DATA_SOURCES.md table) |
| Real restaurants, provenance, no fabrication | `provenance` on restaurants, `sourceDatasetId` on dishes, `datasets` collection | ✅ |
| Official dataset placement instructions | DATA_SOURCES.md › "Plugging in the official dataset" | ✅ documented |
| Synthetic data only in tests | `tests/helpers.ts::addSyntheticRestaurant` (`test-fixture-synthetic`, in-memory DB) | ✅ |
| Honest empty state for cities without data | `catalogService.searchRestaurants` (`cityFound:false`, `availableCities`) | ✅ `api.test.ts` "never substitutes another city", eval I36 |

## 4. Auth & profile
| Requirement | Implementation | Verification |
|---|---|---|
| Register/login/logout, hashing, JWT | `services/authService.ts` (bcrypt, HS256 + iss/aud, `tokenVersion` revocation), `routes/auth.ts` | ✅ `api.test.ts` |
| Profile, addresses, diet (veg/nonveg/jain/eggetarian), allergens, budget | `models/User.ts`, `routes/auth.ts` (profile router) | ✅ `api.test.ts` |
| Cart/order per user, strict isolation | all queries filtered by `userId`; MCP server instance per user | ✅ `orders.test.ts` isolation, `mcp.test.ts` other user can't track |
| Dynamic city (profile, request, eval input), no hardcoding | `domain/city.ts` (aliases only), `resolveLocation()` | ✅ tests + eval across 23 cities + an unknown city |

## 5. Eval token
| `POST /api/eval/token` → `{token}`; fresh user; works for MCP | `routes/auth.ts` (evalRouter), `createEvalUser()` | ✅ `api.test.ts`, `mcp.test.ts`, every eval intent |

## 6. Commerce API
| Requirement | Implementation | Verification |
|---|---|---|
| Search, details, menus, dish, cart, preview, place, track, cancel | `routes/catalog.ts`, `routes/orders.ts`, services | ✅ tests |
| Filters: cuisine, veg/non-veg, Jain, price, rating, spice, allergen exclusion, city, ETA | `SearchFiltersSchema` | ✅ `api.test.ts` |
| ETA = prep + distance-based travel, deterministic | `domain/eta.ts` | ✅ `classify.test.ts` (determinism, haversine) |
| Closed restaurants / out-of-stock can't be ordered | `cartService.addToCart`, `orderService.validateCart` | ✅ `orders.test.ts` |
| Server-side prices, never trust client totals | `pricing.ts`; place schema `.strict()` | ✅ `orders.test.ts` (extra `total` → 400) |
| Lifecycle + simulator; cancellation rules | `orderService` (`targetStatus`, `advanceOrder`, ticker, `cancelOrder`) | ✅ `orders.test.ts` |

## 7. MCP server
| Requirement | Implementation | Verification |
|---|---|---|
| Exact 8 tool names, typed input+output schemas, validation, structured responses, clean errors, docs | `mcp-server/src/tools.ts` | ✅ `mcp.test.ts` (names, schemas, errors) |
| Bearer auth on every request, no unauthenticated ops | `mcp-server/src/server.ts` | ✅ 401 tests |
| preview_order: validate, diet/allergen, availability, budget, totals, unique ID, server-side state, expiry | `orderService.previewOrder`, `OrderConfirmation` model, `CONFIRMATION_TTL_SECONDS` | ✅ `orders.test.ts` |
| place_order: requires ID, owner, expiry, modified cart, reuse, re-validate, atomic | `orderService.placeOrder` (transaction) | ✅ `orders.test.ts`, `mcp.test.ts` |
| Works in Inspector / Cursor / Claude Desktop + config docs | README › MCP server | 🟡 Inspector CLI verified; Cursor/Claude Desktop configs documented, not GUI-tested |

## 8. Genie
| Requirement | Implementation | Verification |
|---|---|---|
| NL ordering, streaming, tool trace, live cart, summary, confirmation UI, order status, history, error recovery, responsive | `pages/Genie.tsx`, `routes/genie.ts` (SSE), conversations API | ✅ headless walkthrough screenshots (desktop + mobile) |
| Same tool logic as MCP clients | `agent/runtime.ts::runTool` → `executeTool` | ✅ by construction + tests |
| Steps 1-13 (understand → clarify → search → menus → select → explain → cart → preview → wait → place → show) | `ruleBasedProvider.ts`, Gemini system prompt | ✅ `genie.test.ts`, eval transcripts |
| Multi-turn edits (make it two / less spicy / remove dessert / another restaurant / keep under ₹500) | `ruleBasedProvider.ts` intents | ✅ `genie.test.ts`, eval I31–I35 (I35 fails honestly: restaurant has no lassi) |

## 9. Guardrails (backend)
| Allergen (structured, unknown≠safe, fail closed, re-validated) | `domain/guardrails.ts`, `classify.ts`, `ALLERGEN_UNKNOWN_POLICY` | ✅ unit + integration tests; eval 0 allergen violations |
|---|---|---|
| Diet incl. explicit Jain model, not LLM-dependent | same | ✅ tests; eval 0 diet violations |
| Budget incl. fees; > ₹2,000 extra confirmation | `previewOrder`/`placeOrder`, Genie gate | ✅ tests; eval I39 |
| Prompt injection: data ≠ instructions | `sanitizeText`, `DATA_NOTICE`, system prompt, server checks, place_order gate | ✅ `mcp.test.ts`, `genie.test.ts` (injected restaurant names) |
| Never auto-order; preview + explicit confirmation + valid ID | Genie gate (`placeOrderGate`), MCP requires ID | ✅ "rogue provider" test |

## 10. Evaluation
| ≥ 25 intents end-to-end; metrics: success, violations (allergen/diet/budget), tool calls, latency, LLM cost; terminal + JSON + README | `evaluation/run-eval.ts`, `evaluation/intents.json` (40), `evaluation/results/` | ✅ real run recorded (README table). Intents are ours, not official. LLM cost for the deterministic provider is an *estimate* (labelled). |

## 11-12. Engineering & UI
| Required files/folders, TS, separation, central errors, validation, logging, security middleware, indexes, env validation, no secrets | repo layout, `middleware/`, `utils/logger.ts`, `config/env.ts`, model indexes, `.gitignore` excludes `.env` | ✅ typecheck/build; no secrets in repo |
| 12 pages, design, no dead buttons | Landing, Login, Register, Genie, Discover, Restaurant, Menu, Cart, Checkout (order confirmation), Order tracking, Profile, Order history | ✅ walkthrough |

## 13. Bonus
| Voice input (STT) | `Genie.tsx` Web Speech API | 🟡 not exercised headless |
| G3 live order tracking pushed into the chat (SSE) | `GET /api/orders/stream`; Genie appends "📦 Order … is out for delivery" messages + side panel; tracking page | ✅ headless-Chrome e2e |
| G2 preference memory ("your usual from …?") | `usualOrder()` in `orderService.ts`, Genie intent `usual`, `GET /api/genie/usual`, start-screen chip | ✅ test `G2 preference memory` + e2e |
| Voice replies (TTS) | speaker toggle in `Genie.tsx` (speechSynthesis, `en-IN`) | 🟡 not audible headless |
| Time-of-day suggestions | `timeOfDaySuggestion()` (IST) chip | ✅ unit test |
| Hinglish | NLU keeps a small Hinglish vocabulary ("kuch", "chahiye", "wahi wala") | 🟡 partial |
| Group orders via shared link | `groupService.ts`, `/api/cart/share`, `/api/group/:token`, `Group.tsx`, cart *Invite friends* | ✅ `tests/group.test.ts` + headless two-user e2e |
| Weather suggestions | `weatherSuggestion()` + Open-Meteo at the address' coordinates | ✅ unit test (live API not reachable from the test sandbox) |

## Data (brief: "Twiggy, a food delivery app in 6 cities"; 120 restaurants / 3,000 dishes)
| Item | Where | Status |
|---|---|---|
| 6-city 120/3,000 catalogue from real records | `selectChallengeSubset()` in `scripts/import-dataset.ts` (`--profile challenge`) | ✅ 6 × 20 restaurants × 25 dishes verified in MongoDB |
| Official dataset importer (JSON/CSV, field auto-detect, stated values authoritative) | `scripts/import-official.ts`, `scripts/lib/official-adapter.ts` | ✅ tested on synthetic test-only records (`tests/official.test.ts`); official files not available here |
| Injected restaurant descriptions | `backend/src/domain/untrusted.ts` (import + read time) | ✅ tests |
| Official 40 intents | `npm run eval -- --intents <file>` (`evaluation/normalize-intents.ts`) | ✅ loader tested on a sample file; official file not available here |
