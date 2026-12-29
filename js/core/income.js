import { debtsById } from '../data/store.js';
import { CUR } from './money.js';
import { cents, checkPaymentDate, paymentHistory, paymentId, withHistory } from './payments.js';

/* Доход нигде не хранится отдельно: это каждая действующая оплата по долгу «мне должны».
   Доход без долга лежит там же, сразу закрытым долгом с пометкой inc: прежние версии «Темпа»
   при синхронизации сохраняют только знакомые разделы и новый раздел стёрли бы. */
export function incomeRows(debts = debtsById) {
  const rows = [];
  for (const [id, x] of Object.entries(debts)) {
    if (x.del || x.dir !== 'in') continue;
    for (const p of paymentHistory(x)) if (!p.cancelled) rows.push({ id, x, p });
  }
  return rows.sort((a, b) => b.p.date.localeCompare(a.p.date) || (b.x.o || 0) - (a.x.o || 0));
}
/* валюты не смешиваем и всегда пишем в одном порядке, чтобы месяцы было удобно сравнивать */
export function incomeTotals(rows) {
  const sums = {};
  for (const { x, p } of rows) {
    const cur = p.cur || x.cur;
    sums[cur] = (sums[cur] || 0) + cents(p.amount);
  }
  return Object.fromEntries(
    Object.keys(CUR)
      .filter((cur) => sums[cur])
      .map((cur) => [cur, sums[cur] / 100]),
  );
}
/* длина 7 — по месяцам, 4 — по годам. Оплаты без даты идут последними, с пустым ключом */
export function incomeBy(rows, length) {
  const groups = new Map();
  for (const row of rows) {
    const key = row.p.date.slice(0, length);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return [...groups].map(([key, list]) => ({ key, rows: list, totals: incomeTotals(list) }));
}

export function incomeRecord(old, { t, sum, cur, date, p, n, o }) {
  checkPaymentDate(date);
  if (!cents(sum)) throw Error('Сумма должна быть числом больше нуля.');
  const was = old?.payments?.[0];
  const row = { id: was?.id || paymentId(), date, amount: sum, total: sum, cur };
  if (was) row.revision = (was.revision || 0) + 1;
  return withHistory({ due: '', ...old, inc: true, dir: 'in', t, sum, cur, p, n, o: old?.o ?? o }, [row]);
}

/* Поправить оплату долга. Общий платёж мог закрыть несколько долгов: день и полная сумма у частей общие */
export function changePayment(debts, id, payment, amount, date) {
  checkPaymentDate(date);
  const active = (row) => row.id === payment && !row.cancelled;
  const p = paymentHistory(debts[id]).find(active);
  if (!p) throw Error('Оплата изменилась. Открой её заново.');
  if (!cents(amount)) throw Error('Сумма должна быть числом больше нуля.');
  const shift = cents(amount) - cents(p.amount),
    shared = p.total > p.amount;
  return Object.entries(debts)
    .filter(([key, x]) => key === id || (shared && !x.del && x.payments?.some(active)))
    .map(([key, x]) => [
      key,
      withHistory(
        x,
        paymentHistory(x).map((row) =>
          active(row)
            ? {
                ...row,
                date,
                ...(key === id ? { amount } : {}),
                ...(row.total ? { total: (cents(row.total) + shift) / 100 } : {}),
                revision: (row.revision || 0) + 1,
              }
            : row,
        ),
      ),
    ]);
}
