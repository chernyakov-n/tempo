import { renderCommandBar, runAgent } from './preview.js';
import { localRun } from './local.js';
import { $ } from '../core/common.js';
import { nativeBridge, notifyNative } from '../data/store.js';
import { agentEnabled, voiceKey } from './groq.js';
import { setCommand, setDictating } from '../ui/command.js';
import { startMeter, stopMeter, feedLevel, meterStream } from './meter.js';

/* голос: Whisper по ключу OpenAI, иначе встроенное распознавание */
let rec = null,
  mr = null,
  chunks = [],
  srec = null;
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
function micUI() {
  renderCommandBar();
  $('#mic').hidden =
    !nativeBridge && !(voiceKey() && navigator.mediaDevices?.getUserMedia && window.MediaRecorder) && !SR;
}
/* open — поле остаётся раскрытым, пока запись расшифровывается */
function micOn(on, open = on) {
  $('#mic').classList.toggle('on', on);
  setDictating(open);
  if (on) startMeter();
  else stopMeter();
}
let vbase = '',
  vmute = false;
window.__voice = (ev, t) => {
  if (ev === 'level') {
    if (rec === 'native') feedLevel(t);
    return;
  }
  if (vmute) {
    if (ev === 'final' || ev === 'error') {
      vmute = false;
      rec = null;
      micOn(false);
    }
    return;
  }
  const putItem = () => {
    if (t) setCommand([vbase, t].filter(Boolean).join(' '));
  };
  if (ev === 'partial') {
    putItem();
    return;
  }
  if (ev === 'busy') {
    micOn(false, true);
    $('#qs').textContent = 'Расшифровываю…';
    return;
  }
  rec = null;
  micOn(false);
  if (ev === 'final') {
    putItem();
    $('#qs').textContent = t
      ? 'Готово. Нажми «' + $('#qb').textContent + '».'
      : 'Ничего не расслышал, попробуй ещё раз.';
  } else $('#qs').textContent = t;
};
/* Chrome на компьютере умеет распознавать и мерить громкость сразу. Safari и телефоны могут
   отдать микрофон только кому-то одному, поэтому там кружок просто дышит */
async function hearLevel() {
  const session = srec;
  if (!navigator.mediaDevices?.getUserMedia || !window.chrome) return;
  if (!matchMedia('(hover:hover) and (pointer:fine)').matches) return;
  try {
    const st = await navigator.mediaDevices.getUserMedia({ audio: true });
    if (srec === session && rec === 'sr') meterStream(st, true);
    else st.getTracks().forEach((t) => t.stop());
  } catch (e) {}
}
function stopVoice() {
  if (rec === 'native') {
    notifyNative({ t: 'voice', on: false });
    return;
  }
  if (mr && mr.state === 'recording') mr.stop();
  if (srec)
    try {
      srec.stop();
    } catch (e) {}
}
$('#mic').addEventListener('click', async () => {
  if (rec) {
    stopVoice();
    return;
  }
  const key = voiceKey();
  if (nativeBridge) {
    rec = 'native';
    vbase = $('#qi').value.trim();
    micOn(true);
    $('#qs').textContent = 'Говори… нажми ещё раз, чтобы закончить.';
    notifyNative({ t: 'voice', on: true, key });
    return;
  }
  if (key && navigator.mediaDevices?.getUserMedia && window.MediaRecorder) {
    try {
      const st = await navigator.mediaDevices.getUserMedia({ audio: true });
      chunks = [];
      mr = new MediaRecorder(st);
      rec = 'whisper';
      micOn(true);
      meterStream(st);
      $('#qs').textContent = 'Говори… нажми ещё раз, чтобы закончить.';
      mr.ondataavailable = (ev) => {
        if (ev.data.size) chunks.push(ev.data);
      };
      mr.onstop = async () => {
        st.getTracks().forEach((t) => t.stop());
        rec = null;
        micOn(false, true);
        const type = mr.mimeType || 'audio/mp4',
          blob = new Blob(chunks, { type }),
          ext = type.includes('webm') ? 'webm' : type.includes('ogg') ? 'ogg' : 'm4a';
        $('#qs').textContent = 'Whisper расшифровывает…';
        try {
          const fd = new FormData();
          fd.append('file', blob, 'voice.' + ext);
          const groq = key.startsWith('gsk_');
          fd.append('model', groq ? 'whisper-large-v3-turbo' : 'whisper-1');
          fd.append('language', 'ru');
          const r = await fetch(
            groq
              ? 'https://api.groq.com/openai/v1/audio/transcriptions'
              : 'https://api.openai.com/v1/audio/transcriptions',
            { method: 'POST', headers: { Authorization: 'Bearer ' + key }, body: fd },
          );
          if (!r.ok)
            throw new Error(
              r.status === 401
                ? 'ключ Whisper не подходит'
                : r.status === 429
                  ? 'лимит Groq на сейчас исчерпан, попробуй через минуту'
                  : 'Whisper ответил ' + r.status,
            );
          const j = await r.json();
          const t = (j.text || '').trim();
          setCommand([$('#qi').value.trim(), t].filter(Boolean).join(' '));
          $('#qs').textContent = t
            ? 'Готово. Нажми «' + $('#qb').textContent + '».'
            : 'Ничего не расслышал, попробуй ещё раз.';
        } catch (err) {
          $('#qs').textContent = 'Не получилось: ' + err.message;
        }
        if (!rec) setDictating(false);
      };
      mr.start();
    } catch (err) {
      rec = null;
      micOn(false);
      $('#qs').textContent = 'Нет доступа к микрофону. Разреши его в настройках браузера.';
    }
    return;
  }
  if (SR) {
    srec = new SR();
    srec.lang = 'ru-RU';
    srec.interimResults = true;
    srec.continuous = true;
    const base = $('#qi').value;
    let fin = '';
    srec.onresult = (ev) => {
      let tmp = '';
      for (let i = ev.resultIndex; i < ev.results.length; i++) {
        const r = ev.results[i];
        if (r.isFinal) fin += r[0].transcript;
        else tmp += r[0].transcript;
      }
      setCommand([base, fin + tmp].filter(Boolean).join(' '));
    };
    srec.onend = () => {
      rec = null;
      srec = null;
      micOn(false);
      $('#qs').textContent = 'Готово. Нажми «' + $('#qb').textContent + '».';
    };
    srec.onerror = (ev) => {
      $('#qs').textContent =
        ev.error === 'not-allowed' ? 'Микрофон не разрешён.' : 'Распознавание остановилось: ' + ev.error;
    };
    try {
      srec.start();
      rec = 'sr';
      micOn(true);
      hearLevel();
      $('#qs').textContent = 'Слушаю… нажми ещё раз, чтобы закончить.';
    } catch (e) {
      rec = null;
    }
  }
});

$('#qa').addEventListener('submit', (e) => {
  e.preventDefault();
  const nv = rec === 'native';
  if (rec) stopVoice();
  const text = $('#qi').value.trim();
  if (!text) return;
  vmute = nv;
  if (agentEnabled()) runAgent(text);
  else localRun(text);
});

export { micUI };
