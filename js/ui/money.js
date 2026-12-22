import { parseDay, today, esc, num, shortDate, $ } from '../core/common.js';
import { projectsById, debtsById } from '../data/store.js';
import { formatAmount, rest, debtTotals, MD, formatTotals, openDebts } from '../core/money.js';

function debtCard(id, x) {
  const m = [],
    n = x.due ? Math.round((parseDay(today) - parseDay(x.due)) / 864e5) : 0;
  if (x.n) m.push(esc(x.n));
  if (projectsById[x.p]) m.push(esc(projectsById[x.p].name));
  if (!x.done && num(x.paid))
    m.push(
      `${x.dir === 'in' ? 'вернули' : 'отдал'} ${formatAmount(num(x.paid), x.cur)} из ${formatAmount(num(x.sum), x.cur)}`,
    );
  const late = x.due && !x.done && n >= 0;
  if (x.due && !late) m.push('до ' + esc(shortDate(x.due)));
  return `<div class="card${x.done ? ' done' : ''}" style="--c:${x.dir === 'in' ? 'var(--ok)' : 'var(--over)'}" data-mid="${esc(id)}"><div class="it"><button class="ck" data-mck aria-label="${x.done ? 'Вернуть в список' : 'Закрыть долг'}: ${esc(x.t)}"><span></span></button><button class="tx" data-med><b>${esc(x.t)}</b><span class="meta">${m.join(' · ')}${late ? `<span class="tag red">${n ? `просрочено ${n} дн.` : 'срок сегодня'}</span>` : ''}</span></button><span class="h ms">${esc(formatAmount(x.done ? num(x.sum) : rest(x), x.cur))}</span></div></div>`;
}
function renderMoney() {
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
        .filter((x) => x.dir === 'in')
        .map((x) => x.p),
    ),
    un = Object.entries(projectsById).filter(
      ([k, p]) => ['unpaid', 'half'].includes(p.money) && !['lead', 'arch'].includes(p.st) && !has.has(k),
    );
  $('#mlist').innerHTML = ['in', 'out', 'rent']
    .map((d) => {
      const l = openDebts(d);
      return `<div class="mb"><div class="mh"><h3>${MD[d].h}</h3>${l.length ? `<b>${esc(formatTotals(debtTotals(d)))}</b>` : ''}</div>${l.map(([k, x]) => debtCard(k, x)).join('') || `<p class="empty">${MD[d].none}</p>`}${d === 'in' && un.length ? `<details class="md"><summary>Проекты не оплачены, суммы нет: ${un.length}</summary>${un.map(([k, p]) => `<button class="mini" data-mp="${esc(k)}"><span>${esc(p.name)}${p.money === 'half' ? ' · есть предоплата' : ''}</span><small>указать сумму</small></button>`).join('')}</details>` : ''}</div>`;
    })
    .join('');
  const dn = Object.entries(debtsById)
    .filter(([, x]) => x.done)
    .sort((a, b) => (b[1].u || 0) - (a[1].u || 0));
  $('#mdone').innerHTML = dn.length
    ? `<details class="md"><summary>Закрытые: ${dn.length}</summary>${dn.map(([k, x]) => debtCard(k, x)).join('')}</details>`
    : '';
}

export { renderMoney };
