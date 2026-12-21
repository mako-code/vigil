/**
 * An image app's own parts (its `source` is `image`): the one service it runs as settings rows (over `config.service`,
 * so the plain ConfigForm rows hold it; its limits and healthcheck too), and the compose Vigil writes from it, read
 * only, with "Edit as compose", which turns the app into one whose compose is written in Vigil, starting from that text.
 */
import { imageAppCompose, STOP_SIGNALS, versionString, type AppService, type Version } from '@vigil/shared';
import { Button } from '@/etro/ui/button';
import { PencilIcon } from '@/etro/ui/icons';
import { ApprovalWaits, read } from '../lib/api';
import { store, useList } from '../lib/store';
import { useRead, useFaultShown } from '../lib/reads';
import { sayNotSaved } from '../lib/saved';
import { BoolRow, FormSection, LongTextRow, NumberRow, SelectRow, TextRow, type Draft } from './ConfigForm';
import { CodeEditor } from './CodeEditor';
import { Section } from './page';
import { useWork } from './use-work';
import { t } from '../i18n';

type AnyDraft = { draft: Record<string, any>; set: (k: any, v: any) => void };

/** what the image rows show before anything is typed: code, the same in every language */
const PH = {
  service: 'app',
  volumes: 'data:/var/lib/app\n/srv/app/config:/config:ro',
  networks: 'proxy',
  labels: 'traefik.enable=true',
  health: 'curl -fsS http://localhost:8080/health',
}; // i18n-ignore: code

/** A draft over one object field of another (an image app's `service`): the rows read and set its keys. */
function subDraft(d: Draft, key: string): AnyDraft {
  return {
    draft: (d.draft[key] ?? {}) as Record<string, any>,
    set: (k: string, v: unknown) => d.setDraft((prev) => ({ ...prev, [key]: { ...(prev[key] ?? {}), [k]: v } })),
  };
}

const RESTART_WORDS = (): Record<AppService['restart'], string> => ({
  'unless-stopped': t('apps.restartUnlessStopped'),
  always: t('apps.restartAlways'),
  'on-failure': t('apps.restartOnFailure'),
  no: t('apps.restartNever'),
});

/** "nginx:1.27", or "shop-api (build) · latest" */
export function imageWords(svc: Partial<AppService> | undefined): string {
  if (!svc) return '';
  if (svc.build_id) {
    const b = store.lists().Build.find((x) => x.id === svc.build_id);
    const v = svc.build_version as Version | undefined;
    return t('apps.buildAtVersion', {
      build: b?.name ?? svc.build_id,
      version: !v || (!v.major && !v.minor && !v.patch) ? t('apps.latestVersion') : versionString(v),
    });
  }
  return svc.image ?? '';
}

/** The service an image app runs, as settings rows. */
export function ImageSettings({ d, swarm }: { d: Draft; swarm: boolean }) {
  const buildList = useList('Build');
  const sd = subDraft(d, 'service');
  // its healthcheck, one level further in (`service.healthcheck`)
  const hd: AnyDraft = {
    draft: (sd.draft.healthcheck ?? {}) as Record<string, any>,
    set: (k: string, v: unknown) => sd.set('healthcheck', { ...(sd.draft.healthcheck ?? {}), [k]: v }),
  };
  const builds = buildList.filter((b) => !b.template).map((b) => ({ value: b.id, label: b.name }));
  const fromBuild = !!sd.draft.build_id;
  const restart = Object.entries(RESTART_WORDS()).map(([value, label]) => ({ value: value as AppService['restart'], label }));
  return (
    <FormSection title={t('apps.theImage')} description={t('apps.theImageLine')}>
      <SelectRow
        d={{
          draft: { from: fromBuild ? 'build' : 'image' },
          set: (_k: string, v: string) => sd.set('build_id', v === 'build' ? (builds[0]?.value ?? '') : ''),
        }}
        k="from"
        label={t('apps.itRuns')}
        options={[
          { value: 'image', label: t('apps.imageFromARegistry') },
          ...(builds.length || fromBuild ? [{ value: 'build', label: t('apps.oneOfYourBuilds') }] : []),
        ]}
      />
      {fromBuild ? (
        <>
          <SelectRow d={sd} k="build_id" label={t('apps.build')} options={builds} dependent />
          <TextRow
            d={{
              draft: { v: versionString((sd.draft.build_version ?? { major: 0, minor: 0, patch: 0 }) as Version) },
              set: (_k: string, v: string) => {
                const [major = 0, minor = 0, patch = 0] = String(v)
                  .split('.')
                  .map((n) => Number(n) || 0);
                sd.set('build_version', { major, minor, patch });
              },
            }}
            k="v"
            label={t('apps.buildVersion')}
            placeholder="0.0.0"
            line={t('apps.buildVersionLine')}
            mono
            dependent
          />
          <BoolRow d={sd} k="redeploy_after_build" label={t('apps.redeployOnBuild')} line={t('apps.redeployOnBuildLine')} dependent />
        </>
      ) : (
        <TextRow d={sd} k="image" label={t('apps.image')} placeholder="nginx:1.27" line={t('apps.imageLine')} mono dependent />
      )}
      <TextRow d={sd} k="name" label={t('apps.serviceName')} placeholder={PH.service} line={t('apps.serviceNameLine')} mono />
      {!swarm ? (
        <TextRow
          d={sd}
          k="container_name"
          label={t('apps.containerName')}
          placeholder={t('apps.containerNamePlaceholder')}
          line={t('apps.containerNameLine')}
          mono
        />
      ) : null}
      <LongTextRow d={sd} k="ports" label={t('apps.ports')} placeholder={'8080:80\n127.0.0.1:5432:5432'} line={t('apps.portsLine')} />
      <LongTextRow d={sd} k="volumes" label={t('apps.volumes')} placeholder={PH.volumes} line={t('apps.volumesLine')} />
      <LongTextRow d={sd} k="networks" label={t('apps.networks')} placeholder={PH.networks} line={t('apps.networksLine')} />
      <SelectRow
        d={sd}
        k="restart"
        label={t('apps.restartLabel')}
        options={restart}
        line={swarm ? t('apps.restartSwarmLine') : undefined}
      />
      <TextRow d={sd} k="command" label={t('apps.command')} placeholder={t('apps.theImagesOwn')} mono />
      <LongTextRow d={sd} k="labels" label={t('apps.labels')} placeholder={PH.labels} line={t('apps.labelsLine')} />
      <NumberRow d={sd} k="replicas" label={t('apps.replicas')} min={0} max={1000} line={t('apps.replicasLine')} />
      <SelectRow d={sd} k="stop_signal" label={t('apps.stopSignal')} options={STOP_SIGNALS.map((x) => ({ value: x, label: x }))} />
      <NumberRow
        d={sd}
        k="stop_timeout_s"
        label={t('apps.stopTimeout')}
        min={0}
        max={3600}
        suffix={t('apps.seconds')}
        line={t('apps.stopTimeoutLine')}
      />
      <NumberRow
        d={sd}
        k="memory_mb"
        label={t('apps.memoryLimit')}
        min={0}
        max={1_048_576}
        step={64}
        suffix={t('apps.mib')}
        line={t('apps.memoryLimitLine')}
      />
      <NumberRow
        d={sd}
        k="cpus"
        label={t('apps.cpuLimit')}
        min={0}
        max={1024}
        step={0.25}
        suffix={t('apps.cpusUnit')}
        line={t('apps.cpuLimitLine')}
      />
      <TextRow d={hd} k="command" label={t('apps.healthcheck')} placeholder={PH.health} line={t('apps.healthcheckLine')} mono wide />
      {(hd.draft.command ?? '').trim() ? (
        <>
          <NumberRow d={hd} k="interval_s" label={t('apps.healthEvery')} min={1} max={86_400} suffix={t('apps.seconds')} dependent />
          <NumberRow d={hd} k="timeout_s" label={t('apps.healthTimeout')} min={1} max={3600} suffix={t('apps.seconds')} dependent />
          <NumberRow d={hd} k="retries" label={t('apps.healthRetries')} min={1} max={100} line={t('apps.healthRetriesLine')} dependent />
          <NumberRow
            d={hd}
            k="start_period_s"
            label={t('apps.healthStartPeriod')}
            min={0}
            max={86_400}
            suffix={t('apps.seconds')}
            line={t('apps.healthStartPeriodLine')}
            dependent
          />
        </>
      ) : null}
    </FormSection>
  );
}

/** The compose Vigil writes for an image app, read only; "Edit as compose" makes it the app's own text. */
export function ImageCompose({
  app,
  canWrite,
  save,
}: {
  app: any;
  canWrite: boolean;
  save: (c: Record<string, unknown>) => Promise<unknown>;
}) {
  const svc = app.config.service as AppService | undefined;
  // the build's image at the version it names comes from Core (it knows the build's registry and tags)
  const built = useRead(
    () => read('GetApp', { app: app.id }).then((r) => r?.info?.repo_files?.[0]?.contents),
    svc?.build_id ? [app.id, svc.build_id, svc.build_version ?? null] : null,
  );
  useFaultShown(built.fault);
  const text =
    (svc?.build_id ? built.value : undefined) ??
    imageAppCompose(svc as AppService, {
      image: svc?.image || '…',
      swarm: !!app.config.swarm_id,
      env_file: String(app.config.environment ?? '').trim() ? app.config.env_file || '.env' : undefined,
    });
  const work = useWork();
  const editAsCompose = async () => {
    const r = await work.run(
      () => save({ source: 'vigil', compose: text }),
      (e) => e instanceof ApprovalWaits,
    );
    if (!r.ok) sayNotSaved(r.error);
  };
  return (
    <Section
      title={t('apps.composeVigilWrites')}
      description={t('apps.composeVigilWritesLine')}
      actions={
        canWrite ? (
          <Button variant="outline" size="sm" working={work.working} seal={work.seal} onClick={() => void editAsCompose()}>
            <PencilIcon aria-hidden="true" />
            {t('apps.editAsCompose')}
          </Button>
        ) : null
      }
    >
      <div className="grid gap-2">
        {built.fault ? (
          <p role="alert" className="flex flex-wrap items-center gap-x-2 text-ui text-destructive-text">
            {t('apppage.composeBuiltImageNotRead', { why: built.fault.message })}
            <Button variant="link" size="xs" onClick={built.refetch}>
              {t('parts.tryAgain')}
            </Button>
          </p>
        ) : null}
        <CodeEditor label={t('apps.composeVigilWrites')} lang="yaml" value={text} readOnly minHeight={160} />
      </div>
    </Section>
  );
}
