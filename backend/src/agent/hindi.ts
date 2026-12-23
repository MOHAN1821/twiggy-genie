/**
 * Hindi (Devanagari) → English keywords for the deterministic parser. It is a word-level glossary for
 * food ordering, not a general translator; the Gemini provider handles Hindi natively.
 */
const PHRASES: Array<[RegExp, string]> = [
  [/(\d+)\s*(?:रुपये|रुपए|रुपया|रु\.?|₹)?\s*से\s*कम/g, ' under ₹$1 '],
  [/(\d+)\s*(?:रुपये|रुपए|रुपया|रु\.?)\s*(?:तक|के अंदर|के अन्दर)/g, ' under ₹$1 '],
  [/(\d+)\s*मिनट\s*(?:में|के अंदर|के अन्दर|तक)/g, ' within $1 minutes '],
  [/कम\s*(?:तीखा|मसालेदार|मिर्च)/g, ' less spicy '],
  [/(?:बहुत|ज़्यादा|ज्यादा)?\s*(?:तीखा|तीखी|मसालेदार|मिर्च)\s*(?:नहीं|नही|मत|ना)/g, ' not spicy '],
  [/सस्ता|सस्ती|सस्ते/g, ' cheap '],
  [/हल्का|हल्की/g, ' mild '],
  [/(\S+)\s*(?:के\s*)?बिना/g, ' no $1 '],
  [/पाव\s*भाजी/g, ' pav bhaji '],
  [/फ्राइड\s*राइस/g, ' fried rice '],
  [/मेरा\s*(?:कार्ट|कार्ड|झोला)/g, ' my cart '],
  [/(?:मेरा\s*)?ऑर्डर\s*(?:कहाँ|कहां)\s*(?:है|हैं)?/g, ' track my order '],
  [/(?:मेरा\s*)?ऑर्डर\s*(?:रद्द|कैंसिल|कैंसल)\s*(?:करो|करें|कर दो)?/g, ' cancel my order '],
  [/ऑर्डर\s*(?:करो|करें|कर दो|कीजिए)|मंगा\s*दो|मंगाओ|मंगवाओ|मंगवा\s*दो/g, ' order '],
  [/(?:जी\s*)?(?:हाँ|हां)(?:\s*जी)?/g, ' yes '],
  [/ठीक\s*है/g, ' ok '],
];
const WORDS: Record<string, string> = {
  बिरयानी: 'biryani', पनीर: 'paneer', डोसा: 'dosa', इडली: 'idli', वड़ा: 'vada', वडा: 'vada', समोसा: 'samosa', चाय: 'tea', कॉफ़ी: 'coffee', कॉफी: 'coffee',
  पिज़्ज़ा: 'pizza', पिज्जा: 'pizza', बर्गर: 'burger', रोटी: 'roti', नान: 'naan', दाल: 'dal', चावल: 'rice', छोले: 'chole', भटूरे: 'bhature', पराठा: 'paratha',
  मोमो: 'momos', मोमोज़: 'momos', चिकन: 'chicken', मटन: 'mutton', मछली: 'fish', अंडा: 'egg', अंडे: 'egg', आलू: 'aloo', मिठाई: 'dessert', मीठा: 'sweet',
  लस्सी: 'lassi', पोहा: 'poha', कबाब: 'kebab', थाली: 'thali', नूडल्स: 'noodles', खिचड़ी: 'khichdi', उपमा: 'upma', गुलाब: 'gulab', जामुन: 'jamun', रसगुल्ला: 'rasgulla',
  दो: 'two', खाना: 'food', शाकाहारी: 'vegetarian', वेज: 'veg', मांसाहारी: 'non veg', नॉनवेज: 'non veg', जैन: 'jain', तीखा: 'spicy', मसालेदार: 'spicy', चटपटा: 'spicy',
  मूंगफली: 'peanuts', मूँगफली: 'peanuts', दूध: 'dairy', काजू: 'cashew', ग्लूटेन: 'gluten', नहीं: 'no', नही: 'no', एक: 'one', तीन: 'three', चार: 'four', पांच: 'five', पाँच: 'five',
  दिखाओ: 'show', दिखाइए: 'show', रेस्टोरेंट: 'restaurants', रेस्टोरेंट्स: 'restaurants', मेनू: 'menu', ट्रैक: 'track', ऑर्डर: 'order', चाहिए: 'want',
  सस्ता: 'cheaper', सस्ती: 'cheaper', और: 'and', हटाओ: 'remove', नाश्ता: 'breakfast', रात: 'dinner', दोपहर: 'lunch', कार्ट: 'cart',
};

export const hasDevanagari = (s: string) => /[\u0900-\u097F]/.test(s);

export function hindiToEnglish(text: string): string {
  if (!hasDevanagari(text)) return text;
  let t = text.replace(/[०-९]/g, (d) => String('०१२३४५६७८९'.indexOf(d)));
  for (const [re, rep] of PHRASES) t = t.replace(re, rep);
  t = t.replace(/[\u0900-\u097F]+/g, (w) => WORDS[w] ?? ' ');
  return t.replace(/\s+/g, ' ').trim();
}

// ---------------------------------------------------------------------------
// Romanised Hindi (Hinglish) and Telugu (script + romanised) → English keywords.
// Negation is handled in BOTH word orders: "teekha nahi", "not too spicy", "karam vaddu", "కారం వద్దు".
// ---------------------------------------------------------------------------
const SPICE_W = '(?:teekha|teekhi|tikha|tikhi|teekhaa|mirchi|mirch|masaledar|spicy|spice|hot|karam|kaaram|kaaramga|karamga)';
const NEG_W = '(?:nahi|nahin|nai|na|mat|matt|bilkul nahi|not|no|vaddu|vaddhu|ledu|ledhu|lekunda|venda)';
const LESS_W = '(?:kam|thoda|thodi|halka|halki|less|takkuva|thakkuva|konchem|koncham)';
const ROMAN: Array<[RegExp, string]> = [
  [new RegExp(`\\b(?:bahut|bohot|zyada|jyada|jada|itna|itni|too|very|so|ekkuva)?\\s*${SPICE_W}\\s+${NEG_W}\\b`, 'gi'), ' not spicy '],
  [new RegExp(`\\b${NEG_W}\\s+(?:bahut|zyada|jyada|too|very|so)?\\s*${SPICE_W}\\b`, 'gi'), ' not spicy '],
  [new RegExp(`\\b${LESS_W}\\s+${SPICE_W}\\b`, 'gi'), ' mild '],
  [new RegExp(`\\b${SPICE_W}\\s+${LESS_W}\\b`, 'gi'), ' mild '],
  [/\b(?:halka|halki|halke|light|tela(?:ka)?|telikaina)\b(?:\s+(?:khana|khaana|food|bhojanam|tiffin))?/gi, ' mild '],
  [/\b(?:sasta|sasti|saste|kam\s+daam|kam\s+keemat|chavaka|chowka|chavakaga|takkuva\s+dhara(?:lo)?|budget\s+friendly)\b/gi, ' cheap '],
  [/(\d+)\s*(?:rupaye|rupees|rs\.?|₹)?\s*(?:se\s+kam|ke\s+andar|tak|lopu|lopala)\b/gi, ' under ₹$1 '],
  [/\b(?:mujhe|muje|mereko|mere\s+liye|naku|nenu)\b/gi, ' '],
  [/\b(?:chahiye|chaiye|chahie|kavali|kaavali|kavaali|kaavaali|ivvu|pampu|bhejo|manga\s*do|mangao|mangwao|order\s+kar\s*do|order\s+karo|order\s+cheyyi|order\s+cheyandi)\b/gi, ' order '],
  [/\b(?:kuch|kuchh|edaina|emaina)\b/gi, ' something '],
  [/\b(?:khana|khaana|bhojanam|bhojan|annam)\b/gi, ' food '],
  [/\b(?:aur|mariyu|inka)\b/gi, ' and '],
  [/\b(?:shakahari|veg\s+only|sirf\s+veg|saakahaaram|shakahaaram)\b/gi, ' vegetarian '],
  [/\b(?:do|rendu)\b(?=\s+[a-z])/gi, ' 2 '],
  [/\b(?:teen|moodu|mudu)\b(?=\s+[a-z])/gi, ' 3 '],
];
// Telugu script
const TE_PHRASES: Array<[RegExp, string]> = [
  [/(\d+)\s*(?:రూపాయల|రూపాయలు|రూ\.?|₹)?\s*(?:లోపు|లోపల|కంటే\s*తక్కువ)/g, ' under ₹$1 '],
  [/కారం\s*(?:వద్దు|లేకుండా|లేని|తక్కువ)|తక్కువ\s*కారం/g, ' not spicy '],
  [/(?:అవును|సరే|ఆర్డర్\s*చెయ్యి|ఆర్డర్\s*చేయండి)/g, ' yes '],
];
const TE_WORDS: Record<string, string> = {
  బిర్యానీ: 'biryani', దోస: 'dosa', దోశ: 'dosa', ఇడ్లీ: 'idli', వడ: 'vada', పనీర్: 'paneer', చికెన్: 'chicken', మటన్: 'mutton', చేప: 'fish', గుడ్డు: 'egg',
  అన్నం: 'rice', పెరుగు: 'curd', పాలు: 'milk', టీ: 'tea', కాఫీ: 'coffee', కేక్: 'cake', పండ్లు: 'fruits', అరటి: 'banana', ఆపిల్: 'apple', మామిడి: 'mango',
  శాకాహారం: 'vegetarian', శాకాహారి: 'vegetarian', మాంసాహారం: 'non veg', కారం: 'spicy', కావాలి: 'order', ఆర్డర్: 'order', చవక: 'cheap', రెండు: '2', ఒకటి: '1', మూడు: '3',
  మరియు: 'and', భోజనం: 'meal', టిఫిన్: 'breakfast',
};
export const hasTelugu = (s: string) => /[\u0C00-\u0C7F]/.test(s);
export function teluguToEnglish(text: string): string {
  if (!hasTelugu(text)) return text;
  let t = text.replace(/[౦-౯]/g, (d) => String('౦౧౨౩౪౫౬౭౮౯'.indexOf(d)));
  for (const [re, rep] of TE_PHRASES) t = t.replace(re, rep);
  t = t.replace(/[\u0C00-\u0C7F]+/g, (w) => TE_WORDS[w] ?? ' ');
  return t.replace(/\s+/g, ' ').trim();
}

/** Devanagari Hindi, Telugu script, then romanised Hinglish/Telugu → English keywords for the parser. */
export function normalizeIndic(text: string): string {
  let t = teluguToEnglish(hindiToEnglish(text));
  for (const [re, rep] of ROMAN) t = t.replace(re, rep);
  return t.replace(/\s+/g, ' ').trim();
}
