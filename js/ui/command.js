// Строка команды: растёт вместе с текстом, чтобы всё надиктованное было видно, и сжимается, когда пусто.
import { $ } from '../core/common.js';

const box = $('#qa'),
  field = $('#qi'),
  grow = $('#qg'),
  ONE_LINE = 50;
let wide = false,
  dictating = false,
  motion = null;

function fit() {
  const from = box.offsetHeight;
  motion?.cancel();
  motion = null;
  // невидимый двойник текста задаёт высоту поля, см. .grow в app.css
  grow.setAttribute('data-t', field.value);
  box.classList.toggle('has', !!field.value.trim());
  if (!field.value) wide = false;
  else if (!wide && !dictating) {
    // не влезло в одну строку: текст занимает всю ширину, кнопки уходят под него
    box.classList.toggle('wide', false);
    wide = grow.offsetHeight > ONE_LINE;
  }
  box.classList.toggle('wide', wide || dictating);
  const to = box.offsetHeight;
  if (Math.abs(to - from) > 1 && !matchMedia('(prefers-reduced-motion: reduce)').matches)
    motion = box.animate(
      [
        { height: from + 'px', overflow: 'clip' },
        { height: to + 'px', overflow: 'clip' },
      ],
      { duration: 220, easing: 'cubic-bezier(0.32, 0.72, 0, 1)' },
    );
}
export function setCommand(text) {
  field.value = text;
  fit();
  field.scrollTop = field.scrollHeight;
}
/* пока идёт диктовка, поле сразу открыто на несколько строк и микрофон не прыгает */
export function setDictating(on) {
  if (dictating === on) return;
  dictating = on;
  if (!on) wide = false;
  box.classList.toggle('rec', on);
  fit();
  field.scrollTop = field.scrollHeight;
}
field.addEventListener('input', fit);
field.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
  e.preventDefault();
  box.requestSubmit();
});
window.addEventListener('resize', fit);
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
