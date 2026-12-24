import { $, esc, shortDate } from '../core/common.js';
import { projectsById, activeItems, planMeta } from '../data/store.js';
import { mini, miniByProject, details } from './cards.js';
import { who } from '../core/people.js';
import { left, days } from '../core/projects.js';
import { col, hasBreak, horizonEnd, life } from '../core/schedule.js';

function renderProjects() {
  const grp = { active: 'В работе', done: 'Ждут оплаты', lead: 'Будущие' };
  $('#projs').innerHTML =
    Object.keys(grp)
      .map((g) => {
        const ps = Object.entries(projectsById)
          .filter(([, p]) => (p.st || 'active') === g)
          .sort((a, b) => (a[1].o || 0) - (b[1].o || 0));
        if (!ps.length) return '';
        return (
          `<p class="grp">${grp[g]}</p><div class="grid">` +
          ps
            .map(([pid, p]) => {
              const its = Object.entries(activeItems)
                .filter(([, x]) => x.p === pid && x.k !== 'shoot')
                .sort((a, b) => (a[1].d || '9').localeCompare(b[1].d || '9'));
              const dd = its.filter(([, x]) => x.done).length;
              const nx = its.find(([, x]) => !x.done);
              const mo = {
                paid: ['оплачено', 'ok'],
                half: ['предоплата', 'or'],
                unpaid: ['не оплачено', 'red'],
                none: ['без оплаты', ''],
              }[p.money] || ['—', ''];
              return `<div class="pc" data-pid="${esc(pid)}" style="--c:${esc(col(pid))}"><div class="ph"><h3>${esc(p.name)}</h3><button class="x dt" data-pm="${esc(pid)}" aria-label="Действия: ${esc(p.name)}">⋯</button></div>${p.client ? `<p>${esc(p.client)}</p>` : ''}<div class="pb"><i style="width:${its.length ? (dd / its.length) * 100 : 0}%"></i></div><span class="meta">${dd} из ${its.length} готово <span class="tag ${mo[1]}">${mo[0]}</span></span>${nx ? `<p>Дальше: ${esc(nx[1].t)}${nx[1].d || nx[1].due ? ' · ' + esc(shortDate(nx[1].d || nx[1].due)) : ''}</p>` : ''}${p.note ? `<p>${esc(p.note)}</p>` : ''}<details ${details('project:' + pid)}><summary>Задачи</summary>${mini(its)}</details><div class="row"><button class="btn" data-padd="${esc(pid)}">+ Задача</button></div></div>`;
            })
            .join('') +
          '</div>'
        );
      })
      .join('') || '<p class="empty">Проектов пока нет.</p>';
  const ar = Object.entries(projectsById)
      .filter(([, p]) => p.st === 'arch')
      .sort((a, b) => left(a[1]) - left(b[1])),
    ao = $('#parch details')?.open;
  $('#parch').innerHTML = ar.length
    ? `<details class="md"${ao ? ' open' : ''}><summary>Архив: ${ar.length}</summary>${ar.map(([i, p]) => `<button class="mini" data-pid="${esc(i)}" data-pm="${esc(i)}"><span>${esc(p.name)}</span><small>удалится через ${days(left(p))}</small></button>`).join('')}</details>`
    : '';
  /* пустые списки не показываем */
  const box = (sel, title, list) => {
    $(sel).hidden = !list.length;
    $(sel).innerHTML = `<h3>${title}</h3>` + miniByProject(list);
  };
  const open = Object.entries(activeItems).filter(([, x]) => !x.done);
  box('#nodate', 'Без дня', open.filter(([, x]) => !x.d && !life(x)));
  const byDay = (a, b) => (a[1].d || '9').localeCompare(b[1].d || '9');
  box(
    '#given',
    'Делегировано',
    open.filter(([, x]) => who(x)).sort(byDay),
  );
  box('#personal', 'Личное', open.filter(([, x]) => life(x)).sort(byDay));
  const later = hasBreak() ? planMeta.vacTo : horizonEnd();
  $('#later').innerHTML =
    '<h3>' +
    (hasBreak() ? 'После отпуска' : 'После ' + shortDate(later)) +
    '</h3>' +
    miniByProject(
      Object.entries(activeItems)
        .filter(([, x]) => x.d > later && !x.done && !life(x))
        .sort(byDay),
    );
}

export { renderProjects };
