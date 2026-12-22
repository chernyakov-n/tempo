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
import { projectsById, activeItems } from '../data/store.js';
import { cap, isVac, load } from '../core/schedule.js';
import { view, day } from '../ui/navigation.js';

const AGK = { work: 'Работа', send: 'Сдача', ops: 'Операционка', shoot: 'Съёмка' },
  AGW = { me: 'Я', roma: 'Рома' };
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
        due: x.due,
        hours: num(x.h),
        fact: x.f,
        kind: x.k === 'work' ? '' : x.k,
        who: x.w === 'roma' ? 'roma' : '',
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
  return {
    pr,
    tr,
    text: `Сегодня ${today}, ${weekdays[parseDay(today).getDay()]}, ${pad(w.getHours())}:${pad(w.getMinutes())}.${view === 'day' ? ` Новой задаче без указанного дня ставь day ${day}.` : ''}\nКалендарь:\n${cal.join('\n')}\nПроекты:\n${ps.join('\n')}\nЗадачи:\n${ts.join('\n')}`,
  };
}
/* проверка ответа: берём только известные задачи и правильные значения */

const agNum = (v) =>
  typeof v === 'number' && isFinite(v) && v >= 0 && v <= 300 ? Math.round(v * 100) / 100 : null;
const agStr = (v) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 300) : null);
const agArr = (v) => (Array.isArray(v) ? v : []);
function validatePlan(o, c) {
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
    if (r.project != null && (typeof r.project !== 'string' || !Object.hasOwn(c.pr, r.project))) {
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
    if (typeof r.who === 'string' && Object.hasOwn(AGW, r.who)) set('w', r.who);
    if (typeof r.kind === 'string' && Object.hasOwn(AGK, r.kind)) set('k', r.kind);
    if (r.done === 'yes') set('done', true);
    if (r.done === 'no') set('done', false);
    let np = agStr(r.new_project);
    if (np) {
      const f = Object.entries(projectsById).find(([, q]) => q.name.toLowerCase() === np.toLowerCase());
      if (f) {
        set('p', f[0]);
        np = null;
      }
    } else if (c.pr[r.project]) set('p', c.pr[r.project]);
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

export { AGW, AGK, agentContext, validatePlan };
