import { $, esc, months, plural, shortDate, today } from '../core/common.js';
import { projectsById } from '../data/store.js';
import { debtTotals, formatAmount, formatTotals } from '../core/money.js';
import { incomeBy, incomeRows, incomeTotals } from '../core/income.js';

const monthName = (key) => (key ? months[+key.slice(5) - 1] : 'Без даты');
const same = (a, b) => a.trim().toLocaleLowerCase('ru-RU') === b.trim().toLocaleLowerCase('ru-RU');

/* за что пришли деньги: комментарий и проект, если он не повторяет заказчика */
export function incomeNote(x) {
  const project = projectsById[x.p]?.name || '';
  return [x.n?.trim(), project && !same(project, x.t) && project].filter(Boolean).join(' · ');
}
function row({ id, x, p }) {
  const cur = p.cur || x.cur,
    amount = formatAmount(p.amount, cur),
    part = !x.inc && p.amount < x.sum ? `часть от ${formatAmount(x.sum, x.cur)}` : '',
    meta = [shortDate(p.date), incomeNote(x), part].filter(Boolean).join(' · ');
  return `<button class="card income-row" data-income="${esc(id)}" data-payment="${esc(p.id)}" aria-label="Изменить: ${esc([x.t, amount, meta].join(', '))}">
      <span class="tx"><b>${esc(x.t)}</b><span class="meta">${esc(meta)}</span></span>
      <span class="ms">${esc(amount)}</span>
    </button>`;
}
function month({ key, rows, totals }, open) {
  return `<details class="debt-group" data-month="${key}"${open ? ' open' : ''}>
    <summary>
      <span class="debt-who"><strong>${monthName(key)}</strong>
        <span class="meta">${plural(rows.length, 'оплата', 'оплаты', 'оплат')}</span>
      </span>
      <span class="debt-totals">${Object.entries(totals)
        .map(([cur, amount]) => `<b>${esc(formatAmount(amount, cur))}</b>`)
        .join('')}</span>
    </summary>
    <div class="debt-in">${rows.map(row).join('')}</div>
  </details>`;
}
const tile = (name, totals) =>
  `<div class="mt ok"><span>${name}</span><b>${
    Object.entries(totals)
      .map(([cur, amount]) => esc(formatAmount(amount, cur)))
      .join('<br>') || '0'
  }</b></div>`;

export function renderIncome() {
  const shown = Array.from(document.querySelectorAll('#incomeList [data-month]')),
    state = new Map(shown.map((el) => [el.dataset.month, el.open]));
  const rows = incomeRows(),
    of = (start) => incomeTotals(rows.filter(({ p }) => p.date.startsWith(start))),
    waiting = formatTotals(debtTotals('in')),
    year = today.slice(0, 4);
  $('#incomeTop').innerHTML =
    tile(monthName(today.slice(0, 7)), of(today.slice(0, 7))) +
    tile(year + ' год', of(year)) +
    `<p class="hint">${waiting === '0' ? '' : `Ещё должны: ${esc(waiting)}. `}Оплаты из «Мне должны» попадают сюда сами.</p>`;
  const years = incomeBy(rows, 4),
    several = years.filter(({ key }) => key).length > 1;
  let first = true;
  $('#incomeList').innerHTML =
    years
      .map(({ key, rows, totals }) => {
        const list = incomeBy(rows, 7)
          .map((group) => {
            // сначала раскрыт последний месяц, дальше — как оставили; новый месяц сразу виден
            const open = state.get(group.key) ?? (first || state.size > 0);
            first = false;
            return month(group, open);
          })
          .join('');
        const title = key && (several || key !== year);
        return `<div class="mb">${title ? `<div class="mh"><h3>${key}</h3><b>${esc(formatTotals(totals))}</b></div>` : ''}${list}</div>`;
      })
      .join('') || '<p class="empty">Доходов пока нет. Добавь первый кнопкой «+».</p>';
}
