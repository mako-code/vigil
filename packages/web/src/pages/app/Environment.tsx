/**
 * An app's Environment tab (AppPage.tsx): the variables written to its .env, kept in Vigil, then the env files it is
 * deployed with (which file they are written to, and any more the compose files read). One save for both.
 */
import { store } from '../../lib/store';
import { useValue } from '../../lib/signal';
import { A } from '../../lib/router';
import { useCanChange } from '../../lib/access';
import { Section } from '../../components/page';
import { Mono } from '../../components/app-parts';
import { FormSection, SaveBar, TextRow, useDraft } from '../../components/ConfigForm';
import { EnvFilesRow, filesHold } from '../../components/AppFields';
import { LeakFindings } from '../../components/LeakFindings';
import { KeyValueEditor, useEnvDraft } from '../../components/KeyValueEditor';
import { t, Msg } from '../../i18n';

export function Environment(p: { app: any; save: (c: Record<string, unknown>) => Promise<unknown>; onSaved: () => unknown }) {
  const cfg = p.app.config ?? {};
  // a draft over the saved env, kept until saved or discarded (a change saved elsewhere meanwhile is a conflict)
  // its text as rows: compose reads a server's, `docker stack deploy` a swarm's, one variable a line
  const reader = cfg.swarm_id ? 'lines' : 'compose';
  const env = useEnvDraft(cfg.environment, reader);
  const canChange = useCanChange();
  const pairs = env.rows;
  const vars = (useValue(store.core)?.secrets ?? []) as string[];
  // the env files are settings of the app's: a draft over its config, saved with the variables
  const files = useDraft<Record<string, any>>(p.app.config);
  const changed = (env.dirty ? 1 : 0) + Object.keys(files.changes).length;
  return (
    <div className="grid min-w-0 gap-5">
      <Section
        title={t('apps.environment')}
        actions={<span className="text-ui text-muted-foreground">{t('count.variable', { n: pairs.filter((x) => x.key).length })}</span>}
      >
        <div className="grid min-w-0 gap-4">
          <p className="max-w-[80ch] text-ui text-muted-foreground">
            <Msg
              k="apps.envWrittenTo"
              values={{
                file: cfg.env_file || '.env',
                mono: (inner) => <Mono>{inner}</Mono>,
                link: (inner) => (
                  <A href="/secrets" className="text-mark underline underline-offset-4">
                    {inner}
                  </A>
                ),
              }}
            />
            {cfg.skip_secret_interp ? ` ${t('apps.thisAppLeavesNameAs')}` : null}
          </p>
          <LeakFindings
            target={{ type: 'App', id: p.app.id }}
            findings={p.app.leaks}
            fixable={p.app.leaks_fixable}
            only="environment"
            onFixed={p.onSaved}
          />
          <KeyValueEditor
            label={t('apps.environment')}
            kind="env"
            secrets
            value={pairs}
            text={reader}
            oneLine={reader === 'lines'}
            onChange={env.set}
            readOnly={!canChange}
          />
          {vars.length ? <p className="text-ui text-muted-foreground">{t('apps.coreSecretsJoin', { join: vars.join(', ') })}</p> : null}
        </div>
      </Section>
      <FormSection title={t('apps.envFiles')}>
        <TextRow
          d={files}
          k="env_file"
          label={t('apps.environmentFile')}
          placeholder={t('apps.env')}
          line={t('apps.theEnvironmentTabIsWritten')}
          mono
        />
        <EnvFilesRow d={files} />
      </FormSection>
      <SaveBar
        dirty={changed > 0}
        count={changed}
        onReset={() => {
          env.reset();
          files.reset();
        }}
        conflict={env.conflictBar ?? files.conflictBar}
        hold={env.hold ?? filesHold(files.draft.env_files)}
        onSave={() => p.save({ ...(env.dirty ? { environment: env.text } : {}), ...files.changes })}
        label={t('apps.save')}
      />
    </div>
  );
}
