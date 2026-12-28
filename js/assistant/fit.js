// Проверка раскладки после модели: она решает, что и кому, а часы по дням сводит приложение.
import { today, iso, add, parseDay } from '../core/common.js';
import { activeItems, projectsById } from '../data/store.js';
import { cap, load, mine, todo, weekend } from '../core/schedule.js';
import { dueOf } from '../core/kinds.js';

/* что можно двигать: своё, не начатое сейчас. Встречи назначены с людьми, съёмки и личное в mine() не входят */
export const movable = (x) => !x.done && !x.run && mine(x) && x.k !== 'meet' && projectsById[x.p]?.st !== 'lead';

/* две правки одной задачи — это одна правка */
function merge(acts) {
  const seen = new Map(),
    out = [];
  for (const a of acts) {
    const was = a.id && a.op === 'update' && seen.get(a.id);
    if (was) {
      Object.assign(was.p, a.p);
      was.np ??= a.np;
      was.note = [was.note, a.note].filter(Boolean).join('\n') || null;
      was.sa.push(...a.sa);
      was.sd = [...new Set([...was.sd, ...a.sd])];
      continue;
    }
    const copy = { ...a, p: { ...a.p }, sa: [...(a.sa || [])], sd: [...(a.sd || [])] };
    if (a.id && a.op === 'update') seen.set(a.id, copy);
    out.push(copy);
  }
  return out;
}

/* Когда вариант перекладывает план целиком, ни один день не должен выйти за предел: лишнее уходит на свободные дни до срока.
   Просьбу про одну-две задачи не трогаем, там день назвал сам пользователь. Возвращает правки и сколько задач переставлено */
export function fit(source) {
  const acts = merge(source),
    placed = acts.filter((a) => a.op !== 'delete' && a.p.d >= today);
  if (placed.length < 4) return { acts, moved: 0 };
  const S = { ...activeItems },
    owner = new Map(); // задача → правка, в которой она уже есть
  acts.forEach((a, i) => {
    const k = a.id || 'new' + i;
    if (a.op === 'delete') return delete S[k];
    S[k] = { ...(S[k] || { w: 'me', k: 'work' }), ...a.p };
    owner.set(k, a);
  });
  // дальше последнего дня из варианта не уходим: там может быть отъезд, о котором знает только разговор
  const last = placed.reduce((m, a) => (a.p.d > m ? a.p.d : m), today),
    chosen = new Set(placed.map((a) => a.p.d)),
    days = [];
  for (let d = today; d <= last && days.length < 60; d = iso(add(parseDay(d), 1)))
    if (cap(d, S).m > 0 && (!weekend(d) || chosen.has(d))) days.push(d);
  const due = (x) => dueOf(x) || '9',
    pool = [];
  for (const d of days) {
    const extra = Object.entries(S)
      .filter(([, x]) => x.d === d && movable(x) && todo(x) > 0)
      .sort(([, a], [, b]) => due(b).localeCompare(due(a)) || todo(a) - todo(b));
    for (const [k, x] of extra) {
      if (load(d, S) <= cap(d, S).m) break;
      S[k] = { ...x, d: '' };
      pool.push([k, x]);
    }
  }
  pool.sort(([, a], [, b]) => due(a).localeCompare(due(b)) || todo(b) - todo(a));
  let moved = 0;
  for (const [k, x] of pool) {
    const room = (limit) =>
        days.find((d) => (due(x) < today || d <= due(x)) && load(d, S) + todo(x) <= cap(d, S)[limit]),
      // сначала обычный темп, потом переработка. Не влезло нигде — остаётся где было, и карточка об этом скажет
      d = room('n') || room('m') || x.d;
    S[k] = { ...x, d };
    if (d === x.d) continue;
    moved++;
    let a = owner.get(k);
    if (!a) {
      a = { op: 'update', id: k, p: {}, np: null, note: null, sa: [], sd: [], on: true };
      acts.push(a);
    }
    a.p.d = d;
    if (x.tm) a.p.tm = ''; // прежнее время к новому дню не относится
  }
  // задача могла вернуться в свой прежний день: такая правка ничего не меняет
  for (const a of acts) if (a.id && a.p.d !== undefined && a.p.d === (activeItems[a.id]?.d ?? '')) {
    delete a.p.d;
    if (a.p.tm === '') delete a.p.tm;
  }
  return {
    acts: acts.filter((a) => a.op !== 'update' || Object.keys(a.p).length || a.np || a.note || a.sa.length || a.sd.length),
    moved,
  };
}
