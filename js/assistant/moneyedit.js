// Карточки денежных записей: что запишем, поля для исправления и сохранение одним действием.
import { esc } from '../core/common.js';
import { CUR, MD } from '../core/money.js';
import { projectsById, storage } from '../data/store.js';
import { saveDebts } from '../features/payments.js';
import { moneyVersion, runMoney, targetOptions } from './moneyplan.js';

const KIND = { debt: 'Новый долг', payment: 'Оплата', change: 'Изменить долг', delete: 'Удалить долг' };
const option = (value, text, on) => `<option value="${esc(value)}"${on ? ' selected' : ''}>${esc(text)}</option>`;
const input = (key, name, value, attrs = '', wide) =>
  `<label${wide ? ' class="w"' : ''}>${name}<input data-af="${key}" ${attrs} value="${esc(value ?? '')}" autocomplete="off"></label>`;
const select = (key, name, options, wide) =>
  `<label${wide ? ' class="w"' : ''}>${name}<select data-af="${key}">${options}</select></label>`;
const LIVE = 'data-live',
  AMOUNT = 'inputmode="decimal" data-live',
  DATE = 'type="date"';

function targetSelect(a) {
  const now = a.r.target || '',
    groups = targetOptions(a.r.work, a.op !== 'payment');
  return select(
    'target',
    'Какой долг',
    option('', 'Выбери долг', !now) +
      groups
        .map(
          (g) =>
            `<optgroup label="${esc(g.label)}">${g.options.map(([id, text]) => option(id, text, id === now)).join('')}</optgroup>`,
        )
        .join(''),
    true,
  );
}
const currencies = (list, now) =>
  (now ? '' : option('', 'Выбери', true)) + list.map((c) => option(c, `${c}, ${CUR[c]}`, c === now)).join('');
function fields(a) {
  const v = a.v,
    r = a.r;
  if (a.op === 'debt')
    return (
      select(
        'dir',
        'Кто кому',
        (v.dir ? '' : option('', 'Выбери', true)) +
          ['in', 'out', 'rent'].map((d) => option(d, MD[d].h, d === v.dir)).join(''),
        true,
      ) +
      input('who', MD[v.dir]?.who || 'Кто или кому', v.who, LIVE, true) +
      input('sum', 'Сумма', v.sum, AMOUNT) +
      select('cur', 'Валюта', currencies(Object.keys(CUR), v.cur)) +
      input('paid', MD[v.dir]?.paid || 'Уже отдали', v.paid, AMOUNT + ' placeholder="0"') +
      input('due', 'Дата', v.due, DATE) +
      input('n', 'За что', v.n, LIVE, true) +
      select(
        'p',
        'Проект',
        option('', 'Без проекта', !v.p) +
          Object.entries(projectsById)
            .filter(([id, p]) => p.st !== 'arch' || id === v.p)
            .sort((x, y) => (x[1].o || 0) - (y[1].o || 0))
            .map(([id, p]) => option(id, p.name, id === v.p))
            .join(''),
        true,
      )
    );
  if (a.op === 'payment')
    return (
      targetSelect(a) +
      input('sum', 'Сумма', v.all ? r.sum : v.sum, AMOUNT) +
      select('cur', 'Валюта', currencies(r.currencies || Object.keys(CUR), r.cur)) +
      input('date', 'Дата расчёта', v.date, DATE, true)
    );
  if (a.op === 'change')
    return (
      targetSelect(a) +
      input('sum', 'Сумма', v.sum || (r.now ? String(r.now.sum).replace('.', ',') : ''), AMOUNT) +
      input('due', 'Дата', v.due ?? r.now?.due, DATE)
    );
  return targetSelect(a);
}
const editor = (a) =>
  `<div class="f ae">${fields(a)}<p class="ae-info note w">${esc(infoText(a))}</p><p class="ae-err w" role="alert">${esc(errorText(a))}</p><button type="button" class="btn w" data-ae-done>Готово</button></div>`;
const errorText = (a) => a.r.err;
const infoText = (a) => (a.r.err ? '' : a.r.info || '');

/* записать поле. true — от него зависят другие поля, карточку надо нарисовать заново */
function setField(a, key, raw) {
  const v = a.v;
  v[key] = raw;
  if (key === 'sum') v.all = false;
  if (key === 'cur') a.guess = false;
  if (key === 'target') {
    // валюта и прежние значения относились к другому долгу
    v.cur = '';
    if (a.op === 'change') delete v.due;
  }
  return key === 'target' || key === 'dir' || key === 'cur';
}
function view(a) {
  const { r } = a;
  return {
    kind: [KIND[a.op], ...r.facts].join(' · '),
    title: r.title || 'Не понял, чей долг',
    lines: r.lines
      .filter(([, value]) => value)
      .map(([name, value, was]) => `<span>${esc(name)}: ${was ? `<s>${esc(was)}</s> → ` : ''}<b>${esc(value)}</b></span>`)
      .concat(r.empty ? '<span>Ничего не меняется</span>' : []),
    error: r.err,
    editor: () => editor(a),
  };
}
let warnings = [];
export const moneyKit = {
  view,
  setField,
  errorText,
  infoText,
  hasError: (a) => !!a.r.err,
  isEmpty: (a) => !!a.r.empty,
  refresh: (acts) => (warnings = runMoney(acts).warn),
  warnings: () => warnings,
  version: moneyVersion,
  apply(acts) {
    const { changes } = runMoney(acts),
      debt = acts.findLast((a) => a.op === 'debt');
    if (!changes.length) return;
    if (debt) storage.set('tempo-cur', debt.v.cur);
    saveDebts(changes, acts.length === 1 ? acts[0].r.done : 'Готово, записей: ' + acts.length);
  },
};
