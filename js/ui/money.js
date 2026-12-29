import { parseDay, today, esc, num, shortDate, $ } from '../core/common.js';
import { projectsById, debtsById } from '../data/store.js';
import { formatAmount, rest, debtTotals, MD, formatTotals, debtGroups } from '../core/money.js';
import { paymentHistory } from '../core/payments.js';

function dueLabel(date) {
  if (!date) return '';
  const days = Math.round((parseDay(today) - parseDay(date)) / 864e5);
  if (days < 0) return 'до ' + esc(shortDate(date));
  return `<span class="tag red">${days ? `просрочено ${days} дн.` : 'срок сегодня'}</span>`;
}

function debtDescription(x) {
  const project = projectsById[x.p]?.name || '';
  const note = x.n?.trim() || '';
  if (x.done) return [x.t, [note, project].filter(Boolean).join(' · ')];
  // Конкретная работа иногда указана только в заметке к общему проекту.
  const normalize = (s) => s.trim().replace(/\s+/g, ' ').toLocaleLowerCase('ru-RU');
  if (!project || normalize(project) === normalize(x.t) || normalize(note).startsWith(normalize(project))) {
    return [note || project || 'Без проекта', ''];
  }
  return [project, note];
}

function debtCard(id, x) {
  const [title, note] = debtDescription(x);
  const m = note ? [esc(note)] : [];
  const history = paymentHistory(x);
  if (!x.done && num(x.paid))
    m.push(
      esc(
        `${x.dir === 'in' ? 'вернули' : 'отдал'} ${formatAmount(num(x.paid), x.cur)} из ${formatAmount(num(x.sum), x.cur)}`,
      ),
    );
  if (x.due) m.push(x.done ? 'до ' + esc(shortDate(x.due)) : dueLabel(x.due));
  if (history.length) m.push('История (' + history.length + ')');
  const amount = formatAmount(x.done ? num(x.sum) : rest(x), x.cur);
  const label = [x.t, x.done ? note : title, amount].filter(Boolean).join(', ');
  return `<div class="card${x.done ? ' done' : ''}" style="--c:${x.dir === 'in' ? 'var(--ok)' : 'var(--over)'}" data-mid="${esc(id)}">
    <div class="it">
      <button class="tx" data-med aria-label="Изменить долг и посмотреть историю: ${esc(label)}"><b>${esc(title)}</b>${m.length ? `<span class="meta">${m.join(' · ')}</span>` : ''}</button>
      <button class="debt-pay" data-mck aria-label="${x.done ? 'Вернуть в список' : 'Записать оплату'}: ${esc(label)}">
        <span class="h ms">${esc(amount)}</span><span>${x.done ? 'Вернуть' : 'Оплата'}</span>
      </button>
    </div>
  </div>`;
}

const debtCount = new Intl.PluralRules('ru');
function groupCard({ key, name, entries, totals }, expanded) {
  const count = entries.length;
  const word = { one: 'долг', few: 'долга', many: 'долгов' }[debtCount.select(count)];
  const due = dueLabel(entries[0][1].due);
  const amounts = Object.entries(totals)
    .map(([cur, amount]) => `<b>${esc(formatAmount(amount, cur))}</b>`)
    .join('');
  return `<details class="debt-group" data-group="${esc(key)}"${expanded.has(key) ? ' open' : ''}>
    <summary>
      <span class="debt-who"><strong>${esc(name)}</strong>
        <span class="meta">${count} ${word}${due ? ' · ' + due : ''}</span>
      </span>
      <span class="debt-totals">${amounts}</span>
    </summary>
    <div class="debt-in">${entries.map(([id, debt]) => debtCard(id, debt)).join('')}
    ${entries.length > 1 ? `<button class="btn pay-action" data-pay-group="${esc(key)}" data-dir="${entries[0][1].dir}">${entries[0][1].dir === 'in' ? 'Получил' : 'Отдал'} одной суммой</button>` : ''}
    </div>
  </details>`;
}
function renderMoney() {
  const expanded = new Set(
    Array.from(document.querySelectorAll('#v-money details[data-group][open]'), (el) => el.dataset.group),
  );
  const i = debtTotals('in'),
    o = debtTotals('out', 'rent'),
    r = debtTotals('rent'),
    bal = { ...i };
  for (const c in o) bal[c] = (bal[c] || 0) - o[c];
  const bt = Object.entries(bal)
    .filter(([, v]) => Math.abs(v) >= 0.005)
    .map(([c, v]) => (v > 0 ? '+' : '−') + formatAmount(Math.abs(v), c))
    .join(', ');
  $('#msum').innerHTML =
    `<div class="mt ok"><span>${MD.in.h}</span><b>${esc(formatTotals(i))}</b></div><div class="mt or"><span>Я должен всего</span><b>${esc(formatTotals(o))}</b>${Object.keys(r).length ? `<small>из них ренталу ${esc(formatTotals(r))}</small>` : ''}</div>${bt ? `<p class="hint">Когда все рассчитаются: ${esc(bt)}</p>` : ''}`;
  /* неоплаченные проекты, по которым сумма ещё не записана */
  const has = new Set(
      Object.values(debtsById)
        .filter((x) => x.dir === 'in' && !x.inc)
        .map((x) => x.p),
    ),
    un = Object.entries(projectsById).filter(
      ([k, p]) => ['unpaid', 'half'].includes(p.money) && !['lead', 'arch'].includes(p.st) && !has.has(k),
    );
  $('#mlist').innerHTML = ['in', 'out', 'rent']
    .map((d) => {
      const groups = debtGroups(d);
      const cards = groups.map((group) => groupCard(group, expanded)).join('');
      const total = groups.length ? `<b>${esc(formatTotals(debtTotals(d)))}</b>` : '';
      return `<div class="mb" data-direction="${d}">
        <div class="mh"><h3>${MD[d].h}</h3>${total}</div>
        ${cards || `<p class="empty">${MD[d].none}</p>`}
        ${d === 'in' && un.length ? `<details class="md" data-group="unpriced"${expanded.has('unpriced') ? ' open' : ''}><summary>Проекты не оплачены, суммы нет: ${un.length}</summary>${un.map(([k, p]) => `<button class="mini" data-mp="${esc(k)}"><span>${esc(p.name)}${p.money === 'half' ? ' · есть предоплата' : ''}</span><small>указать сумму</small></button>`).join('')}</details>` : ''}
      </div>`;
    })
    .join('');
  const dn = Object.entries(debtsById)
    .filter(([, x]) => x.done && !x.inc)
    .sort((a, b) => (b[1].u || 0) - (a[1].u || 0));
  $('#mdone').innerHTML = dn.length
    ? `<details class="md" data-group="closed"${expanded.has('closed') ? ' open' : ''}><summary>Закрытые: ${dn.length}</summary>${dn.map(([k, x]) => debtCard(k, x)).join('')}</details>`
    : '';
}

export { renderMoney, debtDescription };
