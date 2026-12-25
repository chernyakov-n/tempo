// Вкладка «День»: дорожка дня, текущее дело крупно, остальные дела полосами цвета проекта.
import {
  today,
  $,
  within,
  esc,
  hr,
  num,
  pad,
  iso,
  add,
  parseDay,
  plural,
  shortDate,
  weekdays,
  shortWeekdays,
} from '../core/common.js';
import { away, cap, col, isVac, life, load, mine, shooting, todo, of, weekend } from '../core/schedule.js';
import { kindOf } from '../core/kinds.js';
import { spent, forgotten, span, HOUR } from '../core/timer.js';
import { byPlan, openToday, pick } from '../core/focus.js';
import { activeItems, projectsById } from '../data/store.js';
import { who } from '../core/people.js';
import { byProject, details } from './cards.js';

const PLAY =
  '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 4.5v15l12.5-7.5z"/></svg>';
const mins = (t) => {
  const [a, b] = t.split(':').map(Number);
  return a * 60 + b;
};
const fmt = (m) => (Math.floor(m / 60) % 24) + ':' + pad(m % 60);
const clock = (at) => {
  const d = new Date(at);
  return fmt(d.getHours() * 60 + d.getMinutes());
};
const isLate = (x) => !!x.d && x.d < today && !x.done;
const css = (x) => `--c:${esc(col(x.p))}`;

function tags(x) {
  const out = [],
    tag = (t, solid) => out.push(`<span class="tag${solid ? ' on' : ''}">${esc(t)}</span>`);
  if (x.k === 'shoot') tag('съёмка', 1);
  if (x.k === 'meet') tag(/созвон/i.test(x.t) ? 'созвон' : 'встреча');
  if (x.k === 'ops') tag('операционка');
  if (isLate(x)) tag('хвост с ' + shortDate(x.d), 1);
  const word = kindOf(x) === 'work' ? 'сдача' : 'срок';
  if (x.due && !x.done)
    tag(
      x.due === today ? word + ' сегодня' : (x.due < today ? 'срок был ' : word + ' ') + shortDate(x.due),
      x.due <= today,
    );
  else if (x.k === 'send') tag('сдача');
  return out.length ? `<span class="tags">${out.join('')}</span>` : '';
}
/* мелочи под задачей: подпункты и уже потраченное время */
const extra = (x) => {
  const t = [
    x.s?.length && `${x.s.filter((z) => z.done).length} из ${x.s.length} подпунктов`,
    num(x.f) && !x.done && 'ушло ' + span(num(x.f)),
  ]
    .filter(Boolean)
    .join(', ');
  return t ? `<span class="ex">${esc(t)}</span>` : '';
};
/* крупно стоит проект, под ним задача; у задачи без проекта крупно она сама */
const what = (x) => {
  const p = projectsById[x.p]?.name;
  return `<button class="what" data-ed><b class="nm">${esc(p || x.t)}</b>${tags(x)}${p ? `<span class="tt">${esc(x.t)}</span>` : ''}${extra(x)}</button>`;
};
const hours = (h) => (h ? `<b>${esc(hr(h))}<small> ч</small></b>` : '');
const when = (h, tm) => `<span class="when">${hours(h)}${tm ? `<i>${esc(tm)}</i>` : ''}</span>`;
const check = (x) =>
  `<button class="ck${x.done ? ' on' : ''}" data-ck aria-label="${x.done ? 'Вернуть' : 'Готово'}: ${esc(x.t)}"><span></span></button>`;
/* «Начать» есть только у сегодняшних дел: на другом дне текущего дела нет */
const act = (x, day) =>
  `<span class="do">${day === today && x.k !== 'shoot' ? `<button class="go" data-run aria-label="Начать: ${esc(x.t)}">${PLAY}</button>` : ''}${check(x)}</span>`;

const strip = ([id, x], day) =>
  `<div class="strip" style="${css(x)}" data-id="${esc(id)}">${when(num(x.h), isLate(x) ? '' : x.tm)}${what(x)}${act(x, day)}</div>`;
const inner = ([id, x], day) =>
  `<div class="sub" style="${css(x)}" data-id="${esc(id)}"><span class="sh">${num(x.h) ? esc(hr(num(x.h))) + ' ч' : ''}</span><button class="what" data-ed><span class="tt">${esc(x.t)}</span>${tags(x)}${extra(x)}</button>${act(x, day)}</div>`;

const tails = (rows) => {
  const n = rows.filter(([, x]) => isLate(x)).length;
  return n ? plural(n, 'хвост', 'хвоста', 'хвостов') : '';
};
const tasks = (n) => plural(n, 'задача', 'задачи', 'задач');
function group([pid, rows], day) {
  const late = tails(rows),
    first = rows[0][1],
    sum = rows.reduce((s, [, x]) => s + num(x.h), 0);
  return `<details class="gr" style="--c:${esc(col(pid))}" ${details('day:' + pid)}><summary class="strip">${when(sum, isLate(first) ? '' : first.tm)}<span class="what"><b class="nm">${esc(projectsById[pid].name)}</b>${late ? `<span class="tags"><span class="tag on">${late}</span></span>` : ''}<span class="tt">${tasks(rows.length)}</span></span><i class="arr"></i></summary>${rows.map((r) => inner(r, day)).join('')}</details>`;
}
/* одна задача проекта — полоса, две и больше — одна раскрывающаяся полоса проекта */
const strips = (list, day) =>
  byProject(list)
    .map(([pid, rows]) => (rows.length === 1 ? strip(rows[0], day) : group([pid, rows], day)))
    .join('');

function heroLabel(x, now) {
  const h = num(x.h),
    was = spent(x, now);
  if (x.run) {
    if (forgotten(x, now))
      return [`Идёт с ${iso(new Date(x.run)) === today ? '' : shortDate(iso(new Date(x.run))) + ', '}${clock(x.run)}, забыл остановить?`, ''];
    if (!h) return [`Сейчас, с ${clock(x.run)}`, was * 60 >= 1 ? 'идёт ' + span(was) : ''];
    const left = h - was;
    // прошлые подходы уже съели оценку: конец по плану был бы раньше начала
    const end = now + left * HOUR;
    return [
      end > x.run ? `Сейчас, до ${clock(end)}` : `Сейчас, с ${clock(x.run)}`,
      left * 60 > 0.5 ? 'ещё ' + span(left) : '',
      left * 60 < -0.5 ? '+' + span(-left) : '',
    ];
  }
  if (num(x.f)) return ['На паузе', 'ушло ' + span(num(x.f)) + (h ? ' из ' + span(h) : '')];
  const d = new Date(now),
    past = x.tm && mins(x.tm) < d.getHours() * 60 + d.getMinutes();
  return [
    !x.tm || isLate(x) ? 'Дальше' : past ? `Дальше, стояло на ${x.tm}` : `Дальше, в ${x.tm}`,
    h ? span(h) : '',
  ];
}
function hero([id, x], mates, alone) {
  const [label, remain, over] = heroLabel(x, Date.now()),
    s = x.s || [],
    late = tails(mates),
    p = projectsById[x.p]?.name;
  const subs = s.length
    ? `<ul class="subs">${s.map((z, j) => `<li class="${z.done ? 'on' : ''}"><button class="sk${z.done ? ' on' : ''}" data-sck="${j}" aria-label="Отметить подпункт: ${esc(z.t)}"><span></span></button><span>${esc(z.t)}</span></li>`).join('')}</ul><form class="sadd" data-sadd><input placeholder="+ подпункт" aria-label="Новый подпункт"></form>`
    : '';
  const buttons = x.run
    ? `<button class="hb main" data-ck>Готово</button><button class="hb" data-stop>Позже</button>`
    : `<button class="hb main" data-run>${num(x.f) ? 'Продолжить' : 'Начать'}</button>${alone ? '' : '<button class="hb" data-skip>Другое</button>'}${check(x)}`;
  return `<section class="hero${x.run ? ' run' : ''}" aria-label="${x.run ? 'Текущее дело' : 'Следующее дело'}" style="${css(x)}" data-id="${esc(id)}"><div class="hin"><p class="hl"><span>${esc(label)}</span>${remain ? `<span>${esc(remain)}</span>` : ''}${over ? `<span class="tag on">${esc(over)}</span>` : ''}</p><button class="what" data-ed><b class="nm">${esc(p || x.t)}</b>${p ? `<span class="tt">${esc(x.t)}</span>` : ''}${tags(x)}</button>${subs}<div class="ha">${buttons}</div></div>${mates.length ? `<details class="gr" ${details('hero:' + x.p)}><summary><span>Ещё ${tasks(mates.length)}${late ? ', ' + late : ''}</span><i class="arr"></i></summary>${mates.map((r) => inner(r, today)).join('')}</details>` : ''}</section>`;
}
const at = (x) => [!isLate(x) && x.tm, num(x.h) && hr(num(x.h)) + ' ч'].filter(Boolean).join(' · ');
/* сделанное, личное и порученное другим: тихие серые строки. Справа — кто делает, когда или сколько ушло */
const quiet = ([id, x]) =>
  `<div class="row${x.done ? ' done' : ''}" style="${css(x)}" data-id="${esc(id)}"><button class="what" data-ed><b class="nm">${esc(projectsById[x.p]?.name || x.t)}</b><span class="tt">${[isLate(x) && 'с ' + shortDate(x.d), projectsById[x.p] && x.t].filter(Boolean).map(esc).join(' · ')}</span></button><span class="sh">${esc(who(x) || (life(x) && !x.done ? at(x) : num(x.f) ? span(num(x.f)) : ''))}</span>${check(x)}</div>`;

/* пересекающиеся по времени дела делят высоту дорожки, а сама она растёт вместе с их числом (--n).
   next — когда на той же высоте начнётся следующее дело */
function lanes(list, last) {
  let clus = [],
    ends = [],
    end = -1;
  const flush = (next) => {
    clus.forEach((b) => {
      b.n = ends.length;
      b.next = clus.find((o) => o.lane === b.lane && o.s >= b.e)?.s ?? next;
    });
    clus = [];
    ends = [];
  };
  for (const b of list) {
    if (b.s >= end) flush(b.s);
    let c = ends.findIndex((e) => e <= b.s);
    if (c < 0) c = ends.length;
    ends[c] = b.e;
    b.lane = c;
    clus.push(b);
    end = Math.max(end, b.e);
  }
  flush(last);
}
function track(rows, day) {
  const list = rows
    .filter(([, x]) => x.tm)
    .map(([id, x]) => {
      const s = mins(x.tm);
      return { id, x, s, e: s + Math.max(15, Math.round((num(x.h) || (x.k === 'shoot' ? 3 : 1)) * 60)) };
    })
    .sort((a, b) => a.s - b.s);
  if (!list.length) return '';
  const from = Math.min(600, Math.floor(list[0].s / 60) * 60),
    to = Math.max(1140, ...list.map((b) => Math.ceil(b.e / 60) * 60)),
    pct = (m) => (Math.min(1, Math.max(0, (m - from) / (to - from))) * 100).toFixed(2),
    d = new Date(),
    now = day === today ? d.getHours() * 60 + d.getMinutes() : null,
    side = (p) => (p < 5 ? '0' : p > 95 ? '-100%' : '-50%');
  lanes(list, to);
  const step = Math.ceil((to - from) / 60 / 6) * 60;
  let marks = '';
  for (let m = from; m <= to; m += step)
    if (now === null || Math.abs(pct(m) - pct(now)) > 9)
      marks += `<span style="left:${pct(m)}%;--x:${side(+pct(m))}">${Math.floor(m / 60) % 24}</span>`;
  if (now !== null) marks += `<b style="left:${pct(now)}%;--x:${side(+pct(now))}">${fmt(now)}</b>`;
  const clips = list
    .map(({ id, x, s, e, lane, n, next }) => {
      const name = projectsById[x.p]?.name || x.t,
        size = pct(e) - pct(s),
        room = pct(next) - pct(e),
        // в узкий кусок название не влезает и стоит справа от него, если там есть место
        beside = size < 8 && room > size,
        kind = (x.done ? ' dn' : '') + (n > 1 ? ' par' : '') + (beside ? ' sm' : '');
      return `<button class="clip${kind}" tabindex="-1" data-id="${esc(id)}" data-ed title="${esc(`${x.tm} ${name}: ${x.t}`)}" style="${css(x)};left:${pct(s)}%;width:${size.toFixed(2)}%;top:${((lane / n) * 100).toFixed(2)}%;height:${(100 / n).toFixed(2)}%${n > 1 ? ';padding-bottom:2px' : ''}${beside ? `;--r:${Math.floor((room / size) * 100)}%` : ''}"><span>${esc(name)}</span></button>`;
    })
    .join('');
  return `<div class="scale">${marks}</div><div class="clips" style="--n:${Math.max(...list.map((b) => b.n))}">${clips}${now !== null ? `<i style="left:${pct(now)}%"></i>` : ''}</div>`;
}
/* широкий экран: четыре следующих дня столбиками, высота по часам */
const nextDays = (day) =>
  [1, 2, 3, 4]
    .map((n) => {
      const d = iso(add(parseDay(day), n)),
        dt = parseDay(d),
        its = of(d).filter(([, x]) => !x.done && !who(x)),
        l = load(d);
      const note = isVac(d) ? 'отпуск' : l ? hr(l) + ' ч' : its.length ? '' : [0, 6].includes(dt.getDay()) ? 'выходной' : 'свободно';
      const blocks = byProject(its)
        .map(([pid, rows]) => {
          const h = rows.reduce((s, [, x]) => s + (shooting(x) ? 0 : todo(x)), 0),
            shoot = rows.some(([, x]) => shooting(x));
          return `<span class="nk" style="--c:${esc(col(rows[0][1].p))};--h:${h || (shoot ? 2 : 0)}"><b>${esc(projectsById[pid]?.name || rows[0][1].t)}</b><small>${shoot ? 'съёмка' : h ? esc(hr(h)) : ''}</small></span>`;
        })
        .join('');
      return `<button class="nd" data-day="${d}"><b>${shortWeekdays[dt.getDay()]} ${dt.getDate()}</b><small>${note}</small>${blocks}</button>`;
    })
    .join('');

function dayNote(day, me, late) {
  const undone = me.filter(([, x]) => !x.done).length;
  if (isVac(day)) return undone ? `Отпуск, но в плане ${tasks(undone)}` : 'Отпуск';
  const c = cap(day),
    left = load(day),
    all = me.reduce((s, [, x]) => s + num(x.h), 0),
    tail = late.reduce((s, [, x]) => s + (mine(x) ? todo(x) : 0), 0),
    rel = { [iso(add(parseDay(today), 1))]: 'завтра', [iso(add(parseDay(today), -1))]: 'вчера' }[day];
  const shoots = of(day).some(([, x]) => shooting(x)),
    personal = of(day).some(([, x]) => life(x));
  const main = !me.length
    ? weekend(day)
      ? 'выходной'
      : personal
        ? 'работы нет'
        : 'задач нет'
    : !left
      ? !undone
        ? 'всё закрыто'
        : tasks(undone) + (all ? '' : ' без оценки')
      : left < all
        ? `осталось ${hr(left)} ч из ${hr(all)}`
        : c.n
          ? `${hr(left)} ч из ${hr(c.n)}`
          : `${hr(left)} ч в ${shoots ? 'день съёмки' : weekend(day) ? 'выходной' : 'личный день'}`;
  const over = !left || left < all ? '' : left > c.m ? 'не влезает, что-то двигаем' : c.n && left > c.n ? `перебор ${hr(left - c.n)} ч` : '';
  return [rel, main, over, tail && `хвосты ${hr(tail)} ч`, away(day) && `личное ${hr(away(day))} ч`].filter(Boolean).join(', ');
}

function renderDay(day, root) {
  const $ = within(root);
  const dt = parseDay(day),
    isToday = day === today,
    its = of(day),
    order = (l) => l.sort(byPlan(day));
  // сегодня видно и то, что осталось с прошлых дней: съёмки без галочки и порученное другим
  const past = isToday ? Object.entries(activeItems).filter(([, x]) => !x.done && x.d && x.d < today) : [],
    shoot = ([, x]) => shooting(x),
    given = ([, x]) => who(x);
  const shoots = order(its.filter(shoot)),
    me = order(its.filter(([, x]) => mine(x))),
    others = order([...its, ...past].filter(given)),
    late = past.filter(([, x]) => mine(x)),
    // закрытые сегодня хвосты: их день уже прошёл, но работа сделана сейчас
    caught = isToday ? Object.entries(activeItems).filter(([, x]) => x.done && x.dn === today && x.d !== today && !who(x)) : [],
    personal = order([...its, ...past, ...caught].filter(([, x]) => life(x))).sort((a, b) => !!a[1].done - !!b[1].done);
  const near = dt.getMonth() === parseDay(today).getMonth() && dt.getFullYear() === parseDay(today).getFullYear();
  $('#dh').textContent = near
    ? `${weekdays[dt.getDay()]}, ${dt.getDate()}`
    : `${shortWeekdays[dt.getDay()]}, ${shortDate(day)}`;
  $('#dl').textContent = dayNote(day, me, late);
  $('#track').innerHTML = isVac(day) ? '' : track([...shoots, ...me, ...personal.filter(([, x]) => x.d === day)], day);
  const open = isToday ? openToday() : me.filter(([, x]) => !x.done),
    main = isToday ? pick(isVac(day) ? [] : open) : null;
  let rest = open,
    h = '';
  if (main) {
    const same = main[1].p && projectsById[main[1].p] ? open.filter(([i, x]) => x.p === main[1].p && i !== main[0]) : [];
    h += hero(main, same, open.length < 2);
    rest = open.filter(([i]) => i !== main[0] && !same.some(([j]) => j === i));
  }
  h += [...shoots, ...past.filter(shoot)].filter(([, x]) => !x.done).map((r) => strip(r, day)).join('') + strips(rest, day);
  if (!h && !isVac(day)) {
    const worked = [...me, ...shoots, ...caught].some(([, x]) => x.done && !life(x));
    h = `<p class="fin">${worked ? (isToday ? 'На сегодня всё' : 'Всё закрыто') : weekend(day) ? 'Выходной' : personal.length ? 'Работы нет' : 'Задач нет'}</p>`;
  }
  const done = [...shoots, ...me, ...caught].filter(([, x]) => x.done && !life(x));
  h += done.map(quiet).join('');
  if (personal.length) h += '<p class="grp">Личное</p>' + personal.map(quiet).join('');
  if (others.length) h += '<p class="grp">Делегировано</p>' + others.map(quiet).join('');
  $('#dlist').innerHTML = h;
  $('#dnext').innerHTML = nextDays(day);
}

export { renderDay };
