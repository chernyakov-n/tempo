import { $, esc, iso, parseDay, shortDate } from '../core/common.js';
import { rest, parseAmount, debtGroups, formatAmount } from '../core/money.js';
import {
  projectAfterPayments,
  withHistory,
  cents,
  allocatePayment,
  recordPayment,
  paymentId,
  paymentHistory,
  checkPaymentDate,
  cancelPayment,
} from '../core/payments.js';
import { database, debtsById, projectsById, replaceData, persist } from '../data/store.js';
import { show, close, toast, onClose, focusPC } from '../ui/dialogs.js';
import { debtDescription } from '../ui/money.js';
import { render } from '../ui/navigation.js';

const stamp = (x) => Math.max(Date.now(), (x?.u || 0) + 1);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Меняем все долги и проекты одним сохранением. Откат не затрагивает остальные данные.
export function saveDebts(changes, message, settled = '') {
  const debts = { ...database.debts },
    projects = { ...database.projects };
  const previous = new Map(),
    previousProjects = new Map(),
    affected = new Set();
  for (const [id, x] of changes) {
    const old = debtsById[id];
    previous.set(id, old);
    debts[id] = { ...x, u: stamp(old) };
    if (x.dir === 'in' && x.p) affected.add(x.p);
    if (old?.dir === 'in' && old.p) affected.add(old.p);
  }
  for (const id of affected) {
    const p = projectsById[id];
    if (!p) continue;
    const project = projectAfterPayments(p, debts, id, id === settled);
    if (project === p) continue;
    previousProjects.set(id, p);
    projects[id] = { ...project, u: stamp(p) };
  }
  const committed = new Map(changes.map(([id]) => [id, debts[id]]));
  const committedProjects = new Map([...previousProjects.keys()].map((id) => [id, projects[id]]));
  replaceData({ ...database, debts, projects });
  persist(true);
  render();
  toast(
    message,
    () => {
      const restored = { ...database.debts },
        pr = { ...database.projects };
      for (const [id, old] of previous) {
        const current = database.debts[id]; // после удаления здесь остаётся пометка del
        if (!same(current, committed.get(id))) return toast('Долг уже изменился. Проверь историю оплат.');
        if (!old) {
          restored[id] = { del: true, u: stamp(current) };
          continue;
        }
        const original = { ...old, u: stamp(current) };
        if (current.payments) {
          // Сохраняем отмену для устройства, на которое платёж уже успел попасть.
          const prior = new Map(paymentHistory(old).map((p) => [p.id, p]));
          original.payments = current.payments.map((p) => {
            const before = prior.get(p.id);
            if (before && same(p, before)) return before;
            return {
              ...(before || p),
              cancelled: before ? !!before.cancelled : true,
              revision: (p.revision || 0) + 1,
            };
          });
        }
        restored[id] = original.payments ? withHistory(original, original.payments) : original;
      }
      for (const [id, p] of previousProjects) {
        if (!same(projectsById[id], committedProjects.get(id)))
          return toast('Проект уже изменился. Проверь платежи.');
        pr[id] = { ar: '', ...p, u: stamp(projectsById[id]) };
      }
      replaceData({ ...database, debts: restored, projects: pr });
      persist(true);
      render();
    },
  );
}

export function saveDebt(id, x, msg) {
  saveDebts([[id, x]], msg);
}

function dateText(date) {
  return date ? shortDate(date) + ' ' + parseDay(date).getFullYear() : 'Ранее, без даты';
}
export function historyRows(debt) {
  const rows = paymentHistory(debt)
    .slice()
    .reverse()
    .sort((a, b) => b.date.localeCompare(a.date));
  return (
    rows
      .map((p) => {
        const cur = p.cur || debt.cur;
        const detail = p.total > p.amount ? 'Часть платежа ' + formatAmount(p.total, cur) : '';
        return `<div class="pay-line payment-row${p.cancelled ? ' reversed' : ''}">
      <div><b>${esc(dateText(p.date))}</b>${detail ? `<p class="note">${esc(detail)}</p>` : ''}</div>
      <div class="pay-right"><b>${esc(formatAmount(p.amount, cur))}</b>
      ${p.cancelled ? '<span class="note">Отменено</span>' : `<span><button type="button" class="pay-reverse pay-change" data-change="${esc(p.id)}">Изменить</button><button type="button" class="pay-reverse" data-reverse="${esc(p.id)}">Отменить</button></span>`}</div>
    </div>`;
      })
      .join('') || '<p class="note">Оплат пока нет.</p>'
  );
}

export function reversePayment(id, payment) {
  const x = debtsById[id];
  const p = paymentHistory(x).find((row) => row.id === payment && !row.cancelled);
  if (!p) return;
  const note = p.total > p.amount ? ' Остальные части общего платежа сохранятся.' : '';
  if (
    !confirm(
      'Отменить ' + formatAmount(p.amount, x.cur) + ' по этому долгу? ' + dateText(p.date) + '.' + note,
    )
  )
    return;
  close();
  saveDebt(id, cancelPayment(x, p.id), 'Оплата отменена · ' + x.t);
}

let draft = null;
onClose(() => {
  draft = null;
});
function findGroup(key, dir) {
  return debtGroups(dir).find((g) => g.key === key);
}
export function openPayment({ id, key, dir, sum, cur, date }) {
  const x = debtsById[id];
  const group = id
    ? x && !x.done && { name: x.t, entries: [[id, x]], totals: { [x.cur]: rest(x) } }
    : findGroup(key, dir);
  if (!group) return;
  const currencies = Object.keys(group.totals);
  draft = { ...group, id, key, dir: group.entries[0][1].dir, full: !!id };
  $('#payTitle').textContent = draft.dir === 'in' ? 'Получил оплату' : 'Отдал деньги';
  $('#payName').textContent = group.name;
  $('#payScope').textContent = id
    ? debtDescription(x).filter(Boolean).join(' · ')
    : currencies.length > 1
      ? 'По всем долгам в выбранной валюте'
      : 'Общий остаток';
  $('#payCurrencyField').hidden = currencies.length === 1;
  $('#payCurrency').innerHTML = currencies
    .map(
      (cur) =>
        `<option value="${esc(cur)}">${esc(cur)} · ${esc(formatAmount(group.totals[cur], cur))}</option>`,
    )
    .join('');
  $('#payCurrency').value = currencies.includes(cur) ? cur : currencies[0];
  $('#payRule').hidden = !!id;
  $('#payAmountLabel').textContent = draft.dir === 'in' ? 'Сколько получил' : 'Сколько отдал';
  $('#payDate').max = $('#payDate').value = iso(new Date());
  if (date) $('#payDate').value = date;
  $('#payAmount').value = '';
  selectMode(draft.full);
  if (sum > 0) {
    $('#payAmount').value = String(sum).replace('.', ',');
    typed();
  }
  show('#payDialog');
  if (!draft.full) focusPC('#payAmount');
}
function markMode(full) {
  draft.full = full;
  for (const [id, active] of [
    ['#payFull', full],
    ['#payPartial', !full],
  ]) {
    $(id).classList.toggle('on', active);
    $(id).setAttribute('aria-pressed', String(active));
  }
}
function selectMode(full) {
  markMode(full);
  $('#payAmount').value = full ? String(draft.totals[$('#payCurrency').value]).replace('.', ',') : '';
  preview();
}
/* сумму можно вписать сразу, без переключателя: он сам покажет, весь это остаток или часть */
function typed() {
  markMode(parseAmount($('#payAmount').value) === draft.totals[$('#payCurrency').value]);
  preview();
}
function preview() {
  const cur = $('#payCurrency').value;
  const total = draft.totals[cur];
  const fmt = (n) => formatAmount(n, cur);
  $('#payBalance').textContent = fmt(total);
  $('#payError').textContent = '';
  $('#payPreview').innerHTML = '';
  $('#paySubmit').disabled = true;
  const input = $('#payAmount').value.trim();
  if (!input && !draft.full) return;
  try {
    checkPaymentDate($('#payDate').value);
    const amount = draft.full ? total : parseAmount(input);
    const parts = allocatePayment(draft.entries, cur, amount);
    const breakdown = draft.id
      ? ''
      : parts
          .map(({ x, amount, remaining }) => {
            const title = debtDescription(x).filter(Boolean).join(' · ');
            return `<div class="pay-line payment-row"><div><b>${esc(title)}</b><p class="note">${remaining ? 'Останется ' + esc(fmt(remaining)) : 'Долг закроется'}</p></div><b>${esc(fmt(amount))}</b></div>`;
          })
          .join('');
    $('#payPreview').innerHTML =
      breakdown +
      `<div class="pay-line pay-summary"><span>Остаток после оплаты</span><b>${esc(fmt((cents(total) - cents(amount)) / 100))}</b></div>`;
    $('#paySubmit').disabled = false;
    return { amount, parts, cur };
  } catch (e) {
    $('#payError').textContent = e.message;
  }
}
$('#payFull').addEventListener('click', () => {
  if (!draft.full) selectMode(true);
});
$('#payPartial').addEventListener('click', () => {
  if (draft.full) selectMode(false);
  $('#payAmount').focus();
});
$('#payCurrency').addEventListener('change', () => selectMode(draft.full));
$('#payAmount').addEventListener('input', typed);
// подставленный остаток выделен целиком: новая сумма сразу пишется вместо него
$('#payAmount').addEventListener('focus', () => draft?.full && $('#payAmount').select());
$('#payDate').addEventListener('input', preview);
$('#payDate').addEventListener('change', preview);
$('#payDialog').addEventListener('click', (e) => {
  if (e.target === $('#payDialog')) close();
});
$('#payForm').addEventListener('submit', (e) => {
  e.preventDefault();
  if (!draft) return;
  const current = draft.id ? [[draft.id, debtsById[draft.id]]] : findGroup(draft.key, draft.dir)?.entries;
  if (!same(draft.entries, current)) {
    $('#payError').textContent = 'Долги изменились. Открой оплату заново и проверь остаток.';
    $('#paySubmit').disabled = true;
    return;
  }
  const plan = preview();
  if (!plan) return;
  const batch = paymentId(),
    date = $('#payDate').value;
  const changes = plan.parts.map(({ id, x, amount }) => [
    id,
    recordPayment(x, amount, date, batch, plan.amount),
  ]);
  const msg =
    (draft.dir === 'in' ? 'Получил ' : 'Отдал ') + formatAmount(plan.amount, plan.cur) + ' · ' + draft.name;
  close();
  saveDebts(changes, msg);
});
