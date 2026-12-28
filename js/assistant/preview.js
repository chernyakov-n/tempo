import { shortWeekdays, parseDay, shortDate, esc, hr, num, today, $ } from '../core/common.js';
import {
  activeItems,
  projectsById,
  putItem,
  revertItem,
  deleteItem,
  newProject,
  database,
  persist,
  nextOrder,
  config,
  rebuild,
} from '../data/store.js';
import { agentContext, validatePlan } from './plan.js';
import { kindName } from '../core/kinds.js';
import { isVac, load, cap } from '../core/schedule.js';
import { show, close, toast, onClose } from '../ui/dialogs.js';
import { setCommand, voiceMode } from '../ui/command.js';
import { track } from '../core/projects.js';
import { who } from '../core/people.js';
import { render, view, onViewChange } from '../ui/navigation.js';
import { sync } from '../data/sync.js';
import { agentEnabled, cloudEnabled, requestAgent } from './groq.js';
import { openTask } from '../features/tasks.js';
import { parse } from './parse.js';
import { editorHtml, errorText, hasError, isEmpty, setField } from './planedit.js';
import { moneyContext, validateMoney } from './moneyplan.js';
import { moneyKit } from './moneyedit.js';
import { openDebt } from '../features/money.js';

let agentBusy = false,
  preview = null;
const agDay = (d) => (d ? shortWeekdays[parseDay(d).getDay()] + ', ' + shortDate(d) : 'без дня');
/* карточка одной правки: галочка, что изменится и поля для исправления */
function card(a, i, { kind, title, lines, error, editor }) {
  return `<div class="ar${a.op === 'delete' ? ' rm' : ''}${a.on ? '' : ' off'}" data-ar="${i}"><label class="ac"><input type="checkbox" data-ai="${i}"${a.on ? ' checked' : ''} aria-label="Внести эту правку"></label><div class="ab"><button type="button" class="at" data-ae="${i}" aria-expanded="${!!a.open}"><span class="ah"><em>${esc(kind)}</em><i>${a.open ? 'Свернуть' : 'Поправить'}</i></span>${a.open ? '' : `<strong>${esc(title || 'Без названия')}</strong>${lines.join('')}${error ? `<span class="ae-err">${esc(error)}</span>` : ''}`}</button>${a.open ? editor() : ''}</div></div>`;
}
function taskView(a) {
  const x = a.id ? activeItems[a.id] || {} : {},
    p = a.p || {},
    L = [],
    nw = a.op === 'create';
  const f = (k, n, v) => {
      if (k in p)
        L.push(`<span>${n}: ${nw ? '' : `<s>${esc(v(x[k]))}</s> → `}<b>${esc(v(p[k]))}</b></span>`);
    },
    no = (v) => v || 'нет',
    ch = (v) => (v === '' || v == null ? 'нет' : hr(num(v)) + ' ч');
  if (!nw) f('t', 'Название', no);
  if (a.np != null) L.push(`<span>Новый проект: <b>${esc(a.np || 'без названия')}</b></span>`);
  else if (nw && !p.p) L.push('<span>Проект: <b>не указан</b></span>');
  else f('p', 'Проект', (v) => projectsById[v]?.name || 'без проекта');
  f('d', 'День', agDay);
  f('tm', 'Начало', no);
  f('due', 'Срок', (v) => (v ? agDay(v) : 'нет'));
  f('h', 'Оценка', ch);
  f('f', 'Ушло', ch);
  f('w', 'Кто делает', (v) => who({ w: v }) || 'я');
  f('k', 'Тип', kindName);
  if (!nw || p.done) f('done', 'Статус', (v) => (v ? 'сделано' : 'в работе'));
  if (a.note) L.push(`<span>В заметку: <b>${esc(a.note)}</b></span>`);
  if (a.sa?.length) L.push(`<span>Подпункты: <b>${esc(a.sa.join(', '))}</b></span>`);
  if (a.sd?.length)
    L.push(`<span>Готовы: <b>${esc(a.sd.map((n) => x.s?.[n - 1]?.t).join(', '))}</b></span>`);
  const pj = nw ? '' : projectsById[x.p]?.name;
  if (isEmpty(a)) L.push('<span>Ничего не меняется</span>');
  const kind = nw ? 'Новая' : a.op === 'delete' ? 'Удалить' : 'Изменить';
  return {
    kind: kind + (pj ? ' · ' + pj : ''),
    title: nw ? p.t : x.t,
    lines: L,
    error: hasError(a) && errorText(a),
    editor: () => editorHtml(a),
  };
}
/* каким станет план, если внести отмеченные правки: S — задачи после них */
function planAfter(acts) {
  const S = { ...activeItems },
    touched = new Set(), // дни, где меняются часы
    fuller = new Set(), // дни, куда работы прибавилось
    late = []; // задачи, которые встанут позже своего срока
  acts.forEach((a, i) => {
    if (!a.on) return;
    const k = a.id || 'new' + i,
      o = S[k];
    if (o?.d) touched.add(o.d);
    if (a.op === 'delete') {
      delete S[k];
      return;
    }
    const was = o || { w: 'me', k: 'work' },
      n = { ...was, ...a.p };
    S[k] = n;
    if (n.d) touched.add(n.d);
    if (n.d && !n.done && (!a.id || n.d !== was.d || num(n.h) > num(was.h) || n.w !== was.w)) fuller.add(n.d);
    if (n.d && n.due && !n.done && n.d > n.due && !(was.d > was.due && n.d === was.d)) late.push(n);
  });
  return { S, touched, fuller, late };
}
/* предупредить про отпуск и перегруз */
function workloadWarnings(acts) {
  const { S, fuller } = planAfter(acts);
  return [...fuller]
    .sort()
    .map((d) => {
      if (isVac(d)) return `${agDay(d)} — это отпуск`;
      const l = load(d, S),
        c = cap(d, S);
      // прошедший день уже не перегрузить, а отданное другому часов не добавляет
      return d >= today && l > load(d) && l > c.m ? `${agDay(d)}: выйдет ${hr(l)} ч, предел ${hr(c.m)} ч` : '';
    })
    .filter(Boolean);
}
/* часы по дням до и после правок: их считает приложение, а не модель */
function forecast(acts) {
  const { S, touched, late } = planAfter(acts);
  return {
    days: [...touched]
      .filter((d) => d >= today && load(d) !== load(d, S))
      .sort()
      .map((d) => ({ d, was: load(d), now: load(d, S), cap: cap(d, S) })),
    warnings: [
      ...workloadWarnings(acts),
      ...late.map((x) => `«${x.t}» встанет на ${shortDate(x.d)}, позже срока ${shortDate(x.due)}`),
    ],
  };
}
const taskKit = {
  view: taskView,
  setField,
  hasError,
  errorText,
  isEmpty,
  warnings: workloadWarnings,
  version: () => JSON.stringify([database.items, database.projects, database.meta]),
  apply: applyTasks,
};
/* итог по отмеченным правкам: предупреждения и кнопка */
function summarize() {
  const { kit } = preview,
    on = preview.acts.filter((a) => a.on),
    n = on.filter((a) => !kit.isEmpty(a)).length;
  $('#aw').innerHTML = kit
    .warnings(preview.acts)
    .map((t) => `<p>${esc(t)}</p>`)
    .join('');
  $('#aok').textContent = 'Применить' + (n > 1 ? ': ' + n : '');
  $('#aok').disabled = !n || on.some(kit.hasError);
}
function showPlan(text, pl, kit = taskKit) {
  preview = { ...pl, text, kit, version: kit.version() };
  kit.refresh?.(preview.acts);
  const n = pl.acts.length;
  $('#ah').textContent = n ? 'Что изменю' : 'Ответ';
  $('#aq').textContent = '«' + text + '»';
  $('#ar').textContent =
    [pl.reply, pl.lost ? 'Часть команды не понял, проверь список.' : ''].filter(Boolean).join(' ') ||
    (n ? '' : 'Не понял, что поменять. Скажи иначе.');
  $('#al').innerHTML = pl.acts.map((a, i) => card(a, i, kit.view(a))).join('');
  $('#aok').hidden = !n;
  $('#ac').textContent = n ? 'Отмена' : 'Закрыть';
  summarize();
  show('#aov');
}
function applyPlan() {
  if (!preview) return;
  const { kit, version } = preview;
  if (version !== kit.version()) {
    close();
    toast('Данные изменились. Повтори команду, чтобы проверить новые.');
    return;
  }
  if (preview.acts.some((a) => a.on && kit.hasError(a))) return;
  const acts = preview.acts.filter((a) => a.on && !kit.isEmpty(a));
  if (!acts.length) return;
  preview = null;
  close();
  kit.apply(acts);
  idle();
  if (config.token) sync(true);
}
/* внести правки. Вернёт, сколько внесено, и как всё вернуть */
function commitTasks(acts) {
  const back = [],
    np = Object.create(null);
  let n = 0;
  const prev = (id) => {
    const x = { ...activeItems[id] };
    back.push(() => revertItem(id, x));
  };
  acts.forEach((a, i) => {
    if (a.id && !activeItems[a.id]) return;
    if (a.op === 'delete') {
      prev(a.id);
      deleteItem(a.id);
      n++;
      return;
    }
    const p = { ...a.p };
    if (a.np) {
      const k = a.np.toLowerCase();
      if (!np[k]) {
        const id = (np[k] = newProject(a.np));
        back.push(() => {
          database.projects[id] = { del: true, u: Date.now() };
          delete projectsById[id];
          persist(true);
        });
      }
      p.p = np[k];
    }
    const o = a.id
        ? activeItems[a.id]
        : {
            t: '',
            p: '',
            w: 'me',
            k: 'work',
            d: '',
            tm: '',
            due: '',
            h: 0,
            f: '',
            done: false,
            n: '',
            s: [],
            o: nextOrder(),
          },
      id = a.id || 'i' + Date.now().toString(36) + i;
    if (a.id) prev(id);
    else back.push(() => deleteItem(id));
    const x = { ...o, ...p };
    if (a.note) x.n = [o.n, a.note].filter(Boolean).join('\n');
    if (a.sa.length || a.sd.length)
      x.s = [
        ...(o.s || []).map((z, j) => (a.sd.includes(j + 1) ? { ...z, done: true } : z)),
        ...a.sa.map((t) => ({ t, done: false })),
      ];
    putItem(id, x);
    n++;
    const tr = track(x.p, x.done && !o.done);
    if (tr) back.push(tr.back);
  });
  return {
    n,
    back() {
      back.reverse().forEach((f) => f());
      rebuild();
      render();
    },
  };
}
const doneText = (n) => (n === 1 ? 'Готово, 1 правка' : 'Готово, правок: ' + n);
function applyTasks(acts) {
  const { n, back } = commitTasks(acts);
  render();
  toast(doneText(n), back);
}
const redraw = (i) => {
  const el = $(`#al [data-ar="${i}"]`);
  if (el) el.outerHTML = card(preview.acts[i], i, preview.kit.view(preview.acts[i]));
};
/* в деньгах записи зависят друг от друга: после правки одной пересчитываем все */
function recount() {
  if (!preview.kit.refresh) return;
  preview.kit.refresh(preview.acts);
  preview.acts.forEach((a, i) => a.open || redraw(i));
}
function openCardNotes() {
  document.querySelectorAll('#al .ae').forEach((el) => {
    const a = preview.acts[el.closest('[data-ar]').dataset.ar],
      info = el.querySelector('.ae-info');
    el.querySelector('.ae-err').textContent = preview.kit.errorText(a);
    if (info) info.textContent = preview.kit.infoText(a);
  });
}
function edit(e) {
  if (!preview) return;
  const el = e.target;
  if (el.dataset.ai !== undefined) {
    preview.acts[el.dataset.ai].on = el.checked;
    el.closest('.ar').classList.toggle('off', !el.checked);
    recount();
    openCardNotes();
    summarize();
    return;
  }
  const i = el.closest('[data-ar]')?.dataset.ar,
    a = preview.acts[i];
  if (!a || !el.dataset.af) return;
  preview.edited = true;
  const again = preview.kit.setField(a, el.dataset.af, el.type === 'checkbox' ? el.checked : el.value);
  recount();
  if (again) {
    redraw(i);
    if (el.value === '__new') $(`#al [data-ar="${i}"] [data-af="np"]`)?.focus();
  }
  openCardNotes();
  summarize();
}
/* текст пишем по мере ввода, списки и даты — после выбора */
$('#al').addEventListener('input', (e) => {
  if (e.target.matches('textarea, [data-af="np"], [data-af="h"], [data-af="f"], [data-live]')) edit(e);
});
$('#al').addEventListener('change', edit);
function fold(i, open) {
  preview.acts[i].open = open;
  redraw(i);
  $(`#al [data-ar="${i}"]`)?.scrollIntoView({ block: 'nearest' });
}
$('#al').addEventListener('click', (e) => {
  if (!preview) return;
  const head = e.target.closest('[data-ae]');
  if (head) fold(head.dataset.ae, !preview.acts[head.dataset.ae].open);
  else if (e.target.closest('[data-ae-done]')) fold(e.target.closest('[data-ar]').dataset.ar, false);
});
/* Enter в поле сворачивает карточку, а не применяет весь список */
$('#al').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || !preview || !e.target.dataset.af) return;
  if (e.target.dataset.af === 'sa' || e.target.dataset.af === 'note' || e.target.tagName === 'SELECT') return;
  e.preventDefault();
  fold(e.target.closest('[data-ar]').dataset.ar, false);
});
$('#afm').addEventListener('submit', (e) => {
  e.preventDefault();
  applyPlan();
});
/* отменил — фраза возвращается в поле, чтобы поправить */
function cancelPlan() {
  if (!preview) return;
  if (preview.acts.length && !$('#qi').value && !preview.kit.quiet && preview.text !== 'Навести порядок')
    setCommand(preview.text);
  preview = null;
  idle();
}
$('#ac').addEventListener('click', () => close());
$('#aov').addEventListener('click', (e) => {
  // случайный тап мимо окна не должен стирать ручные правки
  if (e.target === $('#aov') && !preview?.edited) close();
});
// постоянная подсказка в #qh, ход работы и ошибки в #qs
// в полосе диктовки #qs занят её состоянием
const idle = () => voiceMode() || ($('#qs').textContent = '');
const QH = $('#qh').textContent,
  qhint = () =>
    view === 'agent'
      ? 'Можно надиктовать всё подряд, как есть. Агент разберёт и предложит варианты.'
      : view === 'money'
      ? 'Скажи: «Петя вернул сто долларов» или «взял в рентале свет на 300». Покажу записи, ты подтвердишь.'
      : agentEnabled()
        ? 'Скажи, что поменять: «перенеси смету на пятницу, монтаж отметь готовым». Покажу правки, ты подтвердишь.'
        : QH;
function renderCommandBar(keepHint) {
  $('#qb').textContent = agentEnabled() || view === 'agent' ? 'Отправить' : 'Разобрать';
  $('#qi').placeholder =
    view === 'agent'
      ? 'Что случилось?'
      : view === 'money' ? 'Кто вернул?' : agentEnabled() ? 'Что поменять?' : 'Задача или команда…';
  $('#qi').setAttribute('aria-label', view === 'agent' ? 'Сообщение агенту' : view === 'money' ? 'Долг или оплата словами' : 'Новая задача словами');
  $('#qh').textContent = qhint();
  if (!keepHint) idle();
}
onClose(cancelPlan);
// подсказка своя для задач и для денег; пока идёт запись или агент думает, его строку не трогаем
onViewChange(() => renderCommandBar(agentBusy));
const plain = (t) => {
  setCommand('');
  $('#qs').textContent = 'Проверь, что я подставил, и сохрани.';
  openTask(null, parse(t.replace(/\s+/g, ' ')));
};
$('#qs').addEventListener('click', (e) => {
  const by = e.target.closest('[data-plain]'),
    text = $('#qi').value.trim();
  if (!by || !text) return;
  if (by.dataset.plain !== 'money') return plain(text);
  setCommand('');
  $('#qs').textContent = 'Впиши имя и сумму, фраза осталась в «За что».';
  openDebt(null, { n: text });
});
const lock = (on) => ($('#qb').disabled = $('#vt').disabled = $('#vx').disabled = $('#qi').readOnly = on);
async function runAgent(text) {
  if (agentBusy) return;
  agentBusy = true;
  const money = view === 'money';
  lock(true);
  $('#qs').textContent = 'Думаю…';
  try {
    // в облако заказчики не уходят
    const c = money ? moneyContext() : agentContext(!cloudEnabled()),
      o = await requestAgent(text, c, money ? 'money' : 'tasks'),
      pl = money ? validateMoney(o, c, text) : validatePlan(o, c, text);
    setCommand('');
    $('#qi').blur();
    idle();
    showPlan(text, pl, money ? moneyKit : taskKit);
  } catch (e) {
    $('#qs').innerHTML =
      'Не получилось: ' +
      esc(e.message) +
      (money
        ? '. <button type="button" class="lnk" data-plain="money">Записать долг вручную</button>'
        : '. <button type="button" class="lnk" data-plain>Записать как новую задачу</button>');
  }
  agentBusy = false;
  lock(false);
}

export { renderCommandBar, runAgent, plain, applyPlan, showPlan, taskKit, taskView, commitTasks, doneText, forecast };
