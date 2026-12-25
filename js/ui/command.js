// Строка команды: растёт вместе с текстом, чтобы всё надиктованное было видно, и сжимается, когда пусто.
import { $ } from '../core/common.js';

const bar = $('#cmd'),
  box = $('#qa'),
  field = $('#qi'),
  grow = $('#qg'),
  ONE_LINE = 50;
let wide = false,
  voice = '',
  status = '',
  motion = null;

function fit(from = bar.offsetHeight) {
  motion?.cancel();
  motion = null;
  // невидимый двойник текста задаёт высоту поля, см. .grow в app.css
  grow.setAttribute('data-t', field.value);
  box.classList.toggle('has', !!field.value.trim());
  if (!field.value) wide = false;
  else if (!wide && !voice) {
    // не влезло в одну строку: текст занимает всю ширину, кнопки уходят под него
    box.classList.toggle('wide', false);
    wide = grow.offsetHeight > ONE_LINE;
  }
  box.classList.toggle('wide', wide && !voice);
  // короткий текст листать некуда: палец на нём не должен двигать страницу
  grow.classList.toggle('still', field.scrollHeight <= field.clientHeight + 1);
  const to = bar.offsetHeight;
  if (Math.abs(to - from) > 1 && !matchMedia('(prefers-reduced-motion: reduce)').matches)
    motion = bar.animate(
      [
        { height: from + 'px', overflow: 'clip' },
        { height: to + 'px', overflow: 'clip' },
      ],
      { duration: 220, easing: 'cubic-bezier(0.32, 0.72, 0, 1)' },
    );
}
export function setCommand(text) {
  field.value = text;
  if (!text && voice) setVoice(''); // фраза ушла, полоса больше не нужна
  else fit();
  field.scrollTop = field.scrollHeight;
}
/* диктовка: строка превращается в полосу. rec — идёт запись, busy — расшифровка, done — текст можно проверить,
   поправить и отправить, '' — обычная строка. text — что написать сверху полосы */
export const voiceMode = () => voice;
export function setVoice(next, text) {
  const from = bar.offsetHeight,
    line = $('#qs');
  if (text !== undefined) line.textContent = status = text;
  else if (!next && line.textContent === status) line.textContent = '';
  voice = next;
  if (next) wide = false;
  bar.classList.toggle('band', !!next);
  for (const name of ['rec', 'busy']) bar.classList.toggle(name, next === name);
  $('#vt').textContent = next === 'rec' ? 'Стоп' : 'Ещё';
  // на компьютере полоса лежит поверх дня: закрываем без движения (NaN), иначе страница подпрыгнет
  fit(!next && matchMedia('(min-width: 900px)').matches ? NaN : from);
  field.scrollTop = field.scrollHeight;
}
field.addEventListener('input', () => fit());
field.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
  e.preventDefault();
  box.requestSubmit();
});
window.addEventListener('resize', () => fit());
/* строка команды стоит внизу экрана. Поднимаем её, только когда в ней открыта клавиатура: оттяжка страницы
   пальцем тоже меняет visualViewport, и раньше из-за этого панель уезжала вверх вместе с вкладками */
const screen = window.visualViewport,
  lift = () => {
    const hidden = innerHeight - screen.height - Math.max(0, screen.offsetTop),
      open = document.activeElement === field && hidden > 100;
    document.documentElement.style.setProperty('--kb', (open ? Math.round(hidden) : 0) + 'px');
  };
screen?.addEventListener('resize', lift);
screen?.addEventListener('scroll', lift);
field.addEventListener('focus', () => screen && lift());
field.addEventListener('blur', () => screen && lift());
