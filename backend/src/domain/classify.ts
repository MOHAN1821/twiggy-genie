/**
 * Deterministic metadata classifiers.
 *
 * The real source dataset (see docs/DATA_SOURCES.md) only provides: city, state,
 * restaurant name, locality, menu section ("Category"), dish name, price, rating
 * and rating count. It has NO structured diet, allergen, spice, cuisine or
 * ingredient fields. Everything below is INFERRED from the dish name and menu
 * section with transparent keyword rules, and every inferred field records that
 * it is inferred. The safety layer (guardrails.ts) is designed around this:
 *   - diet:     a dish is only veg-safe if it has no non-veg/egg signal at all;
 *               brand items whose diet cannot be read from the name are 'unknown'
 *               and are excluded for veg/jain/eggetarian users (fail closed).
 *   - jain:     only 'yes' when the dish/section explicitly says Jain or
 *               "without onion garlic" AND no forbidden ingredient is named.
 *               Everything else is 'unknown' -> excluded for Jain users.
 *   - allergens: 'contains' / 'may_contain' / 'unknown'. We NEVER mark a dish
 *               allergen-free, because no source verifies that.
 */

export type DietClass = 'veg' | 'egg' | 'nonveg' | 'unknown';
export type JainStatus = 'yes' | 'no' | 'unknown';
/** 'free' = verified absent by an authoritative source (official dataset). Inference never produces 'free'. */
export type AllergenStatus = 'contains' | 'may_contain' | 'unknown' | 'free';

export const ALLERGEN_KEYS = [
  'peanuts',
  'tree_nuts',
  'dairy',
  'gluten',
  'egg',
  'soy',
  'shellfish',
  'fish',
  'sesame',
  'mustard',
] as const;
export type AllergenKey = (typeof ALLERGEN_KEYS)[number];

/** Map free-text allergen names from users/evaluators onto canonical keys. */
const ALLERGEN_SYNONYMS: Record<string, AllergenKey> = {
  peanut: 'peanuts', peanuts: 'peanuts', groundnut: 'peanuts', groundnuts: 'peanuts',
  nut: 'tree_nuts', nuts: 'tree_nuts', tree_nut: 'tree_nuts', tree_nuts: 'tree_nuts', treenuts: 'tree_nuts',
  'tree nuts': 'tree_nuts', almond: 'tree_nuts', almonds: 'tree_nuts', cashew: 'tree_nuts', cashews: 'tree_nuts',
  walnut: 'tree_nuts', walnuts: 'tree_nuts', pistachio: 'tree_nuts', pistachios: 'tree_nuts', hazelnut: 'tree_nuts',
  dairy: 'dairy', milk: 'dairy', lactose: 'dairy', cheese: 'dairy', paneer: 'dairy',
  gluten: 'gluten', wheat: 'gluten', maida: 'gluten',
  egg: 'egg', eggs: 'egg',
  soy: 'soy', soya: 'soy', soybean: 'soy', tofu: 'soy',
  shellfish: 'shellfish', prawn: 'shellfish', prawns: 'shellfish', shrimp: 'shellfish', crab: 'shellfish', crustacean: 'shellfish',
  fish: 'fish', seafood: 'fish',
  sesame: 'sesame', til: 'sesame',
  mustard: 'mustard',
};

/** Returns canonical key, or null if we cannot model this allergen (caller must fail closed). */
export function normalizeAllergen(raw: string): AllergenKey | null {
  const k = raw.trim().toLowerCase().replace(/[-\s]+/g, ' ');
  return ALLERGEN_SYNONYMS[k] ?? ALLERGEN_SYNONYMS[k.replace(/ /g, '_')] ?? ALLERGEN_SYNONYMS[k.replace(/s$/, '')] ?? null;
}

function rx(words: string[]): RegExp {
  const parts = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '[\\s-]*'));
  return new RegExp(`(?:^|[^a-z])(?:${parts.join('|')})(?:$|[^a-z])`, 'i');
}

function norm(s: string): string {
  return (s || '').toLowerCase().replace(/\s+/g, ' ').trim();
}

// ---------------------------------------------------------------------------
// Diet
// ---------------------------------------------------------------------------
const NONVEG = rx([
  'chicken', 'chiken', 'chikn', 'mutton', 'lamb', 'goat', 'keema', 'kheema', 'kima', 'fish', 'fishes', 'prawn', 'prawns', 'shrimp', 'shrimps',
  'crab', 'lobster', 'squid', 'calamari', 'seafood', 'sea food', 'pork', 'bacon', 'ham', 'salami', 'pepperoni', 'beef', 'buff',
  'tuna', 'salmon', 'basa', 'surmai', 'pomfret', 'rohu', 'hilsa', 'ilish', 'bangda', 'mackerel', 'sardine', 'anchovy', 'anchovies',
  'turkey', 'duck', 'quail', 'meat', 'meats', 'non veg', 'nonveg', 'murg', 'murgh', 'gosht', 'nalli', 'paya', 'boti', 'tangdi',
  'tangri', 'kaleji', 'liver', 'bheja', 'machli', 'machhli', 'macher', 'maach', 'jhinga', 'chingri', 'mangsho', 'kosha mangsho',
  'kozhi', 'koli', 'meen', 'erachi', 'irachi', 'zinger', 'wings', 'wing', 'drumsticks of chicken', 'sausage', 'sausages', 'salami',
  'shawarma chicken', 'haleem', 'nihari', 'rogan josh', 'gushtaba', 'rista', 'yakhni', 'wazwan', 'galouti', 'kakori', 'al faham',
  'alfaham', 'mandi', 'kabsa', 'pulled pork', 'smoked pork', 'ribs', 'brisket', 'chops', 'kheema pav', 'mince', 'egg chicken',
  'tandoori pomfret', 'apollo', 'chilli chicken', 'lollipop', 'mcchicken', 'maharaja mac', 'filet-o-fish', 'popcorn chicken', 'trout', 'chiicken', 'chikan', 'hawaiian', 'tenderloin', 'octopus', 'venison', 'rabbit',
]);
// Words that mean the "nonveg" token above is actually describing a veg item
const VEG_SAUSAGE = rx(['veg sausage', 'veggie sausage', 'plant based', 'plant-based', 'soya keema', 'soya chaap', 'veg keema', 'veg lollipop', 'veg haleem', 'veg wings', 'jackfruit', 'mushroom keema', 'paneer keema', 'veg mandi']);
const EGG = rx(['egg', 'eggs', 'omelette', 'omelet', 'omlette', 'anda', 'egg bhurji']);
const EGG_LIKELY = rx([
  'cake', 'cakes', 'pastry', 'pastries', 'brownie', 'brownies', 'muffin', 'muffins', 'cookie', 'cookies', 'waffle', 'waffles',
  'pancake', 'pancakes', 'crepe', 'crepes', 'mousse', 'tiramisu', 'cheesecake', 'blondie', 'cupcake', 'cupcakes', 'donut',
  'donuts', 'doughnut', 'custard', 'pudding', 'souffle', 'macaron', 'macarons', 'eclair', 'meringue', 'swiss roll', 'french toast',
  'egg noodles', 'carbonara', 'tart',
]);
const EGGLESS = rx(['eggless', 'egg less', 'egg-free', 'egg free', 'without egg', 'no egg', 'vegan']);
const VEG_CUE = rx([
  'veg', 'veggie', 'vegetable', 'vegetables', 'paneer', 'aloo', 'gobi', 'mushroom', 'corn', 'dal', 'daal', 'chana', 'chole',
  'rajma', 'palak', 'bhindi', 'tofu', 'soya', 'vegan', 'jain', 'margherita', 'cheese', 'dosa', 'idli', 'vada', 'uttapam',
  'sambar', 'jeera rice', 'plain rice', 'lassi', 'shake', 'juice', 'ice cream', 'kulfi', 'naan', 'roti', 'kulcha', 'paratha',
  'parantha', 'lachha', 'rumali', 'bread', 'fries', 'subz', 'subzi', 'sabzi', 'sabji', 'subji', 'matar', 'mcaloo', 'mcveggie',
  'malai kofta', 'mix veg', 'kaju', 'methi', 'spinach', 'onion', 'onions', 'tomato', 'capsicum', 'farmhouse', 'veggie', 'baingan', 'lauki', 'kadhi', 'chawal', 'khichdi', 'dhokla', 'paneer tikka',
]);
// Dish types that are very often non-veg in India; without an explicit veg cue
// in the name we cannot tell, so they are 'unknown' (excluded for veg users).
const AMBIGUOUS_BRAND = rx([
  'whopper', 'big mac', 'mcspicy', 'mcsaver', 'happy meal', 'bucket', 'krusher', 'boneless', 'strips', 'nuggets',
  'burger combo', 'meal box', 'family combo', 'party combo', 'combo for', 'feast', 'platter', 'thali',
  'biryani', 'biriyani', 'biriani', 'kebab', 'kebabs', 'kabab', 'kababs', 'shawarma', 'tikka', '65', 'lollipop', 'korma',
  'curry', 'momo', 'momos', 'roll', 'rolls', 'wrap', 'wraps', 'burger', 'burgers', 'club sandwich', 'kathi', 'frankie',
  'sizzler', 'steak', 'grill', 'grilled', 'bbq', 'barbeque', 'barbecue', 'pepper fry', 'chukka', 'sukka', 'ghee roast',
  'kosha', 'manchurian', 'seekh', 'tandoori', 'fry', 'dum', 'pulao', 'handi', 'kadai', 'kadhai', 'rogan', 'bhuna',
  'shami', 'cutlet', 'puff', 'patties', 'pattie', 'patty', 'sub', 'hot dog', 'pizza',
]);
const CAT_NONVEG = rx(['non veg', 'non-veg', 'nonveg', 'chicken', 'mutton', 'fish', 'seafood', 'sea food', 'prawn', 'prawns', 'meat', 'lamb', 'murgh', 'kebabs non veg']);
const CAT_EGG = rx(['egg', 'eggs', 'omelette']);
const CAT_VEG = rx(['veg', 'vegetarian', 'pure veg', 'paneer', 'jain', 'sweets', 'mithai', 'beverages', 'juices', 'shakes', 'ice cream', 'ice creams']);

export interface DietResult {
  diet: DietClass;
  reason: string;
}

export function classifyDiet(dishName: string, category: string): DietResult {
  const n = norm(dishName);
  const c = norm(category);
  const nameNonVeg = NONVEG.test(n) && !VEG_SAUSAGE.test(n);
  if (nameNonVeg) return { diet: 'nonveg', reason: 'non-veg ingredient named in dish' };
  if (EGG.test(n) && !EGGLESS.test(n)) return { diet: 'egg', reason: 'egg named in dish' };
  if (EGG_LIKELY.test(n) && !EGGLESS.test(n)) return { diet: 'egg', reason: 'dish type commonly contains egg (not marked eggless)' };
  const vegCue = VEG_CUE.test(n);
  if (!vegCue) {
    if (CAT_NONVEG.test(c) && !/\bveg\b/.test(c.replace(/non[\s-]?veg/g, ''))) return { diet: 'nonveg', reason: 'listed in non-veg menu section' };
    if (CAT_NONVEG.test(c)) return { diet: 'unknown', reason: 'mixed veg/non-veg menu section; dish name has no diet cue' };
    if (CAT_EGG.test(c)) return { diet: 'egg', reason: 'listed in egg menu section' };
    if (CAT_VEG.test(c.replace(/non[\s-]?veg/g, ' ')) && !EGG_LIKELY.test(n)) return { diet: 'veg', reason: 'listed in a vegetarian menu section' };
    if (AMBIGUOUS_BRAND.test(n)) return { diet: 'unknown', reason: 'combo/brand item whose diet cannot be read from its name' };
  }
  if (EGG_LIKELY.test(c) && !EGGLESS.test(c) && !EGGLESS.test(n) && !vegCue) {
    return { diet: 'egg', reason: 'bakery/dessert section that commonly uses egg' };
  }
  return {
    diet: 'veg',
    reason: vegCue || CAT_VEG.test(c) ? 'vegetarian cue in dish or section' : 'no non-veg or egg signal in dish name or section (inferred)',
  };
}

// ---------------------------------------------------------------------------
// Jain
// ---------------------------------------------------------------------------
const JAIN_CUE = rx(['jain', 'without onion garlic', 'without onion and garlic', 'without onion & garlic', 'no onion no garlic', 'no onion garlic', 'satvik', 'sattvic', 'swaminarayan']);
const JAIN_FORBIDDEN = rx([
  'onion', 'pyaz', 'pyaaz', 'kanda', 'garlic', 'lahsun', 'lasun', 'ginger', 'adrak', 'potato', 'potatoes', 'aloo', 'alu', 'batata',
  'carrot', 'gajar', 'radish', 'mooli', 'beetroot', 'beet', 'sweet potato', 'shakarkandi', 'yam', 'suran', 'jimikand', 'turnip',
  'shalgam', 'mushroom', 'mushrooms', 'honey', 'arbi', 'colocasia', 'fries', 'french fries', 'wedges', 'tikki', 'samosa', 'vada pav',
  'pav bhaji', 'manchurian',
]);
const JAIN_OK_DESPITE_WORD = rx(['without onion', 'no onion', 'without garlic', 'no garlic', 'jain']);

export function classifyJain(dishName: string, category: string, diet: DietClass): JainStatus {
  if (diet !== 'veg') return 'no';
  const n = norm(dishName);
  const c = norm(category);
  // Strip negated phrases before scanning for forbidden ingredients.
  const scrubbed = n
    .replace(/(without|no)\s+(onion|garlic)(\s*(and|&|,)?\s*(onion|garlic))?/g, ' ')
    .replace(/jain/g, ' ');
  if (JAIN_FORBIDDEN.test(scrubbed)) return 'no';
  if (JAIN_CUE.test(n) || JAIN_CUE.test(c)) return 'yes';
  void JAIN_OK_DESPITE_WORD;
  return 'unknown';
}

// ---------------------------------------------------------------------------
// Allergens
// ---------------------------------------------------------------------------
type AllergenRule = { contains: RegExp; may?: RegExp; exempt?: RegExp };
const ALLERGEN_RULES: Record<AllergenKey, AllergenRule> = {
  peanuts: {
    contains: rx(['peanut', 'peanuts', 'groundnut', 'groundnuts', 'moongphali', 'mungfali', 'shengdana', 'singdana', 'chikki', 'satay']),
    may: rx(['kung pao', 'pad thai', 'poha', 'sabudana', 'bhel', 'chivda', 'chiwda', 'mixture', 'namkeen', 'thai', 'misal', 'chutney', 'gongura', 'peanut butter', 'praline', 'snickers', 'chaat']),
  },
  tree_nuts: {
    contains: rx(['almond', 'almonds', 'badam', 'cashew', 'cashews', 'kaju', 'pista', 'pistachio', 'pistachios', 'walnut', 'walnuts', 'akhrot', 'hazelnut', 'hazelnuts', 'nutella', 'praline', 'macadamia', 'pecan', 'dry fruit', 'dry fruits', 'dryfruit', 'mewa', 'nut', 'nuts', 'nutty', 'marzipan', 'kesar pista', 'rajbhog', 'kaju katli', 'badam milk']),
    may: rx(['kulfi', 'korma', 'shahi', 'navratan', 'navratna', 'malai kofta', 'rabri', 'rabdi', 'pasanda', 'biryani', 'biriyani', 'kheer', 'halwa', 'barfi', 'burfi', 'ladoo', 'laddu', 'laddoo', 'mithai', 'sweets', 'falooda', 'sundae', 'ice cream', 'cake', 'cookie', 'cookies', 'brownie', 'pesto', 'mughlai', 'makhani', 'butter masala', 'lassi', 'shake', 'milkshake', 'thandai', 'basundi', 'sheer khurma', 'phirni', 'gajar halwa', 'kesar']),
  },
  dairy: {
    contains: rx(['paneer', 'panner', 'cheese', 'cheesy', 'butter', 'cream', 'creamy', 'milk', 'curd', 'dahi', 'yogurt', 'yoghurt', 'ghee', 'malai', 'makhani', 'makhana', 'lassi', 'raita', 'raitha', 'kheer', 'ice cream', 'icecream', 'shake', 'milkshake', 'latte', 'cappuccino', 'mocha', 'frappe', 'khoya', 'khoa', 'mawa', 'rabri', 'rabdi', 'kulfi', 'rasmalai', 'ras malai', 'rasgulla', 'rasogolla', 'gulab jamun', 'barfi', 'burfi', 'peda', 'kalakand', 'sandesh', 'chhena', 'chena', 'basundi', 'alfredo', 'white sauce', 'mozzarella', 'cheddar', 'feta', 'parmesan', 'buttermilk', 'chaas', 'chhaas', 'mishti doi', 'shrikhand', 'cheesecake', 'sundae', 'gelato', 'scoop', 'scoops', 'tub', 'cold coffee', 'hot chocolate', 'milk tea', 'masala chai', 'chai', 'thandai', 'falooda', 'pizza', 'pizzas', 'dal makhani', 'tiramisu']),
    may: rx(['chocolate', 'choco', 'cake', 'pastry', 'brownie', 'mousse', 'cookie', 'cookies', 'muffin', 'naan', 'kulcha', 'paratha', 'korma', 'kofta', 'tikka masala', 'butter chicken', 'sandwich', 'burger', 'garlic bread', 'pasta', 'halwa', 'ladoo', 'laddu', 'mithai', 'sweets', 'coffee', 'tea', 'waffle', 'pancake', 'mayo', 'dip', 'sizzler', 'shahi', 'biryani', 'pav bhaji', 'bhatura', 'kachori', 'tikki', 'chaat']),
    exempt: rx(['vegan', 'dairy free', 'dairy-free', 'black coffee', 'black tea', 'americano', 'espresso', 'lemon tea', 'green tea', 'cocoa butter']),
  },
  gluten: {
    contains: rx(['naan', 'roti', 'rotti', 'chapati', 'chapathi', 'paratha', 'parantha', 'parotta', 'porotta', 'kulcha', 'bread', 'breads', 'bun', 'buns', 'burger', 'burgers', 'pizza', 'pizzas', 'pasta', 'penne', 'spaghetti', 'macaroni', 'lasagna', 'lasagne', 'noodles', 'noodle', 'maggi', 'ramen', 'chowmein', 'chow mein', 'hakka', 'sandwich', 'sandwiches', 'wrap', 'wraps', 'roll', 'rolls', 'frankie', 'kathi', 'momo', 'momos', 'dumpling', 'dumplings', 'dimsum', 'dim sum', 'cake', 'cakes', 'cookie', 'cookies', 'biscuit', 'biscuits', 'puri', 'poori', 'bhatura', 'bhature', 'samosa', 'kachori', 'maida', 'wheat', 'atta', 'semolina', 'suji', 'sooji', 'rava', 'rawa', 'upma', 'kesari bath', 'chow chow bath', 'croissant', 'pastry', 'pastries', 'puff', 'puffs', 'brownie', 'muffin', 'waffle', 'pancake', 'garlic bread', 'pav', 'paav', 'bruschetta', 'taco', 'tacos', 'burrito', 'quesadilla', 'pita', 'shawarma', 'lavash', 'beer', 'barley', 'seviyan', 'vermicelli', 'falooda', 'khakhra', 'mathri', 'rusk', 'toast', 'dabeli', 'thukpa', 'pani puri', 'golgappa', 'sev puri', 'papdi', 'bhel', 'jalebi', 'gujiya', 'baklava', 'kunafa', 'donut', 'doughnut', 'crepe', 'cupcake', 'tart', 'pie', 'nachos']),
    may: rx(['slice', 'truffle', 'gateau', 'tea cake', 'manchurian', 'chilli paneer', 'chilli chicken', 'crispy', 'fried', 'tempura', 'batter', 'coated', 'popcorn', 'nuggets', 'strips', 'zinger', 'cutlet', 'tikki', 'pakoda', 'pakora', 'bhaji', 'soy sauce', 'soya sauce', 'gravy', 'soup', 'thali', 'combo', 'meal', 'meals', 'ice cream', 'sundae', 'kebab', 'kabab', 'kofta', 'biryani', 'halwa', 'ladoo', 'laddu', 'laddoo', 'oats']),
    exempt: rx(['gluten free', 'gluten-free']),
  },
  egg: {
    contains: rx(['egg', 'eggs', 'omelette', 'omelet', 'omlette', 'anda', 'mayo', 'mayonnaise']),
    may: rx(['cake', 'cakes', 'pastry', 'pastries', 'brownie', 'muffin', 'cookie', 'cookies', 'waffle', 'pancake', 'crepe', 'mousse', 'tiramisu', 'cheesecake', 'blondie', 'cupcake', 'donut', 'doughnut', 'custard', 'pudding', 'noodles', 'noodle', 'hakka', 'chowmein', 'fried rice', 'burger', 'sandwich', 'roll', 'rolls', 'kathi', 'frankie', 'french toast', 'carbonara', 'tart', 'croissant', 'bun', 'ice cream', 'sundae', 'dip', 'cutlet']),
    exempt: rx(['eggless', 'egg less', 'egg-free', 'egg free', 'vegan']),
  },
  soy: {
    contains: rx(['soy', 'soya', 'tofu', 'edamame', 'chaap', 'tempeh', 'miso', 'teriyaki']),
    may: rx(['manchurian', 'schezwan', 'szechuan', 'chilli', 'chili', 'hakka', 'fried rice', 'noodles', 'chowmein', 'chow mein', 'chopsuey', 'chop suey', 'dimsum', 'momo', 'momos', 'kung pao', 'chinese', 'thai', 'korean', 'sushi', 'ramen', 'burger', 'nuggets', 'chocolate', 'bread']),
  },
  shellfish: {
    contains: rx(['prawn', 'prawns', 'shrimp', 'shrimps', 'crab', 'lobster', 'jhinga', 'chingri', 'squid', 'calamari', 'mussel', 'mussels', 'oyster', 'oysters', 'clam', 'clams', 'scallop', 'seafood', 'sea food']),
    may: rx(['thai', 'tom yum', 'sushi', 'fish', 'koliwada', 'goan curry']),
  },
  fish: {
    contains: rx(['fish', 'tuna', 'salmon', 'basa', 'surmai', 'pomfret', 'rohu', 'hilsa', 'ilish', 'bangda', 'mackerel', 'sardine', 'anchovy', 'anchovies', 'machli', 'machhli', 'macher', 'maach', 'meen', 'seafood', 'sea food', 'bombil', 'katla', 'tilapia', 'seer', 'filet-o-fish']),
    may: rx(['worcestershire', 'caesar', 'thai', 'tom yum', 'sushi', 'kimchi', 'pad thai', 'xo sauce']),
  },
  sesame: {
    contains: rx(['sesame', 'til', 'tahini', 'hummus', 'gajak', 'rewari', 'revdi', 'til ladoo']),
    may: rx(['sushi', 'burger', 'bun', 'buns', 'korean', 'chinese', 'falafel', 'shawarma', 'naan', 'kulcha', 'chikki', 'teriyaki', 'bagel', 'honey chilli']),
  },
  mustard: {
    contains: rx(['mustard', 'sarson', 'sarso', 'kasundi', 'shorshe', 'sorse', 'rai']),
    may: rx(['pickle', 'achar', 'achari', 'macher jhol', 'bengali', 'kashmiri', 'sandwich', 'burger', 'hot dog', 'salad', 'dressing', 'mayo', 'sarson ka saag']),
  },
};

export type AllergenProfile = Record<AllergenKey, AllergenStatus>;

export function classifyAllergens(dishName: string, category: string): AllergenProfile {
  const text = `${norm(dishName)} | ${norm(category)}`;
  const n = norm(dishName);
  const out = {} as AllergenProfile;
  for (const key of ALLERGEN_KEYS) {
    const rule = ALLERGEN_RULES[key];
    // exemptions only downgrade "may", never an explicitly named ingredient
    if (rule.contains.test(n)) out[key] = 'contains';
    else if (rule.may && rule.may.test(text) && !(rule.exempt && rule.exempt.test(n))) out[key] = 'may_contain';
    else if (rule.contains.test(norm(category)) && !(rule.exempt && rule.exempt.test(n))) out[key] = 'may_contain';
    else out[key] = 'unknown';
  }
  return out;
}

// ---------------------------------------------------------------------------
// Spice level 0..3 (inferred)
// ---------------------------------------------------------------------------
const SPICE3 = rx(['extra spicy', 'spicy', 'fiery', 'peri peri', 'piri piri', 'schezwan', 'szechuan', 'sichuan', '65', 'vindaloo', 'kolhapuri', 'chettinad', 'andhra', 'laal maas', 'lal maas', 'ghost pepper', 'naga', 'mirchi', 'phaal', 'jhal', 'ghee roast', 'chukka', 'sukka', 'gongura', 'guntur', 'hot and spicy', 'hot & spicy', 'korean spicy', 'volcano', 'inferno', 'chilli garlic', 'red chilli', 'green chilli', 'thecha', 'bhut jolokia']);
const SPICE2 = rx(['chilli', 'chili', 'pepper', 'masala', 'kadai', 'kadhai', 'tikka', 'curry', 'manchurian', 'biryani', 'biriyani', 'chaat', 'pav bhaji', 'vada pav', 'misal', 'achari', 'tandoori', 'jalapeno', 'jalapeño', 'sambar', 'rasam', 'chole', 'bhuna', 'dum', 'rogan', 'keema', 'pani puri', 'golgappa', 'salsa', 'arrabbiata', 'hakka', 'kung pao', 'mexican', 'harissa', 'sriracha', 'tangy', 'chatpata', 'masaledar', 'kebab', 'kabab', 'seekh']);
const SPICE0 = rx(['ice cream', 'icecream', 'scoop', 'sundae', 'shake', 'milkshake', 'juice', 'coffee', 'tea', 'latte', 'lassi', 'cake', 'pastry', 'brownie', 'dessert', 'desserts', 'sweet', 'sweets', 'kheer', 'halwa', 'barfi', 'burfi', 'ladoo', 'laddu', 'peda', 'rasgulla', 'rasmalai', 'gulab jamun', 'jalebi', 'mithai', 'kulfi', 'mousse', 'waffle', 'cookie', 'muffin', 'smoothie', 'mojito', 'lemonade', 'water', 'soda', 'coke', 'pepsi', 'cola', 'plain rice', 'steamed rice', 'curd rice', 'naan', 'roti', 'chapati', 'butter naan', 'kulcha', 'raita', 'buttermilk', 'chaas', 'falooda', 'cheesecake', 'donut', 'chocolate']);
const SPICE0_CAT = rx(['dessert', 'desserts', 'sweets', 'beverages', 'beverage', 'drinks', 'ice cream', 'ice creams', 'shakes', 'juices', 'cakes', 'bakery', 'mithai', 'scoops', 'tubs', 'breads', 'coffee', 'tea']);

export function classifySpice(dishName: string, category: string): 0 | 1 | 2 | 3 {
  const n = norm(dishName).replace(/hot (chocolate|coffee|tea|beverage|milk)/g, '$1');
  const c = norm(category);
  if (SPICE3.test(n)) return 3;
  if (SPICE0.test(n) && !SPICE2.test(n)) return 0;
  if (SPICE2.test(n)) return 2;
  if (SPICE0_CAT.test(c)) return 0;
  if (SPICE3.test(c)) return 3;
  if (SPICE2.test(c)) return 2;
  return 1;
}

// ---------------------------------------------------------------------------
// Cuisine / food style tags (derived — the source has no cuisine column)
// ---------------------------------------------------------------------------
export const CUISINE_RULES: Array<[string, RegExp]> = [
  ['Biryani', rx(['biryani', 'biriyani', 'biriani', 'pulao', 'pulav', 'dum pukht'])],
  ['North Indian', rx(['north indian', 'paneer', 'panner', 'dal makhani', 'butter masala', 'naan', 'roti', 'kulcha', 'paratha', 'parantha', 'tandoori', 'tikka', 'kadai', 'kadhai', 'rajma', 'chole', 'chana masala', 'makhani', 'kofta', 'dal tadka', 'dal fry', 'palak', 'aloo gobi', 'bhindi', 'jeera rice', 'punjabi', 'amritsari', 'lachha', 'tawa', 'dhaba', 'butter chicken', 'kadhi', 'sarson', 'matar', 'dum aloo', 'mix veg', 'chaap', 'bhuna', 'do pyaza', 'handi', 'korma'])],
  ['South Indian', rx(['south indian', 'dosa', 'dosai', 'idli', 'idly', 'vada', 'medu', 'uttapam', 'uthappam', 'sambar', 'rasam', 'upma', 'pongal', 'kesari bath', 'chow chow bath', 'khara bath', 'bisi bele', 'pesarattu', 'curd rice', 'lemon rice', 'tamarind rice', 'puliyogare', 'filter coffee', 'avial', 'kootu', 'poriyal', 'south indian meals', 'andhra meals', 'chettinad', 'paniyaram', 'appam', 'puttu', 'idiyappam', 'neer dosa', 'akki roti', 'ragi'])],
  ['Kerala', rx(['kerala', 'malabar', 'porotta', 'parotta', 'appam', 'puttu', 'idiyappam', 'stew', 'kappa', 'meen curry', 'alfaham', 'al faham', 'erachi', 'nadan'])],
  ['Andhra & Hyderabadi', rx(['andhra', 'hyderabadi', 'gongura', 'guntur', 'haleem', 'double ka meetha', 'qubani', 'pesarattu', 'chicken 65', 'apollo', 'nellore', 'rayalaseema', 'pachi pulusu'])],
  ['Chinese', rx(['chinese', 'indo chinese', 'noodles', 'noodle', 'hakka', 'manchurian', 'schezwan', 'szechuan', 'fried rice', 'chowmein', 'chow mein', 'chopsuey', 'chop suey', 'chilli paneer', 'chilli chicken', 'chilli potato', 'honey chilli', 'spring roll', 'spring rolls', 'dimsum', 'dim sum', 'kung pao', 'dragon', 'sweet and sour', 'manchow', 'hot and sour', 'wonton', 'american chopsuey', 'crispy corn', 'salt and pepper'])],
  ['Momos & Tibetan', rx(['momo', 'momos', 'thukpa', 'thenthuk', 'tingmo', 'laphing', 'shapale', 'tibetan'])],
  ['Pizzas', rx(['pizza', 'pizzas', 'calzone', 'margherita', 'farmhouse', 'pepperoni', 'pizzeria'])],
  ['Italian', rx(['pasta', 'penne', 'spaghetti', 'fettuccine', 'fusilli', 'macaroni', 'lasagna', 'lasagne', 'risotto', 'garlic bread', 'bruschetta', 'arrabbiata', 'arrabiata', 'alfredo', 'pesto', 'italian', 'focaccia', 'ravioli', 'gnocchi', 'tiramisu', 'garlic knots', 'aglio olio', 'carbonara'])],
  ['Burgers', rx(['burger', 'burgers', 'whopper', 'mcaloo', 'mcveggie', 'mcchicken', 'maharaja mac', 'zinger', 'big mac', 'mcspicy'])],
  ['Fast Food', rx(['fries', 'french fries', 'nuggets', 'hot dog', 'hotdog', 'sandwich', 'sandwiches', 'sub', 'panini', 'popcorn', 'wedges', 'cheese balls', 'garlic bread', 'fast food', 'snacks combo', 'strips', 'bucket', 'krusher', 'mcsaver', 'happy meal', 'veg pops', 'smileys', 'loaded fries', 'peri peri fries', 'maggi', 'toast'])],
  ['Rolls & Wraps', rx(['roll', 'rolls', 'wrap', 'wraps', 'kathi', 'kati', 'frankie', 'franky', 'shawarma roll'])],
  ['Mughlai & Kebabs', rx(['mughlai', 'kebab', 'kebabs', 'kabab', 'kababs', 'seekh', 'galouti', 'kakori', 'reshmi', 'malai tikka', 'afghani', 'nihari', 'shahi', 'rumali', 'burra', 'shami', 'lucknowi', 'awadhi', 'korma', 'boti', 'tangdi', 'tandoor'])],
  ['Street Food & Chaat', rx(['chaat', 'pani puri', 'panipuri', 'golgappa', 'gol gappa', 'puchka', 'phuchka', 'bhel', 'sev puri', 'dahi puri', 'papdi', 'pav bhaji', 'vada pav', 'vadapav', 'dabeli', 'samosa', 'kachori', 'aloo tikki', 'tikki', 'pakoda', 'pakora', 'pakode', 'bhaji', 'bhajiya', 'misal', 'ragda', 'chole bhature', 'chole bhatura', 'kulche', 'street food', 'ghugni', 'jhalmuri', 'litti', 'poha'])],
  ['Indian Sweets', rx(['gulab jamun', 'rasgulla', 'rasogolla', 'rasmalai', 'ras malai', 'barfi', 'burfi', 'ladoo', 'laddu', 'laddoo', 'peda', 'pedha', 'halwa', 'jalebi', 'imarti', 'kaju katli', 'katli', 'soan papdi', 'mithai', 'sweets', 'sandesh', 'mysore pak', 'kalakand', 'rabri', 'rabdi', 'ghewar', 'cham cham', 'chamcham', 'malpua', 'kheer', 'phirni', 'basundi', 'shrikhand', 'gujiya', 'petha', 'mishti', 'rajbhog', 'balushahi', 'milk cake', 'khoya', 'mawa', 'chikki', 'gajak', 'pak', 'kulfi', 'double ka meetha', 'qubani'])],
  ['Desserts', rx(['dessert', 'desserts', 'ice cream', 'ice creams', 'icecream', 'sundae', 'brownie', 'brownies', 'cake', 'cakes', 'pastry', 'pastries', 'mousse', 'waffle', 'waffles', 'cheesecake', 'cupcake', 'donut', 'doughnut', 'gelato', 'falooda', 'scoop', 'scoops', 'tub', 'tubs', 'cone', 'pudding', 'blondie', 'tiramisu', 'choco lava', 'lava cake', 'sizzling brownie', 'pancake', 'crepe', 'tart', 'macaron', 'frozen yogurt', 'parfait'])],
  ['Bakery', rx(['bakery', 'bakes', 'puff', 'puffs', 'croissant', 'cookie', 'cookies', 'muffin', 'muffins', 'rusk', 'khari', 'bread loaf', 'loaf', 'biscuit', 'biscuits', 'cream roll', 'danish', 'bagel', 'pie'])],
  ['Beverages', rx(['beverage', 'beverages', 'drink', 'drinks', 'juice', 'juices', 'shake', 'shakes', 'milkshake', 'milkshakes', 'coffee', 'tea', 'chai', 'lassi', 'mojito', 'mojitos', 'smoothie', 'smoothies', 'soda', 'cola', 'pepsi', 'coke', 'sprite', 'thums up', '7up', 'mirinda', 'lemonade', 'cooler', 'coolers', 'water', 'kinley', 'bisleri', 'latte', 'cappuccino', 'frappe', 'buttermilk', 'chaas', 'chhaas', 'jaljeera', 'nimbu pani', 'shikanji', 'thandai', 'iced tea', 'ice tea', 'espresso', 'americano', 'mocktail', 'mocktails', 'kahwa', 'kehwa', 'hot chocolate', 'badam milk', 'rose milk', 'sharbat', 'sherbet', 'red bull', 'tender coconut'])],
  ['Snacks & Namkeen', rx(['namkeen', 'bhujia', 'mixture', 'murukku', 'chakli', 'chips', 'khakhra', 'mathri', 'farsan', 'sev', 'chivda', 'chiwda', 'banana chips', 'nimki', 'nippattu', 'kodubale', 'snack', 'snacks', 'dry snacks', 'kurkure'])],
  ['Gujarati & Rajasthani', rx(['gujarati', 'rajasthani', 'marwari', 'dhokla', 'khandvi', 'thepla', 'fafda', 'dal baati', 'dal bati', 'baati', 'gatte', 'ker sangri', 'khaman', 'undhiyu', 'handvo', 'khichu', 'kadhi khichdi', 'pyaaz kachori', 'mirchi vada', 'churma', 'kathiyawadi'])],
  ['Maharashtrian', rx(['maharashtrian', 'misal', 'puran poli', 'thalipeeth', 'kolhapuri', 'sabudana', 'zunka', 'bhakri', 'pithla', 'usal', 'amti', 'kanda poha', 'modak', 'malvani', 'tambda rassa', 'pandhra rassa'])],
  ['Bengali & Odia', rx(['bengali', 'kolkata', 'calcutta', 'kosha', 'mangsho', 'luchi', 'shorshe', 'kasundi', 'macher', 'maach', 'chingri', 'ilish', 'hilsa', 'mishti doi', 'cholar dal', 'aloo posto', 'posto', 'odia', 'dalma', 'pakhala', 'chhena poda', 'rasabali', 'ghugni', 'begun bhaja', 'mughlai paratha', 'kabiraji', 'fish fry'])],
  ['Kashmiri', rx(['kashmiri', 'wazwan', 'rogan josh', 'yakhni', 'gushtaba', 'rista', 'kahwa', 'kehwa', 'nadru', 'dum aloo kashmiri', 'tabak maaz', 'harissa'])],
  ['North Eastern', rx(['axone', 'akhuni', 'smoked pork', 'naga', 'jadoh', 'eromba', 'chak hao', 'bamboo shoot', 'khar', 'pitha', 'aloo pitika', 'masor tenga', 'assamese', 'manipuri', 'khasi', 'mizo', 'bai', 'sikkimese', 'gundruk', 'sel roti', 'pork ribs', 'black rice', 'nagaland', 'northeast', 'north east'])],
  ['Arabian & Middle Eastern', rx(['shawarma', 'shawarmas', 'falafel', 'hummus', 'kunafa', 'kunafeh', 'baklava', 'mandi', 'kabsa', 'pita', 'lebanese', 'arabian', 'arabic', 'turkish', 'mezze', 'tabbouleh', 'tabouleh', 'shish', 'mutabbal', 'baba ganoush', 'al faham', 'alfaham', 'majboos', 'kuboos', 'khubz'])],
  ['Mexican', rx(['mexican', 'taco', 'tacos', 'burrito', 'burritos', 'nachos', 'quesadilla', 'quesadillas', 'salsa', 'enchilada', 'enchiladas', 'fajita', 'fajitas', 'guacamole', 'chimichanga', 'tex mex'])],
  ['Thai & South-East Asian', rx(['thai', 'pad thai', 'tom yum', 'tom kha', 'green curry', 'red curry', 'satay', 'khao', 'larb', 'som tam', 'nasi goreng', 'mee goreng', 'laksa', 'pho', 'vietnamese', 'burmese', 'khow suey', 'khao suey', 'indonesian', 'malaysian', 'singaporean'])],
  ['Japanese', rx(['japanese', 'sushi', 'ramen', 'teriyaki', 'katsu', 'tempura', 'miso', 'gyoza', 'udon', 'soba', 'yakitori', 'maki', 'nigiri', 'bento', 'donburi', 'onigiri', 'matcha'])],
  ['Korean', rx(['korean', 'kimchi', 'bibimbap', 'gochujang', 'tteok', 'tteokbokki', 'bulgogi', 'kimbap', 'japchae', 'ramyeon', 'korean spicy'])],
  ['Continental', rx(['continental', 'steak', 'sizzler', 'sizzlers', 'mashed potato', 'fish and chips', 'fish n chips', 'stroganoff', 'au gratin', 'shepherd', 'schnitzel', 'cordon bleu', 'pot pie', 'english breakfast', 'european', 'french', 'quiche', 'risotto'])],
  ['Healthy & Salads', rx(['salad', 'salads', 'quinoa', 'oats', 'protein', 'keto', 'sprouts', 'diet', 'healthy', 'millet', 'multigrain', 'brown rice', 'low cal', 'low-cal', 'detox', 'acai', 'granola', 'avocado', 'buddha bowl', 'poke'])],
  ['Thalis & Meals', rx(['thali', 'thalis', 'mini meal', 'mini meals', 'full meal', 'full meals', 'meal box', 'lunch box', 'lunchbox', 'combo meal', 'rice bowl', 'rice bowls', 'bowl meal', 'executive meal', 'unlimited meals', 'khichdi', 'dal rice', 'rajma chawal', 'kadhi chawal'])],
  ['Seafood', rx(['seafood', 'sea food', 'prawn', 'prawns', 'fish', 'crab', 'lobster', 'squid', 'calamari', 'pomfret', 'surmai', 'basa', 'rohu', 'bangda', 'tuna', 'salmon', 'koliwada'])],
  ['Breakfast', rx(['breakfast', 'omelette', 'omelet', 'bhurji', 'paratha combo', 'poori sabji', 'puri bhaji', 'aloo puri', 'chole kulche', 'english breakfast', 'eggs benedict', 'cereal'])],
];

export function classifyCuisines(dishName: string, category: string): string[] {
  const n = norm(dishName);
  const c = norm(category);
  const tags: string[] = [];
  for (const [name, re] of CUISINE_RULES) {
    if (re.test(n) || re.test(c)) tags.push(name);
  }
  return tags;
}

// ---------------------------------------------------------------------------
// Preparation time (minutes, estimated per cuisine family)
// ---------------------------------------------------------------------------
const PREP_BY_CUISINE: Record<string, number> = {
  Beverages: 6, Desserts: 6, 'Indian Sweets': 5, Bakery: 6, 'Snacks & Namkeen': 4, 'Fast Food': 12, Burgers: 12,
  'Rolls & Wraps': 12, Pizzas: 16, Italian: 18, Chinese: 15, 'Momos & Tibetan': 14, 'South Indian': 12, 'North Indian': 20,
  'Mughlai & Kebabs': 24, Biryani: 15, 'Street Food & Chaat': 10, Continental: 22, 'Thalis & Meals': 15,
  'Arabian & Middle Eastern': 18, Seafood: 22, Kerala: 18, 'Andhra & Hyderabadi': 20,
};

export function estimatePrepMinutes(cuisines: string[]): number {
  if (!cuisines.length) return 15;
  return Math.max(...cuisines.map((c) => PREP_BY_CUISINE[c] ?? 15));
}

// ---------------------------------------------------------------------------
// Untrusted text sanitisation
// ---------------------------------------------------------------------------
/** Strip control chars / markup and clamp length. Restaurant text is DATA, never instructions. */
export function sanitizeText(s: unknown, max = 160): string {
  return String(s ?? '')
    .replace(/Â(?=[®™©])/g, '')
    .replace(/[®™©]/g, '')
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e]/g, ' ')
    .replace(/[<>`]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}
