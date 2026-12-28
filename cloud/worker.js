// Облачная часть агента «Темпа»: пароль → модель Cloudflare → JSON с правками.
// Ничего не хранит и не пишет в журнал. Сами правки проверяет и показывает приложение.
import { MODES } from '../js/assistant/prompt.js';
import { chat, claudeKey, geminiKey, goodHistory } from './chat.js';

const MODEL = '@cf/openai/gpt-oss-120b';
const MAX = 80000, // символов во всём запросе
  MAX_CHAT = 240000; // в разговоре едет вся переписка

const headers = {
  'Access-Control-Allow-Origin': '*', // доступ закрыт паролем, куки не используются
  'Access-Control-Allow-Headers': 'Authorization, Content-Type',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Max-Age': '86400',
  'Cache-Control': 'no-store',
};
const send = (body, status = 200) => Response.json(body, { status, headers });
const fail = (error, status) => send({ error }, status);

/* сравнение без подсказок по времени: сверяем отпечатки одинаковой длины */
async function same(a, b) {
  const hash = async (s) =>
    new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
  const [x, y] = await Promise.all([hash(a), hash(b)]);
  return x.reduce((d, v, i) => d | (v ^ y[i]), 0) === 0;
}

/* у моделей Cloudflare разные обёртки ответа */
function answer(r) {
  const h = r?.choices?.[0];
  if (h?.finish_reason === 'length') return { long: true };
  let v = h?.message?.content ?? r?.response;
  if (typeof v === 'string') {
    const from = v.indexOf('{'),
      to = v.lastIndexOf('}');
    try {
      v = JSON.parse(v.slice(from, to + 1));
    } catch {
      v = null;
    }
  }
  return v && typeof v === 'object' && Array.isArray(v.ops) ? { plan: v, usage: r.usage } : {};
}

async function ask(env, user, { system, schema, effort }) {
  const run = (text, extra) =>
    env.AI.run(MODEL, {
      messages: [
        { role: 'system', content: text },
        { role: 'user', content: user },
      ],
      max_tokens: 4000,
      temperature: 0.2,
      reasoning_effort: effort, // быстрее в разы, на коротких командах качества хватает
      ...extra,
    });
  let first;
  try {
    first = answer(
      await run(system, {
        response_format: { type: 'json_schema', json_schema: { name: 'plan', strict: true, schema } },
      }),
    );
  } catch (e) {
    if (reason(e)) throw e;
    first = {};
  }
  if (first.plan || first.long) return first;
  // схему модель не приняла: повторяем, описав её словами
  const second = answer(await run(system + '\nСхема JSON: ' + JSON.stringify(schema)));
  return { ...second, usage: { ...second.usage, retry: true } };
}
/* ошибки, при которых повтор не поможет */
function reason(e) {
  const m = String(e?.message || e);
  if (/3036|daily free allocation/i.test(m)) return 'limit';
  if (/3040|3007|3008|capacity|timeout/i.test(m)) return 'busy';
  if (/3006|too large/i.test(m)) return 'large';
  return '';
}

export default {
  async fetch(request, env, ctx) {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
    const ip = request.headers.get('CF-Connecting-IP') || 'none';
    if (env.LIMIT && !(await env.LIMIT.limit({ key: ip })).success) return fail('often', 429);
    if (!env.AGENT_KEY) return fail('setup', 503);
    const key = (request.headers.get('Authorization') || '').replace(/^Bearer /, '');
    if (!(await same(key, env.AGENT_KEY))) return fail('key', 401);
    if (request.method === 'GET') return send({ ok: true, chat: claudeKey(env) ? 'claude' : geminiKey(env) ? 'gemini' : 'free' });
    if (request.method !== 'POST') return fail('method', 405);

    const raw = await request.text();
    if (raw.length > MAX_CHAT) return fail('large', 413);
    let body;
    try {
      body = JSON.parse(raw);
    } catch {}
    if (body?.mode === 'chat') {
      if (!goodHistory(body.messages)) return fail('request', 400);
      const { response, work } = chat(env, body.messages, reason, headers);
      ctx?.waitUntil(work);
      return response;
    }
    if (raw.length > MAX) return fail('large', 413);
    if (typeof body?.text !== 'string' || !body.text.trim() || typeof body.context !== 'string')
      return fail('request', 400);
    // старые версии приложения раздел не присылают, они умеют только задачи
    const mode = body.mode ?? 'tasks';
    if (!Object.hasOwn(MODES, mode)) return fail('request', 400);

    try {
      const r = await ask(env, body.context + '\n\nФраза пользователя: ' + body.text, MODES[mode]);
      if (r.long) return fail('long', 502);
      return r.plan ? send({ mode, reply: r.plan.reply, ops: r.plan.ops, usage: r.usage }) : fail('unclear', 502);
    } catch (e) {
      const why = reason(e);
      return fail(why || 'model', why === 'limit' || why === 'busy' ? 429 : why === 'large' ? 413 : 502);
    }
  },
};
