import {
  isVac,
  hasBreak,
  horizonEnd,
  load,
  cap,
  mine,
  horizon,
  bar,
  col,
  of,
  lc,
} from '../core/schedule.js';
import {
  today,
  $,
  within,
  shortDate,
  add,
  parseDay,
  iso,
  num,
  hr,
  esc,
  shortWeekdays,
  shortMonths,
  weekStart,
  months,
} from '../core/common.js';
import { planMeta, activeItems, projectsById } from '../data/store.js';

import { who } from '../core/people.js';
import { label, byProject } from './cards.js';

function head() {
  if (isVac(today)) {
    $('#pct').textContent = 'Ты в отпуске по ' + shortDate(planMeta.vacTo);
    $('#ldt').textContent = 'Ноутбук закрыт.';
    $('#meter').hidden = true;
    return;
  }
  const before = hasBreak() && planMeta.vacFrom <= horizonEnd();
  const end = before ? add(parseDay(planMeta.vacFrom), -1) : parseDay(horizonEnd());
  let need = 0,
    cn = 0,
    cm = 0;
  for (let d = parseDay(today); d <= end; d = add(d, 1)) {
    const k = iso(d);
    need += load(k);
    const c = cap(k);
    cn += c.n;
    cm += c.m;
  }
  need += Object.values(activeItems)
    .filter((x) => x.d && x.d < today && !x.done && mine(x))
    .reduce((s, x) => s + num(x.h), 0);
  $('#meter').hidden = false;
  const amount = cn ? Math.round((need / cn) * 100) + '%' : hr(need) + ' ч';
  $('#pct').textContent =
    'Загрузка ' + (before ? 'до отпуска' : 'на ' + horizon() + ' дней') + ' · ' + amount;
  $('#ldt').textContent = `${hr(need)} ч на тебе · обычный темп ${hr(cn)} ч · с переработкой ${hr(cm)} ч`;
  bar($('#meter'), need, { n: cn, m: cm });
}
/* перетаскивание только мышью: на телефоне зажатие открывает меню задачи */
const drag = matchMedia('(pointer: fine)').matches ? ' draggable="true"' : '';
function chip(id, x, m) {
  if (x.k === 'shoot')
    return `<button class="ch sh" data-id="${esc(id)}" data-ed${drag}>Съёмка: ${esc(x.t)}${who(x) ? ' · ' + esc(who(x)) : ''}</button>`;
  const inner =
    m === 'w'
      ? `<span>${x.tm && (x.k === 'meet' || x.k === 'life') ? `<b>${esc(x.tm)}</b> ` : ''}${esc(x.t)}${who(x) ? ' · ' + esc(who(x)) : ''}${x.s?.length ? ' · ' + x.s.filter((z) => z.done).length + '/' + x.s.length : ''}</span><small>${x.h ? esc(hr(num(x.h))) + ' ч' : ''}</small>`
      : esc(x.t);
  return `<button class="ch${x.done ? ' dn' : ''}" style="--c:${esc(col(x.p))}" data-id="${esc(id)}" data-ed${drag} title="${esc([projectsById[x.p]?.name, x.t].filter(Boolean).join(' · '))}">${inner}</button>`;
}
function cell(d, m, inM = true) {
  const dt = parseDay(d),
    its = of(d),
    c = cap(d),
    l = load(d),
    vac = isVac(d),
    we = [0, 6].includes(dt.getDay());
  const s = [...its.filter(([, x]) => x.k === 'shoot'), ...its.filter(([, x]) => x.k !== 'shoot')],
    lim = m === 'm' ? 3 : 99;
  const dues = Object.entries(activeItems).filter(([, x]) => x.due === d && x.d !== d && !x.done);
  const hd =
    m === 'w'
      ? shortWeekdays[dt.getDay()] + ', ' + dt.getDate() + ' ' + shortMonths[dt.getMonth()]
      : dt.getDate();
  const ld = vac || !(l || c.n) ? '' : esc(hr(l)) + ' / ' + esc(hr(c.n)) + ' ч';
  const b = vac
    ? '<span class="vl">Отпуск</span>'
    : (m === 'm' ? l : l || c.n)
      ? `<div class="cl"><i style="width:${Math.min((l / Math.max(c.m, l, 1)) * 100, 100)}%;background:${lc(l, c)}"></i></div>`
      : '';
  // в неделе название проекта стоит один раз над его задачами
  const chips =
    m === 'w'
      ? byProject(s)
          .map(([p, rows]) => `<div class="cg" style="--c:${esc(col(p))}">${label(p)}${rows.map(([i, x]) => chip(i, x, m)).join('')}</div>`)
          .join('')
      : s
          .slice(0, lim)
          .map(([i, x]) => chip(i, x, m))
          .join('');
  return `<div class="cell${d === today ? ' now' : ''}${vac ? ' vac' : we ? ' off' : ''}${inM ? '' : ' out'}" data-day="${d}"><div class="ch-h"><b>${hd}</b><span>${ld}</span></div>${b}${chips}${s.length > lim ? `<span class="more">ещё ${s.length - lim}</span>` : ''}${dues.map(([i, x]) => `<button class="ch due" style="--c:${esc(col(x.p))}" data-id="${esc(i)}" data-ed>срок: ${esc([projectsById[x.p]?.name, x.t].filter(Boolean).join(' · '))}</button>`).join('')}</div>`;
}
function renderCalendar(view, anc, root) {
  const $ = within(root);
  if (view === 'week') {
    const s = weekStart(anc),
      e = add(s, 6),
      ds = [...Array(7)].map((_, i) => iso(add(s, i)));
    let wl = 0,
      wc = 0;
    ds.forEach((d) => {
      wl += load(d);
      wc += cap(d).n;
    });
    $('#ct').textContent =
      s.getDate() + ' ' + shortMonths[s.getMonth()] + ' — ' + e.getDate() + ' ' + shortMonths[e.getMonth()];
    $('#cs').innerHTML =
      `${hr(wl)} ч${wc ? ` из ${hr(wc)}, загрузка ${Math.round((wl / wc) * 100)}%` : ''}<span class="on-wide">. Задачи можно перетаскивать на другой день.</span>`;
    $('#grid').innerHTML = '<div class="wk">' + ds.map((d) => cell(d, 'w')).join('') + '</div>';
  } else {
    const f = new Date(anc.getFullYear(), anc.getMonth(), 1),
      s = weekStart(f);
    $('#ct').textContent = months[f.getMonth()] + ' ' + f.getFullYear();
    $('#cs').textContent = 'Нажми на день';
    $('#grid').innerHTML =
      '<div class="wd">' +
      ['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс'].map((x) => `<span>${x}</span>`).join('') +
      '</div><div class="wk mo">' +
      [...Array(42)]
        .map((_, i) => {
          const d = add(s, i);
          return cell(iso(d), 'm', d.getMonth() === f.getMonth());
        })
        .join('') +
      '</div>';
  }
}

export { head, renderCalendar };
