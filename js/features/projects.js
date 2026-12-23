import { onClose, show, focusPC, close, toast } from '../ui/dialogs.js';
import { projectsById, newProject, putProject, rebuild, database, debtsById } from '../data/store.js';
import { $, today, iso } from '../core/common.js';
import { rest } from '../core/money.js';
import { recordPayment } from '../core/payments.js';
import { saveDebts } from './payments.js';
import {
  settle,
  owed,
  days,
  left,
  KEEP,
  finishProject,
  updateProject,
  deleteProject,
} from '../core/projects.js';
import { render } from '../ui/navigation.js';
import { openTask } from './tasks.js';

let currentProject = null;
onClose(() => (currentProject = null));
function openProject(id) {
  currentProject = id;
  const p = id ? projectsById[id] : { st: 'active', money: 'unpaid' };
  $('#ph').textContent = id ? 'Проект' : 'Новый проект';
  $('#pn').value = p.name || '';
  $('#pcl').value = p.client || '';
  $('#pst').value = p.st || 'active';
  $('#pm').value = p.money || 'unpaid';
  $('#pno').value = p.note || '';
  show('#pov');
  focusPC('#pn');
}
$('#np').addEventListener('click', () => openProject(null));
$('#pfm').addEventListener('submit', (e) => {
  e.preventDefault();
  const n = $('#pn').value.trim();
  if (!n) return;
  let id = currentProject;
  if (!id) id = newProject(n);
  const p = {
    ...projectsById[id],
    name: n,
    client: $('#pcl').value.trim(),
    st: $('#pst').value,
    money: $('#pm').value,
    note: $('#pno').value.trim(),
  };
  projectsById[id] = p;
  putProject(id, p);
  close();
  rebuild();
  const st = settle(id);
  render();
  if (st)
    toast(st.msg, () => {
      st.back();
      render();
    });
});

const undoP = (msg, back, ms) => {
  render();
  toast(
    msg,
    () => {
      back();
      render();
    },
    ms,
  );
};
let mpid = null;
function openMenu(id) {
  const p = projectsById[id];
  if (!p) return;
  mpid = id;
  const w = owed(id),
    n = Object.values(database.items).filter((x) => !x.del && x.p === id && !x.done).length,
    b = (a, t, s, c = '') =>
      `<button type="button" class="mi ${c}" data-pa="${a}"><b>${t}</b>${s ? `<small>${s}</small>` : ''}</button>`;
  const hid = n ? ` Открытые задачи (${n}) уйдут из плана.` : '';
  $('#pmh').textContent = p.name;
  $('#pml').innerHTML =
    p.st === 'arch'
      ? b('back', 'Вернуть в работу', 'Вместе с задачами') +
        b('wipe', 'Удалить навсегда', `Иначе удалится само через ${days(left(p))}`, 'rd')
      : b('edit', 'Изменить', 'Название, заказчик, оплата, заметка') +
        b('task', 'Добавить задачу', '') +
        (w
          ? b(
              'paid',
              'Оплачено',
              p.st === 'done'
                ? 'Проект уйдёт в архив'
                : Object.values(debtsById).some((x) => x.p === id && x.dir === 'in' && !x.done)
                  ? 'Долг по проекту тоже закроется'
                  : '',
            )
          : '') +
        (p.st === 'done'
          ? b('back', 'Вернуть в работу', '')
          : b(
              'fin',
              'Завершить',
              (w ? 'Не оплачен, поэтому будет в «Ждут оплаты».' : 'Уйдёт в архив.') + hid,
            )) +
        b(
          'del',
          'Удалить',
          `В архив на ${KEEP} дней.` + (w ? ' Проект ещё не оплачен!' : '') + (p.st === 'done' ? '' : hid),
          'rd',
        );
  show('#pmv');
}
$('#pml').addEventListener('click', (e) => {
  const b = e.target.closest('[data-pa]');
  if (!b || !projectsById[mpid]) return;
  const id = mpid,
    p = projectsById[id],
    a = b.dataset.pa;
  if ((a === 'wipe' || (a === 'del' && owed(id))) && !b.classList.contains('sure')) {
    b.classList.add('sure');
    b.querySelector('b').textContent =
      a === 'wipe' ? 'Точно удалить навсегда?' : 'Не оплачен. Точно удалить?';
    return;
  }
  close();
  if (a === 'edit') openProject(id);
  if (a === 'task') openTask(null, { p: id, d: '' });
  if (a === 'fin') {
    const r = finishProject(id);
    undoP(r.msg, r.back);
  }
  if (a === 'back') undoP(`Проект «${p.name}» снова в работе`, updateProject(id, { st: 'active', ar: '' }));
  if (a === 'del')
    undoP(`«${p.name}» в архиве на ${KEEP} дней`, updateProject(id, { st: 'arch', ar: today }));
  if (a === 'wipe') undoP(`«${p.name}» удалён навсегда`, deleteProject(id), 8000);
  if (a === 'paid') {
    const date = iso(new Date());
    const changes = Object.entries(debtsById)
      .filter(([, x]) => x.p === id && x.dir === 'in' && !x.done)
      .map(([k, x]) => [k, recordPayment(x, rest(x), date)]);
    if (changes.length)
      return saveDebts(changes, `«${p.name}» оплачен` + (p.st === 'done' ? ', проект в архиве' : ''));
    const bk = [updateProject(id, { money: 'paid' })];
    const r = settle(id);
    if (r) bk.push(r.back);
    undoP(`«${p.name}»: оплачено` + (r ? ', проект в архиве' : ''), () => bk.reverse().forEach((f) => f()));
  }
});
$('#pmv').addEventListener('click', (e) => {
  if (e.target === $('#pmv')) close();
});
/* долгое нажатие на карточку; следующий за ним «клик» от пальца гасим */
{
  let t,
    x0,
    y0,
    eat = 0;
  const box = $('#v-projects'),
    stop = () => clearTimeout(t);
  box.addEventListener('pointerdown', (e) => {
    const c = e.target.closest('[data-pid]');
    stop();
    if (!c || e.button) return;
    x0 = e.clientX;
    y0 = e.clientY;
    t = setTimeout(() => {
      eat = Date.now();
      openMenu(c.dataset.pid);
    }, 450);
  });
  box.addEventListener('pointermove', (e) => {
    if (Math.hypot(e.clientX - x0, e.clientY - y0) > 10) stop();
  });
  for (const n of ['pointerup', 'pointercancel', 'pointerleave']) box.addEventListener(n, stop);
  document.addEventListener(
    'pointerup',
    () => {
      if (eat) eat = Date.now();
    },
    true,
  );
  document.addEventListener(
    'click',
    (e) => {
      if (eat && Date.now() - eat < 350) {
        e.stopPropagation();
        e.preventDefault();
      }
      eat = 0;
    },
    true,
  );
  box.addEventListener('contextmenu', (e) => {
    const c = e.target.closest('[data-pid]');
    if (!c) return;
    e.preventDefault();
    stop();
    if (!$('#pmv').classList.contains('on')) openMenu(c.dataset.pid);
  });
  box.addEventListener('click', (e) => {
    const m = e.target.closest('[data-pm]');
    if (m) openMenu(m.dataset.pm);
  });
}
