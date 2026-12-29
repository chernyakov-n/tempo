import { $, esc, iso, num } from '../core/common.js';
import { changePayment, incomeRecord } from '../core/income.js';
import { debtGroups, formatAmount, formatTotals, parseAmount, rest } from '../core/money.js';
import { paymentHistory } from '../core/payments.js';
import { debtsById, projectsById, storage } from '../data/store.js';
import { close, focusPC, onClose, show } from '../ui/dialogs.js';
import { incomeNote } from '../ui/income.js';
import { openDebt } from './money.js';
import { openPayment, reversePayment, saveDebts } from './payments.js';

/* Одна форма на два случая: свой доход меняется целиком, у оплаты долга — только сумма и день,
   остальное принадлежит долгу */
let form = null;
onClose(() => (form = null));

const norm = (s) => s.trim().replace(/\s+/g, ' ').toLocaleLowerCase('ru-RU');
const text = (v) => (num(v) ? String(num(v)).replace('.', ',') : '');
const values = () => ({
  t: $('#incomeWho').value.trim(),
  sum: parseAmount($('#incomeSum').value),
  cur: $('#incomeCur').value,
  date: $('#incomeDate').value,
  p: $('#incomeProject').value,
  n: $('#incomeNote').value.trim(),
});

export function openIncome(id = null, payment = null) {
  const x = debtsById[id],
    p = x && paymentHistory(x).find((row) => row.id === payment && !row.cancelled);
  if (id && !p) return;
  const debt = !!x && !x.inc;
  form = { id, payment, debt, before: JSON.stringify(x), who: '' };
  $('#incomeTitle').textContent = debt ? 'Оплата долга' : id ? 'Доход' : 'Новый доход';
  $('#incomeError').textContent = '';
  $('#incomeSum').value = text(p?.amount);
  $('#incomeDate').max = iso(new Date());
  $('#incomeDate').value = p ? p.date : iso(new Date());
  $('#incomeDebt').hidden = !debt;
  for (const key of ['#incomeCurField', '#incomeWhoField', '#incomeProjectField', '#incomeNoteField'])
    $(key).hidden = debt;
  $('#incomeDelete').hidden = !id;
  $('#incomeDelete').textContent = debt ? 'Удалить оплату' : 'Удалить';
  $('#incomeDebtName').textContent = debt ? x.t : '';
  $('#incomeDebtNote').textContent = debt ? incomeNote(x) : '';
  $('#incomeCur').value =
    x?.cur ||
    storage.get('tempo-cur') ||
    Object.values(debtsById).sort((a, b) => (b.u || 0) - (a.u || 0))[0]?.cur ||
    '';
  $('#incomeWho').value = x?.t || '';
  $('#incomeNote').value = x?.n || '';
  $('#incomeNames').innerHTML = [...new Set(Object.values(debtsById).filter((y) => y.dir === 'in').map((y) => y.t.trim()))]
    .map((t) => `<option value="${esc(t)}">`)
    .join('');
  // деньги часто приходят за уже закрытый проект, поэтому архив тоже в списке, но ниже
  $('#incomeProject').innerHTML =
    '<option value="">Без проекта</option>' +
    Object.entries(projectsById)
      .sort(([, a], [, b]) => (a.st === 'arch') - (b.st === 'arch') || (a.o || 0) - (b.o || 0))
      .map(([k, y]) => `<option value="${esc(k)}">${esc(y.name)}${y.st === 'arch' ? ' · архив' : ''}</option>`)
      .join('');
  $('#incomeProject').value = projectsById[x?.p] ? x.p : '';
  $('#incomePaid').checked = false;
  hints();
  show('#incomeDialog');
  if (!id) focusPC('#incomeSum');
}

/* у заказчика или проекта уже есть открытый долг: иначе деньги посчитались бы дважды */
function openDebtOf({ t, p }) {
  return debtGroups('in').find(
    (g) => (t && norm(g.name) === norm(t)) || (p && g.entries.some(([, x]) => x.p === p)),
  );
}
function hints() {
  const v = values(),
    group = !form.debt && openDebtOf(v),
    project = projectsById[v.p];
  form.group = !form.id && group;
  $('#incomeMatch').hidden = !form.group;
  if (form.group)
    $('#incomeMatchText').textContent = `${group.name}: ещё ${formatTotals(group.totals)} в «Мне должны». Если это та же работа, спиши с долга.`;
  $('#incomePaidField').hidden =
    form.debt || !!group || !project || !['unpaid', 'half'].includes(project.money || 'unpaid');
  if ($('#incomePaidField').hidden) $('#incomePaid').checked = false;
}
$('#incomeWho').addEventListener('input', hints);
$('#incomeProject').addEventListener('change', () => {
  const id = $('#incomeProject').value,
    who = $('#incomeWho');
  // заказчика подставляем, пока его не написали руками
  if (id && (!who.value.trim() || who.value === form.who))
    who.value = form.who =
      Object.values(debtsById).find((x) => x.dir === 'in' && x.p === id)?.t.trim() || projectsById[id].name;
  hints();
});
$('#incomeToDebt').addEventListener('click', () => {
  const { entries, key } = form.group,
    { sum, cur, date } = values();
  close();
  openPayment({ ...(entries.length === 1 ? { id: entries[0][0] } : { key, dir: 'in' }), sum, cur, date });
});
$('#incomeOpenDebt').addEventListener('click', () => {
  const { id } = form;
  close();
  openDebt(id);
});
$('#incomeDialog').addEventListener('click', (e) => {
  if (e.target === $('#incomeDialog')) close();
});
function unchanged() {
  if (!form.id || form.before === JSON.stringify(debtsById[form.id])) return true;
  $('#incomeError').textContent = 'Запись изменилась. Открой её заново.';
  return false;
}
$('#incomeForm').addEventListener('submit', (e) => {
  e.preventDefault();
  if (!form || !unchanged()) return;
  const { id, payment, debt } = form,
    v = values(),
    x = debtsById[id];
  let changes;
  try {
    if (!(v.sum > 0)) throw Error('Сумма должна быть числом больше нуля.');
    if (debt) {
      const limit = rest(x) + paymentHistory(x).find((p) => p.id === payment).amount;
      if (v.sum > Math.round(limit * 100) / 100)
        throw Error(`По этому долгу можно записать не больше ${formatAmount(limit, x.cur)}.`);
      changes = changePayment(debtsById, id, payment, v.sum, v.date);
    } else {
      if (!v.cur) throw Error('Выбери валюту.');
      if (!v.t) throw Error('Напиши, от кого деньги.');
      const o = Math.max(0, ...Object.values(debtsById).map((y) => y.o || 0)) + 1;
      changes = [[id || 'd' + Date.now().toString(36), incomeRecord(x, { ...v, o })]];
    }
  } catch (error) {
    $('#incomeError').textContent = error.message;
    return;
  }
  const settled = $('#incomePaid').checked ? v.p : '';
  if (!debt) storage.set('tempo-cur', v.cur);
  close();
  saveDebts(
    changes,
    (id ? 'Сохранено: ' : 'Доход: ') + formatAmount(v.sum, debt ? x.cur : v.cur) + ' · ' + (debt ? x.t : v.t),
    settled,
  );
});
$('#incomeDelete').addEventListener('click', () => {
  if (!form?.id || !unchanged()) return;
  const { id, payment, debt } = form,
    b = $('#incomeDelete');
  if (debt) return reversePayment(id, payment);
  if (b.textContent === 'Удалить') {
    b.textContent = 'Точно удалить?';
    return;
  }
  const { t } = debtsById[id];
  close();
  saveDebts([[id, { del: true }]], 'Удалено: ' + t);
});
$('#incomeList').addEventListener('click', (e) => {
  const b = e.target.closest('[data-income]');
  if (b) openIncome(b.dataset.income, b.dataset.payment);
});
