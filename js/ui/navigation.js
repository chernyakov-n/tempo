import { views, today, parseDay, $, iso, add } from '../core/common.js';
import { activeItems, putItem, revertItem, rebuild } from '../data/store.js';
import { head, renderCalendar } from './calendar.js';
import { renderDay } from './day.js';
import { dueDebtCount } from '../core/money.js';
import { renderProjects } from './projects.js';
import { renderMoney } from './money.js';
import { renderIncome } from './income.js';
import { track } from '../core/projects.js';
import { agentEnabled } from '../assistant/groq.js';
import { toast } from './dialogs.js';
import { onSwipe, swiping } from './gestures.js';
import { moveNote } from '../core/schedule.js';

let pend = false,
  late = false; // просили перерисовать, пока страница ехала
let view = views.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'day';
let day = today,
  anc = parseDay(today),
  from = null,
  calY = 0,
  cal = view === 'month' ? 'month' : 'week'; // что показывает «План»: последнее выбранное
const viewHooks = [],
  extra = {}; // разделы, которые рисуют себя сами: они зависят от навигации, а не наоборот
const registerView = (name, draw) => (extra[name] = draw),
  isCal = (v) => v === 'week' || v === 'month',
  isMoney = (v) => v === 'money' || v === 'income',
  tabOf = (v) => (isCal(v) ? 'plan' : isMoney(v) ? 'money' : v);
let shownView = view;
function onViewChange(fn) {
  viewHooks.push(fn);
}
if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
function render() {
  if (swiping()) {
    late = true;
    return;
  }
  late = false;
  head();
  /* у дня, открытого из недели или месяца, горит та вкладка, откуда его открыли */
  if (view === 'day' && day === today) from = null;
  const act = view !== 'day' ? view : from || 'day';
  if (isCal(view)) cal = view;
  document
    .querySelectorAll('.tabs [data-v]')
    .forEach((b) => b.setAttribute('aria-pressed', b.dataset.v === tabOf(act)));
  document.querySelectorAll('.cv [data-v]').forEach((b) => {
    b.classList.toggle('on', b.dataset.v === view);
    b.setAttribute('aria-pressed', b.dataset.v === view);
  });
  $('#v-day').hidden = view !== 'day';
  $('#v-cal').hidden = !isCal(view);
  $('#v-agent').hidden = view !== 'agent';
  $('#v-projects').hidden = view !== 'projects';
  $('#v-money').hidden = !isMoney(view);
  $('#debts').hidden = view !== 'money';
  $('#income').hidden = view !== 'income';
  $('#foot').hidden = isMoney(view) || view === 'agent';
  $('#add').hidden = view === 'agent';
  // словами про деньги понимает только агент, без него остаётся «+ Долг»
  $('#qa').hidden = $('#qs').hidden = $('#qh').hidden =
    view === 'income' || (view === 'money' && !agentEnabled());
  $('#add').title = { money: 'Новый долг', income: 'Новый доход' }[view] || 'Новая задача';
  $('#add').setAttribute('aria-label', $('#add').title);
  {
    const n = dueDebtCount();
    $('#mbd').hidden = !n;
    $('#mbd').textContent = n;
    $('#mbd').setAttribute('aria-label', 'срок подошёл: ' + n);
  }
  if (view !== shownView) {
    shownView = view;
    viewHooks.forEach((fn) => fn());
  }
  if (view === 'day') {
    if (document.activeElement?.closest('#dlist .sadd')) {
      pend = true;
    } else renderDay(day);
  } else if (view === 'projects') renderProjects();
  else if (view === 'money') renderMoney();
  else if (view === 'income') renderIncome();
  else if (extra[view]) extra[view]();
  else renderCalendar(view, anc);
}
const updateTask = (id, nx, msg, prev) => {
  const was = activeItems[id];
  putItem(id, nx);
  const tr = track(nx.p, nx.done && !was?.done);
  render();
  if (msg || tr)
    toast(
      [msg, tr?.msg].filter(Boolean).join('. '),
      prev || tr
        ? () => {
            tr?.back();
            if (prev) revertItem(id, prev);
            rebuild();
            render();
          }
        : null,
    );
};
/* перенести на другой день; пустая дата убирает задачу из плана */
function moveTask(id, d) {
  const x = activeItems[id];
  if (!x || (x.d || '') === d) return;
  updateTask(id, { ...x, d }, moveNote(x, d), { ...x });
}
function showDay(d) {
  if (view === 'day' && day === d) return;
  day = d;
  from = null;
  if (view === 'day') render();
  else go('day');
}
document.addEventListener('click', (e) => {
  const t = e.target;
  const v = t.closest('[data-v]');
  if (v) {
    const n = v.dataset.v === 'plan' ? (isCal(from) ? from : cal) : v.dataset.v,
      back = view === 'day' && from === n;
    if (n === 'day') day = today;
    from = null;
    if (n === view) render();
    else go(n);
    scrollTo(0, back ? calY : 0);
    return;
  }
  const c = t.closest('[data-day]');
  if (c && !t.closest('[data-id]')) {
    from = view;
    calY = scrollY;
    day = c.dataset.day;
    go('day');
    scrollTo(0, 0);
  }
});
document.addEventListener('submit', (e) => {
  const f = e.target.closest('[data-sadd]');
  if (!f) return;
  e.preventDefault();
  const inp = f.querySelector('input'),
    v = inp.value.trim(),
    id = f.closest('[data-id]').dataset.id,
    x = activeItems[id];
  if (!v || !x) return;
  inp.value = '';
  activeItems[id] = { ...x, s: [...(x.s || []), { t: v, done: false }] };
  putItem(id, activeItems[id]);
  pend = false;
  renderDay(day);
  document.querySelector(`#dlist [data-id="${CSS.escape(id)}"] .sadd input`)?.focus();
});
document.addEventListener('focusout', (e) => {
  if (e.target.closest?.('#dlist .sadd') && pend) {
    setTimeout(() => {
      if (!document.activeElement?.closest('#dlist .sadd')) {
        pend = false;
        renderDay(day);
      }
    }, 0);
  }
});
function go(n) {
  view = n;
  history.pushState(null, '', '#' + n);
  render();
}
window.addEventListener('popstate', () => {
  const h = location.hash.slice(1);
  if (views.includes(h) && h !== view) {
    view = h;
    render();
  }
});
/* соседний день, неделя или месяц */
const near = (n) =>
  view === 'day'
    ? iso(add(parseDay(day), n))
    : view === 'week'
      ? add(anc, 7 * n)
      : new Date(anc.getFullYear(), anc.getMonth() + n, 1);
const mv = (n) => {
  if (view === 'day') day = near(n);
  else anc = near(n);
  render();
};
/* соседняя страница целиком, с заголовком и низом экрана: её видно рядом, пока палец листает */
function peek(n) {
  const box = document.createElement('div'),
    page = $(view === 'day' ? '#v-day' : '#v-cal').cloneNode(true);
  if (view === 'day') renderDay(near(n), page);
  else renderCalendar(view, near(n), page);
  box.append(page, $('#foot').cloneNode(true));
  box.inert = true;
  return box;
}
$('#dp').addEventListener('click', () => mv(-1));
$('#dn').addEventListener('click', () => mv(1));
onSwipe(
  $('main'),
  () => ['day', 'week', 'month'].includes(view),
  peek,
  (n) => {
    if (n) {
      mv(n);
      scrollTo(0, 0);
    } else if (late) render();
  },
);
$('#cp').addEventListener('click', () => mv(-1));
$('#cn').addEventListener('click', () => mv(1));
$('#ctd').addEventListener('click', () => {
  anc = parseDay(today);
  render();
});
document.addEventListener('dragstart', (e) => {
  const c = e.target.closest?.('.ch[draggable][data-id]');
  if (c) e.dataTransfer.setData('text/plain', c.dataset.id);
});
document.addEventListener('dragover', (e) => {
  const c = e.target.closest?.('[data-day]');
  if (c) {
    e.preventDefault();
    c.classList.add('drop');
  }
});
document.addEventListener('dragleave', (e) => {
  const c = e.target.closest?.('[data-day]');
  if (c && !c.contains(e.relatedTarget)) c.classList.remove('drop');
});
document.addEventListener('drop', (e) => {
  const c = e.target.closest?.('[data-day]');
  if (!c) return;
  e.preventDefault();
  c.classList.remove('drop');
  moveTask(e.dataTransfer.getData('text/plain'), c.dataset.day);
});
/* время идёт: обновляем остаток у текущего дела и линию на дорожке */
setInterval(() => {
  if (view === 'day' && !swiping() && !document.querySelector('.ov.on') && !document.activeElement?.closest('#dlist .sadd'))
    renderDay(day);
}, 30000);

export { render, day, updateTask, moveTask, showDay, view, onViewChange, registerView };
