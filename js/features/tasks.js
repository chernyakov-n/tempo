import { onClose, show, focusPC, close, toast } from '../ui/dialogs.js';
import {
  activeItems,
  projectsById,
  newProject,
  nextOrder,
  deleteItem,
  putItem,
} from '../data/store.js';
import { updateTask, render, showDay } from '../ui/navigation.js';
import { $, esc, today, num, shortDate } from '../core/common.js';
import { stopTimer, forgotten, span } from '../core/timer.js';
import { skip, clearSkipped } from '../core/focus.js';
import { who, people, cleanName } from '../core/people.js';
import { KINDS, kindOf, dueOf, guessKind } from '../core/kinds.js';

let currentTask = null,
  opened = {}, // задача, какой она была при открытии формы
  shown = {}; // и что стояло в полях
/* сказать, сколько записалось; если отсчёт забыли остановить, время взято из оценки */
const wrote = (x, stopped) =>
  num(stopped.f) ? (forgotten(x) ? `, время по оценке: ${span(stopped.f)}` : `, ушло ${span(stopped.f)}`) : '';
const toTop = () =>
  scrollTo({ top: 0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
/* одновременно идёт только одно дело: прежнее встаёт на паузу с записанным временем */
function startTask(id) {
  const at = Date.now();
  let msg = null;
  for (const [i, y] of Object.entries(activeItems)) {
    if (i === id || !y.run) continue;
    const z = stopTimer(y, at);
    putItem(i, z);
    if (!y.done) msg = 'На паузе: ' + y.t + wrote(y, z);
  }
  clearSkipped();
  updateTask(id, { ...activeItems[id], run: at }, msg);
  showDay(today);
  toTop();
}
function pauseTask(id) {
  const x = activeItems[id],
    z = stopTimer(x);
  skip(id);
  updateTask(id, z, 'На паузе: ' + x.t + wrote(x, z), { ...x });
}
/* галочка: закрыть дело или вернуть в работу */
function toggleDone(id) {
  const x = activeItems[id];
  if (!x.done) clearSkipped();
  updateTask(
    id,
    { ...x, done: !x.done },
    x.done ? 'Снова в работе' : 'Готово: ' + x.t + (x.run ? wrote(x, stopTimer(x)) : ''),
    { ...x },
  );
}
/* w — имя или 'me', если дело возвращается ко мне */
function assignTask(id, name) {
  const x = activeItems[id],
    w = cleanName(name) || 'me';
  if (who({ w }) === who(x)) return;
  updateTask(id, { ...x, w }, w === 'me' ? 'Делаешь сам: ' + x.t : `Поручено, ${w}: ${x.t}`, { ...x });
}
function removeTask(id) {
  const prev = activeItems[id];
  if (!prev) return;
  deleteItem(id);
  render();
  toast(
    'Удалено: ' + prev.t,
    () => {
      putItem(id, prev);
      render();
    },
    6000,
  );
}
onClose(() => (currentTask = null));
document.addEventListener('click', (e) => {
  const t = e.target;
  const pa = t.closest('[data-padd]');
  if (pa) return openTask(null, { p: pa.dataset.padd, d: '' });
  const id = t.closest('[data-id]')?.dataset.id,
    x = activeItems[id];
  if (!x) return;
  const sc = t.closest('[data-sck]');
  if (sc) {
    const s = [...(x.s || [])],
      j = +sc.dataset.sck;
    s[j] = { ...s[j], done: !s[j].done };
    updateTask(id, { ...x, s });
  } else if (t.closest('[data-ck]')) toggleDone(id);
  else if (t.closest('[data-run]')) startTask(id);
  else if (t.closest('[data-stop]')) pauseTask(id);
  else if (t.closest('[data-skip]')) {
    skip(id);
    render();
  } else if (t.closest('[data-ed]')) openTask(id);
});

/* ---------- форма */
const NEW = '__new';
const comma = (v) => (num(v) ? String(num(v)).replace('.', ',') : '');
/* часы с запятой или точкой; пусто — не указано, ошибка — NaN */
const hoursIn = (sel) => {
  const s = $(sel).value.trim().replace(',', '.');
  if (!s) return '';
  const v = Number(s);
  return v >= 0 && v <= 300 ? Math.round(v * 100) / 100 : NaN;
};
function fillP(sel) {
  const option = (id, name) => `<option value="${esc(id)}">${esc(name)}</option>`;
  $('#fp').innerHTML =
    option('', 'Без проекта') +
    Object.entries(projectsById)
      .filter(([i, p]) => p.st !== 'arch' || i === sel)
      .sort((a, b) => (a[1].o || 0) - (b[1].o || 0))
      .map(([i, p]) => option(i, p.name))
      .join('') +
    option(NEW, 'Новый проект');
  $('#fp').value = sel === NEW || projectsById[sel] ? sel : '';
  $('#fpnw').hidden = $('#fp').value !== NEW;
}
$('#fp').addEventListener('change', () => {
  $('#fpnw').hidden = $('#fp').value !== NEW;
  if (!$('#fpnw').hidden) $('#fpn').focus();
});
let given = false;
function setGiven(on) {
  given = on;
  document.querySelectorAll('#fw [data-w]').forEach((b) => {
    const active = (b.dataset.w === 'other') === on;
    b.classList.toggle('on', active);
    b.setAttribute('aria-pressed', String(active));
  });
  $('#fwnw').hidden = !on;
}
$('#fw').addEventListener('click', (e) => {
  const b = e.target.closest('[data-w]');
  if (!b) return;
  setGiven(b.dataset.w === 'other');
  if (given) $('#fwn').focus();
});
$('#fk').innerHTML = Object.entries(KINDS)
  .map(([k, name]) => `<option value="${k}">${name}</option>`)
  .join('');
const showKind = () => {
  $('#fcapw').hidden = $('#fk').value !== 'shoot';
  $('#fduet').textContent = $('#fk').value === 'work' ? 'Срок сдачи' : 'Срок';
};
/* у новой задачи тип подсказывают её слова, пока его не выбрали руками */
let guessing = false;
$('#fk').addEventListener('change', () => {
  guessing = false;
  showKind();
});
const guess = () => {
  if (!guessing) return;
  $('#fk').value = guessKind($('#ft').value, !!$('#fp').value);
  showKind();
};
$('#ft').addEventListener('input', guess);
$('#fp').addEventListener('change', guess);
/* у прежней «Сдачи» срок — это её день: перенесли день, едет и срок */
$('#fd').addEventListener('change', () => {
  if (opened.k === 'send' && !opened.due) $('#fdue').value = $('#fd').value;
});
/* что сейчас стоит в полях */
function readForm() {
  const left = $('#fsi').value.trim();
  return {
    t: $('#ft').value.trim(),
    p: $('#fp').value,
    w: (given && cleanName($('#fwn').value)) || 'me',
    d: $('#fd').value,
    tm: $('#ftm').value,
    due: $('#fdue').value,
    h: hoursIn('#fh1') || 0,
    f: hoursIn('#ff'),
    k: $('#fk').value,
    cap: hoursIn('#fcap'),
    n: $('#fn').value.trim(),
    s: left ? [...fsub, { t: left, done: false }] : fsub.map((z) => ({ ...z })),
  };
}
function openTask(id, pre = {}) {
  currentTask = id;
  const x = id ? activeItems[id] : { w: 'me', k: 'work', d: today, ...pre };
  opened = { ...x };
  $('#fh').textContent = id ? 'Задача' : 'Новая задача';
  fillP(x.newProject ? NEW : x.p);
  $('#fpn').value = x.newProject || '';
  $('#ft').value = x.t || '';
  $('#fwn').value = who(x);
  $('#fwl').innerHTML = people()
    .map((name) => `<option value="${esc(name)}">`)
    .join('');
  setGiven(!!who(x));
  $('#fd').value = x.d || '';
  $('#ftm').value = x.tm ? x.tm.padStart(5, '0') : '';
  $('#fdue').value = dueOf(x);
  $('#fh1').value = comma(x.h);
  // у идущего дела показываем время вместе с текущим отсчётом
  $('#ff').value = comma(x.run ? stopTimer(x).f : x.f);
  $('#ffw').hidden = !id;
  $('#fk').value = kindOf(x);
  guessing = !id;
  $('#fcap').value = x.cap == null ? '' : String(x.cap).replace('.', ',');
  showKind();
  $('#fn').value = x.n || '';
  fsub = (x.s || []).map((z) => ({ ...z }));
  $('#fsi').value = '';
  fsr();
  // редкие поля спрятаны, но написанное в них сразу видно
  $('#fmore').open = !!(x.n || x.s?.length);
  $('#ferr').textContent = '';
  $('#fx').hidden = !id;
  $('#fx').textContent = 'Удалить';
  shown = readForm();
  show('#ov');
  if (!id) focusPC('#ft');
}
let fsub = [];
function fsr() {
  $('#fsl').innerHTML = fsub
    .map(
      (z, j) =>
        `<li class="${z.done ? 'on' : ''}"><button type="button" class="sk${z.done ? ' on' : ''}" data-fsk="${j}" aria-label="Отметить подпункт"><span></span></button><span>${esc(z.t)}</span><button type="button" class="sx" data-fsx="${j}" aria-label="Удалить подпункт">×</button></li>`,
    )
    .join('');
}
$('#fsl').addEventListener('click', (e) => {
  const k = e.target.closest('[data-fsk]'),
    d = e.target.closest('[data-fsx]');
  if (k) {
    const j = +k.dataset.fsk;
    fsub[j].done = !fsub[j].done;
    fsr();
  }
  if (d) {
    fsub.splice(+d.dataset.fsx, 1);
    fsr();
  }
});
$('#fsi').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    const v = $('#fsi').value.trim();
    if (v) {
      fsub.push({ t: v, done: false });
      $('#fsi').value = '';
      fsr();
    }
  }
});
/* что не так с полями: текст и поле, куда поставить курсор */
function formError(now) {
  if (!now.t) return ['Напиши, что сделать.', '#ft'];
  if (now.p === NEW && !$('#fpn').value.trim()) return ['Напиши название проекта.', '#fpn'];
  if (given && now.w === 'me') return ['Напиши, кому поручаешь.', '#fwn'];
  if (Number.isNaN(hoursIn('#fh1'))) return ['Оценка: число часов, например 1,5.', '#fh1'];
  if (Number.isNaN(now.f)) return ['Ушло: число часов, например 1,5.', '#ff'];
  if (now.k === 'shoot' && Number.isNaN(now.cap)) return ['Свободно: число часов, например 3.', '#fcap'];
  return null;
}
$('#fm').addEventListener('submit', (e) => {
  e.preventDefault();
  const now = readForm(),
    error = formError(now);
  if (error) {
    $('#ferr').textContent = error[0];
    if (error[1] === '#ff') $('#fmore').open = true;
    $(error[1]).focus();
    return;
  }
  const id = currentTask,
    x = id ? { ...(activeItems[id] || opened) } : { o: nextOrder() };
  // меняем только то, что поправили в форме: остальное могло прийти с другого устройства, а отсчёт идёт дальше
  for (const key of Object.keys(now)) {
    if (key === 'cap' && now.k !== 'shoot') continue;
    if (!id || JSON.stringify(now[key]) !== JSON.stringify(shown[key])) x[key] = now[key];
  }
  // срок поправили руками: дальше он живёт сам, без старой пометки «сдача в свой день»
  if (x.k === 'send' && now.due !== shown.due) x.k = 'work';
  if (x.p === NEW) x.p = newProject($('#fpn').value.trim());
  close();
  updateTask(
    id || 'i' + Date.now().toString(36),
    x,
    id ? null : 'Добавлено' + (x.d ? ' на ' + shortDate(x.d) : ', день не выбран'),
  );
});
$('#fx').addEventListener('click', () => {
  if ($('#fx').textContent === 'Удалить') {
    $('#fx').textContent = 'Точно удалить?';
    return;
  }
  const id = currentTask;
  close();
  removeTask(id);
});

export { openTask, startTask, pauseTask, toggleDone, assignTask, removeTask };
