import { activeItems } from '../data/store.js';
import { today } from './common.js';
import { mine } from './schedule.js';

/* Что показать крупно: дело, над которым идёт работа, а если такого нет — следующее по плану. */
let skipped = new Set();
const running = () =>
  Object.entries(activeItems)
    .filter(([, x]) => x.run && !x.done)
    .sort((a, b) => b[1].run - a[1].run)[0];
/* по часам, затем без времени, затем хвосты прошлых дней */
const byPlan = (day) => {
  const rank = (x) => (x.d < day ? 2 : x.tm ? 0 : 1);
  return ([, a], [, b]) =>
    rank(a) - rank(b) ||
    (rank(a) ? a.d.localeCompare(b.d) : a.tm.padStart(5, '0').localeCompare(b.tm.padStart(5, '0'))) ||
    (a.o || 0) - (b.o || 0);
};
/* всё, что осталось мне на сегодня вместе с хвостами */
const openToday = () =>
  Object.entries(activeItems)
    .filter(([, x]) => !x.done && x.d && x.d <= today && mine(x))
    .sort(byPlan(today));
const pick = (list) => running() || list.find(([id]) => !skipped.has(id)) || list[0];
/* «Позже» и «Другое»: предложить следующее дело; когда обошли все, начинаем круг заново */
function skip(id) {
  skipped.add(id);
  if (openToday().every(([i]) => skipped.has(i))) skipped = new Set([id]);
}
const clearSkipped = () => skipped.clear();

export { running, byPlan, openToday, pick, skip, clearSkipped };
