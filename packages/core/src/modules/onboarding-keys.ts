/** Onboarding keys: what lets a new agent add its own server (admins). */
import type { OnboardingKey, ResourceTarget } from '@vigil/shared';
import { randomBytes } from 'node:crypto';
import { read, write } from '../api.ts';
import { hashOnboardingSecret } from '../agents.ts';
import { core } from '../core.ts';
import { json } from '../db.ts';
import { requireAdmin } from '../permissions.ts';
import { audit } from '../audit.ts';
import { recordWrite } from '../updates.ts';
import { HttpError } from '../users.ts';

const SYS: ResourceTarget = { type: 'System', id: '' };

type KeyDetails = Omit<OnboardingKey, 'id'>;

function keyDetails(data: string): KeyDetails {
  return json<KeyDetails>(data, {
    name: 'Onboarding key',
    enabled: false,
    expires: 0,
    onboarded: [],
    created_at: 0,
    tags: [],
    privileged: false,
    copy_settings_of: '',
  });
}

export function registerOnboardingKeys() {
  // ---------------------------------------------------------------- onboarding keys
  read('ListOnboardingKeys', (_p, ctx) => {
    requireAdmin(ctx.user);
    return core.db
      .all<{ id: string; data: string }>('SELECT id, data FROM onboarding_keys')
      .map((r) => ({ id: r.id, ...keyDetails(r.data) }));
  });
  write(
    'CreateOnboardingKey',
    (p: { name: string; expires?: number; tags?: string[]; privileged?: boolean; copy_settings_of?: string }, ctx) => {
      requireAdmin(ctx.user);
      const id = `ob${randomBytes(6).toString('hex')}`;
      const secret = randomBytes(24).toString('base64url');
      const data: KeyDetails = {
        name: p.name || 'Onboarding key',
        enabled: true,
        expires: p.expires ?? 0,
        onboarded: [],
        created_at: Date.now(),
        tags: p.tags ?? [],
        privileged: !!p.privileged,
        copy_settings_of: p.copy_settings_of ?? '',
      };
      core.db.run(
        'INSERT INTO onboarding_keys (id, secret_hash, data) VALUES (?, ?, ?)',
        id,
        hashOnboardingSecret(secret),
        JSON.stringify(data),
      );
      recordWrite(
        'CreateOnboardingKey',
        SYS,
        ctx.user,
        `Created onboarding key ${data.name}`,
        {},
        { target: { type: 'OnboardingKey', name: String(data.name ?? '') } },
      );
      return { id, key: `${id}.${secret}`, ...data };
    },
  );
  write(
    'UpdateOnboardingKey',
    (
      p: {
        id: string;
        enabled?: boolean;
        name?: string;
        expires?: number;
        tags?: string[];
        privileged?: boolean;
        copy_settings_of?: string;
      },
      ctx,
    ) => {
      requireAdmin(ctx.user);
      const r = core.db.get<{ data: string }>('SELECT data FROM onboarding_keys WHERE id = ?', p.id);
      if (!r) throw new HttpError(404, { code: 'err.usersAdmin.noSuchKey' });
      const { id, ...rest } = p;
      const data = {
        ...keyDetails(r.data),
        ...Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined)),
      };
      core.db.run('UPDATE onboarding_keys SET data = ? WHERE id = ?', JSON.stringify(data), id);
      return { id, ...data };
    },
  );
  write('DeleteOnboardingKey', (p: { id: string }, ctx) => {
    requireAdmin(ctx.user);
    const had = core.db.get<{ data: string }>('SELECT data FROM onboarding_keys WHERE id = ?', p.id);
    core.db.run('DELETE FROM onboarding_keys WHERE id = ?', p.id);
    if (had)
      audit({
        action: 'onboarding_key.deleted',
        actor: ctx.user,
        target: { type: 'OnboardingKey', id: p.id, name: json<{ name?: string }>(had.data, {}).name },
      });
    return { ok: true };
  });
}
