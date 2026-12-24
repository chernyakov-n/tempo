// Правка предложенных изменений до сохранения. Меняем только сам список, база не трогается.
import { esc, num, validDate, validTime } from '../core/common.js';
import { activeItems, projectsById } from '../data/store.js';
import { who, cleanName } from '../core/people.js';
import { KINDS, kindOf } from '../core/kinds.js';

const taskOf = (a) => (a.id && activeItems[a.id]) || {};
const byOrder = (a, b) => (a[1].o || 0) - (b[1].o || 0);
const projectName = (id) => projectsById[id]?.name || 'Без проекта';
const option = (value, text, on) => `<option value="${esc(value)}"${on ? ' selected' : ''}>${esc(text)}</option>`;

export const hasError = (a) => !!a.bad && Object.keys(a.bad).length > 0;
/* правка задачи, в которой ничего не осталось, не считается */
export const isEmpty = (a) =>
  a.op === 'update' && !Object.keys(a.p).length && !a.np && !a.note && !a.sa?.length && !a.sd?.length;

function taskOptions(a) {
  const groups = new Map();
  for (const [id, x] of Object.entries(activeItems).sort(byOrder)) {
    if (x.done && id !== a.id) continue;
    if (!groups.has(x.p)) groups.set(x.p, []);
    groups.get(x.p).push(option(id, x.t, id === a.id));
  }
  return [...groups].map(([p, list]) => `<optgroup label="${esc(projectName(p))}">${list.join('')}</optgroup>`).join('');
}
function projectOptions(a, now) {
  const isNew = a.np != null;
  return (
    option('', 'Без проекта', !isNew && !projectsById[now]) +
    Object.entries(projectsById)
      .filter(([id, p]) => p.st !== 'arch' || id === now)
      .sort(byOrder)
      .map(([id, p]) => option(id, p.name, !isNew && id === now))
      .join('') +
    option('__new', 'Новый проект', isNew)
  );
}
export function editorHtml(a) {
  const x = taskOf(a),
    now = { ...x, ...a.p },
    created = a.op === 'create',
    value = (v) => esc(v ?? ''),
    hours = (v) => (num(v) ? String(num(v)).replace('.', ',') : ''),
    field = (key, name, attrs, wide) =>
      `<label${wide ? ' class="w"' : ''}>${name}<input data-af="${key}" ${attrs} autocomplete="off"></label>`;
  const target = created
    ? ''
    : `<label class="w">Какая задача<select data-af="id">${taskOptions(a)}</select></label>`;
  const body =
    a.op === 'delete'
      ? ''
      : `<label class="w">Название<textarea data-af="t" rows="2">${value(now.t)}</textarea></label>
      <label class="w">Проект<select data-af="p">${projectOptions(a, now.p)}</select></label>
      ${a.np != null ? field('np', 'Название проекта', `value="${value(a.np)}"`, true) : ''}
      <label class="w">Тип<select data-af="k">${Object.entries(KINDS).map(([k, name]) => option(k, name, k === kindOf(now))).join('')}</select></label>
      ${field('w', 'Кому поручить', `value="${value(who(now))}" placeholder="Делаю сам"`, true)}
      ${field('d', 'День', `type="date" value="${value(now.d)}"`)}
      ${field('tm', 'Начало', `type="time" value="${value(now.tm && now.tm.padStart(5, '0'))}"`)}
      ${field('due', 'Срок', `type="date" value="${value(now.due)}"`)}
      ${field('h', 'Оценка, ч', `inputmode="decimal" value="${hours(now.h)}"`)}
      ${created ? '' : field('f', 'Ушло, ч', `inputmode="decimal" value="${hours(now.f)}"`)}
      ${created ? '' : `<label class="rw"><input type="checkbox" data-af="done"${now.done ? ' checked' : ''}>Сделано</label>`}
      ${a.sa?.length ? `<label class="w">Новые подпункты, каждый с новой строки<textarea data-af="sa" rows="${Math.min(6, a.sa.length + 1)}">${esc(a.sa.join('\n'))}</textarea></label>` : ''}
      ${a.note ? `<label class="w">В заметку<textarea data-af="note" rows="2">${esc(a.note)}</textarea></label>` : ''}`;
  return `<div class="f ae">${target}${body}<p class="ae-err w" role="alert">${esc(errorText(a))}</p><button type="button" class="btn w" data-ae-done>Готово</button></div>`;
}
const ERRORS = {
  t: 'Напиши название.',
  np: 'Напиши название проекта.',
  h: 'Оценка: число часов, например 1,5.',
  f: 'Ушло: число часов, например 1,5.',
};
export const errorText = (a) =>
  Object.keys(a.bad || {})
    .map((k) => ERRORS[k])
    .join(' ');

/* записать поле в предложенную правку. Вернёт true, если карточку надо нарисовать заново */
export function setField(a, key, raw) {
  const x = taskOf(a),
    bad = (k, on) => {
      a.bad = { ...a.bad };
      if (on) a.bad[k] = true;
      else delete a.bad[k];
    },
    put = (k, v, base) => {
      if (v === base) delete a.p[k];
      else a.p[k] = v;
    };
  if (key === 'id') {
    if (!Object.hasOwn(activeItems, raw)) return false;
    // другая задача: название и проект прежней к ней не относятся
    const next = activeItems[raw],
      p = {};
    for (const [k, v] of Object.entries(a.p))
      if (k !== 't' && k !== 'p' && v !== (next[k] ?? (typeof v === 'boolean' ? false : ''))) p[k] = v;
    Object.assign(a, { id: raw, p, np: null, sd: [], bad: {} });
    return true;
  }
  if (key === 't') {
    const t = raw.replace(/\s+/g, ' ').trim();
    bad('t', !t);
    put('t', t, x.t ?? '');
  } else if (key === 'p') {
    if (raw === '__new') {
      a.np = a.np || '';
      delete a.p.p;
      bad('np', !a.np);
    } else {
      a.np = null;
      bad('np', false);
      put('p', raw, x.p ?? '');
    }
    return true;
  } else if (key === 'w') {
    const name = cleanName(raw);
    if (name === who(x)) delete a.p.w;
    else a.p.w = name || 'me';
  } else if (key === 'k') {
    if (raw === kindOf(x)) delete a.p.k;
    else if (Object.hasOwn(KINDS, raw)) a.p.k = raw;
  } else if (key === 'np') {
    a.np = raw.trim();
    bad('np', !a.np);
  } else if (key === 'd' || key === 'due') {
    const v = validDate(raw);
    if (v !== null) put(key, v, x[key] ?? '');
  } else if (key === 'tm') {
    const v = validTime(raw);
    if (v !== null) put('tm', v, x.tm ?? '');
  } else if (key === 'h' || key === 'f') {
    const s = raw.trim().replace(',', '.'),
      v = s === '' ? 0 : Number(s),
      wrong = !Number.isFinite(v) || v < 0 || v > 300;
    bad(key, wrong);
    if (!wrong) {
      if (v === num(x[key])) delete a.p[key];
      else a.p[key] = v || (key === 'f' ? '' : 0);
    }
  } else if (key === 'done') put('done', !!raw, !!x.done);
  else if (key === 'note') a.note = raw.trim() || null;
  else if (key === 'sa')
    a.sa = raw
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
  return false;
}
