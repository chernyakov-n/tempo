import {
  projectsById,
  debtsById,
  putProject,
  rebuild,
  activeItems,
  closed,
  database,
  persist,
  putItem,
} from '../data/store.js';
import { parseDay, today, num } from './common.js';

/* жизнь проекта: active → done («Ждут оплаты») → arch (архив, 30 дней) → удаление. Открытые задачи закрытого проекта в план не попадают, но возвращаются вместе с ним */
const KEEP = 30;
const owed = (id) => {
  const p = projectsById[id];
  return (
    !!p &&
    (['unpaid', 'half'].includes(p.money || 'unpaid') ||
      Object.values(debtsById).some((x) => x.p === id && x.dir === 'in' && !x.done))
  );
};
const left = (p) => Math.max(0, KEEP - Math.round((parseDay(today) - parseDay(p.ar || today)) / 864e5));
const days = (n) => {
  const a = n % 100,
    b = n % 10;
  return n + ' ' + (a > 10 && a < 15 ? 'дней' : b === 1 ? 'день' : b > 1 && b < 5 ? 'дня' : 'дней');
};
/* сменить поля проекта и вернуть функцию отмены */
function updateProject(id, o) {
  const old = { ar: '', ...projectsById[id] };
  putProject(id, { ...projectsById[id], ...o });
  rebuild();
  return () => {
    putProject(id, old);
    rebuild();
  };
}
/* закрыть проект: оплачен — в архив, нет — ждёт оплаты */
const finishProject = (id) => {
  const w = owed(id);
  return {
    back: updateProject(id, w ? { st: 'done', ar: '' } : { st: 'arch', ar: today }),
    msg: `Проект «${projectsById[id].name}» ${w ? 'ждёт оплаты' : 'ушёл в архив'}`,
  };
};
/* после правки задачи: сделана последняя — проект закрывается, появилась новая — возвращается в работу */
function track(id, justDone) {
  const p = projectsById[id];
  if (!p) return null;
  const op = Object.values(activeItems).some((x) => x.p === id && !x.done);
  if (op && closed(p))
    return { back: updateProject(id, { st: 'active', ar: '' }), msg: `Проект «${p.name}» снова в работе` };
  if (!op && justDone && (p.st || 'active') === 'active') return finishProject(id);
  return null;
}
/* проект закрыт и оплата пришла — в архив */
const settle = (id) => (projectsById[id]?.st === 'done' && !owed(id) ? finishProject(id) : null);
function deleteProject(id) {
  const pr = database.projects[id],
    its = Object.entries(database.items).filter(([, x]) => !x.del && x.p === id),
    u = Date.now();
  database.projects[id] = { del: true, u };
  for (const [k] of its) database.items[k] = { del: true, u };
  persist(true);
  rebuild();
  return () => {
    putProject(id, pr);
    for (const [k, x] of its) putItem(k, x);
    rebuild();
  };
}
/* только сразу после синхронизации, чтобы устройство со старыми данными не удалило возвращённый проект */
function pendingMoney(id) {
  const partial = Object.values(debtsById).some(
    (y) => y.p === id && y.dir === 'in' && (y.done || num(y.paid) > 0),
  );
  return partial ? 'half' : 'unpaid';
}
function sweep() {
  let n = 0;
  for (const id of Object.keys(projectsById)) {
    const p = projectsById[id];
    // В старых версиях долг мог снова открыться, а оплаченный проект остаться в архиве.
    if (p.money === 'paid' && owed(id)) {
      updateProject(id, { money: pendingMoney(id), ...(p.st === 'arch' ? { st: 'done', ar: '' } : {}) });
      n++;
    } else if (settle(id)) n++;
    else if (p.st === 'arch' && !p.ar) {
      updateProject(id, { ar: today });
      n++;
    } else if (p.st === 'arch' && left(p) <= 0) {
      deleteProject(id);
      n++;
    }
  }
  return n;
}

export {
  sweep,
  left,
  days,
  track,
  settle,
  owed,
  KEEP,
  finishProject,
  updateProject,
  deleteProject,
  pendingMoney,
};
