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
/* меню открылось прямо под пальцем: пока его не отпустят, телефон не должен ничего в меню нажать или выделить */
const pressed = (on) => document.documentElement.classList.toggle('held', on);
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
  pressed(false);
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
    pressed(true);
    notifyNative({ t: 'haptic' });
    open();
  };
  hold = { run, at: e.timeStamp };
  timer = setTimeout(run, HOLD);
});
document.addEventListener('pointermove', (e) => {
  if (Math.hypot(e.clientX - x0, e.clientY - y0) > 10) stopHold();
});
document.addEventListener('pointercancel', () => {
  stopHold();
  pressed(false);
});
/* страница подвисла и таймер опоздал: судим по времени самих касаний */
document.addEventListener('pointerup', (e) => {
  if (hold && e.timeStamp - hold.at >= HOLD) hold.run();
  stopHold();
  pressed(false);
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

/* ---------- свайп: соседняя страница едет рядом с текущей, как в листалках самого телефона */
const START = 6, // px: дальше уже видно, вбок ведут или вниз
  GAP = 16, // просвет между страницами
  SETTLE = 400; // мс, за которые страница доезжает; после резкого взмаха быстрее
let swipe = null, // палец ведёт страницу
  settling = null; // страница доезжает сама: вызов сразу ставит её на место
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
/* пока страница едет, её нельзя перерисовывать: палец потеряет то, что держит */
export const swiping = () => !!(swipe?.on || settling);

/* el — что едет под пальцем, can() — можно ли сейчас листать, peek(1 | -1) — готовая соседняя страница,
   done(dir) — чем кончилось: 1 вперёд, -1 назад, 0 остались на месте */
export function onSwipe(el, can, peek, done) {
  const drag = (s, dx) => {
    const dir = dx < 0 ? 1 : -1;
    if (dx && !s.near[dir]) {
      const page = (s.near[dir] = peek(dir));
      page.className = 'peek';
      page.style.top = Math.max(0, scrollY) + 'px'; // соседняя страница открывается с начала
      page.style.left = `calc(${dir * 100}% + ${dir * GAP}px)`;
      el.append(page);
    }
    s.dx = dx;
    el.style.transform = `translateX(${dx}px)`;
  };
  /* speed — с какой скоростью (px/мс) палец отпустил страницу: с неё она и доезжает, без рывка */
  const settle = (s, dir, speed = 0) => {
    const to = -dir * (el.offsetWidth + GAP),
      way = Math.abs(to - s.dx) || 1,
      pull = Math.max(0, speed * Math.sign(to - s.dx)),
      ms = Math.round(Math.max(240, Math.min(SETTLE, (4 * way) / (pull || 1e-3)))),
      // наклон кривой в начале равен скорости пальца; медленно отпущенная страница всё же трогается сразу
      lift = Math.max(1.5, Math.min(4.5, (pull * ms) / way));
    let timer = 0;
    swipe = null;
    settling = () => {
      clearTimeout(timer);
      settling = null;
      el.classList.remove('settling');
      el.style.transform = el.style.transition = '';
      Object.values(s.near).forEach((page) => page.remove());
      done(dir);
    };
    if (calm()) return settling();
    // содержимое касаний не ловит: новое придётся на сам el и не потеряется, когда страница сменится
    el.classList.add('settling');
    el.style.transition = `transform ${ms}ms cubic-bezier(0.2, ${(lift * 0.2).toFixed(2)}, 0.36, 1)`;
    el.style.transform = `translateX(${to}px)`;
    timer = setTimeout(settling, ms + 20);
  };
  document.addEventListener('pointerdown', (e) => {
    if (!e.isPrimary) return; // второй палец листанию не мешает
    if (swipe?.on) settle(swipe, 0);
    settling?.();
    swipe = null;
    if (e.pointerType === 'mouse' || busy(e) || e.target.closest?.('.dock') || !can()) return;
    swipe = { x: e.clientX, y: e.clientY, px: e.clientX, at: e.timeStamp, dx: 0, v: 0, near: {}, on: false };
  });
  document.addEventListener('pointermove', (e) => {
    const s = swipe;
    if (!s || !e.isPrimary) return;
    const dx = e.clientX - s.x,
      dy = e.clientY - s.y,
      ms = e.timeStamp - s.at;
    if (!s.on) {
      if (Math.hypot(dx, dy) < START) return;
      if (Math.abs(dx) <= Math.abs(dy)) {
        swipe = null; // это прокрутка
        return;
      }
      s.on = true;
      s.x += Math.sign(dx) * START; // страница трогается с места, а не прыгает к пальцу
      stopHold();
    }
    // скорость сглажена: последнее касание перед отпусканием часто короче остальных
    if (ms > 0) s.v = s.v * 0.4 + ((e.clientX - s.px) / ms) * 0.6;
    s.px = e.clientX;
    s.at = e.timeStamp;
    drag(s, e.clientX - s.x);
  });
  /* большой палец ведёт вбок по дуге. Без этого iPhone принимает её за прокрутку и отбирает жест на полпути */
  el.addEventListener('touchmove', (e) => swipe?.on && e.cancelable && e.preventDefault(), { passive: false });
  const drop = (e, cancelled) => {
    const s = swipe;
    if (!e.isPrimary) return;
    if (!s?.on) {
      swipe = null;
      return;
    }
    eat = true;
    // куда страница доехала бы сама с этой скоростью; палец перед отпусканием замер — скорости нет
    const speed = e.timeStamp - s.at > 80 ? 0 : s.v,
      reach = s.dx + speed * 200,
      far = Math.abs(reach) > el.offsetWidth * 0.33 && reach * s.dx > 0;
    settle(s, cancelled || !far ? 0 : s.dx < 0 ? 1 : -1, speed);
  };
  document.addEventListener('pointerup', (e) => drop(e, false));
  document.addEventListener('pointercancel', (e) => drop(e, true));
}
