# Final submission audit

Status as of 2026-12-21: PASS / PARTIAL / FAIL, each with the evidence it rests on. Nothing here is claimed without a run behind it.

## Official challenge requirements

| Req | Status | Evidence |
|---|---|---|
| **M1** Auth & profile (sign up/login, address, diet incl. Jain, allergens, budget; per-user carts/orders) | PASS | Phone + OTP and email login; `tests/otp.test.ts`, `tests/api.test.ts`, `tests/address.test.ts`. Isolation tests (other user → 404) in api/payments/notifications tests; browser tests 1, 9, 10, 11 |
| **M2** Commerce API: filters (cuisine, veg, price, rating, ETA = prep + travel), menus, carts, lifecycle via simulator, closed restaurants can't order | PASS | `tests/api.test.ts`, `tests/discovery.test.ts`, `tests/orders.test.ts`; lifecycle and payment-gated lifecycle in `tests/payments.test.ts`. ETA uses an **estimated** distance (no coordinates in the data), labelled "approx." in the UI |
| **M3** MCP server: 8 tools with typed input/output schemas, per-user Bearer auth, works from a real client, `place_order` needs a valid unexpired confirmation ID | PASS (PARTIAL for GUI clients) | `tests/mcp.test.ts` (official SDK client). A real HTTP run against the production build: 8 typed tools; fake ID rejected, real ID placed, reuse rejected; track, cancel; 401 without token. MCP Inspector CLI was used earlier. **Claude Desktop / Cursor GUIs not run** (configs in README) |
| **M4** Genie: natural-language ordering on the same tools, multi-turn edits, one clarifying question, preview + waits for "yes" | PASS | `tests/genie.test.ts` (14 tests): browse/menu/pick/add more/cheaper/last item, Hindi, gate test; eval multi_turn 5/6; browser test 8 |
| **M5** Guardrails in code (allergen, diet, ask again > ₹2,000, ignore injected restaurant data) | PASS | `backend/src/domain/guardrails.ts`, `untrusted.ts`; tests for allergen/diet/high-value/injection; eval safety 3/3, injection 3/3, 0 constraint violations |
| **M6** Evals: ≥25 intents end to end; success, violations, tool calls, latency, cost | PASS (own intents) | `npm run eval`: **48 intents, 97.9% success, 0 violations, 6.1 tool calls, avg 153 ms, p95 228 ms**, cost $0 actual (estimate shown). **Official 40 intents not available**; loader ready (`--intents`) |
| **G1** Streaming + readable tool trace | PASS | SSE `/api/genie/chat` (meta/tool_call/tool_result/text events), trace UI in Genie |
| **G2** Preference memory ("your usual", from a named restaurant, clearable) | PASS | `tests/genie.test.ts` G2 test (usual, "usual from X", unknown restaurant, clear memory); Profile → Clear order memory (browser test 10) |
| **G3** Live order tracking pushed into chat/Orders (SSE); cancelled/delivered never overwritten | PASS | `/api/orders/stream`; Orders page and Genie subscribe; conditional updates in `advanceOrder()`; payment tests check no progress while unpaid / after cancel |

## Bonus

| Feature | Status | Evidence / note |
|---|---|---|
| Voice in (speech-to-text) & out (text-to-speech) | PARTIAL | Web Speech API in Genie; not testable headless |
| Hindi + English (and Hinglish) ordering | PASS (glossary-level) | `hindi.ts`; test orders paneer in Devanagari and confirms with "हाँ". Free-form Hindi needs Gemini (not live-tested) |
| Group order via shared link | PASS | `tests/group.test.ts` + two-browser run |
| Time-of-day suggestions | PASS | unit test |
| Weather suggestions | PARTIAL | Open-Meteo (no key) at the address coordinates; unit-tested logic; live API not reachable from the test sandbox |

## Product features from the final brief

| Feature | Status | Evidence |
|---|---|---|
| Add to Cart from menus (toast, stepper, persistence, isolation) | PASS | Browser tests 3–4; root cause of "not working" fixed (errors were off-screen) |
| Checkout outside Genie, single placement | PASS | Browser test 5 |
| Payments: PhonePe/GPay/Paytm/UPI QR/COD | PASS (**demo mode only**) | `tests/payments.test.ts` (6), browser test 6. **No live gateway**; never claims real money moved |
| QR + camera scanner | PARTIAL | QR shown and scanned-payload path tested; camera needs a device |
| Order confirmation page, tracking, cancellation with payment reversal status | PASS | Browser tests 5–7; payments tests |
| Persisted notifications, unread count, read/clear | PASS | Notifications test; browser test 6 |
| Phone +91 & OTP | PASS (dev OTP) | Twilio path implemented, **not tested** (no account) |
| All Indian states/UTs; default vs active address; instructions | PASS | `tests/otp.test.ts`, `tests/address.test.ts`, browser test 9 |

## Engineering & submission checklist

| Item | Status | Evidence |
|---|---|---|
| Tests | PASS | backend 81/81, frontend 10/10, browser 11/11 (dev + production build) |
| Typecheck + production builds | PASS | `npm run typecheck`, `npm run build`, `vite build` |
| Lint / formatter | FAIL (not configured) | No ESLint/Prettier in the repo; TypeScript strict type-checking only |
| README (setup, env, import, tests, eval token contract, MCP tools + client configs, Genie, results, limitations, AI usage log) | PASS | README.md |
| ARCHITECTURE.md (diagram, responsibilities, auth, data model, flows, guardrails, payments, notifications, trade-offs) | PASS | ARCHITECTURE.md §1–17 |
| `.env.example` complete; secrets not tracked | PASS | `.env.example`; `.gitignore` covers `.env*` (except examples), keys, backups, test output |
| Secret scan | PASS with action needed | Project scan: no credentials outside `.env` (only test constants in `tests/setupEnv.ts`). The MongoDB Atlas password **was pasted into a chat**: rotate it in Atlas → Database Access and update `.env` / Render |
| Public GitHub repo, commit history over 5 days | FAIL (not done) | The project folder is **not a git repository**; nothing has been pushed. History can't be backdated; start committing now (commands in the final report) |
| Live deployment (Render) verified in incognito | FAIL (not done) | No Render account access from here. `render.yaml` is ready; the production build was verified locally |
| `POST /api/eval/token` exact contract | PASS | Returns exactly `{"token":"…"}` (201), verified on the user's PC and the production build |
| Dependency audit | PARTIAL | `npm audit` (frontend) reports moderate/critical advisories in **dev-only** test tooling (vitest/tinypool), not shipped to users; upgrade when convenient |

## Authentication (email + mobile), added 2026-12-21

| Requirement | Status | Evidence |
|---|---|---|
| Email sign-up (name, email, password) with validation | PASS | `tests/emailAuth.test.ts`, `e2e/auth.spec.ts` test 1 |
| Email login / logout (server-side token revocation) | PASS | backend tests; e2e test 3 |
| Email verification (optional, or required with `REQUIRE_EMAIL_VERIFICATION`) | PASS | backend tests (both modes); e2e test 1 (dev-mode link) |
| Password reset (single-use, expiring, signs out all sessions) | PASS | backend tests; e2e test 4 |
| Change password; add email login to a mobile account | PASS | backend tests; e2e tests 5–6 |
| Mobile (+91) OTP sign-up / login unchanged | PASS | `tests/otp.test.ts`; e2e test 6 and interaction tests 1, 11 |
| Real email delivery over SMTP | PARTIAL | sent to a local SMTP server in tests; no real provider configured or tested |
