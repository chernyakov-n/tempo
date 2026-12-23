import { views, today, parseDay, $, weekdays, shortDate, iso, add } from '../core/common.js';
import { storage, activeItems, putItem, rebuild } from '../data/store.js';
import { head, renderDay, renderCalendar } from './calendar.js';
import { dueDebtCount } from '../core/money.js';
import { renderProjects } from './projects.js';
import { renderMoney } from './money.js';
import { track } from '../core/projects.js';
import { agentEnabled } from '../assistant/groq.js';
import { toast } from './dialogs.js';

let pend = false;
let view = views.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'day';
let day = today,
  anc = parseDay(today),
  from = null,
  calY = 0;
$('#dt').textContent = weekdays[parseDay(today).getDay()] + ', ' + shortDate(today);
const viewHooks = [];
let shownView = view;
function onViewChange(fn) {
  viewHooks.push(fn);
}
let dmode = storage.get('tempo-dmode') || 't';
if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
function render() {
  head();
  /* «Сегодня» горит только на сегодняшнем дне; у другого дня — вкладка, откуда его открыли */
  if (view === 'day' && day === today) from = null;
  const act = view !== 'day' ? view : day === today ? 'day' : from;
  document
    .querySelectorAll('.tabs [data-v]')
    .forEach((b) => b.setAttribute('aria-pressed', b.dataset.v === act));
  $('#v-day').hidden = view !== 'day';
  $('#v-cal').hidden = !['week', 'month'].includes(view);
  $('#v-projects').hidden = view !== 'projects';
  $('#v-money').hidden = view !== 'money';
  $('#helpers').hidden = view === 'money';
  // словами про деньги понимает только агент, без него остаётся «+ Долг»
  $('#qa').hidden = $('#qs').hidden = view === 'money' && !agentEnabled();
  $('#add').textContent = view === 'money' ? '+ Долг' : '+ Задача';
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
    } else renderDay(day, dmode);
  } else if (view === 'projects') renderProjects();
  else if (view === 'money') renderMoney();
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
            if (prev) putItem(id, prev);
            rebuild();
            render();
          }
        : null,
    );
};
document.addEventListener('click', (e) => {
  const t = e.target;
  const v = t.closest('[data-v]');
  if (v) {
    const n = v.dataset.v,
      back = view === 'day' && from === n;
    if (n === 'day') day = today;
    from = null;
    if (n === view) render();
    else go(n);
    if (back) scrollTo(0, calY);
    return;
  }
  const c = t.closest('[data-day]');
  if (c && !t.closest('[data-id]')) {
    from = view;
    calY = scrollY;
    day = c.dataset.day;
    go('day');
    scrollTo(0, Math.min(scrollY, Math.max(0, $('.tabs').getBoundingClientRect().top + scrollY - 60)));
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
  renderDay(day, dmode);
  document.querySelector(`#dlist [data-id="${CSS.escape(id)}"] .sadd input`)?.focus();
});
document.addEventListener('focusout', (e) => {
  if (e.target.closest?.('#dlist .sadd') && pend) {
    setTimeout(() => {
      if (!document.activeElement?.closest('#dlist .sadd')) {
        pend = false;
        renderDay(day, dmode);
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
$('#dp').addEventListener('click', () => {
  day = iso(add(parseDay(day), -1));
  render();
});
$('#dn').addEventListener('click', () => {
  day = iso(add(parseDay(day), 1));
  render();
});
const mv = (n) => {
  anc = view === 'week' ? add(anc, 7 * n) : new Date(anc.getFullYear(), anc.getMonth() + n, 1);
  render();
};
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
  const id = e.dataTransfer.getData('text/plain'),
    x = activeItems[id],
    d = c.dataset.day;
  if (!x || x.d === d) {
    render();
    return;
  }
  updateTask(id, { ...x, d }, 'Перенесено на ' + shortDate(d), { ...x });
});
$('#dmode').addEventListener('click', (e) => {
  const b = e.target.closest('[data-dm]');
  if (!b) return;
  dmode = b.dataset.dm;
  storage.set('tempo-dmode', dmode);
  renderDay(day, dmode);
});
setInterval(() => {
  if (view === 'day' && dmode === 't' && !document.querySelector('.ov.on')) renderDay(day, dmode);
}, 60000);

export { render, day, updateTask, view, onViewChange };
