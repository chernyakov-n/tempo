import { esc, shortDate, hr, num } from '../core/common.js';
import { col } from '../core/schedule.js';
import { projectsById } from '../data/store.js';

function card(id, x, o = {}) {
  const tags = [];
  if (x.k === 'send') tags.push('<span class="tag ok">сдача</span>');
  if (x.w === 'roma') tags.push('<span class="tag">Рома</span>');
  if (x.ask) tags.push('<span class="tag or">решить</span>');
  if (o.late) tags.push('<span class="tag red">хвост с ' + esc(shortDate(x.d)) + '</span>');
  const meta = [
    `<span class="dot" style="background:${esc(col(x.p))}"></span>${esc(projectsById[x.p]?.name || 'Без проекта')}`,
  ];
  if (o.date && x.d) meta.push(esc(shortDate(x.d)));
  if (x.due) meta.push('срок ' + esc(shortDate(x.due)));
  if (x.done && x.f) meta.push('факт ' + esc(hr(num(x.f))) + ' ч');
  const s = x.s || [];
  const subs = o.subs
    ? `<ul class="subs">${s.map((z, j) => `<li class="${z.done ? 'on' : ''}"><button class="sk${z.done ? ' on' : ''}" data-sck="${j}" aria-label="Отметить подпункт"><span></span></button><span>${esc(z.t)}</span><button class="sx" data-sx="${j}" aria-label="Удалить подпункт">×</button></li>`).join('')}</ul><form class="sadd" data-sadd><input placeholder="+ подпункт" aria-label="Новый подпункт"></form>`
    : s.length
      ? `<span class="meta" style="margin-left:48px">${s.filter((z) => z.done).length} из ${s.length} подпунктов</span>`
      : '';
  return `<div class="card${x.done ? ' done' : ''}" style="--c:${esc(col(x.p))}" data-id="${esc(id)}"><div class="it"><button class="ck" data-ck aria-label="Отметить: ${esc(x.t)}"><span></span></button><button class="tx" data-ed><b>${esc(x.t)}</b><span class="meta">${meta.join(' · ')} ${tags.join(' ')}</span></button><span class="h">${esc(hr(num(x.h)))} ч</span></div>${subs}</div>`;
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

export { card, mini };
