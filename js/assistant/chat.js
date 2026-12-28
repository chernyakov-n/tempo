// Вкладка «Агент»: разговор о планах. Агент предлагает варианты, вносит их только кнопка «Внести».
import { $, esc, hr, parseDay, shortDate, shortWeekdays } from '../core/common.js';
import { storage, activeItems, projectsById, config } from '../data/store.js';
import { col, lc } from '../core/schedule.js';
import { sync } from '../data/sync.js';
import { setCommand } from '../ui/command.js';
import { toast } from '../ui/dialogs.js';
import { onViewChange, registerView, render, view } from '../ui/navigation.js';
import { cloudLink, requestChat } from './cloud.js';
import { cloudEnabled } from './groq.js';
import { keyUI } from '../features/settings.js';
import { chatContext, validatePlan } from './plan.js';
import { fit } from './fit.js';
import { forget, hasMemory, remember, writeMemory } from './memory.js';
import { commitTasks, doneText, forecast, showPlan, taskKit, taskView } from './preview.js';

/* log — что на экране, turns — переписка для модели слово в слово, ctx — последний снимок графика, который она видела.
   Всё лежит только на этом устройстве, в репозиторий с задачами не уходит. То, что агент запомнил о пользователе,
   живёт отдельно, в memory.js: очистка чата его не трогает */
const EMPTY = () => ({ log: [], turns: [], ctx: null, note: '' });
let chat = storage.get('tempo-chat') || EMPTY(),
  busy = false,
  error = '',
  round = 0, // чат очистили: ответ на старое уже не нужен
  undo = null; // { entry, back, version } — последнее внесённое, пока план с тех пор не меняли
const save = () => storage.set('tempo-chat', chat);
export const chatBusy = () => busy;
const LIMIT = 200000; // символов: дальше ответы становятся медленными и дорогими

const STARTERS = [
  'Не успеваю, помоги разгрузить неделю',
  'Собери мне завтрашний день',
  'Прилетел новый проект, хочу понять, влезет ли',
  'Не знаю, за что взяться',
];

/* ---------- ответ модели: берём только то, что умеем показать */
/* номера t1 и p1 нужны только для правок, в словах вместо них названия */
const NAMED = { t: (id) => activeItems[id]?.t, p: (id) => projectsById[id]?.name };
const line = (v, max) =>
  typeof v !== 'string'
    ? ''
    : v
        .replace(/\s*\((?:задача |проект )?[tp]\d+\)/g, '')
        .replace(/\b([tp])\d+\b/g, (ref, kind) => {
          const name = NAMED[kind](chat.ctx?.[kind + 'r']?.[ref]);
          return name ? `«${name}»` : ref;
        })
        .trim()
        .slice(0, max);
const list = (v, max) => (Array.isArray(v) ? v.slice(0, max) : []);
const letters = (v) =>
  list(v, 6)
    .map((x) => ({ to: line(x?.to, 80), text: line(x?.text, 3000) }))
    .filter((x) => x.text);
function clean(a) {
  const options = list(a.options, 3)
    .map((o) => ({
      title: line(o?.title, 80),
      price: line(o?.price, 600),
      best: !!o?.best,
      ops: list(o?.ops, 60),
      letters: letters(o?.letters),
    }))
    .filter((o) => o.title);
  let best = false;
  for (const o of options) {
    o.best = o.best && !best; // советовать можно один
    best ||= o.best;
  }
  return {
    role: 'agent',
    say: line(a.say, 4000),
    options,
    letters: letters(a.letters),
    quick: list(a.quick, 3)
      .map((x) => line(x, 40))
      .filter(Boolean),
    facts: list(a.remember, 3)
      .map((x) => line(x, 300).replace(/\s+/g, ' '))
      .filter(Boolean),
  };
}

/* ---------- кто ответил */
/* gemini-3.8-flash → Gemini 3.8 Flash, claude-opus-5-6 → Claude Opus 5.6 */
const modelName = (id) =>
  /^gpt-oss/.test(id)
    ? 'GPT-OSS (Cloudflare)'
    : String(id)
        .replace(/(\d)-(?=\d)/g, '$1.')
        .split('-')
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(' ');
const WHY = {
  limit: 'на сегодня кончился лимит',
  busy: 'сейчас перегружена',
  key: 'не подходит ключ',
  place: 'не работает в этой стране',
};
const signature = ({ model, instead }) =>
  !model
    ? ''
    : modelName(model) +
      (instead?.model ? `. ${modelName(instead.model)}: ${WHY[instead.why] || 'не справилась с ответом'}` : '');

/* ---------- память */
/* пишем сразу, а под ответом показываем, что записано: лишнее можно тут же стереть */
function learn(facts) {
  const same = chatContext().body === chat.ctx.body,
    fresh = undo?.version === taskKit.version(),
    { kept, full } = remember(facts);
  if (kept.length) {
    // агент сам это и сказал: ради памяти новый снимок графика ему не нужен
    if (same) chat.ctx.body = chatContext().body;
    // план не менялся, внесённое по-прежнему можно отменить
    if (fresh) undo.version = taskKit.version();
    if (config.token) sync(true);
  }
  return { kept, full };
}
function unlearn(m, i) {
  const fact = m.kept[i],
    { log } = chat,
    before = forget(fact);
  m.kept = m.kept.filter((x) => x !== fact);
  // скажем модели, иначе запишет то же самое ещё раз
  chat.forgot = [...(chat.forgot || []), fact];
  save();
  render();
  toast('Забыл', () => {
    writeMemory(before);
    if (chat.log === log) {
      m.kept.splice(i, 0, fact);
      chat.forgot = (chat.forgot || []).filter((x) => x !== fact);
      save();
    }
    render();
    if (config.token) sync(true);
  });
  if (config.token) sync(true);
}

/* ---------- отправка */
/* реплики, на которые ещё нет ответа: после обрыва связи их может накопиться несколько */
const waiting = () => {
  const from = chat.log.findLastIndex((m) => m.role === 'agent') + 1;
  return chat.log.slice(from).map((m) => m.text);
};
async function ask() {
  if (busy || !waiting().length) return;
  const link = cloudLink(config.oai),
    mine = round,
    c = chatContext(),
    fresh = c.body !== chat.ctx?.body,
    content = [
      chat.note && `Приложение сообщает: ${chat.note}`,
      chat.forgot?.length && `Пользователь стёр из памяти, больше это не записывай: ${chat.forgot.map((x) => `«${x}»`).join(', ')}.`,
      fresh && (chat.ctx ? 'График изменился, новый снимок:\n' : '') + c.body,
      c.now,
      waiting().join('\n'),
    ]
      .filter(Boolean)
      .join('\n\n'),
    turns = [...chat.turns, { role: 'user', content }];
  busy = true;
  error = '';
  show('end');
  try {
    if (!link) throw new Error('не подключена ссылка агента');
    if (JSON.stringify(turns).length > LIMIT) throw new Error('чат стал слишком длинным, очисти его');
    const r = await requestChat(link, turns);
    if (mine !== round) return;
    if (!r.answer) throw new Error('облачную программу нужно обновить');
    chat.turns = [...turns, { role: 'assistant', content: JSON.stringify(r.answer) }];
    chat.ctx = { pr: c.pr, tr: c.tr, body: c.body };
    const { facts, ...reply } = clean(r.answer);
    chat.log.push({ ...reply, ...learn(facts), by: signature(r) });
    chat.note = '';
    chat.forgot = [];
    save();
  } catch (e) {
    if (mine !== round) return;
    error = e.message;
  }
  busy = false;
  show(error ? 'end' : 'answer');
}
export function sendChat(text) {
  if (busy) return toast('Подожди, агент ещё отвечает');
  if (!cloudEnabled()) return render();
  chat.log.push({ role: 'user', text });
  save();
  setCommand('');
  $('#qi').blur();
  return ask();
}

/* ---------- варианты */
const last = () => {
  const m = chat.log.at(-1);
  return m?.role === 'agent' ? m : null;
};
/* правки сверяем с графиком при каждой отрисовке: на карточке всегда то, что изменится на самом деле */
const actsOf = (o) => {
  const { acts, lost } = validatePlan({ ops: o.ops }, chat.ctx);
  return { ...fit(acts), lost };
};
function commit(entry, i, acts) {
  const { n, back } = commitTasks(acts);
  entry.done = { i, n };
  chat.note = `пользователь внёс в график «${entry.options[i].title}».`;
  save();
  undo = { entry, back, version: taskKit.version() };
  render();
  toast(doneText(n));
  if (config.token) sync(true);
}
function revert() {
  if (!undo) return;
  const { entry, back } = undo;
  undo = null;
  delete entry.done;
  // о внесённом модель ещё не знает: тогда и об отмене говорить нечего
  chat.note = chat.note ? '' : `пользователь отменил внесённое, график прежний.`;
  save();
  back();
  toast('Вернул как было');
  if (config.token) sync(true);
}

/* по дням, удаления в конце */
const dayOf = (a) => (a.op === 'delete' ? '9' : (a.p.d ?? activeItems[a.id]?.d) || '8'),
  byDay = (acts) => [...acts].sort((a, b) => dayOf(a).localeCompare(dayOf(b)));
const weekday = (d) => shortWeekdays[parseDay(d).getDay()];
/* правка — полоса цвета проекта, как в дне: слева день, на который задача встанет */
function strip(a) {
  const x = { ...activeItems[a.id], ...a.p },
    v = taskView(a),
    gone = a.op === 'delete',
    when = gone || x.done ? '' : x.d,
    name = a.np || projectsById[x.p]?.name,
    // проект и день новой задачи уже видны на полосе
    lines = a.op === 'create' ? v.lines.filter((l) => !/^(Проект|День):/.test(l)) : v.lines;
  return `<div class="strip cs${gone ? ' rm' : ''}" style="--c:${esc(col(x.p))}"><span class="when">${when ? `<b>${esc(weekday(when))}</b><i>${esc(shortDate(when))}</i>` : `<b>${gone ? '×' : x.done ? '✓' : '—'}</b>`}</span><div class="what"><span class="nm">${esc(name || x.t || 'Без проекта')}</span>${name ? `<span class="tt">${esc(x.t)}</span>` : ''}${gone ? '<span class="ex">Удалить</span>' : a.op === 'create' ? '<span class="tag">новая</span>' : ''}${lines.map((l) => `<span class="ex">${l}</span>`).join('')}</div></div>`;
}
const hoursBar = ({ d, was, now, cap }) =>
  `<div class="hd"><b>${esc(weekday(d))}, ${esc(shortDate(d))}</b><span>${esc(hr(was))} → ${esc(hr(now))} ч</span><div class="cl"><i style="width:${Math.min((now / Math.max(cap.m, now, 1)) * 100, 100)}%;background:${lc(now, cap)}"></i></div></div>`;
function option(o, i, live, k) {
  const pl = actsOf(o),
    f = forecast(pl.acts),
    n = pl.acts.length;
  return `<section class="opt"><header><h3>${esc(o.title)}</h3>${o.best ? '<span class="tag">советую</span>' : ''}</header>${o.price ? `<p class="price">${esc(o.price)}</p>` : ''}<div class="strips">${byDay(pl.acts).map(strip).join('')}</div>${pl.moved ? `<p class="same">Приложение переставило задач: ${pl.moved}, чтобы дни не вышли за предел.</p>` : ''}${f.days.length ? `<div class="hrs">${f.days.map(hoursBar).join('')}</div>` : ''}${f.warnings.map((w) => `<p class="warn">${esc(w)}</p>`).join('')}${pl.lost && n ? '<p class="warn">Часть правок не распознал, проверь список.</p>' : ''}${
    n
      ? `<div class="oa"><button type="button" class="btn main" data-take="${i}"${live ? '' : ' disabled'}>Внести</button><button type="button" class="btn" data-tune="${i}"${live ? '' : ' disabled'}>Поправить</button></div>`
      : `<p class="same">${pl.lost ? 'Правки этого варианта не разобрал. Попроси агента повторить.' : 'В графике ничего не меняется.'}</p>`
  }${mail(o.letters, `${k}.${i}`)}</section>`;
}
/* внесённое и прошлые варианты: одна строка вместо карточки */
const past = (m) =>
  m.options
    .map((o, i) => {
      const on = m.done?.i === i;
      return `<div class="was${on ? ' on' : ''}"><b>${esc(o.title)}</b>${on ? `<span>внесено, правок: ${esc(m.done.n)}</span>` : ''}${on && undo?.entry === m && undo.version === taskKit.version() ? '<button type="button" class="lnk" data-revert>Отменить</button>' : ''}</div>`;
    })
    .join('');
const mail = (list, key) =>
  (list || []).map((x, i) => letter(x, `${key}.${i}`)).join('');
const letter = (x, key) =>
  `<div class="let"><div class="lh"><b>${esc(x.to || 'Сообщение')}</b><button type="button" class="lnk" data-copy="${key}">Скопировать</button></div><p>${esc(x.text)}</p></div>`;
const memo = (m, k) =>
  (m.kept || [])
    .map((x, i) => `<p class="memo"><span><b>Запомнил:</b> ${esc(x)}</span><button type="button" class="lnk" data-forget="${k}.${i}">Забыть</button></p>`)
    .join('') + (m.full ? '<p class="memo"><span>Память заполнена, новое не записал. Убери из неё лишнее.</span></p>' : '');
function entry(m, k) {
  if (m.role === 'user') return `<p class="me">${esc(m.text)}</p>`;
  const now = m === last(),
    open = now && !m.done && chat.ctx;
  return `<article class="ag"${now ? ' id="lastAnswer"' : ''}>${m.by ? `<p class="by">${esc(m.by)}</p>` : ''}${m.say ? `<p class="say">${esc(m.say)}</p>` : ''}${open ? m.options.map((o, i) => option(o, i, !busy, k)).join('') : past(m) + mail(m.options[m.done?.i]?.letters, `${k}.${m.done?.i}`)}${mail(m.letters, `${k}.all`)}${memo(m, k)}${now && !m.done && m.quick.length ? `<div class="chips">${m.quick.map((q) => `<button type="button" class="chip" data-say="${esc(q)}">${esc(q)}</button>`).join('')}</div>` : ''}</article>`;
}

/* ---------- экран */
let shown = '';
function renderChat() {
  const ready = cloudEnabled(),
    empty = !chat.log.length,
    // чат открывается с конца, поэтому очистка тоже в конце
    foot = [
      !empty && '<button type="button" class="lnk" data-clear>Очистить чат</button>',
      hasMemory() && '<button type="button" class="lnk" data-memory>Что агент помнит</button>',
    ].filter(Boolean);
  let html = !ready
    ? '<p class="fin">Агент не подключён</p><p class="lead">На каждом устройстве ссылку агента вставляют один раз. Нажми «Подключить», вставь её в поле, где стоит курсор, и сохрани.</p><div class="chips"><button type="button" class="btn main" data-connect>Подключить</button></div>'
    : empty
      ? `<p class="fin">Рассказывай, что происходит</p><p class="lead">Задачи, переносы, срывы, новый заказ. Предложу варианты и покажу, чего каждый стоит. В график попадёт только то, что ты внесёшь сам.</p><div class="chips">${STARTERS.map((q) => `<button type="button" class="chip" data-say="${esc(q)}">${esc(q)}</button>`).join('')}</div>`
      : chat.log.map(entry).join('') +
        (busy
          ? '<p class="think" role="status">Думаю. На сложный расклад уходит до минуты.</p>'
          : waiting().length
            ? `<div class="oops" role="alert"><p>${error ? 'Не получилось: ' + esc(error) + '.' : 'Ответ не пришёл.'}</p><button type="button" class="btn" data-again>Повторить</button></div>`
            : '');
  if (ready && foot.length) html += `<div class="cfoot">${foot.join('')}</div>`;
  if (html === shown) return;
  shown = html;
  $('#chat').innerHTML = html;
}
/* свой вопрос и ожидание видны снизу, ответ читают с начала */
function show(where) {
  if (view !== 'agent') return;
  render();
  requestAnimationFrame(() => {
    const el = where === 'answer' && $('#lastAnswer');
    if (el) scrollTo({ top: Math.max(0, el.getBoundingClientRect().top + scrollY - 72), behavior: 'smooth' });
    else scrollTo({ top: document.documentElement.scrollHeight, behavior: where === 'open' ? 'auto' : 'smooth' });
  });
}
registerView('agent', renderChat);
onViewChange(() => {
  if (view === 'agent' && chat.log.length) show('open');
});

async function copy(text, button) {
  try {
    await navigator.clipboard.writeText(text);
    button.textContent = 'Скопировано';
  } catch {
    toast('Не вышло скопировать. Зажми текст и выдели его.');
  }
}
$('#chat').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.connect !== undefined) {
    // галочка «без API» закрывает поле ссылки: снимаем её сами
    $('#gear').click();
    $('#noApi').checked = false;
    keyUI();
    return $('#sw').focus();
  }
  const { take, tune, say, again, revert: back, copy: which, clear, memory, forget: fact } = b.dataset;
  if (clear !== undefined) return clearChat();
  if (memory !== undefined) {
    $('#gear').click();
    return $('#sabout').scrollIntoView({ block: 'center' });
  }
  if (fact) {
    const [k, i] = fact.split('.');
    return unlearn(chat.log[k], Number(i));
  }
  if (say !== undefined) return sendChat(say);
  if (again !== undefined) return ask();
  if (back !== undefined) return revert();
  if (which) {
    const [k, from, i] = which.split('.'),
      m = chat.log[k];
    return copy((from === 'all' ? m : m.options[from]).letters[i].text, b);
  }
  const i = Number(take ?? tune),
    m = last(),
    o = m?.options[i];
  if (!o || m.done || busy) return;
  const pl = actsOf(o);
  if (!pl.acts.length) return render();
  if (take !== undefined) return commit(m, i, pl.acts);
  // то же окно, что и у коротких команд: снять галочку, поправить день или часы
  showPlan(o.title, { ...pl, reply: '' }, {
    ...taskKit,
    quiet: true,
    warnings: (acts) => forecast(acts).warnings,
    apply: (acts) => commit(m, i, acts),
  });
});
function clearChat() {
  const before = chat;
  round++;
  busy = false;
  error = '';
  chat = EMPTY();
  save();
  render();
  scrollTo(0, 0);
  toast(hasMemory() ? 'Чат очищен, память осталась' : 'Чат очищен', () => {
    round++;
    busy = false;
    chat = before;
    save();
    render();
  });
}
