# Interaction audit: every page and control

Source: `e2e/interaction.spec.ts` (Playwright, real browser, real backend and MongoDB; no mocks).
Run 2026-12-21: **11/11 passed against the dev servers and 11/11 against the production build**. Backend behaviour behind each control is also covered by the 81 backend tests.

| Page / component | Interaction | Expected | Actual | Result | Fix applied during the audit |
|---|---|---|---|---|---|
| Register | Mobile number + optional name only | 2 inputs; no city/diet/budget/allergy | 2 inputs | PASS | — |
| Register | Invalid number "12345" | Field error | "Enter a valid 10-digit Indian mobile number" | PASS | — |
| Register | Get OTP (dev mode) | Code shown, labelled "Development mode — no SMS was sent" | As expected | PASS | — |
| Register | Fill it → Verify & create account | Account created → address setup | As expected | PASS | — |
| Address form | Save with empty fields | Field-level messages, no request | "Enter your house / flat number" … | PASS | — |
| Address form | Double-click Save | One address stored | 1 address in DB | PASS | — |
| Address form | Save → Discover | Success banner, then Discover for that city | As expected | PASS | — |
| Discover | Search "dosa" + Enter | Fewer, matching results | Count dropped, heading updated | PASS | — |
| Discover | Clear search, Veg chip on/off, Sort by rating | Results update | As expected | PASS | — |
| Discover | Restaurant card name | Opens the same restaurant | Heading matches card | PASS | — |
| Restaurant → Full menu | Add on 3 dishes | Each added, success toast, cart has 3 lines | As expected | PASS | **Bug fixed:** add errors were shown only at the top of the page (looked like a dead button). Now a toast at the point of action. |
| Menu | − / + stepper on an added dish | Quantity changes in DB | 2 → 1 | PASS | Stepper added (it was missing) |
| Cart | Refresh | Cart persists | As expected | PASS | — |
| Cart | + quantity | Subtotal recalculated | Increased | PASS | — |
| Cart | Remove item | Correct line removed | As expected | PASS | — |
| Checkout | Address shown | Active address | "Hitech City Main Road" | PASS | Added the address to checkout |
| Checkout | Double-click Place order (COD) | Exactly one order | +1 order | PASS | Client lock, on top of the single-use confirmation |
| Confirmation | Real order ID, COD, Cancel | Cancels; payment "not_required" | As expected | PASS | New page |
| Checkout | Google Pay (demo) → Place order & pay | Pay page with DEMO banner + QR | As expected | PASS | New |
| Pay | Simulate failure → Retry → Simulate success | failed → new session → paid (DEMO-ref) → confirmation | As expected | PASS | New |
| Notification bell | Open; contains Order placed / Payment failed / Payment successful | Persisted, real events | As expected | PASS | **Bug fixed:** two bells were mounted (desktop + mobile header), which doubled toasts. Now exactly one. |
| Notification bell | Mark all as read | Unread badge disappears | As expected | PASS | — |
| Orders | Current / Past sections, payment status, open order | Tracking page with payment block | As expected | PASS | Sections, live SSE updates and payment status added |
| Genie | Type + Enter | Message sent | As expected | PASS | — |
| Genie | "Show restaurants serving biryani" → "order the first one" → "yes" | List (no cart change) → preview → one order | As expected | PASS | **Bug fixed:** "show …" used to add to the cart. Browse, menu, pick, add more, cheaper and "last item" intents added. |
| Genie | New chat | Empty chat | As expected | PASS | — |
| Genie | Open history conversation, delete it | Loads; delete 200 | As expected | PASS | — |
| Addresses | Deliver here, Set as default, Edit (landmark), Delete | Active/default change; edit saved; one fewer address | As expected | PASS | Default vs active split added |
| Profile | Choose Vegetarian → Save → refresh | Persists | diet = veg | PASS | — |
| Profile | Clear order memory | Toast; "your usual" forgotten | As expected | PASS | New |
| Header | Log out → phone login | Back in, addresses kept | As expected | PASS | — |
| Whole run | Uncaught page errors | None | None | PASS | — |

## Not covered by browser automation (reason)
* **Voice input/output:** needs a microphone and speakers; the Web Speech API isn't available headless. PARTIAL: the code path exists and is manually usable in Chrome.
* **Camera QR scanning:** needs a camera; denial and unsupported-browser fallbacks are implemented. The scanned-payload path is tested at API level (`qrPayload` completion).
* **"Use current location":** permission granted and denied were tested in earlier browser runs; the real GPS fix needs a device.
* **Group-order link:** covered by a separate two-browser run and by `tests/group.test.ts`.
