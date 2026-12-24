// Жесты: зажатие открывает меню, свайп вбок листает дни, недели и месяцы.
import { notifyNative } from '../data/store.js';

const HOLD = 420, // мс до меню
  busy = (e) => !!e.target.closest?.('.ov, input, textarea') || !!document.querySelector('.ov.on');

/* ---------- зажатие. На компьютере то же меню открывает правая кнопка мыши */
const holds = [];
let timer = 0,
  hold = null, // ждём, что палец задержится: { run, at }
  x0 = 0,
  y0 = 0,
  eat = false;
const stopHold = () => {
  clearTimeout(timer);
  hold = null;
};
export function onHold(selector, open) {
  holds.push([selector, open]);
}
/* ближайший к пальцу элемент с меню: задача внутри карточки проекта важнее самой карточки */
function held(e) {
  if (busy(e)) return null;
  for (let el = e.target; el?.matches; el = el.parentElement)
    for (const [selector, open] of holds) if (el.matches(selector)) return () => open(el);
  return null;
}
document.addEventListener('pointerdown', (e) => {
  stopHold();
  eat = false; // новое касание: прошлый жест его не гасит
  if (e.pointerType === 'mouse' || !e.isPrimary) return;
  const open = held(e);
  if (!open) return;
  x0 = e.clientX;
  y0 = e.clientY;
  const run = () => {
    stopHold();
    swipe = null;
    eat = true;
    notifyNative({ t: 'haptic' });
    open();
  };
  hold = { run, at: e.timeStamp };
  timer = setTimeout(run, HOLD);
});
document.addEventListener('pointermove', (e) => {
  if (Math.hypot(e.clientX - x0, e.clientY - y0) > 10) stopHold();
});
document.addEventListener('pointercancel', stopHold);
/* страница подвисла и таймер опоздал: судим по времени самих касаний */
document.addEventListener('pointerup', (e) => {
  if (hold && e.timeStamp - hold.at >= HOLD) hold.run();
  stopHold();
});
document.addEventListener('contextmenu', (e) => {
  const open = held(e);
  if (!open) {
    if (eat) e.preventDefault(); // меню уже открыто зажатием
    return;
  }
  e.preventDefault();
  stopHold();
  open();
});
/* «клик», который палец оставляет после зажатия или свайпа, не должен ничего нажать.
   На iPhone он приходит с опозданием, поэтому отменяем его сразу на touchend, а опоздавший гасим до следующего касания */
document.addEventListener('touchend', (e) => eat && e.cancelable && e.preventDefault(), { passive: false });
document.addEventListener(
  'click',
  (e) => {
    if (eat) {
      e.stopPropagation();
      e.preventDefault();
    }
    eat = false;
  },
  true,
);

/* ---------- свайп */
let swipe = null;
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
/* page() — что листаем (или null), move(1) — вперёд, move(-1) — назад */
export function onSwipe(page, move) {
  document.addEventListener('pointerdown', (e) => {
    swipe = null;
    if (e.pointerType === 'mouse' || !e.isPrimary || busy(e) || e.target.closest?.('.dock')) return;
    const el = page();
    if (el) swipe = { el, x: e.clientX, y: e.clientY, at: e.timeStamp, dx: 0, on: false };
  });
  document.addEventListener('pointermove', (e) => {
    if (!swipe) return;
    const dx = e.clientX - swipe.x,
      dy = e.clientY - swipe.y;
    if (!swipe.on) {
      if (Math.abs(dy) > 10 && Math.abs(dy) >= Math.abs(dx)) swipe = null;
      if (!swipe || Math.abs(dx) < 12 || Math.abs(dx) < Math.abs(dy) * 1.2) return;
      swipe.on = true;
      stopHold();
    }
    swipe.dx = dx;
    if (!calm()) swipe.el.style.transform = `translateX(${dx}px)`;
  });
  const drop = (e, cancelled) => {
    const s = swipe;
    swipe = null;
    if (!s?.on) return;
    eat = true;
    const far = Math.abs(s.dx),
      fast = far / Math.max(1, e.timeStamp - s.at) > 0.4;
    const dir = s.dx < 0 ? 1 : -1,
      from = `translateX(${s.dx}px)`;
    s.el.style.transform = '';
    if (cancelled || !(far > 90 || (fast && far > 30))) {
      if (!calm()) s.el.animate([{ transform: from }, { transform: 'none' }], { duration: 180, easing: 'ease-out' });
      return;
    }
    if (calm()) return move(dir);
    s.el.animate([{ transform: from }, { transform: `translateX(${-dir * innerWidth}px)` }], {
      duration: 130,
      easing: 'ease-in',
    });
    setTimeout(() => {
      if (page() !== s.el) return; // за это время открыли другую вкладку
      move(dir);
      s.el.animate(
        [
          { transform: `translateX(${dir * 70}px)`, opacity: 0 },
          { transform: 'none', opacity: 1 },
        ],
        { duration: 220, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' },
      );
    }, 120);
  };
  document.addEventListener('pointerup', (e) => drop(e, false));
  document.addEventListener('pointercancel', (e) => drop(e, true));
}
