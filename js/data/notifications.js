import { nativeBridge, database, closed, notifyNative } from './store.js';
import { parseDay, num, hr } from '../core/common.js';
import { formatAmount, rest } from '../core/money.js';
import { who } from '../core/people.js';

/* к встрече и личному делу нужно успеть собраться, остальное начинается с напоминанием */
const EARLY = 30 * 60000;

/* напоминания в момент начала задачи */
let nT;
function scheduleNotifications() {
  if (!nativeBridge) return;
  clearTimeout(nT);
  nT = setTimeout(() => {
    const list = Object.entries(database.items || {})
      .filter(
        ([, x]) =>
          !x.del &&
          !x.done &&
          !x.run &&
          !closed((database.projects || {})[x.p]) &&
          !who(x) &&
          x.d &&
          /^\d\d?:\d\d$/.test(x.tm || ''),
      )
      .map(([id, x]) => {
        const [a, b] = x.tm.split(':').map(Number),
          q = parseDay(x.d);
        q.setHours(a, b);
        const early = (x.k === 'meet' || x.k === 'life') && +q - EARLY > Date.now();
        return {
          id,
          at: early ? +q - EARLY : +q,
          title: x.t || 'Задача',
          body: [early && 'через полчаса, в ' + x.tm, (database.projects || {})[x.p]?.name, num(x.h) ? hr(num(x.h)) + ' ч' : '']
            .filter(Boolean)
            .join(' · '),
        };
      })
      .concat(
        Object.entries(database.debts || {})
          .filter(([, x]) => !x.del && !x.done && x.due)
          .map(([id, x]) => {
            const q = parseDay(x.due);
            q.setHours(10);
            const s = formatAmount(rest(x), x.cur);
            return {
              id,
              at: +q,
              title: x.dir === 'in' ? `Срок: ${x.t}, тебе должны ${s}` : `Сегодня отдать ${s}: ${x.t}`,
              body: [x.n, (database.projects || {})[x.p]?.name].filter(Boolean).join(' · '),
            };
          }),
      )
      .filter((x) => x.at > Date.now())
      .sort((a, b) => a.at - b.at)
      .slice(0, 60);
    notifyNative({ t: 'notify', list });
  }, 500);
}

export { scheduleNotifications };
