import { validDate, iso } from './common.js';

// Распределяем целые копейки. Поля paid и done остаются совместимыми со старыми версиями.
export function cents(value) {
  const n = Number(value),
    result = Math.round(n * 100);
  if (!Number.isSafeInteger(result) || n < 0 || result / 100 !== n)
    throw Error('Укажи сумму с точностью до копейки.');
  return result;
}
export function paymentHistory(x) {
  if (Array.isArray(x.payments)) return x.payments;
  // Старые записи содержат только накопленную сумму. Дату не придумываем.
  const paid = cents(x.paid || 0),
    sum = cents(x.sum),
    rows = [];
  if (paid) rows.push({ id: 'prior', date: '', amount: paid / 100, cur: x.cur });
  if (x.done && paid < sum)
    rows.push({ id: 'prior-close', date: '', amount: (sum - paid) / 100, cur: x.cur });
  return rows;
}
export function withHistory(debt, payments) {
  const total = cents(debt.sum);
  if (payments.some((p) => !p.cancelled && p.cur !== debt.cur))
    throw Error('Валюта долга не совпадает с оплатой. Проверь платежи.');
  const paid = payments.reduce((sum, p) => sum + (p.cancelled ? 0 : cents(p.amount)), 0);
  if (paid > total) throw Error('Сумма платежей больше долга. Проверь историю оплат.');
  return { ...debt, payments, paid: paid / 100, done: paid === total };
}
/* settled — при записи дохода отметили, что проект оплачен полностью */
export function projectAfterPayments(project, debts, id, settled = false) {
  const linked = Object.values(debts).filter((x) => !x.del && x.dir === 'in' && x.p === id),
    incoming = linked.filter((x) => !x.inc);
  // доход без долга не говорит, сколько всего стоит проект: это предоплата, пока не отметили иначе
  if (!incoming.length && !settled && (!linked.length || (project.money || 'unpaid') !== 'unpaid')) return project;
  const paid = settled || (incoming.length > 0 && incoming.every((x) => x.done));
  const money = paid ? 'paid' : linked.some((x) => x.done || x.paid > 0) ? 'half' : 'unpaid';
  if (paid && project.st === 'done') return { ...project, money, st: 'arch', ar: iso(new Date()) };
  if (!paid && project.st === 'arch') return { ...project, money, st: 'done', ar: '' };
  return money === project.money ? project : { ...project, money };
}
export function checkPaymentDate(date) {
  if (!date || !validDate(date) || date > iso(new Date()))
    throw Error('Укажи дату расчёта не позднее сегодняшней.');
}
export function paymentId() {
  return (
    globalThis.crypto?.randomUUID?.() || Date.now().toString(36) + '-' + Math.random().toString(36).slice(2)
  );
}
export function recordPayment(debt, amount, date, id = paymentId(), total = amount) {
  checkPaymentDate(date);
  const history = paymentHistory(debt);
  if (debt.done || cents(amount) <= 0 || cents(total) < cents(amount) || history.some((p) => p.id === id))
    throw Error('Проверь сумму и остаток долга.');
  return withHistory(debt, [...history, { id, date, amount, total, cur: debt.cur }]);
}
export function cancelPayment(debt, id) {
  const payments = paymentHistory(debt);
  if (!payments.some((p) => p.id === id && !p.cancelled)) throw Error('Платёж уже отменён.');
  return withHistory(
    debt,
    payments.map((p) => (p.id === id ? { ...p, cancelled: true, revision: (p.revision || 0) + 1 } : p)),
  );
}
export function allocatePayment(entries, cur, amount) {
  let left = cents(amount);
  if (!left) throw Error('Сумма должна быть больше нуля.');
  const result = [];
  for (const [id, x] of entries) {
    if (x.done || x.cur !== cur) continue;
    const balance = cents(x.sum) - cents(x.paid || 0);
    if (balance <= 0) continue;
    const part = Math.min(left, balance);
    if (part > 0) result.push({ id, x, amount: part / 100, remaining: (balance - part) / 100 });
    left -= part;
    if (!left) break;
  }
  if (left) throw Error('Платёж больше остатка в выбранной валюте.');
  return result;
}

// Повторная отправка общей оплаты не дублирует её части, отмена сохраняется.
export function mergePayments(x, y, merged) {
  // у дохода без долга один платёж, он меняется вместе с записью: берём более позднюю целиком
  if ((!x.payments && !y.payments) || merged.inc) return merged;
  const byId = new Map();
  for (const p of [...(x.payments || []), ...(y.payments || [])]) {
    const prev = byId.get(p.id);
    if (!prev || (p.revision || 0) > (prev.revision || 0)) byId.set(p.id, p);
  }
  return withHistory(merged, [...byId.values()]);
}
