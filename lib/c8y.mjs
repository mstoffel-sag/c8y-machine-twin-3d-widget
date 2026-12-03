// Tiny Cumulocity REST client for the repo's command-line tools (sim/program.mjs, cad/rig.mjs).
// Reads the session from the env vars that `eval $(c8y sessions set)` exports:
// C8Y_HOST plus C8Y_TOKEN, or C8Y_TENANT + C8Y_USER/C8Y_USERNAME + C8Y_PASSWORD.

export const HOST = (process.env.C8Y_HOST || '').replace(/\/$/, '');

function authHeader() {
  if (process.env.C8Y_TOKEN) return `Bearer ${process.env.C8Y_TOKEN}`;
  const user = process.env.C8Y_USER || process.env.C8Y_USERNAME;
  const pass = process.env.C8Y_PASSWORD;
  const tenant = process.env.C8Y_TENANT;
  if (!user || !pass) return null;
  const login = tenant && !user.includes('/') ? `${tenant}/${user}` : user;
  return `Basic ${Buffer.from(`${login}:${pass}`).toString('base64')}`;
}

/** JSON request; throws with the server's answer on errors. */
export async function c8y(method, path, body) {
  if (!HOST || !authHeader()) throw new Error('No Cumulocity session in env. Run: eval $(c8y sessions set)');
  const res = await fetch(`${HOST}${path}`, {
    method,
    headers: { Authorization: authHeader(), 'Content-Type': 'application/json', Accept: 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${await res.text()}`);
  return res.status === 204 ? {} : res.json();
}

/** Managed objects of one type that carry the fragment of the same name. */
export async function listByType(type) {
  const { managedObjects } = await c8y('GET', `/inventory/managedObjects?type=${type}&pageSize=2000`);
  return managedObjects.filter(m => m[type]);
}

/** Creates the object, or replaces it (fragment dropped first, so removed properties disappear). */
export async function upsert(type, id, name, content) {
  const body = { name, type, [type]: content };
  if (id) {
    await c8y('PUT', `/inventory/managedObjects/${id}`, { [type]: null });
    await c8y('PUT', `/inventory/managedObjects/${id}`, body);
    return id;
  }
  return (await c8y('POST', '/inventory/managedObjects', body)).id;
}
