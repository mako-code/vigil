// A small client for Vigil's API, shared by the e2e scripts.
//   const v = await vigil('http://localhost:9182', 'admin', 'pw');    (a fresh Core: see first-admin.mjs)
//    await v.read('ListServers'); await v.run('ScanImage', {...})
// On a fresh Core the admin is claimed through first-admin.mjs (VIGIL_INIT_ADMIN_* on Core, or VIGIL_DATA_DIR /
// VIGIL_INITIAL_PASSWORD_FILE here so the initial-admin-password file is read).
import { signIn } from './first-admin.mjs';

export async function vigil(base, username, password, opts) {
  const { cookie } = await signIn(base, username, password, opts);
  const call = async (kind, type, params = {}) => {
    const res = await fetch(`${base}/api/v1/${type}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie, origin: base },
      body: JSON.stringify(params),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`${type}: ${res.status} ${text}`);
    return text ? JSON.parse(text) : null;
  };
  const v = {
    cookie,
    read: (t, p) => call('read', t, p),
    write: (t, p) => call('write', t, p),
    execute: (t, p) => call('execute', t, p),
    /** wait for an Update to finish */
    async wait(id, ms = 600_000) {
      const end = Date.now() + ms;
      for (;;) {
        const u = await call('read', 'GetRun', { id });
        if (u.status === 'Complete') return u;
        if (Date.now() > end) throw new Error(`update ${id} still running`);
        await new Promise((r) => setTimeout(r, 1000));
      }
    },
    async run(t, p, ms) {
      const u = await call('execute', t, p);
      return v.wait(u.id, ms);
    },
  };
  return v;
}
