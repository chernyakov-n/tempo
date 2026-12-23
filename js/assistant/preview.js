import { shortWeekdays, parseDay, shortDate, esc, hr, num, $ } from '../core/common.js';
import {
  activeItems,
  projectsById,
  putItem,
  deleteItem,
  newProject,
  database,
  persist,
  nextOrder,
  config,
  rebuild,
} from '../data/store.js';
import { AGW, AGK, agentContext, validatePlan } from './plan.js';
import { isVac, mine, cap } from '../core/schedule.js';
import { show, close, toast, onClose } from '../ui/dialogs.js';
import { setCommand } from '../ui/command.js';
import { track } from '../core/projects.js';
import { render } from '../ui/navigation.js';
import { sync } from '../data/sync.js';
import { agentEnabled, cloudEnabled, requestAgent } from './groq.js';
import { openTask } from '../features/tasks.js';
import { parse } from './parse.js';
import { editorHtml, errorText, hasError, isEmpty, setField } from './planedit.js';

let agentBusy = false,
  preview = null;
const agDay = (d) => (d ? shortWeekdays[parseDay(d).getDay()] + ', ' + shortDate(d) : 'без дня');
function previewRow(a, i) {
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
  f('w', 'Кто', (v) => AGW[v || 'me']);
  f('k', 'Тип', (v) => AGK[v || 'work']);
  if (!nw || p.done) f('done', 'Статус', (v) => (v ? 'сделано' : 'в работе'));
  if (a.note) L.push(`<span>В заметку: <b>${esc(a.note)}</b></span>`);
  if (a.sa?.length) L.push(`<span>Подпункты: <b>${esc(a.sa.join(', '))}</b></span>`);
  if (a.sd?.length)
    L.push(`<span>Готовы: <b>${esc(a.sd.map((n) => x.s?.[n - 1]?.t).join(', '))}</b></span>`);
  const pj = nw ? '' : projectsById[x.p]?.name;
  if (isEmpty(a)) L.push('<span>Ничего не меняется</span>');
  if (hasError(a) && !a.open) L.push(`<span class="ae-err">${esc(errorText(a))}</span>`);
  const kind = nw ? 'Новая' : a.op === 'delete' ? 'Удалить' : 'Изменить';
  return `<div class="ar${a.op === 'delete' ? ' rm' : ''}${a.on ? '' : ' off'}" data-ar="${i}"><label class="ac"><input type="checkbox" data-ai="${i}"${a.on ? ' checked' : ''} aria-label="Внести эту правку"></label><div class="ab"><button type="button" class="at" data-ae="${i}" aria-expanded="${!!a.open}"><span class="ah"><em>${kind}${pj ? ' · ' + esc(pj) : ''}</em><i>${a.open ? 'Свернуть' : 'Поправить'}</i></span>${a.open ? '' : `<strong>${esc((nw ? p.t : x.t) || 'Без названия')}</strong>${L.join('')}`}</button>${a.open ? editorHtml(a) : ''}</div></div>`;
}
/* предупредить про отпуск и перегруз по итогам отмеченных правок */
function checkWorkload() {
  const S = { ...activeItems },
    ds = new Set();
  preview.acts.forEach((a, i) => {
    if (!a.on) return;
    const k = a.id || 'new' + i;
    if (a.op === 'delete') {
      delete S[k];
      return;
    }
    const o = S[k] || { w: 'me', k: 'work' },
      n = { ...o, ...a.p };
    S[k] = n;
    if (n.d && !n.done && (!a.id || n.d !== o.d || num(n.h) > num(o.h) || n.w !== o.w)) ds.add(n.d);
  });
  $('#aw').innerHTML = [...ds]
    .sort()
    .map((d) => {
      if (isVac(d)) return `${agDay(d)} — это отпуск`;
      const l = Object.values(S)
          .filter((x) => x.d === d && mine(x) && !x.done)
          .reduce((s, x) => s + num(x.h), 0),
        c = cap(d);
      return l > c.m ? `${agDay(d)}: выйдет ${hr(l)} ч, предел ${hr(c.m)} ч` : '';
    })
    .filter(Boolean)
    .map((t) => `<p>${esc(t)}</p>`)
    .join('');
  const on = preview.acts.filter((a) => a.on),
    n = on.filter((a) => !isEmpty(a)).length;
  $('#aok').textContent = 'Применить' + (n > 1 ? ': ' + n : '');
  $('#aok').disabled = !n || on.some(hasError);
}
function showPlan(text, pl) {
  preview = { ...pl, text, version: JSON.stringify([database.items, database.projects, database.meta]) };
  const n = pl.acts.length;
  $('#ah').textContent = n ? 'Что изменю' : 'Ответ';
  $('#aq').textContent = '«' + text + '»';
  $('#ar').textContent =
    [pl.reply, pl.lost ? 'Часть команды не понял, проверь список.' : ''].filter(Boolean).join(' ') ||
    (n ? '' : 'Не понял, что поменять. Скажи иначе.');
  $('#al').innerHTML = pl.acts.map(previewRow).join('');
  $('#aok').hidden = !n;
  $('#ac').textContent = n ? 'Отмена' : 'Закрыть';
  checkWorkload();
  show('#aov');
}
function applyPlan() {
  if (!preview) return;
  if (preview.version !== JSON.stringify([database.items, database.projects, database.meta])) {
    close();
    toast('План изменился. Повтори команду, чтобы проверить новые данные.');
    return;
  }
  if (preview.acts.some((a) => a.on && hasError(a))) return;
  const acts = preview.acts.filter((a) => a.on && !isEmpty(a)),
    back = [],
    np = Object.create(null);
  let n = 0;
  const prev = (id) => {
    const x = { ...activeItems[id] };
    back.push(() => {
      const now = activeItems[id] || {},
        r = { ...x };
      for (const k in now)
        if (!(k in r)) r[k] = Array.isArray(now[k]) ? [] : typeof now[k] === 'boolean' ? false : '';
      putItem(id, r);
    });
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
            ask: false,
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
  preview = null;
  close();
  render();
  $('#qs').textContent = qhint();
  if (n && config.token) sync(true);
  toast(
    n === 1 ? 'Готово, 1 правка' : 'Готово, правок: ' + n,
    () => {
      back.reverse().forEach((f) => f());
      rebuild();
      render();
    },
  );
}
const redraw = (i) => {
  const el = $(`#al [data-ar="${i}"]`);
  if (el) el.outerHTML = previewRow(preview.acts[i], i);
};
function edit(e) {
  if (!preview) return;
  const el = e.target;
  if (el.dataset.ai !== undefined) {
    preview.acts[el.dataset.ai].on = el.checked;
    el.closest('.ar').classList.toggle('off', !el.checked);
    checkWorkload();
    return;
  }
  const i = el.closest('[data-ar]')?.dataset.ar,
    a = preview.acts[i];
  if (!a || !el.dataset.af) return;
  preview.edited = true;
  const again = setField(a, el.dataset.af, el.type === 'checkbox' ? el.checked : el.value);
  if (again) {
    redraw(i);
    if (el.value === '__new') $(`#al [data-ar="${i}"] [data-af="np"]`)?.focus();
  } else el.closest('.ae').querySelector('.ae-err').textContent = errorText(a);
  checkWorkload();
}
/* текст пишем по мере ввода, списки и даты — после выбора */
$('#al').addEventListener('input', (e) => {
  if (e.target.matches('textarea, [data-af="np"], [data-af="h"], [data-af="f"]')) edit(e);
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
  if (preview.acts.length && !$('#qi').value && preview.text !== 'Навести порядок')
    setCommand(preview.text);
  preview = null;
  $('#qs').textContent = qhint();
}
$('#ac').addEventListener('click', () => close());
$('#aov').addEventListener('click', (e) => {
  // случайный тап мимо окна не должен стирать ручные правки
  if (e.target === $('#aov') && !preview?.edited) close();
});
const QH = $('#qs').textContent,
  qhint = () =>
    agentEnabled()
      ? 'Скажи, что поменять: «перенеси смету на пятницу, монтаж отметь готовым». Покажу правки, ты подтвердишь.'
      : QH;
function renderCommandBar() {
  $('#qb').textContent = agentEnabled() ? 'Отправить' : 'Разобрать';
  $('#qi').placeholder = agentEnabled() ? 'Что поменять?' : 'Задача или команда…';
  $('#qs').textContent = qhint();
}
onClose(cancelPlan);
const plain = (t) => {
  setCommand('');
  $('#qs').textContent = 'Проверь, что я подставил, и сохрани.';
  openTask(null, parse(t.replace(/\s+/g, ' ')));
};
$('#qs').addEventListener('click', (e) => {
  if (e.target.closest('[data-plain]') && $('#qi').value.trim()) plain($('#qi').value.trim());
});
async function runAgent(text) {
  if (agentBusy) return;
  agentBusy = true;
  $('#qb').disabled = $('#qi').readOnly = true;
  $('#qs').textContent = 'Думаю…';
  try {
    // в облако уходит то же, что в ручной обмен: без поля заказчика
    const c = agentContext(!cloudEnabled()),
      o = await requestAgent(text, c),
      pl = validatePlan(o, c);
    setCommand('');
    $('#qi').blur();
    $('#qs').textContent = qhint();
    showPlan(text, pl);
  } catch (e) {
    $('#qs').innerHTML =
      'Не получилось: ' +
      esc(e.message) +
      '. <button type="button" class="lnk" data-plain>Записать как новую задачу</button>';
  }
  agentBusy = false;
  $('#qb').disabled = $('#qi').readOnly = false;
}

export { renderCommandBar, runAgent, plain, applyPlan, showPlan };
