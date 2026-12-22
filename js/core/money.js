import { num, today } from './common.js';
import { debtsById } from '../data/store.js';

/* деньги: кто должен мне, кому должен я, долг ренталу. dir: in | out | rent */
const MD = {
  in: { h: 'Мне должны', who: 'Кто должен', paid: 'Уже вернули', none: 'Мне никто не должен.' },
  out: { h: 'Я должен', who: 'Кому должен', paid: 'Уже отдал', none: 'Никому не должен.' },
  rent: { h: 'Долг ренталу', who: 'Какой рентал', paid: 'Уже отдал', none: 'Ренталу ничего не должен.' },
};
const CUR = { BYN: 'Br', RUB: '₽', USD: '$', EUR: '€' };
const formatAmount = (n, c) =>
  ((n = Math.round(n * 100) / 100),
  n.toLocaleString('ru-RU', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 })) +
  ' ' +
  (CUR[c] || c || '');
const rest = (x) => Math.max(0, num(x.sum) - num(x.paid));
const openDebts = (d) =>
  Object.entries(debtsById)
    .filter(([, x]) => !x.done && x.dir === d)
    .sort((a, b) => (a[1].due || '9').localeCompare(b[1].due || '9') || (a[1].o || 0) - (b[1].o || 0));
const debtTotals = (...d) => {
  const r = {};
  for (const k of d) for (const [, x] of openDebts(k)) r[x.cur] = (r[x.cur] || 0) + rest(x);
  return r;
};
const formatTotals = (r) =>
  Object.entries(r)
    .filter(([, v]) => v)
    .map(([c, v]) => formatAmount(v, c))
    .join(' + ') || '0';
const dueDebtCount = () =>
  Object.values(debtsById).filter((x) => !x.done && x.due && x.due <= today).length;
const parseAmount = (v) => {
  const t = v.replace(/[\s\u00a0]/g, '').replace(',', '.');
  return t === '' ? 0 : /^\d+(\.\d+)?$/.test(t) ? Math.round(+t * 100) / 100 : NaN;
};

export { formatAmount, rest, debtTotals, MD, formatTotals, openDebts, dueDebtCount, parseAmount, CUR };
