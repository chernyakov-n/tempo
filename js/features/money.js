import { $, esc, num, iso } from '../core/common.js';
import { MD, rest, formatAmount, parseAmount } from '../core/money.js';
import { paymentHistory, recordPayment, withHistory } from '../core/payments.js';
import { debtsById, storage, projectsById, putDebt, deleteDebt } from '../data/store.js';
import { show, focusPC, onClose, toast, close } from '../ui/dialogs.js';
import { render } from '../ui/navigation.js';
import { saveDebt, openPayment, reversePayment, historyRows } from './payments.js';
import { openIncome } from './income.js';

let currentDebt = null,
  debtDirection = 'in',
  snapshot,
  originalFields;
function fields() {
  return JSON.stringify([
    debtDirection,
    ...['#mw', '#ms', '#mc', '#mpd', '#mdue', '#mpr', '#mn'].map((key) => $(key).value),
  ]);
}
function editorReady(changingPayment = false) {
  if (!currentDebt) return !changingPayment;
  if (snapshot !== JSON.stringify(debtsById[currentDebt])) {
    $('#merr').textContent = 'Долг изменился. Открой его заново и проверь остаток.';
    return false;
  }
  if (changingPayment && fields() !== originalFields) {
    $('#merr').textContent = 'Сначала сохрани изменения долга.';
    return false;
  }
  return true;
}
const paidBefore = (x) => (x?.done ? num(x.sum) : num(x?.paid));
function showBalance() {
  const debt = debtsById[currentDebt];
  if (!debt) return;
  const sum = parseAmount($('#ms').value),
    paid = parseAmount($('#mpd').value);
  const balance = $('#debtBalance');
  if (!(sum > 0) || !(paid <= sum)) balance.textContent = 'Проверь сумму';
  else
    balance.textContent =
      sum === paid ? 'Оплачен' : 'Остаток ' + formatAmount(rest({ sum, paid }), $('#mc').value);
}
function selectDirection(d) {
  debtDirection = d;
  document.querySelectorAll('#mseg [data-md]').forEach((b) => {
    const on = b.dataset.md === d;
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', on);
  });
  $('#mwl').textContent = MD[d].who;
  $('#mpl').textContent = MD[d].paid;
  $('#mnames').innerHTML = [
    ...new Set(
      Object.values(debtsById)
        .filter((x) => x.dir === d)
        .map((x) => x.t),
    ),
  ]
    .map((t) => `<option value="${esc(t)}">`)
    .join('');
}
function openDebt(id, pre = {}) {
  currentDebt = id;
  const x = id
    ? debtsById[id]
    : {
        dir: 'in',
        cur:
          storage.get('tempo-cur') ||
          Object.values(debtsById).sort((a, b) => (b.u || 0) - (a.u || 0))[0]?.cur ||
          '',
        ...pre,
      };
  $('#mh').textContent = id ? 'Долг' : 'Новый долг';
  selectDirection(x.dir);
  $('#merr').textContent = '';
  $('#mpr').innerHTML =
    '<option value="">Без проекта</option>' +
    Object.entries(projectsById)
      .filter(([k, p]) => p.st !== 'arch' || k === x.p)
      .sort((a, b) => (a[1].o || 0) - (b[1].o || 0))
      .map(([k, p]) => `<option value="${esc(k)}">${esc(p.name)}</option>`)
      .join('');
  const s = (v) => (num(v) ? String(num(v)).replace('.', ',') : '');
  $('#mw').value = x.t || '';
  $('#ms').value = s(x.sum);
  $('#mc').value = x.cur || '';
  const payments = id ? paymentHistory(x) : [];
  const locked = payments.some((p) => !p.cancelled);
  $('#mpd').value = s(paidBefore(x));
  $('#mc').disabled = locked;
  document.querySelectorAll('#mseg [data-md]').forEach((b) => (b.disabled = locked));
  $('#lockedTerms').hidden = !locked;
  $('#initialDate').max = $('#initialDate').value = iso(new Date());
  $('#initialDateField').hidden = !!id || !x.paid;
  $('#paymentLog').hidden = !id;
  $('#paymentRows').innerHTML = id ? historyRows(x) : '';
  $('#payFromEditor').hidden = !!x.done;
  if (id) showBalance();
  $('#mdue').value = x.due || '';
  $('#mpr').value = projectsById[x.p] ? x.p : '';
  $('#mn').value = x.n || '';
  $('#mx').hidden = !id;
  $('#mx').textContent = 'Удалить';
  snapshot = JSON.stringify(x);
  originalFields = fields();
  show('#mov');
  if (!id) focusPC('#mw');
}
onClose(() => (currentDebt = null));
$('#ms').addEventListener('input', showBalance);
$('#mc').addEventListener('change', showBalance);
$('#mpd').addEventListener('input', () => {
  $('#initialDateField').hidden = !(parseAmount($('#mpd').value) > paidBefore(debtsById[currentDebt]));
  showBalance();
});
$('#payFromEditor').addEventListener('click', () => {
  if (!editorReady(true)) return;
  const id = currentDebt;
  close();
  openPayment({ id });
});
$('#paymentRows').addEventListener('click', (e) => {
  const b = e.target.closest('[data-reverse], [data-change]');
  if (!b || !editorReady(true)) return;
  const id = currentDebt;
  if (b.dataset.reverse) return reversePayment(id, b.dataset.reverse);
  close();
  openIncome(id, b.dataset.change);
});
$('#mseg').addEventListener('click', (e) => {
  const b = e.target.closest('[data-md]');
  if (b && !b.disabled) selectDirection(b.dataset.md);
});
$('#mc2').addEventListener('click', () => close());
$('#mov').addEventListener('click', (e) => {
  if (e.target === $('#mov')) close();
});
$('#mfm').addEventListener('submit', (e) => {
  e.preventDefault();
  if (!editorReady()) return;
  const o = currentDebt ? debtsById[currentDebt] : {};
  const t = $('#mw').value.trim(),
    sum = parseAmount($('#ms').value),
    paid = parseAmount($('#mpd').value),
    before = paidBefore(o),
    cur = $('#mc').value;
  const er = !t
    ? 'Напиши, кто или кому.'
    : !(sum > 0)
      ? 'Сумма должна быть числом больше нуля.'
      : !cur
        ? 'Выбери валюту.'
        : !(paid >= 0)
          ? 'В оплаченной части должно быть число.'
          : paid > sum
            ? 'Оплачено больше, чем сумма долга.'
            : paid < before
              ? 'Чтобы уменьшить оплаченное, измени или отмени оплату в истории.'
              : '';
  $('#merr').textContent = er;
  if (er) return;
  const x = {
    ...o,
    t,
    dir: debtDirection,
    sum,
    cur,
    due: $('#mdue').value,
    p: $('#mpr').value,
    n: $('#mn').value.trim(),
    o: o.o ?? Math.max(0, ...Object.values(debtsById).map((y) => y.o || 0)) + 1,
  };
  let next,
    msg = 'Сохранено: ' + t;
  try {
    next = withHistory(x, currentDebt ? paymentHistory(o) : []);
    // дописали в «Уже вернули»: разница становится оплатой с датой
    const extra = Math.round((paid - before) * 100) / 100;
    if (extra > 0) {
      next = recordPayment(next, extra, $('#initialDate').value);
      if (currentDebt) msg = (x.dir === 'in' ? 'Получил ' : 'Отдал ') + formatAmount(extra, cur) + ' · ' + t;
    }
  } catch (e) {
    $('#merr').textContent = e.message;
    return;
  }
  const id = currentDebt || 'd' + Date.now().toString(36);
  storage.set('tempo-cur', cur);
  close();
  saveDebt(id, next, next.done && !o.done ? 'Долг закрыт: ' + t : msg);
});
$('#mx').addEventListener('click', () => {
  if (!currentDebt || !editorReady()) return;
  if ($('#mx').textContent === 'Удалить') {
    $('#mx').textContent = 'Точно удалить?';
    const x = debtsById[currentDebt];
    if (x.dir === 'in' && paidBefore(x))
      $('#merr').textContent = `Вместе с долгом из «Доходов» уйдёт ${formatAmount(paidBefore(x), x.cur)}.`;
    return;
  }
  const id = currentDebt,
    old = debtsById[id];
  close();
  deleteDebt(id);
  render();
  toast('Удалено: ' + old.t, () => {
    putDebt(id, old);
    render();
  }, 6000);
});
$('#v-money').addEventListener('click', (e) => {
  const group = e.target.closest('[data-pay-group]');
  if (group) {
    openPayment({ key: group.dataset.payGroup, dir: group.dataset.dir });
    return;
  }
  const mp = e.target.closest('[data-mp]');
  if (mp) {
    const p = projectsById[mp.dataset.mp];
    openDebt(null, { dir: 'in', t: p.client || p.name, p: mp.dataset.mp });
    return;
  }
  const r = e.target.closest('[data-mid]');
  if (!r) return;
  const id = r.dataset.mid,
    x = debtsById[id];
  if (!x) return;
  if (!e.target.closest('[data-mck]')) return openDebt(id);
  if (!x.done) return openPayment({ id });
  const last = paymentHistory(x)
    .filter((p) => !p.cancelled)
    .at(-1);
  if (last) reversePayment(id, last.id);
});

export { openDebt };
