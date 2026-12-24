// Быстрые действия с задачей: меню по зажатию, на компьютере — по правой кнопке мыши.
import { $, add, esc, iso, parseDay, shortDate, shortWeekdays, today } from '../core/common.js';
import { col, mine } from '../core/schedule.js';
import { people, who } from '../core/people.js';
import { activeItems, projectsById } from '../data/store.js';
import { close, onClose, show } from '../ui/dialogs.js';
import { onHold } from '../ui/gestures.js';
import { moveTask } from '../ui/navigation.js';
import { assignTask, openTask, pauseTask, removeTask, startTask, toggleDone } from './tasks.js';

let current = null;
onClose(() => (current = null));

const item = (act, title, cls = '') =>
  `<button type="button" class="mi ${cls}" data-ta="${act}"><b>${title}</b></button>`;
const chip = (attr, value, title) =>
  `<button type="button" class="chip" data-${attr}="${esc(value)}">${esc(title)}</button>`;
/* сегодня, два следующих дня и ближайший понедельник, кроме дня, где задача уже стоит */
function dayChips(x) {
  const from = parseDay(today),
    monday = add(from, (8 - from.getDay()) % 7 || 7),
    days = [...new Set([today, iso(add(from, 1)), iso(add(from, 2)), iso(monday)])],
    name = (d, i) => {
      if (i < 2) return ['Сегодня', 'Завтра'][i];
      const w = shortWeekdays[parseDay(d).getDay()];
      return w[0].toUpperCase() + w.slice(1) + ', ' + parseDay(d).getDate();
    };
  return days.map((d, i) => (d === x.d ? '' : chip('to', d, name(d, i)))).join('');
}
function openMenu(id) {
  const x = activeItems[id];
  if (!x) return;
  current = id;
  const person = who(x),
    title = projectsById[x.p]?.name;
  $('#tmh').textContent = title || x.t;
  $('#tmh').style = title ? `--c:${col(x.p)}` : '';
  $('#tmh').className = title ? 'tag-h' : '';
  $('#tmt').textContent = [title && x.t, x.d && shortDate(x.d), person && 'делает ' + person].filter(Boolean).join(' · ');
  const names = people().filter((name) => name !== person);
  $('#tml').innerHTML =
    `<div class="mrow">${!x.done && mine(x) ? item(x.run ? 'pause' : 'run', x.run ? 'На паузу' : 'Начать') : ''}${item('done', x.done ? 'Вернуть в работу' : 'Готово', x.done ? '' : 'main')}</div>` +
    (x.done
      ? ''
      : `<p class="ml">Перенести</p><div class="chips">${dayChips(x)}<label class="chip">Другой день<input type="date" id="tmd" value="${esc(x.d || today)}" /></label>${x.d ? chip('to', '', 'Без дня') : ''}</div>
      <p class="ml">Делегировать</p><div class="chips">${person ? chip('who', 'me', 'Сделаю сам') : ''}${names.slice(0, 4).map((name) => chip('who', name, name)).join('')}</div>
      <form class="give" id="tmg"><input id="tmw" placeholder="Кому поручить" aria-label="Кому поручить" autocomplete="off" enterkeyhint="done" /><button class="btn">Поручить</button></form>`) +
    `<div class="mrow">${item('edit', 'Изменить')}${item('del', 'Удалить', 'rd')}</div>`;
  show('#tmv');
}
/* сначала закрываем меню: действие покажет своё сообщение и сможет открыть форму */
function act(fn) {
  const id = current;
  close();
  if (activeItems[id]) fn(id);
}
const ACTS = { run: startTask, pause: pauseTask, done: toggleDone, edit: openTask, del: removeTask };
$('#tml').addEventListener('click', (e) => {
  const b = e.target.closest('[data-ta], [data-to], [data-who]');
  if (b?.dataset.ta) act(ACTS[b.dataset.ta]);
  else if (b?.dataset.to !== undefined) act((id) => moveTask(id, b.dataset.to));
  else if (b?.dataset.who) act((id) => assignTask(id, b.dataset.who));
  else if (e.target.id === 'tmd') e.target.showPicker?.();
});
$('#tml').addEventListener('change', (e) => {
  const d = e.target.value;
  if (e.target.id === 'tmd' && d) act((id) => moveTask(id, d));
});
$('#tml').addEventListener('submit', (e) => {
  e.preventDefault();
  const name = $('#tmw').value.trim();
  if (name) act((id) => assignTask(id, name));
  else $('#tmw').focus();
});
$('#tmv').addEventListener('click', (e) => {
  if (e.target === $('#tmv')) close();
});
onHold('[data-id]', (el) => openMenu(el.dataset.id));

export { openMenu };
