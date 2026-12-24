import { esc, shortDate } from '../core/common.js';
import { col } from '../core/schedule.js';
import { who } from '../core/people.js';
import { projectsById } from '../data/store.js';

/* название проекта для недели и общих списков */
const label = (pid) =>
  projectsById[pid]
    ? `<span class="pr" style="--c:${esc(col(pid))}">${esc(projectsById[pid].name)}</span>`
    : '';
/* [[id, задача]] → [[проект, [[id, задача]]]] в порядке первого появления; задачи без проекта не склеиваются */
function byProject(list) {
  const groups = new Map();
  for (const row of list) {
    const pid = projectsById[row[1].p] ? row[1].p : '',
      key = pid || row[0];
    if (!groups.has(key)) groups.set(key, [pid, []]);
    groups.get(key)[1].push(row);
  }
  return [...groups.values()];
}
const mini = (a) =>
  a.length
    ? a
        .map(
          ([i, x]) =>
            `<button class="mini${x.done ? ' dn' : ''}" data-id="${esc(i)}" data-ed><span>${esc(x.t)}${who(x) ? ' · ' + esc(who(x)) : ''}</span><small>${esc(shortDate(x.d || x.due))}</small></button>`,
        )
        .join('')
    : '<p class="empty">Пусто</p>';
/* список из разных проектов: название проекта один раз, под ним его задачи */
const miniByProject = (a) =>
  a.length
    ? byProject(a)
        .map(([pid, rows]) => `<div class="mg">${label(pid)}${mini(rows)}</div>`)
        .join('')
    : mini(a);

/* раскрытые списки помним, чтобы перерисовка экрана их не закрывала */
const openLists = new Set();
document.addEventListener(
  'toggle',
  (e) => {
    const key = e.target.dataset?.gr;
    if (key) e.target.open ? openLists.add(key) : openLists.delete(key);
  },
  true,
);
const details = (key) => `data-gr="${esc(key)}"${openLists.has(key) ? ' open' : ''}`;

export { mini, miniByProject, label, byProject, details };
