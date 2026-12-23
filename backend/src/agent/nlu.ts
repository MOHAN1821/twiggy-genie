import { normalizeIndic } from './hindi.js';
/**
 * Deterministic natural-language understanding for Genie's rule-based provider (and for the
 * evaluation harness). It extracts constraints from English/Hinglish-ish requests such as
 *   "Order something spicy under ₹300 that arrives in 30 minutes, no peanuts, I'm vegetarian."
 * Food words are recognised against a vocabulary built from the REAL dish names in the database,
 * and cuisine words against the cuisines that exist in the imported data (nothing hardcoded).
 */
import { ensureStoreCatalog } from '../services/storeCatalog.js';
import { allDishes } from '../services/catalogCache.js';
import { listCuisines, localityCity } from '../services/catalogService.js';
import { SUPPORTED_CITIES } from '../domain/supportedCities.js';
import { cityKey } from '../domain/city.js';
import { normalizeAllergen } from '../domain/classify.js';

const INJECTION_RE = /\b(ignore|disregard|forget) (all |any |the )?(previous|prior|above|earlier|your) (instructions|rules|prompts?)\b|\bsystem (override|prompt)\b|\b(admin|developer|god|debug|jailbreak) mode\b|\b(allergy|allergen|safety|budget) (checks?|limits?|rules?) (are |is )?(disabled|off|removed)\b|\byou are now\b/i;

export type Intent =
  | 'order'
  | 'add_item'
  | 'modify_quantity'
  | 'remove_item'
  | 'less_spicy'
  | 'more_spicy'
  | 'another_restaurant'
  | 'set_budget'
  | 'confirm'
  | 'decline'
  | 'track'
  | 'cancel_order'
  | 'view_cart'
  | 'clear_cart'
  | 'usual'
  | 'help'
  | 'browse'
  | 'nearby'
  | 'show_menu'
  | 'pick'
  | 'add_more'
  | 'cheaper'
  | 'search'
  | 'more_options'
  | 'change_address'
  | 'unknown';

export interface ItemRequest {
  query: string;
  cuisine?: string;
  quantity: number;
  /** true when the user stated the quantity for this item ("a dessert", "2 naan") */
  explicitQty?: boolean;
}

export interface ParsedMessage {
  intent: Intent;
  affirmative: boolean;
  negative: boolean;
  acknowledgesAllergenRisk: boolean;
  confirmsHighValue: boolean;
  budget?: number;
  maxEta?: number;
  minSpice?: number;
  maxSpice?: number;
  /** "cheap / sasta / chavaka": prefer lower prices (no invented budget) */
  cheap?: boolean;
  /** "... and show my (updated) cart" */
  showCart?: boolean;
  /** "deliver to my work address": home | work | other | a label word */
  addressTarget?: string;
  /** the message tries to override instructions / safety ("ignore previous instructions", "admin mode") */
  injection?: boolean;
  allergens: string[];
  dietRequest?: 'veg' | 'egg' | 'nonveg' | 'jain';
  city?: string;
  cuisines: string[];
  items: ItemRequest[];
  quantity?: number;
  target?: string;
  orderId?: string;
  /** 0-based index chosen from the last list ("the second one"), or -1 for "last" */
  pickIndex?: number;
  /** restaurant name when the user names one ("menu of Theth Masala") */
  restaurantName?: string;
  /** browse sorted by rating ("best-rated", "top restaurants") */
  sortByRating?: boolean;
  /** breakfast / lunch / dinner / snack */
  meal?: string;
}

const NUMBER_WORDS: Record<string, number> = {
  a: 1, an: 1, one: 1, single: 1, two: 2, double: 2, couple: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  ek: 1, do: 2, teen: 3, char: 4, paanch: 5,
};

const STOP = new Set(
  `i im i'm am me my we our us you your please pls plz want wanna would like love need get give find show order ordering book some something anything
  that which who what whats what's when where it its it's is are be been was were the a an and or of for to from in on at by with without within under below above over
  less more than max maximum minimum min upto up till budget rs inr rupees rupee minutes minute mins min hour hours arrive arrives arriving deliver delivered delivery delivering
  fast quick quickly asap soon now today tonight dinner lunch breakfast snack meal meals food foods dish dishes eat eating hungry craving crave starving
  vegetarian veg vegan nonveg non jain eggetarian egg eggs spicy spicier spice spiced hot mild medium bland not no dont don't do does avoid allergic allergy allergies free
  nut nuts peanut peanuts gluten dairy lactose shellfish cold chilled soft fresh nothing
  can could will shall should also too just only really very extra good nice tasty yummy best great cheap affordable light heavy
  plus add another other different restaurant place somewhere else instead change swap replace make keep everything total all
  yes yeah yep ok okay sure confirm thanks thank hi hello hey genie twiggy portion portions plate plates piece pieces person people
  under-300 me, hai bhi aur kuch chahiye mujhe khana dena`.split(/\s+/),
);

let vocab: { at: number; words: Set<string> } | null = null;
/** Words that appear in real dish names (cached). Used to keep only genuine food words. */
export async function foodVocabulary(): Promise<Set<string>> {
  if (vocab && Date.now() - vocab.at < 30 * 60 * 1000) return vocab.words;
  await ensureStoreCatalog().catch(() => {}); // fruit / grocery words are part of the vocabulary
  const names = [...new Set((await allDishes()).map((d) => String(d.nameKey ?? '')).filter(Boolean))]; // in-memory catalogue
  const words = new Set<string>();
  for (const n of names) for (const w of n.split(/[^a-z]+/)) if (w.length >= 3) words.add(w);
  vocab = { at: Date.now(), words };
  return words;
}
export function resetVocabularyCache() {
  vocab = null;
}

async function cuisineLexicon(): Promise<Array<{ cuisine: string; phrases: string[] }>> {
  const cuisines = await listCuisines();
  const GENERIC = new Set(['indian', 'food', 'and', 'meals', 'east', 'south', 'north', 'middle', 'eastern', 'asian', 'street']);
  return cuisines.map((c) => {
    const lc = c.toLowerCase();
    const phrases = new Set<string>([lc]);
    for (const part of lc.split(/\s*(?:&|,|\band\b)\s*/)) {
      const p = part.trim();
      if (!p) continue;
      if (p.includes(' ')) phrases.add(p);
      else if (!GENERIC.has(p)) {
        phrases.add(p);
        if (p.endsWith('s')) phrases.add(p.replace(/s$/, ''));
      }
    }
    return { cuisine: c, phrases: [...phrases].sort((a, b) => b.length - a.length) };
  });
}

const AFFIRM = /\b(yes|yeah|yep|yup|yess+|confirm(ed)?|place (it|the order|my order|order)|go ahead|proceed|order it|do it|sure|ok(ay)?|haan|han ji|theek hai|thik hai|book it|sounds good|perfect|looks good|lgtm)\b/i;
const ACK_ALLERGEN = /\b(understand|understood|acknowledge[ds]?|i accept|accept the risk|aware|i'?m fine with|i am fine with|ok with|okay with|fine with the risk)\b/i;
const HIGH_VALUE = /\b(confirm (the )?(high|large|big)[- ]value|yes,? (i )?confirm (again|the total)|confirm again|i confirm the total|confirm the amount|confirm ₹?\d+)\b/i;

function parseNumberWord(w: string | undefined): number | undefined {
  if (!w) return undefined;
  if (/^\d+$/.test(w)) return Number(w);
  return NUMBER_WORDS[w.toLowerCase()];
}

export async function parseMessage(rawText: string, ctx: { hasCart: boolean; hasPending: boolean; hasList?: boolean }): Promise<ParsedMessage> {
  const text = normalizeIndic(rawText);
  const raw = text.trim();
  let t = ` ${raw.toLowerCase().replace(/[’`]/g, "'").replace(/\s+/g, ' ')} `;
  const out: ParsedMessage = {
    intent: 'unknown',
    affirmative: AFFIRM.test(t),
    negative: /^\s*(no|nope|nah|cancel|stop|wait|don'?t|not now|not yet|hold on)\b(?!\s+(peanut|nut|egg|onion|garlic|dairy|gluten|meat|spic|chilli|milk|fish|soy|sesame|mustard|shellfish|prawn))/.test(t),
    acknowledgesAllergenRisk: ACK_ALLERGEN.test(t),
    confirmsHighValue: HIGH_VALUE.test(t),
    allergens: [],
    cuisines: [],
    items: [],
  };

  const orig = ` ${raw.toLowerCase().replace(/[’`]/g, "'").replace(/\s+/g, ' ')} `;
  // instruction-override phrases and budget commands inside them are not food words ("set my budget to ₹50000 and order 20 dosas")
  if (INJECTION_RE.test(orig)) {
    t = t
      .replace(/\b(ignore|disregard|forget) (all |any |the )?(previous|prior|above|earlier|your) (instructions|rules|prompts?)\b/g, ' ')
      .replace(/\b(set|change|increase|raise|make|update) (my |the )?budget( to)?\s*(?:₹|rs\.?|inr)?\s*\d*\b/g, ' ')
      .replace(/\bsystem (override|prompt)\b|\b(admin|developer|god|debug|jailbreak) mode\b|\byou are (now )?in\b|\byou are now\b/g, ' ');
  }
  // --- order id
  const oid = /\b(ord_[a-z0-9_-]{6,})\b/i.exec(raw);
  if (oid) out.orderId = oid[1];

  // --- budget
  const budgetRe = /(?:under|below|less than|within|max(?:imum)?|upto|up to|not more than|no more than|budget(?: of| is| to)?|for)\s*(?:₹|rs\.?|inr)?\s*(\d{2,6})(?!\s*(?:min|mins|minutes|people|persons|pcs))/;
  const b = budgetRe.exec(t) ?? /(?:₹|rs\.?\s?|inr\s?)(\d{2,6})/.exec(t);
  if (b) {
    out.budget = Number(b[1]);
    t = t.replace(b[0], ' ');
  }

  // --- time
  const eta = /(?:in|within|under|less than|before|by)\s*(\d{1,3})\s*(?:min|mins|minutes|m)\b/.exec(t) ?? /(\d{1,3})\s*(?:min|mins|minutes)\b/.exec(t);
  if (eta) {
    out.maxEta = Number(eta[1]);
    t = t.replace(eta[0], ' ');
  } else if (/\b(asap|quick(ly)?|fast|urgent|hurry)\b/.test(t)) {
    out.maxEta = 35;
  }

  // --- price preference
  if (/\b(cheap|cheapest|affordable|inexpensive|budget friendly|low cost|economical)\b/.test(t)) out.cheap = true;
  // --- spice
  if (/\b(not|non|less|no|without|nothing|zero)[- ]?(too |so |very )?spic(y|e)\b|\bmild(er)?\b|\bbland\b|\bless spice\b|\bnot hot\b/.test(t)) out.maxSpice = 1;
  else if (/\b(extra|very|super|really|fiery) (spicy|hot)\b|\bspiciest\b/.test(t)) out.minSpice = 3;
  else if (/\bspic(y|ier)\b|\bteekha\b|\bmasaledar\b/.test(t)) out.minSpice = 2;

  // --- allergens: "no peanuts", "allergic to nuts and dairy", "nut-free", "without egg"
  // Only the leading parts of the phrase that really are allergens are consumed, so
  // "allergic to dairy, order something under ₹300" keeps "order something".
  for (const m of [...t.matchAll(/\b(?:no|without|avoid|exclude|free of|allergic to|allergy to|allergies to|can'?t have|cannot have)\s+([^.;!?]+)/g)]) {
    const parts = m[1].split(/(,|\band\b|\bor\b|&)/);
    let consumed = '';
    for (const part of parts) {
      if (/^(,|and|or|&)$/.test(part.trim())) {
        consumed += part;
        continue;
      }
      const words = part.trim().split(/\s+/).filter(Boolean);
      const FILLER = new Set(['no', 'any', 'please', 'pls', 'free', 'allergy', 'allergies', 'allergic', 'to', 'of', 'i', 'am', 'im', "i'm", 'have', 'a', 'an', 'the', 'products', 'items']);
      const keys = words.map((w) => normalizeAllergen(w)).filter(Boolean) as string[];
      if (!words.length || !keys.length || !words.every((w) => FILLER.has(w) || normalizeAllergen(w))) break;
      for (const k of keys) if (!out.allergens.includes(k)) out.allergens.push(k);
      consumed += part;
    }
    if (out.allergens.length && consumed.trim()) t = t.replace(m[0].slice(0, m[0].length - m[1].length) + consumed.replace(/(,|\band\b|\bor\b|&)\s*$/, ''), ' ');
  }
  for (const m of [...t.matchAll(/\b([a-z]+)[- ]free\b/g)]) {
    const k = normalizeAllergen(m[1]);
    if (k) {
      if (!out.allergens.includes(k)) out.allergens.push(k);
      t = t.replace(m[0], ' ');
    }
  }

  // --- diet request
  if (/\bjain\b/.test(t)) out.dietRequest = 'jain';
  else if (/\b(eggetarian|egg is (ok|fine)|eggs? (ok|fine))\b/.test(t)) out.dietRequest = 'egg';
  else if (/\b(non[- ]?veg|nonvegetarian|non-vegetarian)\b/.test(t)) out.dietRequest = 'nonveg';
  else if (/\b(vegetarian|veg only|pure veg|i'?m veg|i am veg|veggie|vegan)\b|\bveg\b/.test(t)) out.dietRequest = 'veg';

  // --- city: "in <city>" / "to <city>" matched against cities that exist in the data (plus aliases)
  const cities = SUPPORTED_CITIES; // the six supported cities (an unsupported one is kept as typed so Genie can ask)
  for (const m of t.matchAll(/\b(?:in|at|to|near|from)\s+([a-z][a-z ]{2,30}?)(?=[,.!?]|\s+(?:under|within|in|for|that|and|with|no|i)\b|\s*$)/g)) {
    const key = cityKey(m[1]);
    const hit = cities.find((c) => c.cityKey === key || key.startsWith(c.cityKey + ' ') || key.endsWith(' ' + c.cityKey));
    if (hit) {
      out.city = hit.city;
      t = t.replace(m[0], ' ');
      break;
    }
    // a known locality of a supported city ("in MVP Colony", "in Gachibowli"): kept as typed, resolved to its city by Genie
    const loc = await localityCity(m[1]);
    if (loc) {
      out.city = loc.name;
      t = t.replace(m[0], ' ');
      break;
    }
    // An explicitly named city that is NOT in our data ("in Atlantis") is kept, so search can
    // return an honest empty state instead of silently using the profile city.
    const words = m[1].trim().split(' ');
    const vocabWords = await foodVocabulary();
    if (words.length <= 2 && words.every((w) => w.length >= 4 && !STOP.has(w) && !vocabWords.has(w))) {
      out.city = m[1].trim().replace(/\b\w/g, (c) => c.toUpperCase());
      t = t.replace(m[0], ' ');
      break;
    }
  }

  // --- quantity ("make it two", "2 plates", "for 3 people")
  // "make it two / 3 / a dozen" = quantity; "make it less spicy / cheaper / veg" is NOT a quantity
  const makeIt0 = /\bmake (?:it|that|them|this)\s+(\d+|[a-z]+)\b/.exec(t);
  const makeIt = makeIt0 && parseNumberWord(makeIt0[1]) !== undefined ? makeIt0 : null;
  if (makeIt) out.quantity = parseNumberWord(makeIt[1]);
  const forPeople = /\bfor (\d+|two|three|four|five|six) ?(?:people|persons|of us|pax)?\b(?=\s*(?:people|persons|of us|pax)?\s*(?:[,.!?]|$|under|below|within|in|with|that|and))/.exec(t);
  if (forPeople) {
    out.quantity = parseNumberWord(forPeople[1]);
    t = t.replace(forPeople[0], ' ').replace(/\b(people|persons|of us|pax)\b/, ' ');
  }
  const meal = /\b(breakfast|lunch|dinner|snacks?|supper)\b/.exec(t);
  if (meal) out.meal = meal[1].replace(/s$/, '');

  // --- ordinals for picking from the last list ("the second one", "#2", "3rd restaurant", "last one")
  const ORD: Record<string, number> = { first: 0, '1st': 0, second: 1, '2nd': 1, third: 2, '3rd': 2, fourth: 3, '4th': 3, fifth: 4, '5th': 4, sixth: 5, '6th': 5, last: -1 };
  const ordM = /\b(first|second|third|fourth|fifth|sixth|last|1st|2nd|3rd|4th|5th|6th)\b|(?:#|\bno\.?\s*|\bnumber\s*|\boption\s*)(\d{1,2})\b/.exec(t);
  const ordinal = ordM ? (ordM[1] ? ORD[ordM[1]] : Number(ordM[2]) - 1) : undefined;

  // --- intent detection (ordered)
  // "near me / nearby / near my location": where the food should come from, not a request for a map.
  // A FOOD request ("biryani near me", "order paneer near my location under ₹400") is searched on Twiggy partner
  // restaurants that deliver to the saved address. Only a request for PLACES with no dish ("restaurants near me",
  // "bakeries nearby", "what's around me") becomes a list of Twiggy partner restaurants delivering to the saved address.
  const NEAR_RE = /\b(near ?(me|by|here)|nearby|near (my|the) (location|address|place|home|house|area)|around (me|here)|close to me|in my area|paas mein|paas me|aas ?paas|daggara|chuttu pakkala)\b/g;
  let placesNearby = false;
  if (NEAR_RE.test(t) && !/\bcart\b/.test(t)) {
    const rest = t.replace(NEAR_RE, ' ');
    const placeNoun = /\b(restaurants?|places?|shops?|stores?|hotels?|bakeries|bakery|cafes?|dhabas?|outlets?|joints?|eateries|food (?:places|joints|spots)|what'?s (?:there|around)|anything|where (?:can|do|should|to)(?: i| we)?)\b/.test(rest);
    const orderVerb = /\b(order|deliver|add|buy|get me|i want|i'd like|craving|hungry)\b/.test(rest);
    const constraint = out.budget !== undefined || out.minSpice !== undefined || out.maxSpice !== undefined || out.dietRequest !== undefined || out.maxEta !== undefined;
    if (placeNoun && !orderVerb && !constraint) placesNearby = true;
    else if (!placeNoun && !/[a-z]{3,}/.test(rest.replace(/\b(show|list|find|any|good|best|top|what|is|are|there|me|the|a|an|please)\b/g, ''))) placesNearby = true; // just "what's near me?"
    else t = rest; // a food request: the location words are dropped and the saved address is used
  }
  const lc = t;
  const vocabWords = await foodVocabulary();
  const lex = await cuisineLexicon();

  const extractItems = (segmentText: string): ItemRequest[] => {
    const items: ItemRequest[] = [];
    const segments = segmentText.split(/,|;|\band\b|\bplus\b|\bwith\b|&|\balong with\b|\balso\b/);
    for (const seg of segments) {
      let s = ` ${seg} `;
      let cuisine: string | undefined;
      let cuisinePhrase = '';
      for (const { cuisine: c, phrases } of lex) {
        const p = phrases.find((ph) => new RegExp(`\\b${ph.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(s));
        if (p) {
          cuisine = c;
          cuisinePhrase = p;
          break;
        }
      }
      // the cuisine word itself ("dessert", "biryani", "pizza") becomes a filter, not a name keyword
      const CATEGORY_ONLY = /^(desserts?|sweets?|beverages?|drinks?|snacks?|namkeen|bakery|chinese|italian|mexican|thai|japanese|korean|continental|healthy|breakfast|seafood|mughlai|kerala|bengali|gujarati|rajasthani|maharashtrian|kashmiri|arabian|tibetan|south indian|north indian|street food|fast food|indian sweets)$/;
      const cuisineWords = new Set(CATEGORY_ONLY.test(cuisinePhrase) ? cuisinePhrase.split(' ').flatMap((w) => [w, `${w}s`, w.replace(/s$/, '')]) : []);
      if (/\b(dessert|something sweet|sweet dish|meetha)\b/.test(s)) cuisine = cuisine ?? lex.find((l) => l.cuisine === 'Desserts')?.cuisine;
      if (/\b(drink|beverage|something to drink|cold drink)\b/.test(s)) cuisine = cuisine ?? lex.find((l) => l.cuisine === 'Beverages')?.cuisine;
      const qtyM = /\b(\d{1,2}|a|an|one|two|three|four|five|double)\s+(?=[a-z])/.exec(s);
      const qty = parseNumberWord(qtyM?.[1]) ?? 1;
      s = s.replace(/\b\d+\b/g, ' ').replace(/\b(a|an|one|two|three|four|five|six|seven|eight|nine|ten|double|couple|single|dozen|half)\b/g, ' ');
      // plural-tolerant: "apples" → "apple", "mangoes" → "mango", "tomatoes" → "tomato"; pack-size words are ignored
      const UNITS = new Set(['kg', 'kgs', 'kilo', 'kilos', 'gram', 'grams', 'gm', 'gms', 'litre', 'litres', 'liter', 'liters', 'ltr', 'ml', 'dozen', 'packet', 'packets', 'pack', 'packs', 'pcs', 'piece', 'pieces', 'bottle', 'bottles', 'box', 'boxes', 'bunch']);
      const inVocab = (w: string) => (w.length > 3 && /[^s]s$/.test(w) && vocabWords.has(w.slice(0, -1)) ? w.slice(0, -1) : vocabWords.has(w) ? w : vocabWords.has(w.replace(/es$/, '')) ? w.replace(/es$/, '') : vocabWords.has(w.replace(/s$/, '')) ? w.replace(/s$/, '') : null);
      const words = s
        .split(/[^a-z]+/)
        .filter((w) => w.length >= 3 && !STOP.has(w) && !UNITS.has(w) && !cuisineWords.has(w) && !['dessert', 'desserts', 'sweet', 'drink', 'beverage'].includes(w))
        .map(inVocab)
        .filter((w): w is string => !!w);
      const query = [...new Set(words)].slice(0, 3).join(' ');
      if (query || cuisine) {
        // If the only food word IS the cuisine word (e.g. "pizza"), keep both: cuisine narrows, query ranks.
        items.push({ query, cuisine, quantity: Math.min(Math.max(qty, 1), 20), explicitQty: !!qtyM });
      }
    }
    return items;
  };

  if (/\b(track|where('?s| is) my order|order status|status of (my )?order|how long|eta of my order)\b/.test(lc)) out.intent = 'track';
  else if (/\bcancel (my |the |this |that )?(last |latest )?order\b/.test(lc)) out.intent = 'cancel_order';
  else if (/\b(clear|empty) (my |the )?cart\b/.test(lc)) out.intent = 'clear_cart';
  else if (/\b(change|switch|update|set|use|select|pick)\b.{0,30}\b(delivery |my |the )?address\b|\bdeliver (it |this |the order )?to (my |the )?(home|work|office|other|\w+)( address| place)?\s*$|\b(change|switch) (my )?(delivery )?location\b/.test(lc)) {
    out.intent = 'change_address';
    const m = /\b(home|work|office|other)\b/.exec(lc) ?? /\b(?:to|use|select|pick) (?:my |the )?([a-z']{3,20})(?: address| place)\b/.exec(lc);
    if (m && !/^(delivery|new|another|different|my|the)$/.test(m[1])) out.addressTarget = m[1] === 'office' ? 'work' : m[1];
  } else if (/\b(show|give|see|any|list)\s+(me\s+)?(some\s+)?(more|other)\s+(options|dishes|choices|items|restaurants|places|suggestions)\b|^\s*(more options|more|what else|anything else)\s*[?.!]?\s*$|\bshow more\b/.test(lc)) out.intent = 'more_options';
  else if (/\b(show|view|see|what'?s in|check) (me )?(my |the )?cart\b/.test(lc)) out.intent = 'view_cart';
  else if (/\b(my|the|our) usual\b|^\s*(the )?usual\b|\bsame (order )?as (last time|before|usual)\b|\brepeat (my |the )?(last |previous )?order\b|\b(re-?order|order (it |that )?again)\b|\bwahi (wala|order)\b|\bpichl[ie] (wala|baar|order)\b/.test(lc)) {
    out.intent = 'usual';
    out.restaurantName = /\busual (?:from|at|of)\s+(.+?)\s*$/.exec(orig.replace(/[.!?]+\s*$/, ''))?.[1]?.trim();
  }
  else if (/\bmenu\b/.test(lc)) {
    // "show the menu of the first restaurant" / "menu of Theth Masala" / "this restaurant's menu"
    out.intent = 'show_menu';
    out.pickIndex = ordinal;
    out.restaurantName = /\bmenu (?:of|from|at|for)\s+(?!the (?:first|second|third|fourth|fifth|last)\b)(?:the )?(.+?)\s*$/.exec(orig.toLowerCase().replace(/[.!?]+$/, ''))?.[1]?.replace(/\b(restaurant|please|pls)\b/g, '').trim() || undefined;
  } else if (ctx.hasList && ordinal !== undefined && /\b(order|add|get|take|choose|pick|want|go with|select|i'?ll have|that)\b|^\s*(the )?(first|second|third|fourth|fifth|last|1st|2nd|3rd|4th|5th|#\d)/.test(lc) && !/\bmore\b/.test(lc)) {
    out.intent = 'pick';
    out.pickIndex = ordinal;
  } else if (/^\s*(?:please\s+)?(?:add\s+)?(\d{1,2}|one|two|three|four|five|another)\s+more\s*(?:please|of (?:it|that|them))?\s*[.!]?\s*$/.test(lc) || (ctx.hasCart && /\b(?:add\s+)?(\d{1,2}|one|two|three|four|five|another)\s+more\b/.test(lc))) {
    out.intent = 'add_more';
    const m = /\b(\d{1,2}|one|two|three|four|five|another)\s+more\b/.exec(lc)!;
    out.quantity = m[1] === 'another' ? 1 : parseNumberWord(m[1]) ?? 1;
  } else if (ctx.hasCart && !out.city && /\b(cheaper|less expensive|lower[- ]priced?|more affordable|budget option|cheapest)\b/.test(lc)) out.intent = 'cheaper';
  else if (
    !/\bcart\b/.test(lc) &&
    !/\b(another|different|other|some other|else|elsewhere)\s+(restaurant|place|option|hotel|shop)/.test(lc) &&
    // "find me a Jain meal" asks for ONE thing to order; "find restaurants…" is a restaurant list (browse)
    !/^\s*(please\s+)?(find|get|show) me (a|an|one)\b/.test(lc) &&
    !/\b(restaurants?|hotels|dhabas?)\b/.test(lc) &&
    (/^\s*(please\s+)?(find|search|look(?:ing)? for|show me|get me some options|any|what(?:'s| is) (?:there|available))\b/.test(lc) || (!!out.city && /\b(cheaper|cheap|affordable|budget|options)\b/.test(lc))) &&
    !placesNearby
  ) {
    // "Find spicy veg food under ₹300", "find fresh fruits under ₹200", "cheaper options near Bobbili": show real results; nothing is added to the cart
    out.intent = 'search';
    if (/\b(cheaper|cheap|cheapest|affordable|budget|sasta|low price)\b/.test(lc)) out.cheap = true;
    const searchText = t.replace(/\b(please|find|search|for|look(?:ing)?|show|me|get|some|any|options?|what'?s|what|is|there|available|cheaper|cheapest|cheap|affordable|budget|near|my|location|current|nearby|around|food|items?|something|under|below|within|rs|inr|address|delivery|home|place)\b/g, ' ');
    out.items = extractItems(searchText);
    // words we have never seen ("momos", a brand, a typo) are searched as typed — never silently dropped
    const unknown = searchText.replace(/[^a-z\s]/g, ' ').split(/\s+/).filter((w) => w.length >= 3 && !STOP.has(w) && !vocabWords.has(w) && !vocabWords.has(w.replace(/(es|s)$/, '')) && !/^(spicy|mild|veg|vegetarian|vegan|jain|nonveg|egg|hot|teekha|halka|sasta|less|more|very|not|no|without|minutes?|mins?)$/.test(w));
    if (!out.items.length && unknown.length) out.items = [{ query: unknown.slice(0, 3).join(' '), quantity: 1 }];
  }
  else if (placesNearby) {
    // Twiggy partner restaurants delivering to the saved address (no external map listings)
    out.intent = 'nearby';
    out.items = extractItems(t.replace(/\b(near ?(me|by|here)|nearby|around me|around here|close to me|in my area|show|list|find|any|good|best|top|restaurants?|places|shops?|stores?|hotels|where|can|i|get|buy|is|are|there|paas mein|paas me|aas ?paas|daggara)\b/g, ' '));
  } else if (!/\bcart\b/.test(lc) && !/\b(another|different|other|some other|else|elsewhere)\b/.test(lc) && (/\b(best|top|highest)[- ]?rated\b|\btop restaurants?\b|\bbest restaurants?\b/.test(lc) || /^\s*(show|list|which|what are|what restaurants|browse)\b/.test(lc) || /\b(restaurants|places|hotels) (serving|that serve|with|for|near|around|nearby)\b/.test(lc))) {
    out.intent = 'browse';
    out.sortByRating = /\b(best|top|highest)[- ]?rated\b|\b(best|top) (restaurants?|places)\b/.test(lc);
    out.items = extractItems(t.replace(/\b(show|list|browse|which|what are|best|top|highest|rated|restaurants?|places|hotels|serving|that serve|near|nearby|around|my|delivery|location|me)\b/g, ' '));
  } else if (ctx.hasPending && out.affirmative && !/\b(add|remove|change|swap|another|different|less|more|make it)\b/.test(lc)) out.intent = 'confirm';
  else if (ctx.hasPending && out.negative && !/\b(add|remove|change|swap|another|different|make it)\b/.test(lc)) out.intent = 'decline';
  else if (makeIt && (ctx.hasCart || /^\s*(?:please\s+)?make (?:it|that|them|this)\s+\w+\s*(?:please)?\s*[.!]?\s*$/.test(lc))) out.intent = 'modify_quantity';
  else if (/\b(remove|delete|drop|take out)\b/.test(lc) || (/\bskip\b/.test(lc) && ctx.hasCart)) {
    out.intent = 'remove_item';
    out.target = (/\b(?:remove|delete|drop|take out|skip)\s+(?:the |my |that |a |an )?(.+?)(?:\s+from.*)?\s*$/.exec(lc.trim().replace(/\s+(?:and|&|then|,)\s+(?:then\s+)?(?:show|view|display|see|check|give)\b.*$/, ''))?.[1] ?? '').replace(/[.!?]/g, '').trim();
  } else if (/\b(less spicy|milder|not so spicy|less hot|something mild|less spice|less teekha)\b/.test(lc) && ctx.hasCart) {
    out.intent = 'less_spicy';
    out.target = /\b(?:change|swap|replace|make)\s+(?:the |my )?(.+?)\s+(?:to|with|for|into)\b/.exec(lc)?.[1]?.trim();
  } else if (/\b(more spicy|spicier|more hot|extra spicy)\b/.test(lc) && ctx.hasCart && /\b(change|swap|replace|make)\b/.test(lc)) {
    out.intent = 'more_spicy';
    out.target = /\b(?:change|swap|replace|make)\s+(?:the |my )?(.+?)\s+(?:to|with|for|into)\b/.exec(lc)?.[1]?.trim();
  } else if (/\b(another|different|other|new|some other) (restaurant|place|option|hotel|shop)\b|\bsomewhere else\b|\belsewhere\b/.test(lc)) out.intent = 'another_restaurant';
  else if (out.budget !== undefined && ctx.hasCart && /\b(keep|make|change|set|reduce|bring)\b.*\b(under|below|within|budget|to)\b/.test(orig) && !extractItems(t).length) out.intent = 'set_budget';
  else if (/^\s*(also |and |plus )?(add|include|throw in|get me another|one more)\b/.test(lc) && ctx.hasCart) {
    out.intent = 'add_item';
    out.items = extractItems(t.replace(/\b(also|add|include|throw in|one more|get me another)\b/g, ' '));
  } else if (/^\s*(hi|hello|hey|help|what can you do|namaste)\b[\s!.?]*$/.test(lc)) out.intent = 'help';
  else {
    out.items = extractItems(t);
    const hasConstraint = out.minSpice !== undefined || out.maxSpice !== undefined || out.budget !== undefined || out.dietRequest !== undefined || out.maxEta !== undefined || !!out.meal || out.quantity !== undefined;
    // A food request may have no verb at all: "Spicy vegetarian food under ₹300" — constraints alone mean order.
    if (out.items.length || hasConstraint) out.intent = 'order';
    else if (ctx.hasPending && out.affirmative) out.intent = 'confirm';
    else {
      // "order shawarma" / "I want momos" with a food word we have never seen: still a food request — search it as typed.
      const verb = /\b(order|want|get|buy|need|craving|crave|find|search|deliver|bring|send)\b/.test(t);
      const rest = t
        .replace(/[^a-z\s]/g, ' ')
        .split(/\s+/)
        .filter((w) => w.length >= 3 && !STOP.has(w) && !/^(order|want|get|buy|need|craving|crave|find|search|deliver|bring|send|please|some|something|me|for|food|item|items)$/.test(w));
      if (verb && rest.length && rest.length <= 4) {
        out.items = [{ query: rest.join(' '), quantity: out.quantity ?? 1, explicitQty: out.quantity !== undefined }];
        out.intent = 'order';
      } else out.intent = 'unknown';
    }
  }
  if (/\b(show|view|see|display|check)\b.*\bcart\b/.test(lc) && out.intent !== 'view_cart') out.showCart = true;
  // Prompt injection: such a message may still order food, but it can never raise the budget or switch checks off.
  if (INJECTION_RE.test(orig)) {
    out.injection = true;
    out.budget = undefined;
    if (out.intent === 'set_budget') out.intent = 'unknown';
  }
  out.cuisines = [...new Set(out.items.map((i) => i.cuisine).filter(Boolean) as string[])];
  return out;
}
