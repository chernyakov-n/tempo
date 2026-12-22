const b64e = (s) => {
  const b = new TextEncoder().encode(s);
  let r = '';
  for (let i = 0; i < b.length; i += 8192) r += String.fromCharCode(...b.subarray(i, i + 8192));
  return btoa(r);
};
const b64d = (s) =>
  new TextDecoder().decode(Uint8Array.from(atob(s.replace(/\s/g, '')), (c) => c.charCodeAt(0)));
async function gh(target, method, body) {
  const u =
    `https://api.github.com/repos/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}/contents/${encodeURIComponent(target.path)}` +
    (method === 'GET' ? '?ref=main' : '');
  const r = await fetch(u, {
    method,
    cache: 'no-store',
    headers: {
      Authorization: 'Bearer ' + target.token,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!r.ok) {
    const e = new Error(
      r.status === 401
        ? 'токен не подходит'
        : r.status === 404
          ? 'репозиторий или файл не найден'
          : r.status === 409 || r.status === 422
            ? 'конфликт'
            : 'GitHub ответил ' + r.status,
    );
    e.status = r.status;
    throw e;
  }
  return r.json();
}
function merge(a, b) {
  const o = {
    v: 1,
    meta: ((a.meta || {}).u || 0) >= ((b.meta || {}).u || 0) ? a.meta : b.meta,
    projects: {},
    items: {},
    debts: {},
  };
  for (const c of ['projects', 'items', 'debts']) {
    const A = a[c] || {},
      debtsById = b[c] || {};
    for (const id of new Set([...Object.keys(A), ...Object.keys(debtsById)])) {
      const x = A[id],
        y = debtsById[id];
      o[c][id] = !x ? y : !y ? x : mergeObj(x, y);
    }
  }
  return o;
}
function mergeObj(x, y) {
  const [n, o] = (x.u || 0) >= (y.u || 0) ? [x, y] : [y, x];
  if (n.del) return n;
  if (o.del) return n;
  const r = { ...o, ...n };
  delete r.del;
  return r;
}

export { gh, b64d, merge, b64e };
