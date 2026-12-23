/**
 * "Make it a secret": a credential the save's leak scan found in an app's compose text or environment (or a
 * deployment's environment) becomes a secret, and the text gets `${{ secrets.NAME }}` in its place, in one write.
 *
 *   write MakeSecretFromFinding { target: { type, id }, field, line, col, rule, name }
 *
 * The value never crosses the API again: Core reads it from the text it saved, at the place the masked finding names,
 * and seals it into the secret store: in the resource's own secret environment and folder (`secret_path`), so the
 * `${{ secrets.NAME }}` it leaves behind finds it. It needs Manage on that name there (the `Secrets` grants) and Manage on the
 * resource. Where the environment is protected the value waits like any change, and the text names it already.
 */
import type { ResourceType } from '@vigil/shared';
import { replaceLeak, SECRET_NAME, secretKey } from '@vigil/shared';
import { write } from '../api.ts';
import { core } from '../core.ts';
import { leakFields, leakFindings, leakMatches, withoutLeaks } from '../leaks.ts';
import { require_, requireSecret } from '../permissions.ts';
import { getResource, updateConfig } from '../resources.ts';
import { envsWithValues, findSecret, submitChange, valueIn } from '../secret-store.ts';
import { secretContext, secretPlace } from '../secrets.ts';
import { recordWrite } from '../updates.ts';
import { HttpError } from '../users.ts';
import { sanitize, yamlFor } from './resources-api.ts';

export function registerLeaks() {
  write(
    'MakeSecretFromFinding',
    async (
      p: { target: { type: ResourceType; id: string }; field: string; line: number; col: number; rule: string; name: string },
      ctx,
    ) => {
      const type = p.target?.type;
      if (type !== 'App') throw new HttpError(400, { code: 'err.leaks.onlyApps' });
      const cur = getResource(type, String(p.target.id ?? ''));
      require_(ctx.user, { type, id: cur.id }, 'Manage');
      const name = String(p.name ?? '');
      if (!SECRET_NAME.test(name) || name.length > 120) throw new HttpError(400, { code: 'err.secrets.name' });
      // where this resource reads its secrets: its environment, its folder
      const place = secretPlace(cur.config, ctx.user);
      if (!place.env)
        throw new HttpError(400, {
          code: 'err.secrets.noEnvironment',
          params: { env: secretContext(cur.config as { secret_environment?: string }).env_missing ?? '' },
        });
      const key = secretKey(place.path, name);
      requireSecret(ctx.user, place.env, key, 'Manage');
      // the finding as the text saved now has it: the same place, the same rule (a text changed since is saved again first)
      const m = leakMatches(cur).find(
        (x) => x.field === p.field && x.line === Number(p.line) && x.col === Number(p.col) && x.rule === p.rule,
      );
      if (!m) throw new HttpError(409, { code: 'err.leaks.theTextChangedSaveAgain' });
      if (!m.can_fix) throw new HttpError(400, { code: 'err.leaks.thisOneIsMovedByHand' });
      // a name that has a value here already (in this folder, for this resource) is someone else's value
      const taken = findSecret(place.path, name);
      if (taken && valueIn(taken, secretContext(cur.config as { secret_environment?: string })))
        throw new HttpError(409, { code: 'err.usersAdmin.nameExists', params: { name } });
      // plain where it has a value in another environment: it becomes a secret there too
      if (taken && !taken.is_secret) for (const e of envsWithValues(taken)) requireSecret(ctx.user, e, key, 'Manage');
      const text = leakFields(cur).find((f) => f.field === m.field)!.text;
      const where = `${m.field === 'compose' ? 'the compose file' : 'the environment'} of ${type.toLowerCase()} ${cur.name}, line ${m.line}`;
      // the text first: a text that does not save (its saver may not use the name, a key's limits) makes no secret.
      // Then the secret, sealed under its environment's data key (secret-store.ts)
      const saved = await updateConfig(type, cur.id, { [m.field]: replaceLeak(text, m, name) }, ctx.user);
      let made: ReturnType<typeof submitChange>;
      try {
        made = submitChange({
          env: place.env,
          items: [{ path: place.path, name, value: m.value, is_secret: true, description: `From ${where}` }],
          user: ctx.user,
          source: 'api',
          comment: `Written out in ${where}`,
        });
      } catch (e) {
        // putting the text back is the best that can be done after the secret was refused (the refusal is the answer)
        await updateConfig(type, cur.id, { [m.field]: text }, ctx.user).catch(() => {});
        throw e;
      }
      core.db.checkpoint();
      // before and after without the value (withoutLeaks reads it from the text as it was)
      recordWrite(
        'MakeSecretFromFinding',
        { type, id: cur.id },
        ctx.user,
        `Made ${key} a secret in ${place.env.name}: it was written out in ${where}${made.status === 'pending' ? `. ${place.env.name} is protected: the value waits until the change is applied, and ${cur.name} does not deploy before` : ''}`,
        {
          prev_yaml: withoutLeaks(yamlFor(saved.prev), saved.prev),
          current_yaml: withoutLeaks(yamlFor(saved.resource), saved.prev, saved.resource),
        },
      );
      return {
        ok: true,
        name,
        key,
        env: place.env.slug,
        status: made.status,
        change_id: made.change?.id ?? null,
        resource: sanitize(saved.resource, ctx.user),
        leaks: leakFindings(saved.resource),
        leaks_fixable: secretPlace(saved.resource.config, ctx.user).may,
      };
    },
    {
      summary:
        "Make a credential the leak scan found a secret in the resource's own secret environment and folder, and put `${{ secrets.NAME }}` in its place. Needs Manage on the resource and on that name (Secrets).",
    },
  );
}
