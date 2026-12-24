import { $, today, iso, add, parseDay, num, hr } from '../core/common.js';
import { activeItems, projectsById } from '../data/store.js';
import { cap, load, mine, todo, horizon, isVac, weekend, WORK_TO } from '../core/schedule.js';
import { dueOf } from '../core/kinds.js';
import { setCommand } from '../ui/command.js';
import { showPlan, plain } from './preview.js';
import { parse } from './parse.js';

const change = (id, p) => ({ op: 'update', id, p, sa: [], sd: [], on: true });

/* что можно двигать: своё, не начатое сейчас. Встречи назначены с людьми, съёмки и личное в mine() не входят */
const movable = (x) => !x.done && !x.run && mine(x) && x.k !== 'meet' && projectsById[x.p]?.st !== 'lead';
/* сколько часов сегодняшней нормы уже не успеть: рабочий день идёт к концу */
const gone = () => {
  const now = new Date();
  return Math.max(0, cap(today).n - Math.max(0, WORK_TO - now.getHours() - now.getMinutes() / 60));
};

/* «Навести порядок»: хвосты, задачи без дня и лишнее из перегруженных дней — на свободные будни до срока.
   Предлагаем только переносы, до подтверждения все расчёты остаются здесь */
export function arrange(period = horizon()) {
  const days = Array.from({ length: period }, (_, i) => iso(add(parseDay(today), i)));
  const free = new Map(days.map((d) => [d, cap(d).n - load(d)]));
  const full = new Set(days.filter((d) => free.get(d) < 0));
  const mineOpen = Object.entries(activeItems).filter(([, x]) => movable(x)),
    urgent = (x) => dueOf(x) || '9';
  // из перегруженного дня уходит то, что ждёт дольше всего, пока день не войдёт в норму
  const pool = mineOpen.filter(([, x]) => !x.d || x.d < today);
  for (const d of full) {
    const extra = mineOpen
      .filter(([, x]) => x.d === d && todo(x) > 0)
      .sort(([, a], [, b]) => urgent(b).localeCompare(urgent(a)) || todo(a) - todo(b));
    for (const row of extra) {
      if (free.get(d) >= 0) break;
      free.set(d, free.get(d) + todo(row[1]));
      pool.push(row);
    }
  }
  pool.sort(
    ([, a], [, b]) =>
      urgent(a).localeCompare(urgent(b)) || (a.d || '9').localeCompare(b.d || '9') || todo(b) - todo(a),
  );
  const acts = [],
    stuck = [];
  let missing = 0;
  for (const [id, x] of pool) {
    const h = todo(x),
      home = free.has(x.d),
      due = dueOf(x);
    if (!(num(x.h) > 0)) {
      missing++;
      continue;
    }
    if (home && free.get(x.d) >= h) {
      free.set(x.d, free.get(x.d) - h); // день уже разгрузили другими задачами, эта остаётся
      continue;
    }
    const day = days.find(
      (d) =>
        !full.has(d) &&
        free.get(d) - (d === today ? gone() : 0) >= h &&
        (!due || due < today || d <= due) && // срок уже прошёл — чем раньше, тем лучше
        !isVac(d) &&
        !weekend(d),
    );
    if (!day) {
      stuck.push([x, h]);
      if (home) free.set(x.d, free.get(x.d) - h);
      continue;
    }
    free.set(day, free.get(day) - h);
    const p = { d: day };
    if (x.tm) p.tm = ''; // прежнее время к новому дню не относится
    if (home && due && !x.due) p.due = due; // у прежней «Сдачи» сроком был её день
    acts.push(change(id, p));
  }
  const lines = [
    (acts.length ? 'Проверь переносы' : 'Подходящих переносов нет') + ' на ближайшие ' + period + ' дней.',
  ];
  if (acts.some((a) => 'tm' in a.p)) lines.push('Прежнее время начала сбросится.');
  if (missing) lines.push('Без оценки в часах — ' + missing + '.');
  if (stuck.length) {
    const names = stuck.slice(0, 4).map(([x]) => [projectsById[x.p]?.name, x.t].filter(Boolean).join(': '));
    lines.push(
      `Не нашлось места до срока — ${stuck.length}, это ${hr(stuck.reduce((s, [, h]) => s + h, 0))} ч: ${names.join('; ')}${stuck.length > 4 ? ` и ещё ${stuck.length - 4}` : ''}.`,
    );
  }
  const overloaded = days.filter((d) => free.get(d) < 0).length;
  if (overloaded) lines.push('Дней с перегрузкой остаётся — ' + overloaded + '.');
  return { acts, reply: lines.join(' ') };
}

const normalize = (s) =>
  s
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[«»"?!]+|[.,](?!\d)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
const stem = (s) => (s.length >= 5 ? s.replace(/[ауыеиюя]$/, '') : s);

/* сколько часов сказано: «полтора часа», «2,5 ч», «два с половиной часа», «3 часа 20 минут» */
const NUMS = { один: 1, два: 2, три: 3, четыре: 4, пять: 5, шесть: 6, семь: 7, восемь: 8, девять: 9, десять: 10 };
const N = '(\\d+(?:[.,]\\d+)?|' + Object.keys(NUMS).join('|') + ')';
const E = '(?![а-яa-z0-9])';
export function takeHours(s) {
  let h = 0,
    found = false;
  const hit = (n) => {
    h += n;
    found = true;
    return ' ';
  };
  const value = (v) => NUMS[v] ?? Number(v.replace(',', '.'));
  const rest = (' ' + s + ' ')
    .replace(new RegExp('\\sполтора часа' + E), () => hit(1.5))
    .replace(new RegExp('\\s(полчаса|пол часа)' + E), () => hit(0.5))
    .replace(new RegExp('\\s' + N + '( с половиной)?\\s?(?:ч|час|часа|часов)' + E), (_, v, half) =>
      hit(value(v) + (half ? 0.5 : 0)),
    )
    .replace(new RegExp('\\s' + N + '\\s?(?:мин|минут|минуты|минута)' + E), (_, v) => hit(value(v) / 60))
    .replace(new RegExp('\\sчас' + E), () => (found ? ' ' : hit(1)));
  return found ? { h: Math.round(h * 100) / 100, rest: rest.replace(/\s+/g, ' ').trim() } : null;
}

const MONTH = '(?:январ|феврал|март|апрел|ма[яй]|июн|июл|август|сентябр|октябр|ноябр|декабр)[а-я]*';
const DAY = `(послезавтра|завтра|сегодня|понедельник|вторник|среду|четверг|пятницу|субботу|воскресенье|\\d{1,2} ${MONTH}|\\d{1,2}[./]\\d{1,2}|\\d{1,2}(?:-?(?:е|го|ое)))`;
/* «30-е» — ближайшее такое число, остальное понимает общий разбор дат */
function dayOf(s) {
  const n = parseInt(s, 10);
  if (/^\d{1,2}-?(е|го|ое)$/.test(s)) {
    const t = parseDay(today);
    for (let i = 0; i < 3; i++) {
      const d = new Date(t.getFullYear(), t.getMonth() + i, n);
      if (d.getDate() === n && d >= t) return iso(d);
    }
    return null;
  }
  const d = parse(s).d;
  return d && (Number.isNaN(n) || Number(d.slice(8)) === n) ? d : null;
}

const READY = '(?:готов(?:ым|ой|ыми|а|о|ы)?|сделан(?:ным|ной|а|о|ы)?|выполнен(?:ным|ной|а|о|ы)?)';
const re = (s) => new RegExp('^' + s + '$');
/* sure — прямая команда; без неё «монтаж на завтра» может быть и новой задачей */
const FORMS = [
  [re(`(?:перенеси|сдвинь|передвинь) (.+?) (?:на |во? )?${DAY}`), 'move', true],
  [re(`(.+?) (?:перенеси|сдвинь|передвинь) (?:на |во? )?${DAY}`), 'move', true],
  [re(`(?:поставь )?(.+?) (?:поставь )?(?:на|во?) ${DAY}`), 'move', false],
  [re(`отметь (.+?) (?:как )?${READY}`), 'done', true],
  [re('(?:закрой|заверши) (.+)'), 'done', true],
  [re('(.+) (?:закрой|заверши)'), 'done', true],
  [re('(?:сделал|сделала|закончил|закончила|сдал|сдала) (.+)'), 'done', false],
  [re(`(.+?) (?:уже )?(?:${READY}|сделал|сделала|закончил|закончила|сдал|сдала)`), 'done', false],
];
const SPENT = /(^|\s)(?:по факту )?(?:ушло|ушел|потратила?|заняло?|заняла)(?=\s|$)/;
const VERB = /^(перенеси|сдвинь|передвинь|закрой|причеши|наведи порядок|распредели задачи|заверши|отметь)( |$)/;

function findTasks(query, recent) {
  const words = query
    .replace(/^(задачу|задача|на|по|за) /, '')
    .split(' ')
    .map(stem);
  const fits = ([, x]) => {
    const keys = normalize(x.t + ' ' + (projectsById[x.p]?.name || ''))
      .split(' ')
      .map(stem);
    return words.every((w) => keys.includes(w));
  };
  const all = Object.entries(activeItems).filter(fits),
    open = all.filter(([, x]) => !x.done);
  if (open.length || !recent) return open;
  const from = iso(add(parseDay(today), -7));
  return all.filter(([, x]) => x.d >= from);
}
/* одна задача, или список через «и»: «закрой смету и монтаж» */
function resolve(query, recent) {
  const one = findTasks(query, recent);
  if (one.length === 1) return { ids: [one[0][0]] };
  const parts = query.split(' и ');
  if (!one.length && parts.length > 1) {
    const each = parts.map((q) => findTasks(q, recent));
    if (each.every((m) => m.length === 1)) return { ids: each.map((m) => m[0][0]) };
  }
  return { many: one.length > 1 };
}
/* разобрать кусок фразы. last — задачи из предыдущего куска: «смету закрой, ушло 2 часа» */
function readClause(clause, last) {
  let s = clause,
    fact = null,
    sure = false;
  if (SPENT.test(s)) {
    const t = takeHours(s.replace(SPENT, ' '));
    if (t) {
      fact = t.h;
      sure = true;
      s = t.rest.replace(/^(?:на )?(?:это|нее|него|все|всего)$/, '').replace(/^всего | всего$/g, '');
    }
  }
  if (!s)
    return last.length
      ? { ids: last, p: { f: fact }, sure }
      : { sure, why: 'Не понял, к какой задаче записать часы.' };
  for (const [form, kind, direct] of FORMS) {
    const m = s.match(form);
    if (!m) continue;
    const p = kind === 'move' ? { d: dayOf(m[2]) } : { done: true };
    if (kind === 'move' && !p.d) continue;
    if (fact !== null) p.f = fact;
    const found = /^(ее|его|их|это)$/.test(m[1]) && last.length ? { ids: last } : resolve(m[1]);
    if (found.ids) return { ids: found.ids, p, sure: sure || direct, kind, exact: true };
    return { sure: sure || direct, why: missing(m[1], found.many) };
  }
  if (fact !== null) {
    const found = resolve(s, true);
    return found.ids ? { ids: found.ids, p: { f: fact }, sure } : { sure, why: missing(s, found.many) };
  }
  return VERB.test(s) ? { sure: true, why: `Не понял «${s}».` } : null;
}
const missing = (q, many) =>
  many
    ? `«${q}»: нашлось несколько задач, добавь название проекта.`
    : `«${q}»: открытая задача не найдена, проверь название.`;

export function localPlan(text) {
  const cmd = normalize(text)
    .replace(/^пожалуйста /, '')
    .replace(/ пожалуйста$/, '');
  if (
    /^(причеши( задачи)?|наведи порядок( в задачах)?|распредели задачи)( на (неделю|две недели|7 дней|14 дней))?$/.test(
      cmd,
    )
  ) {
    return arrange(/две недели|14 дней/.test(cmd) ? 14 : /неделю|7 дней/.test(cmd) ? 7 : horizon());
  }
  const clauses = text
    .split(/[;\n!?]+|[.,](?!\d)/)
    .map((c) =>
      normalize(c)
        .replace(/^(?:(?:и|а|потом|затем|еще|также|пожалуйста) )+/, '')
        .replace(/ пожалуйста$/, ''),
    )
    .filter(Boolean);
  const read = [];
  let last = [];
  const take = (r, clause) => {
    if (r?.ids) last = r.ids;
    read.push({ ...r, clause });
  };
  for (const clause of clauses) {
    const whole = readClause(clause, last);
    if (whole?.ids) {
      take(whole, clause);
      continue;
    }
    // «закрой смету и перенеси монтаж на завтра»: делим по союзу, только если понятны все части
    const parts = clause.split(/ (?:и|а|потом|затем) (?:потом |затем |еще )?/);
    const keep = last,
      each = [];
    for (const part of parts.length > 1 ? parts : []) {
      const r = readClause(part, last);
      if (r?.ids) last = r.ids;
      each.push(r);
    }
    if (each.length && each.every((r) => r?.ids)) each.forEach((r, i) => take(r, parts[i]));
    else {
      last = keep;
      take(whole, clause);
    }
  }
  const good = read.filter((r) => r.ids);
  // Без прямой команды это новая задача. Исключение — «смета готова» и точное совпадение
  if (!read.some((r) => r.sure)) {
    if (!(read.length === 1 && good[0]?.kind === 'done')) return null;
  }
  const acts = new Map(),
    notes = [];
  let same = 0;
  for (const r of read) {
    if (!r.ids) {
      notes.push(r.why || `Не понял «${r.clause}».`);
      continue;
    }
    for (const id of r.ids) {
      const x = activeItems[id],
        p = { ...r.p };
      if (p.d && p.d === x.d) {
        delete p.d;
        same++;
      }
      if (p.d && x.due && p.d > x.due) notes.push(`Внимание, «${x.t}»: новая дата позже срока сдачи.`);
      if (!Object.keys(p).length) continue;
      if (!acts.has(id)) acts.set(id, change(id, {}));
      Object.assign(acts.get(id).p, p);
    }
  }
  if (same && !acts.size) notes.push('Задача уже стоит на этот день.');
  if (acts.size) notes.unshift('Проверь изменения перед сохранением.');
  else if (!good.length)
    notes.push('Пример: «Перенеси монтаж на пятницу, смету закрой, ушло 2 часа».');
  return { acts: [...acts.values()], reply: notes.join(' ') };
}
export function localRun(text) {
  const plan = localPlan(text);
  if (!plan) {
    plain(text);
    return;
  }
  if (plan.acts.length) setCommand('');
  showPlan(text, plan);
}
$('#arrange').addEventListener('click', () => showPlan('Навести порядок', arrange()));
