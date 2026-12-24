import { esc, shortDate } from '../core/common.js';
import { col } from '../core/schedule.js';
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
            `<button class="mini${x.done ? ' dn' : ''}" data-id="${esc(i)}" data-ed><span>${esc(x.t)}${x.w === 'roma' ? ' · Рома' : ''}</span><small>${esc(shortDate(x.d || x.due))}</small></button>`,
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

export { mini, miniByProject, label, byProject };
