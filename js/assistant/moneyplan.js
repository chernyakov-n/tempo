// Деньги словами: фраза → записи о долгах и оплатах. В модель уходит только фраза, без списка долгов:
// нужный долг, остаток и распределение оплаты находим здесь.
import { today, iso, add, parseDay, shortWeekdays, weekdays, validDate } from '../core/common.js';
import {
  CUR,
  MD,
  debtGroups,
  debtTotals,
  formatAmount,
  formatTotals,
  parseAmount,
  rest,
} from '../core/money.js';
import {
  allocatePayment,
  checkPaymentDate,
  paymentHistory,
  paymentId,
  recordPayment,
  withHistory,
} from '../core/payments.js';
import { database, debtsById, projectsById, storage } from '../data/store.js';
import { debtDescription } from '../ui/money.js';

export function moneyContext() {
  const pr = {},
    projects = Object.entries(projectsById)
      .filter(([, p]) => p.st !== 'arch')
      .map(([id, p], i) => {
        pr['p' + (i + 1)] = id;
        return JSON.stringify({ id: 'p' + (i + 1), name: p.name });
      }),
    days = [];
  for (let i = -14; i <= 45; i++) {
    const d = add(parseDay(today), i);
    days.push(iso(d) + ' ' + shortWeekdays[d.getDay()] + (i ? '' : ' (сегодня)'));
  }
  return {
    pr,
    text: `Сегодня ${today}, ${weekdays[parseDay(today).getDay()]}.\nДни:\n${days.join('\n')}\nПроекты:\n${projects.join('\n') || 'нет'}`,
  };
}

/* ---------- ответ модели → записи */
// метки говорят, кто кому должен: короткие in и out модель путала с движением денег
const SIDE = { they_owe_me: 'in', i_owe_them: 'out', i_owe_rental: 'rent' };
const OPS = ['debt', 'payment', 'change', 'delete'];
const str = (v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, 200) : '');
const upper = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const sum = (v) =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 && v < 1e10
    ? String(Math.round(v * 100) / 100).replace('.', ',')
    : '';
/* валюту не назвали: берём последнюю, для просто «рублей» — последнюю из рублей */
function usualCurrency(rubles) {
  const list = [
    storage.get('tempo-cur'),
    ...Object.values(debtsById)
      .sort((a, b) => (b.u || 0) - (a.u || 0))
      .map((x) => x.cur),
  ].filter((c) => (rubles ? c === 'BYN' || c === 'RUB' : Object.hasOwn(CUR, c || '')));
  return list[0] || (rubles ? 'BYN' : '');
}
/* «Игорь одолжил мне» и «занял у меня» модель иногда переворачивает, а смысл тут однозначный */
function sideFromPhrase(text) {
  const t = ` ${norm(text)} `,
    gave = '(?:одолжил[аи]?|занял[аи]?|дал[аи]? в долг)';
  if (new RegExp(` у меня (?:\\S+ )?(?:${gave}|взял[аи]?) | (?:${gave}|взял[аи]?) у меня `).test(t)) return 'in';
  if (new RegExp(` мне (?:\\S+ )?${gave} | (?:одолжил[аи]?|занял[аи]?) мне | дал[аи]? мне .*в долг `).test(t))
    return 'out';
  return '';
}
export function validateMoney(o, c, text = '') {
  const all = Array.isArray(o.ops) ? o.ops : [],
    acts = [],
    answers = [];
  // фраза про один новый долг: сторону можно проверить по словам
  const said = all.filter((r) => r?.op === 'debt').length === 1 ? sideFromPhrase(text) : '';
  let lost = Math.max(0, all.length - 40);
  for (const r of all.slice(0, 40)) {
    let dir = Object.hasOwn(SIDE, r?.debt_side || '') ? SIDE[r.debt_side] : '';
    if (dir !== 'in' && RENTAL.test(norm(str(r?.who)))) dir = 'rent';
    if (r?.op === 'debt' && said && !(said === 'out' && dir === 'rent')) dir = said;
    if (r?.op === 'balance') {
      answers.push(balance(dir, str(r.who)));
      continue;
    }
    if (!OPS.includes(r?.op)) {
      lost++;
      continue;
    }
    const known = Object.hasOwn(CUR, r.currency || ''),
      date = r.date ? validDate(r.date) || '' : '',
      v = {
        dir,
        who: str(r.who),
        sum: sum(r.amount),
        cur: known || r.currency === 'rubles' ? r.currency : '',
        n: upper(str(r.what)),
        p: typeof r.project === 'string' && Object.hasOwn(c.pr, r.project) ? c.pr[r.project] : '',
      },
      a = { op: r.op, on: true, v };
    if (r.op === 'debt') {
      Object.assign(v, { paid: sum(r.paid), due: date });
      if (!known && r.currency !== 'other') {
        v.cur = usualCurrency(r.currency === 'rubles');
        a.guess = !!v.cur;
      }
      if (dir === 'rent' && (!v.who || RENTAL.test(norm(v.who)))) {
        const names = [...new Set(debtGroups('rent').map((g) => g.name))];
        v.who = names.length === 1 ? names[0] : v.who || 'Рентал';
      }
      // то же имя пишем так, как оно уже записано, чтобы долги попали в одну группу
      const same = Object.values(debtsById).find((x) => norm(x.t) === norm(v.who));
      if (same) v.who = same.t.trim();
    }
    if (r.op === 'payment') Object.assign(v, { all: r.all === true && !v.sum, date: date || today });
    if (r.op === 'change' && date) v.due = date;
    acts.push(a);
  }
  return { reply: [upper(str(o.reply)), ...answers].filter(Boolean).join(' '), acts, lost };
}

/* ---------- поиск человека и долга по имени */
const RENTAL = /^(рентал|прокат)/;
const norm = (s) =>
  String(s || '')
    .toLocaleLowerCase('ru-RU')
    .replace(/ё/g, 'е')
    .replace(/[^a-zа-я0-9]+/g, ' ')
    .trim();
const ENDING = /^(а|я|у|ю|е|и|ы|о|ой|ей|ом|ем|й|ь|ов|ев|ых|их)?$/;
/* одно слово в разных падежах. Похожие имена не склеиваем: Марина и Мария — разные люди */
function sameWord(a, b) {
  if (a === b) return true;
  let k = 0;
  while (k < a.length && a[k] === b[k]) k++;
  return k >= 2 && ENDING.test(a.slice(k)) && ENDING.test(b.slice(k));
}
/* 3 — имя совпало, 2 — тот же набор слов в другом падеже, 1 — совпала часть имени */
function nameScore(said, name) {
  const a = norm(said).split(' '),
    b = norm(name).split(' ');
  if (norm(said) === norm(name)) return 3;
  const [few, many] = a.length <= b.length ? [a, b] : [b, a];
  if (!few.every((w) => many.some((z) => sameWord(w, z)))) return 0;
  return a.length === b.length ? 2 : 1;
}
function byName(groups, who) {
  const scored = groups.map((g) => [nameScore(who, g.name), g]),
    top = Math.max(0, ...scored.map(([s]) => s));
  return top ? scored.filter(([s]) => s === top).map(([, g]) => g) : [];
}
/* долг «за что»: сравниваем с заметкой и проектом */
function about(x, what) {
  const words = (s) =>
      norm(s)
        .split(' ')
        .filter((w) => w.length > 2),
    said = words(what),
    has = words([x.n, projectsById[x.p]?.name].join(' '));
  return said.length > 0 && said.filter((w) => has.some((z) => sameWord(w, z))).length * 2 >= said.length;
}
const sides = (dir) => (dir === 'in' ? ['in'] : dir ? ['out', 'rent'] : ['in', 'out', 'rent']);
const key = (g) => 'g:' + g.key;
const side = (g) => (g.entries[0][1].dir === 'in' ? 'должны тебе' : 'должен ты');

/* какой долг имели в виду: группа человека или одна запись */
function findTarget(a, work, single) {
  const v = a.v;
  if (v.target) {
    const groups = sides('').flatMap((d) => debtGroups(d, work)),
      one = work[v.target];
    const g = groups.find((q) => key(q) === v.target);
    if (g && (!single || g.entries.length === 1)) return { value: v.target, entries: g.entries, name: g.name };
    if (one && !one.done) return { value: v.target, entries: [[v.target, one]], name: one.t };
    throw Error('Этот долг уже закрыт или изменился. Выбери другой.');
  }
  const groups = sides(v.dir).flatMap((d) => debtGroups(d, work));
  if (!groups.length) throw Error('Открытых долгов тут нет. Сними галочку или запиши новый долг.');
  let found = v.who ? byName(groups, v.who) : [];
  if (!found.length && v.dir === 'rent' && (!v.who || RENTAL.test(norm(v.who))))
    found = groups.filter((g) => g.entries[0][1].dir === 'rent');
  if (!found.length && !v.who)
    found = v.n ? groups.filter((g) => g.entries.some(([, x]) => about(x, v.n))) : groups;
  if (!found.length)
    throw Error(
      v.who
        ? `Не нашёл открытый долг: ${v.who}. Выбери из списка или сними галочку.`
        : 'Не понял, какой это долг. Выбери из списка.',
    );
  if (found.length > 1) {
    const sameCur = found.filter((g) => pickCurrency(v.cur, g.totals));
    if (v.cur && sameCur.length) found = sameCur;
  }
  if (found.length > 1)
    throw Error(
      v.who || v.n
        ? `Подходят несколько: ${found.map((g) => `${g.name} (${side(g)})`).join(', ')}. Выбери нужный.`
        : 'Не понял, чей это долг. Выбери из списка.',
    );
  const g = found[0];
  let entries = g.entries;
  if (entries.length > 1 && v.n) {
    const hit = entries.filter(([, x]) => about(x, v.n));
    if (hit.length === 1) entries = hit;
    else if (!hit.length) throw Error(`У «${g.name}» несколько долгов, «${v.n}» среди них нет. Выбери нужный.`);
  }
  if (single && entries.length > 1) throw Error(`У «${g.name}» несколько долгов. Выбери, какой.`);
  return { value: entries.length === 1 ? entries[0][0] : key(g), entries, name: g.name };
}
function pickCurrency(cur, totals) {
  const have = Object.keys(totals).filter((c) => totals[c] > 0),
    fit =
      cur === 'rubles' ? have.filter((c) => c === 'BYN' || c === 'RUB') : cur ? have.filter((c) => c === cur) : have;
  return fit.length === 1 ? fit[0] : '';
}

/* ---------- расчёт: каждая запись видит результат предыдущих */
const STEPS = {
  debt(a, r, work, i) {
    const v = a.v,
      who = v.who.trim(),
      amount = parseAmount(v.sum),
      paid = parseAmount(v.paid || '');
    r.title = who;
    r.line('Кто кому', MD[v.dir]?.h);
    if (amount > 0) r.line('Сумма', formatAmount(amount, v.cur));
    if (paid > 0) r.line(MD[v.dir]?.paid || 'Уже отдали', formatAmount(paid, v.cur));
    r.line('Дата', v.due ? dayText(v.due) : 'нет');
    if (v.n.trim()) r.line('За что', v.n.trim());
    if (v.p) r.line('Проект', projectsById[v.p]?.name);
    if (!who) throw Error('Напиши, кто или кому.');
    if (!MD[v.dir]) throw Error('Выбери, кто кому должен.');
    if (!(amount > 0)) throw Error('Укажи сумму больше нуля.');
    if (!Object.hasOwn(CUR, v.cur)) throw Error('Выбери валюту.');
    if (!(paid >= 0)) throw Error('Сколько уже отдали: нужно число.');
    if (paid > amount) throw Error('Отдали больше, чем сумма долга.');
    if (a.guess) r.warn.push(`${who}: валюту ты не уточнил, поставил ${v.cur}.`);
    if (
      Object.values(work).some(
        (y) => !y.done && y.dir === v.dir && norm(y.t) === norm(who) && y.cur === v.cur && rest(y) === amount,
      )
    )
      r.warn.push(`${who}: такой же долг на ${formatAmount(amount, v.cur)} уже есть. Проверь, не повтор ли это.`);
    a.id ??= 'd' + Date.now().toString(36) + i;
    const x = {
      t: who,
      dir: v.dir,
      sum: amount,
      cur: v.cur,
      due: v.due,
      p: v.p,
      n: v.n.trim(),
      o: Math.max(0, ...Object.values(work).map((y) => y.o || 0)) + 1,
    };
    r.done = 'Записал: ' + who;
    return [[a.id, paid > 0 ? recordPayment(x, paid, iso(new Date())) : withHistory(x, [])]];
  },
  payment(a, r, work) {
    const v = a.v;
    r.title = v.who || v.n;
    r.fact(v.dir ? (v.dir === 'in' ? 'Мне вернули' : 'Я отдал') : '');
    if (parseAmount(v.sum) > 0) r.line('Сумма', v.cur === 'rubles' ? v.sum + ' руб.' : formatAmount(parseAmount(v.sum), v.cur));
    const t = findTarget(a, work),
      first = t.entries[0][1],
      totals = {};
    for (const [, x] of t.entries) totals[x.cur] = (totals[x.cur] || 0) + Math.round(rest(x) * 100);
    for (const c in totals) totals[c] /= 100;
    Object.assign(r, { target: t.value, title: t.name, currencies: Object.keys(totals), lines: [] });
    r.fact(first.dir === 'in' ? 'Мне вернули' : 'Я отдал');
    const cur = pickCurrency(v.cur, totals);
    r.cur = cur;
    if (!cur) {
      const said = v.cur === 'rubles' ? 'рублях' : v.cur;
      throw Error(
        v.cur && !Object.hasOwn(totals, v.cur) && !(v.cur === 'rubles' && (totals.BYN || totals.RUB))
          ? `Оплата в ${said}, а долг в ${Object.keys(totals).join(' и ')}. Проверь сумму и валюту.`
          : `Выбери валюту, остаток ${formatTotals(totals)}.`,
      );
    }
    const total = totals[cur],
      amount = v.all ? total : parseAmount(v.sum),
      text = (n) => formatAmount(n, cur);
    if (v.all) r.sum = String(total).replace('.', ',');
    if (!(amount > 0)) throw Error(`Укажи сумму. Остаток ${text(total)}.`);
    r.line('Сумма', text(amount) + (amount < total ? ` из ${text(total)}` : ', весь остаток'));
    if (amount > total) throw Error(`Это больше остатка: ${text(total)}.`);
    if (t.entries.length === 1) {
      const d = debtDescription(first).filter(Boolean).join(' · ');
      if (d && d !== 'Без проекта') r.line('За что', d);
    }
    checkPaymentDate(v.date);
    const parts = allocatePayment(t.entries, cur, amount);
    if (t.entries.length > 1)
      for (const p of parts)
        r.line(
          debtDescription(p.x).filter(Boolean).join(' · '),
          text(p.amount) + (p.remaining ? `, останется ${text(p.remaining)}` : ', закроется'),
        );
    r.line('Дата расчёта', dayText(v.date));
    const left = Math.round((total - amount) * 100) / 100;
    r.line('После оплаты', left ? 'останется ' + text(left) : 'долг закроется');
    r.info = left ? 'После оплаты останется ' + text(left) + '.' : 'После оплаты долг закроется.';
    r.warn.push(...nameNote(v, t));
    r.done = (first.dir === 'in' ? 'Получил ' : 'Отдал ') + text(amount) + ' · ' + t.name;
    const batch = paymentId();
    return parts.map((p) => [p.id, recordPayment(p.x, p.amount, v.date, batch, amount)]);
  },
  change(a, r, work) {
    const v = a.v;
    r.title = v.who || v.n;
    if (v.due) r.line('Дата', dayText(v.due));
    const t = findTarget(a, work, true),
      [id, x] = t.entries[0],
      amount = v.sum.trim() ? parseAmount(v.sum) : x.sum,
      due = v.due ?? (x.due || '');
    Object.assign(r, { target: t.value, title: t.name, lines: [], now: { sum: x.sum, due } });
    r.fact(MD[x.dir].h);
    if (!(amount > 0)) throw Error('Укажи сумму больше нуля.');
    if (v.cur && !pickCurrency(v.cur, { [x.cur]: 1 }))
      throw Error(`Этот долг записан в ${x.cur}. Валюту можно поменять, если открыть сам долг.`);
    if (amount !== x.sum) r.line('Сумма', formatAmount(amount, x.cur), formatAmount(x.sum, x.cur));
    if (due !== (x.due || '')) r.line('Дата', due ? dayText(due) : 'нет', x.due ? dayText(x.due) : 'нет');
    if (!r.lines.length) {
      r.empty = true;
      return [];
    }
    r.warn.push(...nameNote(v, t));
    r.done = 'Сохранено: ' + t.name;
    return [[id, withHistory({ ...x, sum: amount, due }, paymentHistory(x))]];
  },
  delete(a, r, work) {
    r.title = a.v.who || a.v.n;
    const t = findTarget(a, work, true),
      [id, x] = t.entries[0];
    Object.assign(r, { target: t.value, title: t.name });
    r.fact(MD[x.dir].h);
    r.line('Остаток', formatAmount(rest(x), x.cur));
    const d = debtDescription(x).filter(Boolean).join(' · ');
    if (d) r.line('За что', d);
    r.warn.push(...nameNote(a.v, t));
    if (x.dir === 'in' && x.paid > 0)
      r.warn.push(`${t.name}: из «Доходов» уйдёт ${formatAmount(x.paid, x.cur)}.`);
    r.done = 'Удалено: ' + t.name;
    return [[id, { del: true }]];
  },
};
const dayText = (d) => {
  const x = parseDay(d);
  return x.toLocaleDateString('ru-RU', {
    weekday: 'short',
    day: 'numeric',
    month: 'long',
    ...(x.getFullYear() === parseDay(today).getFullYear() ? {} : { year: 'numeric' }),
  });
};
/* имя совпало не буква в букву: показываем, кого взяли */
const nameNote = (v, t) =>
  !v.target && v.who && nameScore(v.who, t.name) < 3 && !RENTAL.test(norm(v.who))
    ? [`Услышал «${v.who}», взял долг «${t.name}».`]
    : [];

/* считает все записи по порядку. Результат для показа кладёт в a.r, изменения возвращает для сохранения */
export function runMoney(acts) {
  const work = { ...debtsById },
    changed = new Map(),
    warn = [];
  acts.forEach((a, i) => {
    const r = (a.r = {
      title: '',
      facts: [],
      lines: [],
      warn: [],
      err: '',
      work: { ...work },
      fact: (t) => t && (r.facts = [t]),
      line: (name, value, was) => r.lines.push([name, value, was]),
    });
    let next = [];
    try {
      next = STEPS[a.op](a, r, work, i);
    } catch (e) {
      r.err = e.message;
    }
    if (!a.on || r.err) return;
    warn.push(...r.warn);
    for (const [id, x] of next) {
      if (x.del) delete work[id];
      else work[id] = x;
      changed.set(id, x);
    }
  });
  return { changes: [...changed], warn: [...new Set(warn)] };
}
/* список для выбора долга в карточке */
export function targetOptions(work, single) {
  return ['in', 'out', 'rent']
    .map((d) => ({
      label: MD[d].h,
      options: debtGroups(d, work).flatMap((g) => {
        const each = g.entries.map(([id, x]) => [
          id,
          [
            g.name,
            g.entries.length > 1 && debtDescription(x).filter(Boolean).join(' · '),
            formatAmount(rest(x), x.cur),
          ]
            .filter(Boolean)
            .join(' · '),
        ]);
        return g.entries.length > 1 && !single
          ? [[key(g), `${g.name} · все долги · ${formatTotals(g.totals)}`], ...each]
          : each;
      }),
    }))
    .filter((g) => g.options.length);
}
export const moneyVersion = () => JSON.stringify([database.debts, database.projects]);

/* ответ на «сколько мне должен…» считаем здесь, суммы никуда не уходят */
function balance(dir, who) {
  const say = (g) => (g.entries[0][1].dir === 'in' ? 'тебе должны ' : 'ты должен ') + formatTotals(g.totals);
  const groups = sides(dir).flatMap((d) => debtGroups(d));
  if (who && !(dir === 'rent' && RENTAL.test(norm(who)))) {
    const found = byName(groups, who);
    return found.length ? found.map((g) => `${g.name}: ${say(g)}.`).join(' ') : `Открытых долгов с «${who}» нет.`;
  }
  const income = `Тебе должны ${formatTotals(debtTotals('in'))}.`,
    rent = debtTotals('rent'),
    outcome =
      `Ты должен ${formatTotals(debtTotals('out', 'rent'))}` +
      (Object.keys(rent).length ? `, из них ренталу ${formatTotals(rent)}.` : '.');
  if (dir === 'rent') return `Ренталу ты должен ${formatTotals(rent)}.`;
  return dir === 'in' ? income : dir === 'out' ? outcome : income + ' ' + outcome;
}
