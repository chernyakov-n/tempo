// Разговор во вкладке «Агент». С ключом Claude отвечает Claude, без него — бесплатная модель Cloudflare.
import { CHAT, CHATSCH } from '../js/assistant/prompt.js';

const CLAUDE = 'claude-opus-5-6',
  FREE = '@cf/openai/gpt-oss-120b';

/* без ключа в секрете лежит off */
export const claudeKey = (env) => (env.ANTHROPIC_API_KEY?.startsWith('sk-ant-') ? env.ANTHROPIC_API_KEY : '');
/* история приходит с телефона: чередуются пользователь и агент, последним говорит пользователь */
export const goodHistory = (list) =>
  Array.isArray(list) &&
  list.length % 2 === 1 &&
  list.length < 200 &&
  list.every((m, i) => m?.role === (i % 2 ? 'assistant' : 'user') && typeof m.content === 'string' && m.content.trim());

const stop = (why) => Object.assign(new Error(why), { why });
/* текст модели → ответ нужной формы */
function read(raw, model, usage) {
  let v = raw;
  if (typeof v === 'string')
    try {
      v = JSON.parse(v.slice(v.indexOf('{'), v.lastIndexOf('}') + 1));
    } catch {
      v = null;
    }
  if (!v || typeof v.say !== 'string' || !Array.isArray(v.options)) throw stop('unclear');
  return { mode: 'chat', answer: v, model, usage };
}

async function failure(r) {
  const e = (await r.json().catch(() => null))?.error || {},
    text = String(e.message || '');
  if (r.status === 402 || /credit balance|billing/i.test(text)) return stop('credit');
  if (r.status === 401 || r.status === 403) return stop('claude');
  if (r.status === 413 || /prompt is too long/i.test(text)) return stop('large');
  if (r.status === 429 || r.status >= 500) return stop('busy');
  return Object.assign(stop('model'), { schema: r.status === 400 && /schema|grammar|compil/i.test(text) });
}
/* ответ идёт потоком: пока Claude думает, соединение не обрывается по тишине */
async function* events(body) {
  const decoder = new TextDecoder();
  let rest = '';
  for await (const part of body) {
    rest += decoder.decode(part, { stream: true });
    const lines = rest.split('\n');
    rest = lines.pop();
    for (const line of lines) if (line.startsWith('data:')) yield JSON.parse(line.slice(5));
  }
}
async function claudeOnce(key, messages, schema) {
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'x-api-key': key,
      'anthropic-version': '2026-10-21',
      'anthropic-beta': 'server-side-fallback-2026-07-01',
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model: CLAUDE,
      max_tokens: 32000,
      stream: true,
      // фильтр изредка принимает обычный вопрос за опасный: тогда отвечает запасная модель Claude
      fallbacks: 'default',
      // инструкция и прежние реплики не меняются, повторно они стоят в двадцать раз дешевле
      cache_control: { type: 'ephemeral' },
      system: [
        {
          type: 'text',
          text: schema ? CHAT : CHAT + '\nСхема JSON: ' + JSON.stringify(CHATSCH),
          cache_control: { type: 'ephemeral' },
        },
      ],
      output_config: {
        effort: 'medium',
        ...(schema ? { format: { type: 'json_schema', schema: CHATSCH } } : {}),
      },
      messages,
    }),
  });
  if (!r.ok) throw await failure(r);
  let text = '',
    model = CLAUDE,
    end = '';
  const usage = {};
  for await (const e of events(r.body)) {
    if (e.type === 'message_start') {
      model = e.message?.model || model;
      Object.assign(usage, e.message?.usage);
    } else if (e.type === 'content_block_delta' && e.delta?.type === 'text_delta') text += e.delta.text;
    else if (e.type === 'message_delta') {
      end = e.delta?.stop_reason || end;
      Object.assign(usage, e.usage);
    } else if (e.type === 'error') throw stop('busy');
  }
  if (end === 'max_tokens') throw stop('long');
  if (end === 'refusal') throw stop('refusal');
  if (end !== 'end_turn') throw stop('unclear');
  return read(text, model, usage);
}
async function claude(key, messages) {
  try {
    return await claudeOnce(key, messages, true);
  } catch (e) {
    // схема не подошла: просим тот же JSON словами. Форма не удалась с первого раза: пробуем ещё раз
    if (e.schema) return claudeOnce(key, messages, false);
    if (e.why === 'unclear') return claudeOnce(key, messages, true);
    throw e;
  }
}
async function free(env, messages) {
  const run = (system, extra) =>
    env.AI.run(FREE, {
      messages: [{ role: 'system', content: system }, ...messages],
      max_tokens: 8000,
      temperature: 0.3,
      reasoning_effort: 'medium',
      ...extra,
    });
  const parse = (r) => {
    const c = r?.choices?.[0];
    if (c?.finish_reason === 'length') throw stop('long');
    return read(c?.message?.content ?? r?.response, 'gpt-oss-120b', r?.usage);
  };
  try {
    return parse(
      await run(CHAT, {
        response_format: { type: 'json_schema', json_schema: { name: 'chat', strict: true, schema: CHATSCH } },
      }),
    );
  } catch (e) {
    if (e.why ? e.why !== 'unclear' : !/5004|5006|invalid|schema/i.test(String(e.message))) throw e;
    return parse(await run(CHAT + '\nСхема JSON: ' + JSON.stringify(CHATSCH)));
  }
}

/* Думает до минуты и дольше. Телефон рвёт молчащее соединение, поэтому шлём пробелы, а в конце сам ответ:
   для JSON пробелы в начале ничего не значат. Код ответа уже ушёл, ошибка приходит внутри, полем error */
export function chat(env, messages, reason, headers) {
  const { readable, writable } = new TransformStream(),
    out = writable.getWriter(),
    bytes = new TextEncoder(),
    put = (s) => out.write(bytes.encode(s)).catch(() => {});
  const beat = setInterval(() => put(' '), 5000);
  const work = (async () => {
    let result;
    try {
      const key = claudeKey(env);
      result = key ? await claude(key, messages) : await free(env, messages);
    } catch (e) {
      result = { error: e.why || reason(e) || 'model' };
    }
    clearInterval(beat);
    await put(JSON.stringify(result));
    await out.close().catch(() => {});
  })();
  put(' ');
  return { response: new Response(readable, { headers: { ...headers, 'Content-Type': 'application/json' } }), work };
}
