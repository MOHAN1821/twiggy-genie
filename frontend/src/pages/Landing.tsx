import { SUPPORTED_CITY_NAMES } from '../lib/cities';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Bot, Database, PlugZap, ShieldCheck, Sparkles } from 'lucide-react';
import { Logo } from '../components/ui';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';

export default function Landing() {
  const { user } = useAuth();
  const [stats, setStats] = useState<{ cities: number; cuisines: number; restaurants: number } | null>(null);
  useEffect(() => {
    Promise.all([api('/api/meta/cities'), api('/api/meta/cuisines')])
      .then(([c, cu]) => setStats({ cities: c.cities.length, cuisines: cu.count, restaurants: c.cities.reduce((s: number, x: any) => s + x.restaurants, 0) }))
      .catch(() => setStats(null));
  }, []);
  const cta = user ? '/genie' : '/register';
  return (
    <div className="min-h-full bg-gradient-to-b from-brand-50/70 via-white to-white">
      <header className="mx-auto flex max-w-6xl items-center justify-between px-5 py-5">
        <Logo />
        <div className="flex gap-2">
          {user ? <Link to="/genie" className="btn-primary">Open Genie</Link> : (<><Link to="/login" className="btn-ghost">Log in</Link><Link to="/register" className="btn-primary">Get started</Link></>)}
        </div>
      </header>
      <section className="mx-auto grid max-w-6xl items-center gap-10 px-5 pb-16 pt-8 md:grid-cols-2 md:pt-16">
        <div className="animate-fade-up">
          <span className="chip bg-white text-brand-700 shadow-sm ring-1 ring-brand-100"><Sparkles className="h-3 w-3" /> India AI Open · Round 2</span>
          <h1 className="mt-4 text-4xl font-extrabold leading-[1.1] tracking-tight md:text-6xl">
            Just say what you crave.<br />
            <span className="bg-gradient-to-r from-brand-500 to-chili-600 bg-clip-text text-transparent">Genie orders it — safely.</span>
          </h1>
          <p className="mt-5 max-w-lg text-lg text-stone-600">Twiggy's AI agent searches real restaurant menus, respects your diet, allergies and budget, shows you a full preview — and never orders without your explicit confirmation.</p>
          <div className="mt-7 flex flex-wrap gap-3">
            <Link to={cta} className="btn-primary px-6 py-3 text-base"><Bot className="h-5 w-5" /> Talk to Genie</Link>
            <Link to={user ? '/discover' : '/login'} className="btn-ghost px-6 py-3 text-base">Browse restaurants</Link>
          </div>
          {stats && (
            <div className="mt-8 flex gap-8 text-sm">
              <div><div className="text-2xl font-extrabold">{stats.restaurants.toLocaleString('en-IN')}</div><div className="text-stone-500">real restaurants</div></div>
              <div><div className="text-2xl font-extrabold">{stats.cities}</div><div className="text-stone-500">cities</div></div>
              <div><div className="text-2xl font-extrabold">{stats.cuisines}</div><div className="text-stone-500">food styles</div></div>
            </div>
          )}
        </div>
        <div className="card animate-fade-up p-6 shadow-xl shadow-brand-100/60" data-testid="how-genie-works">
          <div className="mb-3 flex items-center gap-2 text-sm font-bold"><Bot className="h-4 w-4 text-brand-500" /> How Genie works</div>
          <ol className="space-y-2.5 text-sm text-stone-700">
            <li><b>1.</b> Tell Genie what you want, in your own words — dish, budget, delivery time, diet, allergies.</li>
            <li><b>2.</b> Genie searches the Twiggy restaurants that deliver to your saved address and checks their real menus.</li>
            <li><b>3.</b> You see matching dishes and a full price preview: items, delivery fee, taxes, total, address and ETA.</li>
            <li><b>4.</b> Nothing is ordered until you say yes.</li>
          </ol>
          <div className="mt-4 text-xs text-stone-500">Delivering in {SUPPORTED_CITY_NAMES.join(', ')}.</div>
          <div className="mt-4 flex flex-wrap gap-2">
            <Link to={cta} className="btn-primary px-4 py-2 text-sm"><Bot className="h-4 w-4" /> Open Genie</Link>
            <Link to={user ? '/discover' : '/login'} className="btn-ghost px-4 py-2 text-sm">Open Discover</Link>
          </div>
        </div>
      </section>
      <section className="mx-auto grid max-w-6xl gap-4 px-5 pb-20 md:grid-cols-3">
        {[
          { icon: ShieldCheck, t: 'Guardrails in the backend', d: 'Diet (incl. Jain), allergens and budget are enforced server-side on every search, cart change, preview and order. Unknown allergen data is never treated as safe.' },
          { icon: PlugZap, t: 'Remote MCP server', d: 'The same 8 commerce tools power Genie and any MCP client (Claude Desktop, Cursor, MCP Inspector) at /mcp with per-user Bearer tokens.' },
          { icon: Database, t: 'Real data, honest provenance', d: 'Restaurants and dishes come from a public Swiggy listing dataset. Diet, spice and allergen tags are inferred and labelled as such.' },
        ].map(({ icon: Icon, t, d }) => (
          <div key={t} className="card p-5">
            <Icon className="h-6 w-6 text-brand-500" />
            <div className="mt-3 font-bold">{t}</div>
            <p className="mt-1 text-sm text-stone-600">{d}</p>
          </div>
        ))}
      </section>
      <footer className="border-t border-stone-100 py-6 text-center text-xs text-stone-400">Twiggy + Genie · Built for India AI Open Round 2 · Data: public Swiggy listings (supplementary, not the official challenge dataset)</footer>
    </div>
  );
}
