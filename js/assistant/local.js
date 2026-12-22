import { $, today, iso, add, parseDay, num } from '../core/common.js';
import { activeItems, projectsById } from '../data/store.js';
import { cap, load, mine, horizon, isVac } from '../core/schedule.js';
import { showPlan, plain } from './preview.js';
import { parse } from './parse.js';

const change = (id, p) => ({ op: 'update', id, p, sa: [], sd: [], on: true });

// Предлагаем только переносы. До подтверждения все расчёты остаются здесь.
export function arrange(period = horizon()) {
  const days = Array.from({ length: period }, (_, i) => iso(add(parseDay(today), i)));
  const free = new Map(days.map((d) => [d, cap(d).n - load(d)]));
  const options = Object.entries(activeItems).filter(
    ([, x]) =>
      !x.done &&
      mine(x) &&
      !x.ask &&
      !x.tm &&
      x.k !== 'send' &&
      projectsById[x.p]?.st !== 'lead' &&
      (!x.d || x.d < today || free.get(x.d) < 0),
  );
  options.sort(
    ([, a], [, b]) =>
      (a.due || '9').localeCompare(b.due || '9') ||
      (a.d || '9').localeCompare(b.d || '9') ||
      num(b.h) - num(a.h),
  );
  const acts = [];
  let missing = 0,
    stuck = 0;
  for (const [id, x] of options) {
    if (free.has(x.d) && free.get(x.d) >= 0) continue;
    const h = num(x.h);
    if (!(h > 0)) {
      missing++;
      continue;
    }
    const day = days.find(
      (d) =>
        free.get(d) >= h && (!x.due || d <= x.due) && !isVac(d) && ![0, 6].includes(parseDay(d).getDay()),
    );
    if (!day) {
      stuck++;
      continue;
    }
    if (free.has(x.d)) free.set(x.d, free.get(x.d) + h);
    free.set(day, free.get(day) - h);
    acts.push(change(id, { d: day }));
  }
  const lines = [
    acts.length
      ? 'Проверь переносы на ближайшие ' + period + ' дней.'
      : 'Подходящих переносов на ближайшие ' + period + ' дней нет.',
  ];
  if (missing) lines.push('Без оценки в часах — ' + missing + '.');
  if (stuck) lines.push('Не помещаются в свободные часы до срока — ' + stuck + '.');
  const overloaded = days.filter((d) => free.get(d) < 0).length;
  if (overloaded) lines.push('Дней с перегрузкой остаётся — ' + overloaded + '.');
  return { acts, reply: lines.join(' ') };
}

const normalize = (s) =>
  s
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[«»"?!.,]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
const stem = (s) => (s.length >= 5 ? s.replace(/[ауыеиюя]$/, '') : s);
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
  const move = cmd.match(
    /^перенеси (.+?) (?:на |во? )?(послезавтра|завтра|сегодня|понедельник|вторник|среду|четверг|пятницу|субботу|воскресенье)$/,
  );
  const done =
    cmd.match(/^(?:закрой|заверши) (.+)$/) || cmd.match(/^отметь (.+?) (?:как )?готов(?:ым|ой|о)$/);
  if (!move && !done) {
    if (/^(перенеси|закрой|причеши|наведи порядок|распредели задачи|заверши|отметь) /.test(cmd))
      return {
        acts: [],
        reply:
          'Уточни команду, например «Перенеси монтаж на пятницу» или «Закрой смету». Для сложного запроса выбери «С ChatGPT».',
      };
    return null;
  }
  const query = (move || done)[1].replace(/^задачу /, '');
  const words = query.split(' ').map(stem);
  const matches = Object.entries(activeItems).filter(([, x]) => {
    if (x.done) return false;
    const keys = normalize(x.t + ' ' + (projectsById[x.p]?.name || ''))
      .split(' ')
      .map(stem);
    return words.every((w) => keys.includes(w));
  });
  if (matches.length !== 1)
    return {
      acts: [],
      reply: matches.length
        ? 'Нашлось несколько задач. Добавь название проекта.'
        : 'Открытая задача не найдена. Проверь название.',
    };
  const [id, x] = matches[0];
  const p = move ? { d: parse(move[2]).d } : { done: true };
  if (move && x.d === p.d) return { acts: [], reply: 'Задача уже стоит на этот день.' };
  const late = move && x.due && p.d > x.due;
  return {
    acts: [change(id, p)],
    reply: late ? 'Внимание, новая дата позже срока сдачи.' : 'Проверь изменение перед сохранением.',
  };
}
export function localRun(text) {
  const plan = localPlan(text);
  if (!plan) {
    plain(text);
    return;
  }
  if (plan.acts.length) $('#qi').value = '';
  showPlan(text, plan);
}
$('#arrange').addEventListener('click', () => showPlan('Навести порядок', arrange()));
