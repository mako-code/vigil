/** Variables shared by the Compose and single-image creation forms. */
import { type Dispatch, type SetStateAction } from 'react';
import { secretRef } from '@vigil/shared';
import { Button } from '@/etro/ui/button';
import { Checkbox } from '@/etro/ui/checkbox';
import { KeyRoundIcon, PlusIcon } from '@/etro/ui/icons';
import { KeyValueEditor, kvId, problemsOf, type KVPair } from '../../components/KeyValueEditor';
import { ApiError } from '../../lib/api';
import { useRead } from '../../lib/reads';
import { severalLines } from '../../lib/pasted';
import { createSecret, listSecrets } from '../../lib/secret-api';
import { useUser } from '../../lib/store';
import { t } from '../../i18n';
import { planEnvironment, saveEnvironment, type EnvironmentPlan } from './environment-plan';

/** `swarm`: it goes to a swarm, whose env file holds one variable a line */
export function useAppEnvironment(app: string, env: KVPair[], setEnv: Dispatch<SetStateAction<KVPair[]>>, active: boolean, swarm = false) {
  const reader = swarm ? 'lines' : 'compose';
  const admin = !!useUser()?.admin;
  const variables = useRead(() => listSecrets({ path: '/' }).then((r) => r.secrets), active ? [] : null, { fallback: [] });
  const existing = variables.value ?? [];
  const plan = planEnvironment(
    app,
    env,
    existing.map((v) => v.name),
  );
  const invalid = problemsOf(env, 'env', swarm).size > 0;
  const newSecrets = plan.filter((p) => p.name);
  const why = invalid
    ? t('apps.fixVariableKeys')
    : newSecrets.length && !admin
      ? t('apps.storeAdminOnly')
      : newSecrets.some((p) => p.mixed)
        ? t('apps.storeMixed')
        : newSecrets.some((p) => !p.pair.value)
          ? t('apps.storeNeedsValue')
          : newSecrets.some((p) => severalLines(p.pair.value))
            ? t('apps.storeOneLine')
            : undefined;
  const save = async () => {
    if (why) throw new Error(why);
    return saveEnvironment(
      plan,
      async (key, name, value) => {
        try {
          await createSecret({
            path: '/',
            name,
            value,
            is_secret: true,
            description: t('apps.keyForTheDeploymentName', { key, name: app }),
          });
        } catch (error) {
          // If another user has claimed this name, refresh the proposed destination before a retry.
          if (error instanceof ApiError && error.status === 409) variables.refetch();
          throw error;
        }
      },
      (id, value) => {
        setEnv((rows) => rows.map((p) => (p.id === id ? { ...p, value, store: false, secret: false } : p)));
      },
      reader,
    );
  };
  return { admin, env, setEnv, existing, plan, invalid, why, save, reader } as const;
}

type Environment = ReturnType<typeof useAppEnvironment>;

export function EnvironmentEditor({ data, storePastedSecrets }: { data: Environment; storePastedSecrets?: boolean }) {
  const { admin, env, setEnv, existing, plan, reader } = data;
  const byId = new Map(plan.map((r) => [r.pair.id, r]));
  // Do not silently overwrite a typed value when inserting a reference.
  const insert = (key: string) => {
    const empty = env.find((p) => p.key.trim() === key && !p.value);
    const row = { id: empty?.id ?? kvId(), key, value: secretRef(key) };
    setEnv(empty ? env.map((p) => (p === empty ? row : p)) : [...env, row]);
  };
  return (
    <div className="grid min-w-0 gap-3">
      <p className="text-meta text-muted-foreground">{admin ? t('apps.storeHint') : t('apps.storeAdminOnly')}</p>
      {existing.length ? (
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={t('apps.vigilVariablesAndSecrets')}>
          <span className="text-meta text-muted-foreground">{t('apps.insert')}</span>
          {existing.slice(0, 10).map((v) => (
            <Button
              key={v.id}
              variant="outline"
              size="xs"
              title={v.description || (v.is_secret ? t('apps.aSecret') : t('apps.aVariable'))}
              onClick={() => insert(v.name)}
            >
              {v.is_secret ? <KeyRoundIcon aria-hidden="true" /> : <PlusIcon aria-hidden="true" />}
              <span className="truncate font-mono">{v.name}</span>
            </Button>
          ))}
        </div>
      ) : null}
      <KeyValueEditor
        label={t('apps.environment')}
        kind="env"
        secrets
        text={reader}
        oneLine={reader === 'lines'}
        storePastedSecrets={admin && storePastedSecrets}
        value={env}
        onChange={setEnv}
        rowDetail={(pair, update) => {
          const row = byId.get(pair.id);
          if (!row) return null;
          return (
            <div className="flex min-w-0 flex-wrap items-center gap-x-2 ps-9 text-meta text-muted-foreground">
              {admin && (!row.ref || row.name) ? (
                <label className="flex cursor-pointer items-center gap-1 text-foreground">
                  <Checkbox
                    aria-label={t('apps.storeInSecrets') + ' · ' + row.key}
                    checked={!!row.name}
                    onCheckedChange={(store) => update({ store, secret: store || pair.secret })}
                  />
                  {t('apps.storeInSecrets')}
                </label>
              ) : null}
              <span className="wrap-anywhere">
                {row.name
                  ? t('apps.storeBase', { name: row.name })
                  : row.mixed
                    ? t('apps.storeWithRefs')
                    : row.ref
                      ? t('apps.storeRef')
                      : t('apps.storeLiteral')}
              </span>
            </div>
          );
        }}
      />
    </div>
  );
}

/** Only names and destinations go into the review. No typed value is shown here, including when revealed above. */
export function EnvironmentReview({ plan }: { plan: EnvironmentPlan }) {
  const groups = [
    [t('apps.storeLiteral'), plan.filter((r) => !r.name && !r.ref).map((r) => r.key)],
    [t('apps.storeRef'), plan.filter((r) => !r.name && r.ref && !r.mixed).map((r) => r.key)],
    [t('apps.storeWithRefs'), plan.filter((r) => !r.name && r.mixed).map((r) => r.key)],
    [t('apps.storeInSecrets'), plan.filter((r) => r.name).map((r) => `${r.key} → ${t('apps.storeBase', { name: r.name })}`)],
  ] as const;
  return (
    <span className="grid min-w-0 gap-1 text-meta">
      {groups.map(([label, names]) =>
        names.length ? (
          <span key={label} className="wrap-anywhere">
            <span className="text-muted-foreground">{label} · </span>
            <span className="font-mono">{names.join(', ')}</span>
          </span>
        ) : null,
      )}
    </span>
  );
}
