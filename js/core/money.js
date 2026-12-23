import { num, today } from './common.js';
import { debtsById } from '../data/store.js';

/* деньги: кто должен мне, кому должен я, долг ренталу. dir: in | out | rent */
const MD = {
  in: { h: 'Мне должны', who: 'Кто должен', paid: 'Уже вернули', due: 'Когда вернут', none: 'Мне никто не должен.' },
  out: { h: 'Я должен', who: 'Кому должен', paid: 'Уже отдал', due: 'Вернуть до', none: 'Никому не должен.' },
  rent: { h: 'Долг ренталу', who: 'Какой рентал', paid: 'Уже отдал', due: 'Вернуть до', none: 'Ренталу ничего не должен.' },
};
const CUR = { BYN: 'Br', RUB: '₽', USD: '$', EUR: '€' };
const formatAmount = (n, c) =>
  ((n = Math.round(n * 100) / 100),
  n.toLocaleString('ru-RU', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 })) +
  ' ' +
  (CUR[c] || c || '');
const rest = (x) =>
  x.done ? 0 : Math.max(0, Math.round(num(x.sum) * 100) - Math.round(num(x.paid) * 100)) / 100;
const openDebts = (d) =>
  Object.entries(debtsById)
    .filter(([, x]) => !x.done && x.dir === d)
    .sort((a, b) => (a[1].due || '9').localeCompare(b[1].due || '9') || (a[1].o || 0) - (b[1].o || 0));
function sumDebts(entries) {
  const cents = new Map();
  for (const [, x] of entries) {
    cents.set(x.cur, (cents.get(x.cur) || 0) + Math.round(rest(x) * 100));
  }
  return Object.fromEntries([...cents].map(([cur, total]) => [cur, total / 100]));
}
const debtTotals = (...directions) => sumDebts(directions.flatMap(openDebts));

// Сохраняем порядок по ближайшему сроку и исходные записи для редактирования.
function debtGroups(direction) {
  const groups = new Map();
  for (const entry of openDebts(direction)) {
    const name = entry[1].t.trim().replace(/\s+/g, ' ');
    const key = direction + ':' + name.toLocaleLowerCase('ru-RU');
    if (!groups.has(key)) groups.set(key, { key, name, entries: [] });
    groups.get(key).entries.push(entry);
  }
  return [...groups.values()].map((group) => ({ ...group, totals: sumDebts(group.entries) }));
}
const formatTotals = (r) =>
  Object.entries(r)
    .filter(([, v]) => v)
    .map(([c, v]) => formatAmount(v, c))
    .join(' + ') || '0';
const dueDebtCount = () =>
  Object.values(debtsById).filter((x) => !x.done && x.due && x.due <= today).length;
const parseAmount = (v) => {
  const t = v.replace(/[\s\u00a0]/g, '').replace(',', '.');
  return t === ''
    ? 0
    : /^\d+(\.\d{1,2})?$/.test(t) && Number.isSafeInteger(Math.round(+t * 100))
      ? +t
      : NaN;
};

export {
  formatAmount,
  rest,
  debtGroups,
  debtTotals,
  MD,
  formatTotals,
  openDebts,
  dueDebtCount,
  parseAmount,
  CUR,
};
