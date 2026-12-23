/** Tags: names and colours a resource carries, made by anyone, renamed, recoloured and deleted by their maker or an admin. */
import type { TagColor } from '@vigil/shared';
import { TAG_COLORS } from '@vigil/shared';
import { read, write } from '../api.ts';
import { core } from '../core.ts';
import { json, newId } from '../db.ts';
import { HttpError } from '../users.ts';
import { recordWrite } from '../updates.ts';

/** a tag's changes are Core's own, as Settings › Tags lists them in its latest changes (Activity, never the audit log) */
const SYS = { type: 'System', id: '' } as const;

export function registerTags() {
  // ---------------------------------------------------------------- tags
  read('ListTags', () => core.db.all('SELECT * FROM tags ORDER BY name COLLATE NOCASE'));
  read('GetTag', (p: { tag: string }) => core.db.get('SELECT * FROM tags WHERE id = ? OR name = ?', p.tag, p.tag) ?? null);
  write('CreateTag', (p: { name: string; color?: TagColor }, ctx) => {
    const name = p.name?.trim();
    if (!name) throw new HttpError(400, { code: 'err.misc.aTagNeedsAName' });
    if (core.db.get('SELECT 1 FROM tags WHERE name = ?', name))
      throw new HttpError(409, { code: 'err.usersAdmin.nameExists', params: { name } });
    const color = TAG_COLORS.includes(p.color as TagColor) ? p.color : TAG_COLORS[Math.floor(Math.random() * TAG_COLORS.length)];
    const id = newId();
    core.db.run('INSERT INTO tags (id, name, owner, color) VALUES (?, ?, ?, ?)', id, name, ctx.user.id, color);
    recordWrite('CreateTag', SYS, ctx.user, `Created the tag ${name} (${color})`);
    return core.db.get('SELECT * FROM tags WHERE id = ?', id);
  });
  write('RenameTag', (p: { tag: string; name: string }, ctx) => {
    tagOwnerOrAdmin(p.tag, ctx.user);
    const t = core.db.get<{ id: string; name: string }>('SELECT * FROM tags WHERE id = ? OR name = ?', p.tag, p.tag);
    if (!t) throw new HttpError(404, { code: 'err.misc.noSuchTag' });
    const name = p.name?.trim();
    if (!name) throw new HttpError(400, { code: 'err.misc.aTagNeedsAName' });
    if (core.db.get('SELECT 1 FROM tags WHERE name = ? AND id != ?', name, t.id))
      throw new HttpError(409, { code: 'err.usersAdmin.nameExists', params: { name } });
    core.db.run('UPDATE tags SET name = ? WHERE id = ?', name, t.id);
    recordWrite('RenameTag', SYS, ctx.user, `Renamed the tag ${t.name} to ${name}`);
    return core.db.get('SELECT * FROM tags WHERE id = ?', t.id);
  });
  write('UpdateTagColor', (p: { tag: string; color: TagColor }, ctx) => {
    tagOwnerOrAdmin(p.tag, ctx.user);
    core.db.run('UPDATE tags SET color = ? WHERE id = ? OR name = ?', p.color, p.tag, p.tag);
    const t = core.db.get<{ name: string }>('SELECT * FROM tags WHERE id = ? OR name = ?', p.tag, p.tag);
    recordWrite('UpdateTagColor', SYS, ctx.user, `The tag ${t?.name ?? p.tag} is ${p.color} now`);
    return t;
  });
  write('DeleteTag', (p: { tag: string }, ctx) => {
    tagOwnerOrAdmin(p.tag, ctx.user);
    const t = core.db.get<{ id: string; name: string }>('SELECT * FROM tags WHERE id = ? OR name = ?', p.tag, p.tag);
    if (!t) throw new HttpError(404, { code: 'err.misc.noSuchTag' });
    let untagged = 0;
    core.db.tx(() => {
      core.db.run('DELETE FROM tags WHERE id = ?', t.id);
      for (const r of core.db.all<{ id: string; tags: string }>('SELECT id, tags FROM resources')) {
        const tags = json<string[]>(r.tags, []);
        if (tags.includes(t.id)) {
          core.db.run('UPDATE resources SET tags = ? WHERE id = ?', JSON.stringify(tags.filter((x) => x !== t.id)), r.id);
          untagged++;
        }
      }
    });
    recordWrite('DeleteTag', SYS, ctx.user, `Deleted the tag ${t.name}${untagged ? `, taken off ${untagged} resources` : ''}`);
    return t;
  });
}

function tagOwnerOrAdmin(idOrName: string, user: { id: string; admin: boolean }) {
  const t = core.db.get<{ owner: string }>('SELECT owner FROM tags WHERE id = ? OR name = ?', idOrName, idOrName);
  if (!t) throw new HttpError(404, { code: 'err.misc.noSuchTag' });
  if (!user.admin && t.owner !== user.id) throw new HttpError(403, { code: 'err.misc.onlyItsOwnerOrAnAdmin' });
}
