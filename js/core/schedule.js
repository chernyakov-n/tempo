import { planMeta, activeItems, projectsById } from '../data/store.js';
import { today, iso, add, parseDay, num, palette, vivid } from './common.js';

const hasBreak = () => !!planMeta.vacFrom && planMeta.vacFrom <= planMeta.vacTo && today <= planMeta.vacTo;
const isVac = (d) => !!planMeta.vacFrom && d >= planMeta.vacFrom && d <= planMeta.vacTo;
const horizon = () => (planMeta.horizon === 14 ? 14 : 7);
const horizonEnd = () => iso(add(parseDay(today), horizon() - 1));
const of = (d) =>
  Object.entries(activeItems)
    .filter(([, x]) => x.d === d)
    .sort((a, b) => (a[1].o || 0) - (b[1].o || 0));
const cap = (d) => {
  const s = of(d).filter(([, x]) => x.k === 'shoot');
  const we = [0, 6].includes(parseDay(d).getDay());
  if (isVac(d)) return { n: 0, m: 0 };
  if (s.length) {
    const c = Math.min(...s.map(([, x]) => num(x.cap)));
    return { n: c, m: c + 3 };
  }
  return we ? { n: 0, m: 8 } : { n: 6, m: 10 };
};
const mine = (x) => x.w !== 'roma' && x.k !== 'shoot';
const load = (d) =>
  of(d)
    .filter(([, x]) => mine(x) && !x.done)
    .reduce((s, [, x]) => s + num(x.h), 0);
const col = (id) => vivid(projectsById[id]?.c) || palette[11];
const lc = (l, c) => (l <= c.n ? 'var(--ok)' : l <= c.m ? 'var(--over)' : 'var(--bad)');
const bar = (el, l, c) => {
  const m = Math.max(c.m, l, 1);
  el.querySelector('i').style.width = Math.min((l / m) * 100, 100) + '%';
  el.querySelector('i').style.background = lc(l, c);
  el.querySelector('b').style.left = (c.n / m) * 100 + '%';
};

export { col, isVac, hasBreak, horizonEnd, load, cap, mine, horizon, bar, of, lc };
