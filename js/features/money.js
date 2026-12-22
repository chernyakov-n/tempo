import { $, esc, num } from '../core/common.js';
import { MD, openDebts, parseAmount } from '../core/money.js';
import {
  debtsById,
  storage,
  projectsById,
  putDebt,
  putProject,
  deleteDebt,
  rebuild,
} from '../data/store.js';
import { show, focusPC, onClose, toast, close } from '../ui/dialogs.js';
import { pendingMoney, settle } from '../core/projects.js';
import { render } from '../ui/navigation.js';

let currentDebt = null,
  debtDirection = 'in';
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
  $('#mpd').value = s(x.paid);
  $('#mdue').value = x.due || '';
  $('#mpr').value = projectsById[x.p] ? x.p : '';
  $('#mn').value = x.n || '';
  $('#mx').hidden = !id;
  $('#mx').textContent = 'Удалить';
  show('#mov');
  if (!id) focusPC('#mw');
}
onClose(() => (currentDebt = null));
/* закрыли последний долг по проекту — проект становится оплаченным */
function saveDebt(id, x, msg) {
  const old = debtsById[id] ? { ...debtsById[id] } : null,
    p = projectsById[x.p],
    op = p ? { ...p } : null;
  putDebt(id, x);
  const paid =
    x.dir === 'in' &&
    x.done &&
    !old?.done &&
    p &&
    ['unpaid', 'half'].includes(p.money) &&
    !openDebts('in').some(([, y]) => y.p === x.p);
  const openTask = p && x.dir === 'in' && !x.done;
  const returned = openTask && p.st === 'arch';
  if (paid) putProject(x.p, { ...p, money: 'paid' });
  if (openTask) {
    const money = pendingMoney(x.p);
    if (returned || money !== p.money)
      putProject(x.p, { ...p, money, ...(returned ? { st: 'done', ar: '' } : {}) });
  }
  const st = settle(x.p),
    changed = p && projectsById[x.p] !== p;
  render();
  toast(
    msg +
      (st
        ? '. ' + st.msg
        : returned
          ? '. Проект снова ждёт оплаты'
          : paid
            ? '. Проект отмечен оплаченным'
            : ''),
    () => {
      old ? putDebt(id, old) : deleteDebt(id);
      if (changed) putProject(x.p, op);
      rebuild();
      render();
    },
  );
}
$('#mseg').addEventListener('click', (e) => {
  const b = e.target.closest('[data-md]');
  if (b) selectDirection(b.dataset.md);
});
$('#mc2').addEventListener('click', () => close());
$('#mov').addEventListener('click', (e) => {
  if (e.target === $('#mov')) close();
});
$('#mfm').addEventListener('submit', (e) => {
  e.preventDefault();
  const t = $('#mw').value.trim(),
    sum = parseAmount($('#ms').value),
    paid = parseAmount($('#mpd').value),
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
            : '';
  $('#merr').textContent = er;
  if (er) return;
  const o = currentDebt ? debtsById[currentDebt] || {} : {},
    done = paid >= sum || (!!o.done && num(o.paid) === paid && num(o.sum) === sum);
  const x = {
    ...o,
    t,
    dir: debtDirection,
    sum,
    cur,
    paid,
    due: $('#mdue').value,
    p: $('#mpr').value,
    n: $('#mn').value.trim(),
    done,
    o: o.o ?? Math.max(0, ...Object.values(debtsById).map((y) => y.o || 0)) + 1,
  };
  const id = currentDebt || 'd' + Date.now().toString(36);
  storage.set('tempo-cur', cur);
  close();
  saveDebt(id, x, done && !o.done ? 'Долг закрыт: ' + t : 'Сохранено: ' + t);
});
$('#mx').addEventListener('click', () => {
  if ($('#mx').textContent === 'Удалить') {
    $('#mx').textContent = 'Точно удалить?';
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
  });
});
$('#v-money').addEventListener('click', (e) => {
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
  if (e.target.closest('[data-mck]'))
    saveDebt(
      id,
      { ...x, done: !x.done, paid: x.done && num(x.paid) >= num(x.sum) ? 0 : x.paid },
      x.done ? 'Снова в списке: ' + x.t : 'Долг закрыт: ' + x.t,
    );
  else openDebt(id);
});

export { openDebt, saveDebt };
