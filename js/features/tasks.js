import { onClose, show, focusPC, close, toast } from '../ui/dialogs.js';
import { activeItems, projectsById, newProject, nextOrder, deleteItem, putItem } from '../data/store.js';
import { updateTask, render } from '../ui/navigation.js';
import { $, esc, today, num, shortDate } from '../core/common.js';
import { stopTimer, forgotten, span } from '../core/timer.js';
import { skip, clearSkipped } from '../core/focus.js';

let currentTask = null,
  shownFact = '';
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
  toTop();
}
function pauseTask(id) {
  const x = activeItems[id],
    z = stopTimer(x);
  skip(id);
  updateTask(id, z, 'На паузе: ' + x.t + wrote(x, z), { ...x });
}
onClose(() => (currentTask = null));
document.addEventListener('click', (e) => {
  const t = e.target;
  const pa = t.closest('[data-padd]');
  if (pa) {
    openTask(null, { p: pa.dataset.padd, d: '' });
    return;
  }
  const it = t.closest('[data-id]');
  if (it) {
    const id = it.dataset.id,
      x = activeItems[id];
    if (!x) return;
    const sc = t.closest('[data-sck]'),
      sx = t.closest('[data-sx]');
    if (sc) {
      const s = [...(x.s || [])],
        j = +sc.dataset.sck;
      s[j] = { ...s[j], done: !s[j].done };
      updateTask(id, { ...x, s });
      return;
    }
    if (sx) {
      const prev = { ...x },
        s = [...(x.s || [])];
      const [r] = s.splice(+sx.dataset.sx, 1);
      updateTask(id, { ...x, s }, 'Удалён подпункт: ' + r.t, prev);
      return;
    }
    if (t.closest('[data-ck]')) {
      const prev = { ...x };
      if (!x.done) clearSkipped();
      updateTask(
        id,
        { ...x, done: !x.done },
        x.done ? 'Снова в работе' : 'Готово: ' + x.t + (x.run ? wrote(x, stopTimer(x)) : ''),
        prev,
      );
      return;
    }
    if (t.closest('[data-run]')) return startTask(id);
    if (t.closest('[data-stop]')) return pauseTask(id);
    if (t.closest('[data-skip]')) {
      skip(id);
      render();
      return;
    }
    if (t.closest('[data-ed]')) {
      openTask(id);
      return;
    }
    if (t.closest('.sadd')) return;
  }
});
function fillP(sel) {
  $('#fp').innerHTML =
    '<option value="__new">+ Новый проект…</option>' +
    Object.entries(projectsById)
      .filter(([i, p]) => p.st !== 'arch' || i === sel)
      .sort((a, b) => (a[1].o || 0) - (b[1].o || 0))
      .map(([i, p]) => `<option value="${esc(i)}">${esc(p.name)}</option>`)
      .join('');
  $('#fp').value = sel && projectsById[sel] ? sel : '__new';
  $('#fpnw').hidden = $('#fp').value !== '__new';
}
$('#fp').addEventListener('change', () => {
  $('#fpnw').hidden = $('#fp').value !== '__new';
  if (!$('#fpnw').hidden) $('#fpn').focus();
});
$('#fk').addEventListener('change', () => {
  $('#fcapw').hidden = $('#fk').value !== 'shoot';
});
function openTask(id, pre = {}) {
  currentTask = id;
  const x = id ? activeItems[id] : { w: 'me', k: 'work', d: today, ...pre };
  $('#fh').textContent = id ? 'Задача' : 'Новая задача';
  fillP(x.newProject ? '__new' : x.p);
  $('#fpn').value = x.newProject || '';
  $('#ft').value = x.t || '';
  $('#fw').value = x.w || 'me';
  $('#fd').value = x.d || '';
  $('#ftm').value = x.tm || '';
  fsub = (x.s || []).map((z) => ({ ...z }));
  $('#fsi').value = '';
  fsr();
  $('#fdue').value = x.due || '';
  $('#fh1').value = x.h || '';
  // у идущего дела показываем время вместе с текущим отсчётом
  shownFact = x.run ? stopTimer(x).f : (x.f ?? '');
  $('#ff').value = shownFact;
  $('#fk').value = x.k || 'work';
  $('#fcap').value = x.cap ?? '';
  $('#fcapw').hidden = (x.k || 'work') !== 'shoot';
  $('#fa').checked = !!x.ask;
  $('#fdn').checked = !!x.done;
  $('#fn').value = x.n || '';
  $('#fx').hidden = !id;
  $('#fx').textContent = 'Удалить';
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
$('#fm').addEventListener('submit', (e) => {
  e.preventDefault();
  let p = $('#fp').value;
  if (p === '__new') {
    const n = $('#fpn').value.trim();
    if (!n) {
      $('#fpn').focus();
      return;
    }
    p = newProject(n);
  }
  const old = currentTask ? activeItems[currentTask] : {};
  const x = {
    ...old,
    t: $('#ft').value.trim(),
    p,
    w: $('#fw').value,
    d: $('#fd').value,
    due: $('#fdue').value,
    h: num($('#fh1').value),
    k: $('#fk').value,
    ask: $('#fa').checked,
    done: $('#fdn').checked,
    n: $('#fn').value.trim(),
    o: old.o ?? nextOrder(),
  };
  const f = $('#ff').value;
  // факт не трогали — отсчёт идёт дальше как шёл
  x.f = f === String(shownFact) ? (old.f ?? '') : f !== '' ? num(f) : '';
  x.tm = $('#ftm').value || '';
  const fv = $('#fsi').value.trim();
  if (fv) fsub.push({ t: fv, done: false });
  x.s = fsub;
  const c = $('#fcap').value;
  if (x.k === 'shoot' && c !== '') x.cap = num(c);
  else delete x.cap;
  if (!x.t) return;
  const id = currentTask || 'i' + Date.now().toString(36);
  const editing = !!currentTask;
  close();
  updateTask(id, x, editing ? null : 'Добавлено' + (x.d ? ' на ' + shortDate(x.d) : ''));
});
$('#fx').addEventListener('click', async () => {
  if ($('#fx').textContent === 'Удалить') {
    $('#fx').textContent = 'Точно удалить?';
    return;
  }
  const id = currentTask,
    prev = activeItems[id];
  close();
  deleteItem(id);
  render();
  toast('Удалено: ' + prev.t, () => {
    putItem(id, prev);
    render();
  }, 6000);
});

export { openTask, startTask, pauseTask };
