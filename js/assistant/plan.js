import {
  validDate,
  validTime,
  iso,
  add,
  parseDay,
  today,
  num,
  shortWeekdays,
  weekdays,
  pad,
} from '../core/common.js';
import { projectsById, activeItems, planMeta } from '../data/store.js';
import { cap, isVac, load } from '../core/schedule.js';
import { view, day } from '../ui/navigation.js';
import { who, cleanName, onlyWith } from '../core/people.js';
import { KINDS, kindOf, dueOf } from '../core/kinds.js';

/* что видит модель: названия задач и проектов, даты, часы. Заметки и деньги не отправляются */
function agentContext(includeClients = true) {
  const pr = {},
    tr = {},
    pi = {},
    old = iso(add(parseDay(today), -3)),
    J = JSON.stringify;
  let a = 0,
    b = 0;
  const ps = Object.entries(projectsById)
    .filter(([, p]) => p.st !== 'arch')
    .map(([id, p]) => {
      const k = 'p' + ++a;
      pr[k] = id;
      pi[id] = k;
      return J({ id: k, name: p.name, ...(includeClients && p.client ? { client: p.client } : {}) });
    });
  const ts = Object.entries(activeItems)
    .filter(([, x]) => !x.done || (x.d && x.d >= old))
    .sort((x, y) => (x[1].d || '9').localeCompare(y[1].d || '9'))
    .map(([id, x]) => {
      const k = 't' + ++b;
      tr[k] = id;
      const o = {
        id: k,
        title: x.t,
        project: pi[x.p] || projectsById[x.p]?.name,
        day: x.d,
        time: x.tm,
        due: dueOf(x),
        hours: num(x.h),
        fact: x.f,
        kind: kindOf(x) === 'work' ? '' : x.k,
        who: who(x),
        done: x.done,
        subs: (x.s || []).map((z, i) => i + 1 + '. ' + z.t + (z.done ? ' (готово)' : '')),
      };
      for (const q in o) if (!o[q] || (Array.isArray(o[q]) && !o[q].length)) delete o[q];
      return J(o);
    });
  const cal = [];
  for (let i = 0; i < 30; i++) {
    const d = iso(add(parseDay(today), i)),
      c = cap(d);
    cal.push(
      `${d} ${shortWeekdays[parseDay(d).getDay()]}: ` +
        (isVac(d) ? 'отпуск' : `занято ${num(load(d))} ч, норма ${c.n}, предел ${c.m}`),
    );
  }
  const w = new Date();
  const body = `Календарь:\n${cal.join('\n')}\nПроекты:\n${ps.join('\n')}\nЗадачи:\n${ts.join('\n')}`,
    now = `Сегодня ${today}, ${weekdays[parseDay(today).getDay()]}, ${pad(w.getHours())}:${pad(w.getMinutes())}.`;
  return {
    pr,
    tr,
    // для разговора: снимок графика уходит заново, только когда график изменился
    now,
    body,
    text: `${now}${view === 'day' ? ` Новой задаче без указанного дня ставь day ${day}.` : ''}\n${body}`,
  };
}
/* проверка ответа: берём только известные задачи и правильные значения */

const agNum = (v) =>
  typeof v === 'number' && isFinite(v) && v >= 0 && v <= 300 ? Math.round(v * 100) / 100 : null;
const agStr = (v) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 300) : null);
const agArr = (v) => (Array.isArray(v) ? v : []);
/* модель часто заполняет «кто», «тип» и «готово» значениями по умолчанию, хотя о них не просили.
   Сброс к такому значению принимаем, только если он слышен в самой фразе */
const SAID = {
  me: /(^|[^а-яё])(я|сам|сама|себе|мне|мной|меня|забер|забир|верн)/i,
  no: /верн|откро|переоткр|снова|заново|обратно|не\s+(готов|сдела|сдан|сдал|закры|законч|доделал)|передел|недодел/i,
};
/* слово о типе, которое не просто часть названия: «монтаж перенеси» тип не меняет */
const KIND_WORD = /^(съ[её]мк|монтаж|операцион|встреч|созвон|личн|работ|обычн|тип)/;
const saidKind = (text, title) =>
  text === undefined ||
  (text.toLowerCase().match(/[а-яё]+/g) || []).some(
    (w) => KIND_WORD.test(w) && !(title || '').toLowerCase().includes(w.slice(0, 5)),
  );
function validatePlan(o, c, text) {
  const heard = (k) => text === undefined || SAID[k].test(text);
  const acts = [];
  let lost = Math.max(0, agArr(o.ops).length - 40);
  for (const r of agArr(o.ops).slice(0, 40)) {
    if (!r || !['create', 'update', 'delete'].includes(r.op)) {
      lost++;
      continue;
    }
    const id =
      r.op === 'create'
        ? null
        : typeof r.ref === 'string' && Object.hasOwn(c.tr, r.ref)
          ? c.tr[r.ref]
          : null;
    if (r.op !== 'create' && (!id || !Object.hasOwn(activeItems, id))) {
      lost++;
      continue;
    }
    // у нового проекта номера ещё нет: выдуманный моделью не мешает, если есть название
    const known = typeof r.project === 'string' && Object.hasOwn(c.pr, r.project);
    if (r.project != null && r.project !== '' && !known && !agStr(r.new_project)) {
      lost++;
      continue;
    }
    if (r.op === 'delete') {
      acts.push({ op: 'delete', id, on: true });
      continue;
    }
    const x = id ? activeItems[id] : {},
      p = {},
      set = (k, v) => {
        if (
          v !== null &&
          v !== undefined &&
          v !== (x[k] ?? (typeof v === 'number' ? null : typeof v === 'boolean' ? false : ''))
        )
          p[k] = v;
      };
    set('t', agStr(r.title));
    set('d', validDate(r.day));
    set('tm', validTime(r.time));
    set('due', validDate(r.due));
    set('h', agNum(r.hours));
    set('f', agNum(r.fact));
    // «keep» и «roma» присылает прежняя версия облачной программы
    const said = agStr(r.who),
      person = cleanName(who({ w: said }));
    if (said && said !== 'keep' && person !== who(x) && (person ? !onlyWith(person, text) : heard('me')))
      p.w = person || 'me';
    // «send» присылает прежняя версия программы: теперь это монтаж со сроком сдачи
    if (r.kind === 'send' && !id && !p.due && p.d) p.due = p.d;
    if (typeof r.kind === 'string' && Object.hasOwn(KINDS, r.kind) && r.kind !== kindOf(x) && (!id || saidKind(text, x.t)))
      p.k = r.kind;
    if (r.done === 'yes') set('done', true);
    if (r.done === 'no' && heard('no')) set('done', false);
    let np = agStr(r.new_project);
    if (np) {
      const f = Object.entries(projectsById).find(([, q]) => q.name.toLowerCase() === np.toLowerCase());
      if (f) {
        set('p', f[0]);
        np = null;
      }
    } else if (known) set('p', c.pr[r.project]);
    const a = {
      op: r.op,
      id,
      p,
      np,
      note: agStr(r.note_add),
      sa: agArr(r.subs_add).map(agStr).filter(Boolean),
      sd: agArr(r.subs_done).filter((n) => x.s?.[n - 1] && !x.s[n - 1].done),
      on: true,
    };
    if (
      r.op === 'create' ? !p.t : !Object.keys(p).length && !a.np && !a.note && !a.sa.length && !a.sd.length
    ) {
      if (r.op === 'create') lost++;
      continue;
    }
    acts.push(a);
  }
  return { reply: agStr(o.reply) || '', acts, lost };
}

/* снимок для вкладки «Агент»: задачи уже лежат под своими днями, свободные часы посчитаны — слабая модель сама
   путает дни недели и складывает с ошибками. Здесь есть заказчики и рассказ о себе из настроек, долгов и заметок нет */
function chatContext() {
  const { pr, tr, now } = agentContext(),
    about = (planMeta.about || '').trim(),
    at = (d) => `${d} ${shortWeekdays[parseDay(d).getDay()]}`,
    name = (id) => {
      const p = Object.keys(pr).find((k) => pr[k] === id);
      return p ? `${projectsById[id].name} (${p})` : projectsById[id]?.name || '';
    },
    open = Object.entries(tr)
      .map(([k, id]) => [k, activeItems[id]])
      .filter(([, x]) => !x.done),
    row = ([k, x]) =>
      '  ' +
      [
        k,
        x.t,
        name(x.p),
        x.tm,
        num(x.h) ? num(x.h) + ' ч' : 'без оценки',
        num(x.f) && `ушло ${num(x.f)} ч`,
        dueOf(x) && 'срок ' + at(dueOf(x)),
        kindOf(x) !== 'work' && KINDS[kindOf(x)],
        who(x) && 'делает ' + who(x),
        x.s?.length && 'подпункты: ' + x.s.map((z, i) => `${i + 1}. ${z.t}${z.done ? ' (готово)' : ''}`).join('; '),
      ]
        .filter(Boolean)
        .join(' · '),
    group = (title, list) => (list.length ? [title, ...list.map(row)] : []),
    days = [];
  for (let i = 0; i < 30; i++) {
    const d = iso(add(parseDay(today), i)),
      c = cap(d),
      l = num(load(d)),
      free = Math.round((c.m - l) * 10) / 10;
    days.push(
      ...[`${at(d)}: ` + (isVac(d) ? 'отпуск' : `занято ${l} ч, норма ${c.n}, предел ${c.m}, ${free < 0 ? 'перебор ' + -free : 'свободно ' + free} ч`)],
      ...open.filter(([, x]) => x.d === d).map(row),
    );
  }
  const last = iso(add(parseDay(today), 29));
  return {
    pr,
    tr,
    now,
    body: [
      ...(about ? ['О пользователе:', about] : []),
      'Проекты:',
      ...Object.entries(pr).map(([k, id]) => `  ${k} · ${projectsById[id].name}${projectsById[id].client ? ' · заказчик ' + projectsById[id].client : ''}`),
      ...group('Хвосты: день прошёл, «сделано» не отмечено:', open.filter(([, x]) => x.d && x.d < today)),
      'Календарь, под каждым днём его задачи:',
      ...days,
      ...group('Без дня:', open.filter(([, x]) => !x.d)),
      ...group('Позже:', open.filter(([, x]) => x.d > last)),
    ].join('\n'),
  };
}

export { agentContext, chatContext, validatePlan };
