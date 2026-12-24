import { esc, shortDate, hr, num, plural, today } from '../core/common.js';
import { col } from '../core/schedule.js';
import { projectsById } from '../data/store.js';

/* плашка с проектом для шкалы, недели и общих списков; в карточках дня проект стоит крупным заголовком */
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
const isLate = (x) => !!x.d && x.d < today && !x.done;
function card(id, x, o = {}) {
  const tags = [];
  if (x.k === 'send') tags.push('<span class="tag ok">сдача</span>');
  if (x.w === 'roma') tags.push('<span class="tag">Рома</span>');
  if (x.ask) tags.push('<span class="tag or">решить</span>');
  if (o.late && isLate(x)) tags.push('<span class="tag red">хвост с ' + esc(shortDate(x.d)) + '</span>');
  const meta = [];
  if (x.due) meta.push('срок ' + esc(shortDate(x.due)));
  if (x.done && x.f) meta.push('факт ' + esc(hr(num(x.f))) + ' ч');
  const info = [meta.join(' · '), ...tags].filter(Boolean).join(' ');
  const s = x.s || [];
  // внутри проекта пустая строка «+ подпункт» не нужна: первый подпункт добавляют в самой задаче
  const subs = o.subs && (s.length || !o.inside)
    ? `<ul class="subs">${s.map((z, j) => `<li class="${z.done ? 'on' : ''}"><button class="sk${z.done ? ' on' : ''}" data-sck="${j}" aria-label="Отметить подпункт"><span></span></button><span>${esc(z.t)}</span><button class="sx" data-sx="${j}" aria-label="Удалить подпункт">×</button></li>`).join('')}</ul><form class="sadd" data-sadd><input placeholder="+ подпункт" aria-label="Новый подпункт"></form>`
    : s.length
      ? `<span class="meta" style="margin-left:48px">${s.filter((z) => z.done).length} из ${s.length} подпунктов</span>`
      : '';
  return `<div class="card task${x.done ? ' done' : ''}" style="--c:${esc(col(x.p))}" data-id="${esc(id)}"><div class="it"><button class="ck" data-ck aria-label="Отметить: ${esc(x.t)}"><span></span></button><button class="tx" data-ed>${o.inside || !projectsById[x.p] ? '' : `<span class="cn">${esc(projectsById[x.p].name)}</span>`}<b>${esc(x.t)}</b>${info ? `<span class="meta">${info}</span>` : ''}</button><span class="h">${esc(hr(num(x.h)))} ч</span></div>${subs}</div>`;
}
/* раскрытые проекты помним, чтобы перерисовка дня их не закрывала */
const openGroups = new Set();
document.addEventListener(
  'toggle',
  (e) => {
    const key = e.target.dataset?.gr;
    if (key) e.target.open ? openGroups.add(key) : openGroups.delete(key);
  },
  true,
);
/* одна задача проекта — обычная карточка, две и больше — одна раскрывающаяся карточка проекта */
function cards(list, section, o = {}) {
  return byProject(list)
    .map(([pid, rows]) => {
      if (rows.length === 1) return card(...rows[0], o);
      const key = section + ':' + pid,
        late = o.late ? rows.filter(([, x]) => isLate(x)).length : 0,
        due = rows
          .filter(([, x]) => x.due && !x.done)
          .map(([, x]) => x.due)
          .sort()[0];
      const meta = [plural(rows.length, 'задача', 'задачи', 'задач'), due && 'срок ' + esc(shortDate(due))]
        .filter(Boolean)
        .join(' · ');
      const tail = late
        ? ` <span class="tag red">${plural(late, 'хвост', 'хвоста', 'хвостов')}</span>`
        : '';
      return `<details class="gr" style="--c:${esc(col(pid))}" data-gr="${esc(key)}"${openGroups.has(key) ? ' open' : ''}><summary><span class="gt"><b>${esc(projectsById[pid].name)}</b><span class="meta">${meta}${tail}</span><span class="gp">${rows.map(([, x]) => esc(x.t)).join(' · ')}</span></span><span class="h">${esc(hr(rows.reduce((s, [, x]) => s + num(x.h), 0)))} ч</span></summary><div class="gl">${rows.map(([i, x]) => card(i, x, { ...o, inside: 1 })).join('')}</div></details>`;
    })
    .join('');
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

export { card, cards, mini, miniByProject, label, byProject };
