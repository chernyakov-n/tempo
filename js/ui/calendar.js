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
  shortDate,
  add,
  parseDay,
  iso,
  num,
  hr,
  pad,
  esc,
  weekdays,
  shortWeekdays,
  shortMonths,
  weekStart,
  months,
} from '../core/common.js';
import { planMeta, activeItems, projectsById } from '../data/store.js';

import { cards, label, byProject } from './cards.js';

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
const HH = 60;
const mins = (t) => {
  const [a, b] = t.split(':').map(Number);
  return a * 60 + b;
};
const fmt = (m) => pad(Math.floor(m / 60) % 24) + ':' + pad(m % 60);
function timeline(bl, day) {
  const tm = bl
    .map(([i, x]) => {
      const s = mins(x.tm);
      return { i, x, s, e: s + Math.max(15, Math.round((num(x.h) || (x.k === 'shoot' ? 3 : 1)) * 60)) };
    })
    .sort((a, b) => a.s - b.s);
  let st = 9 * 60,
    en = 21 * 60;
  for (const b of tm) {
    st = Math.min(st, Math.floor(b.s / 60) * 60);
    en = Math.max(en, Math.ceil(b.e / 60) * 60);
  }
  let clus = [],
    cend = -1;
  const ce = [];
  const flush = () => {
    const n = Math.max(...clus.map((b) => b.c + 1));
    clus.forEach((b) => (b.n = n));
    clus = [];
    ce.length = 0;
  };
  for (const b of tm) {
    if (clus.length && b.s >= cend) flush();
    let c = ce.findIndex((e) => e <= b.s);
    if (c < 0) {
      c = ce.length;
      ce.push(0);
    }
    ce[c] = b.e;
    b.c = c;
    clus.push(b);
    cend = Math.max(cend, b.e);
  }
  if (clus.length) flush();
  let o = '';
  for (let m = st; m <= en; m += 60)
    o += `<div class="thr" style="top:${((m - st) / 60) * HH}px"><span>${pad(Math.floor(m / 60) % 24)}:00</span></div>`;
  for (const b of tm) {
    const x = b.x,
      s = x.s || [],
      top = ((b.s - st) / 60) * HH,
      ht = Math.max(((b.e - b.s) / 60) * HH - 3, 28);
    const sub = [
      fmt(b.s) + '–' + fmt(b.e),
      s.length ? s.filter((z) => z.done).length + '/' + s.length : '',
    ]
      .filter(Boolean)
      .join(' · ');
    o += `<div class="blk${ht < 44 ? ' sm' : ''}${x.done ? ' done' : ''}${x.k === 'shoot' ? ' bs' : ''}" style="--c:${esc(col(x.p))};top:${top}px;height:${ht}px;left:calc(46px + (100% - 46px)*${b.c}/${b.n});width:calc((100% - 46px)/${b.n} - 4px)" data-id="${esc(b.i)}"><button class="ck" data-ck aria-label="Отметить: ${esc(x.t)}"><span></span></button><button class="bt" data-ed><span class="bh">${label(x.p)}${ht >= 44 ? `<small>${esc(sub)}</small>` : ''}</span><b>${x.k === 'shoot' ? 'Съёмка: ' : ''}${esc(x.t)}</b></button></div>`;
  }
  if (day === today) {
    const d = new Date();
    const m = d.getHours() * 60 + d.getMinutes();
    if (m >= st && m <= en) o += `<div class="tnow" style="top:${((m - st) / 60) * HH}px"></div>`;
  }
  return `<div class="tl" style="height:${((en - st) / 60) * HH + 10}px">${o}</div>`;
}
const shoot = ([i, x]) =>
  `<div class="shoot" data-id="${esc(i)}" data-ed>${label(x.p)} Съёмка: ${esc(x.t)}</div>`;
function renderDay(day, dmode) {
  const dt = parseDay(day),
    c = cap(day),
    l = load(day),
    its = of(day);
  $('#dh').textContent = (day === today ? 'Сегодня, ' : weekdays[dt.getDay()] + ', ') + shortDate(day);
  $('#dl').textContent = isVac(day)
    ? 'Отпуск. Задач нет и не должно быть.'
    : `${hr(l)} ч на тебе · обычный день ${hr(c.n)} ч${l > c.m ? ' · не влезает, что-то двигаем' : l > c.n ? ' · день с переработкой' : ''}`;
  bar($('#dlb'), l, c);
  const late =
    day === today
      ? Object.entries(activeItems).filter(([, x]) => x.d && x.d < today && !x.done && mine(x))
      : [];
  const sh = its.filter(([, x]) => x.k === 'shoot'),
    me = its.filter(([, x]) => x.k !== 'shoot' && x.w !== 'roma'),
    ro = its.filter(([, x]) => x.k !== 'shoot' && x.w === 'roma');
  const todo = me.filter(([, x]) => !x.done),
    dn = me.filter(([, x]) => x.done);
  document
    .querySelectorAll('#dmode button')
    .forEach((b) => b.classList.toggle('on', b.dataset.dm === dmode));
  if (dmode === 't' && !isVac(day)) {
    const timed = [...sh, ...me].filter(([, x]) => x.tm),
      un = me.filter(([, x]) => !x.tm && !x.done),
      und = me.filter(([, x]) => !x.tm && x.done);
    let h = sh
      .filter(([, x]) => !x.tm)
      .map(shoot)
      .join('');
    if (late.length) h += '<p class="grp">Хвосты с прошлых дней</p>' + cards(late, 'late', { late: 1 });
    if (un.length)
      h += '<p class="grp">Без времени — открой задачу и поставь начало</p>' + cards(un, 'todo');
    h += timeline(timed, day);
    if (ro.length) h += '<p class="grp">У Ромы</p>' + cards(ro, 'roma');
    if (und.length) h += '<p class="grp">Сделано</p>' + cards(und, 'done');
    $('#dlist').innerHTML = h;
    return;
  }
  let h = sh.map(shoot).join('');
  // хвосты стоят вместе с задачами дня, чтобы проект не появлялся в списке дважды
  h += late.length + todo.length
    ? cards([...late, ...todo], 'todo', { late: day === today, subs: 1 })
    : isVac(day)
      ? ''
      : '<p class="empty">На этот день задач нет.</p>';
  if (ro.length) h += '<p class="grp">У Ромы</p>' + cards(ro, 'roma', { subs: 1 });
  if (dn.length) h += '<p class="grp">Сделано</p>' + cards(dn, 'done', { subs: 1 });
  $('#dlist').innerHTML = h;
}
function chip(id, x, m) {
  if (x.k === 'shoot')
    return `<button class="ch sh" data-id="${esc(id)}" data-ed draggable="true">Съёмка: ${esc(x.t)}</button>`;
  const inner =
    m === 'w'
      ? `<span>${esc(x.t)}${x.w === 'roma' ? ' · Рома' : ''}${x.s?.length ? ' · ' + x.s.filter((z) => z.done).length + '/' + x.s.length : ''}</span><small>${x.h ? esc(hr(num(x.h))) + ' ч' : ''}</small>`
      : esc(x.t);
  return `<button class="ch${x.done ? ' dn' : ''}" style="--c:${esc(col(x.p))}" data-id="${esc(id)}" data-ed draggable="true" title="${esc([projectsById[x.p]?.name, x.t].filter(Boolean).join(' · '))}">${inner}</button>`;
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
          .map(([p, rows]) => `<div class="cg">${label(p)}${rows.map(([i, x]) => chip(i, x, m)).join('')}</div>`)
          .join('')
      : s
          .slice(0, lim)
          .map(([i, x]) => chip(i, x, m))
          .join('');
  return `<div class="cell${d === today ? ' now' : ''}${vac ? ' vac' : we ? ' off' : ''}${inM ? '' : ' out'}" data-day="${d}"><div class="ch-h"><b>${hd}</b><span>${ld}</span></div>${b}${chips}${s.length > lim ? `<span class="more">ещё ${s.length - lim}</span>` : ''}${dues.map(([i, x]) => `<button class="ch due" style="--c:${esc(col(x.p))}" data-id="${esc(i)}" data-ed>срок: ${esc([projectsById[x.p]?.name, x.t].filter(Boolean).join(' · '))}</button>`).join('')}</div>`;
}
function renderCalendar(view, anc) {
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
    $('#cs').textContent =
      `${hr(wl)} ч на тебе · обычный темп ${hr(wc)} ч${wc ? ' · загрузка ' + Math.round((wl / wc) * 100) + '%' : ''}. Нажми на день, чтобы открыть его. На компьютере задачи можно перетаскивать.`;
    $('#grid').innerHTML = '<div class="wk">' + ds.map((d) => cell(d, 'w')).join('') + '</div>';
  } else {
    const f = new Date(anc.getFullYear(), anc.getMonth(), 1),
      s = weekStart(f);
    $('#ct').textContent = months[f.getMonth()] + ' ' + f.getFullYear();
    $('#cs').textContent = 'Нажми на день, чтобы открыть его.';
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

export { head, renderDay, renderCalendar };
