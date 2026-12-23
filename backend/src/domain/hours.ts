/**
 * Opening hours. A restaurant can be closed by flag (isOpen=false) or by its hours, evaluated in
 * Indian Standard Time. Hours like {open:"22:00", close:"02:00"} wrap past midnight.
 */
export function minutesIST(now = new Date()): number {
  const ist = new Date(now.getTime() + (330 + now.getTimezoneOffset()) * 60_000);
  return ist.getHours() * 60 + ist.getMinutes();
}
const toMin = (s: string) => {
  const [h, m] = s.split(':').map(Number);
  return h * 60 + (m || 0);
};
export function isOpenNow(r: { isOpen?: boolean | null; openingHours?: any }, now = new Date()): boolean {
  if (r.isOpen === false) return false;
  const h = r.openingHours;
  if (!h || typeof h.open !== 'string' || typeof h.close !== 'string') return true;
  // hours that are only informational: the dataset's explicit is_open flag is the rule (official dataset README)
  if (h.enforced === false) return true;
  const t = minutesIST(now);
  const o = toMin(h.open);
  const c = toMin(h.close);
  if (o === c) return true;
  return o < c ? t >= o && t < c : t >= o || t < c;
}
