// Живой микрофон: след голоса идёт по полосе записи, новые столбики приходят справа. Чем громче, тем выше.
// Громкость приходит в децибелах: с iPhone через мост, в браузере из потока микрофона.
import { $ } from '../core/common.js';

const FLOOR = -52,
  CEIL = -16,
  BARS = 44,
  STEP = 90; // мс на столбик
let quiet = FLOOR,
  target = 0,
  level = 0,
  fresh = 0,
  frame = 0,
  source = null,
  trace = [],
  peak = 0,
  drawn = 0,
  since = 0;

/* 0 — тишина, 1 — громкий голос. Шум комнаты подстраивается сам и за голос не считается */
export function loudness(db) {
  if (!Number.isFinite(db)) return 0;
  quiet += (db - quiet) * (db < quiet ? 0.3 : 0.01);
  quiet = Math.min(-38, Math.max(-62, quiet));
  const from = quiet + 6;
  return Math.min(1, Math.max(0, (db - from) / (CEIL - from)));
}
export function feedLevel(db) {
  target = loudness(Number(db));
  fresh = performance.now();
}
function draw(now) {
  if (source) source();
  if (now - fresh > 350) target = 0;
  // вверх быстро, вниз мягко — без дрожи
  level += (target - level) * (target > level ? 0.35 : 0.12);
  // в тишине след слегка дышит: видно, что запись идёт
  peak = Math.max(peak, 0.05 + 0.04 * Math.sin(now / 420) + level * 0.91);
  if (now - drawn >= STEP) {
    trace = [...trace.slice(1), peak];
    peak = 0;
    drawn = now;
    show(now);
  }
  frame = requestAnimationFrame(draw);
}
export const traceLine = (list) =>
  list
    .map((v, i) => {
      const h = Math.round(3 + v * 27);
      return `M${i * 8} ${(30 - h) / 2}h4v${h}h-4z`;
    })
    .join('');
function show(now) {
  const s = Math.max(0, Math.floor((now - since) / 1000));
  $('#vp').setAttribute('d', traceLine(trace));
  $('#vc').textContent = Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
}
export function startMeter() {
  stopMeter();
  quiet = FLOOR;
  trace = Array(BARS).fill(0);
  peak = drawn = 0;
  since = performance.now();
  show(since);
  frame = requestAnimationFrame(draw);
}
export function stopMeter() {
  cancelAnimationFrame(frame);
  if (source) source.close();
  source = null;
  target = level = 0;
}
/* браузер: громкость берём прямо из потока микрофона */
export function meterStream(stream, own) {
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return;
  const ctx = new Ctx(),
    node = ctx.createAnalyser(),
    data = new Float32Array(1024);
  node.fftSize = 1024;
  ctx.createMediaStreamSource(stream).connect(node);
  source = () => {
    node.getFloatTimeDomainData(data);
    let sum = 0;
    for (const v of data) sum += v * v;
    feedLevel(10 * Math.log10(sum / data.length + 1e-9));
  };
  source.close = () => {
    ctx.close().catch(() => {});
    if (own) stream.getTracks().forEach((t) => t.stop());
  };
}
