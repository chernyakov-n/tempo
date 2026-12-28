import { planMeta, activeItems, projectsById } from '../data/store.js';
import { today, iso, add, parseDay, num, hr, palette, vivid, shortDate } from './common.js';
import { who } from './people.js';

const hasBreak = () => !!planMeta.vacFrom && planMeta.vacFrom <= planMeta.vacTo && today <= planMeta.vacTo;
const isVac = (d) => !!planMeta.vacFrom && d >= planMeta.vacFrom && d <= planMeta.vacTo;
const horizon = () => (planMeta.horizon === 14 ? 14 : 7);
const horizonEnd = () => iso(add(parseDay(today), horizon() - 1));
/* items — чужой список вместо настоящего: так считается план, в который правки ещё не внесены */
const of = (d, items = activeItems) =>
  Object.entries(items)
    .filter(([, x]) => x.d === d)
    .sort((a, b) => (a[1].o || 0) - (b[1].o || 0));
const weekend = (d) => [0, 6].includes(parseDay(d).getDay());
/* личное посреди рабочего дня забирает эти часы у работы; вечер и выходные не трогаем */
const WORK_FROM = 10,
  WORK_TO = 19;
const away = (d, items) =>
  weekend(d) || isVac(d)
    ? 0
    : of(d, items)
        .filter(([, x]) => life(x) && x.tm)
        .reduce((s, [, x]) => {
          const [h, m] = x.tm.split(':').map(Number),
            from = h + m / 60;
          return s + Math.max(0, Math.min(from + num(x.h), WORK_TO) - Math.max(from, WORK_FROM));
        }, 0);
const cap = (d, items) => {
  const s = of(d, items).filter(([, x]) => shooting(x));
  if (isVac(d)) return { n: 0, m: 0 };
  if (s.length) {
    const c = Math.min(...s.map(([, x]) => num(x.cap)));
    return { n: c, m: c + 3 };
  }
  if (weekend(d)) return { n: 0, m: 8 };
  const a = away(d, items);
  return { n: Math.max(0, 6 - a), m: Math.max(0, 10 - a) };
};
/* моя работа в часах: съёмка занимает день иначе, личное в загрузку не идёт */
const mine = (x) => !who(x) && x.k !== 'shoot' && x.k !== 'life';
const life = (x) => !who(x) && x.k === 'life';
/* моя съёмка занимает день; порученная другому — нет */
const shooting = (x) => x.k === 'shoot' && !who(x);
/* сколько ещё работать: оценка без уже потраченного времени */
const todo = (x) => (x.done ? 0 : Math.max(0, num(x.h) - num(x.f)));
const load = (d, items) =>
  of(d, items)
    .filter(([, x]) => mine(x))
    .reduce((s, [, x]) => s + todo(x), 0);
/* что сказать о переносе: сразу видно отпуск, срок и перегруз нового дня */
function moveNote(x, d) {
  if (!d) return 'Убрано из плана, лежит в «Проекты» → «Без дня»';
  const all = load(d) + (mine(x) ? todo(x) : 0),
    warn = isVac(d)
      ? 'это отпуск'
      : x.due && d > x.due
        ? 'это позже срока ' + shortDate(x.due)
        : mine(x) && todo(x) && all > cap(d).m
          ? `там выйдет ${hr(all)} ч`
          : '';
  return 'Перенесено на ' + shortDate(d) + (warn ? ', ' + warn : '');
}
const col = (id) => vivid(projectsById[id]?.c) || palette[11];
const lc = (l, c) => (l <= c.n ? 'var(--ok)' : l <= c.m ? 'var(--over)' : 'var(--bad)');
const bar = (el, l, c) => {
  const m = Math.max(c.m, l, 1);
  el.querySelector('i').style.width = Math.min((l / m) * 100, 100) + '%';
  el.querySelector('i').style.background = lc(l, c);
  el.querySelector('b').style.left = (c.n / m) * 100 + '%';
};

export { WORK_TO, col, isVac, hasBreak, horizonEnd, load, cap, away, weekend, mine, life, shooting, todo, moveNote, horizon, bar, of, lc };
