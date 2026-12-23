/** The image flow's step 1 (AppNewImage.tsx): what it runs (an image or one of your builds) and its name. */
import { FileTextIcon } from '@/etro/ui/icons';
import { Button } from '@/etro/ui/button';
import { SegmentedControl, SegmentedControlItem } from '@/etro/ui/segmented-control';
import { versionString } from '@vigil/shared';
import { go } from '../../lib/router';
import { TYPE_ICON } from '../../lib/icons';
import { Choice, Choices, NameField, type FlowStep } from '../../components/NewFlow';
import { t, Msg } from '../../i18n';
import { SelectInput, TextInput, namedIcon } from '../app-new/parts';
import { LATEST, type ImageDraft } from './draft';
import { hasDigest } from './image-ref';

function SourceBody({ d }: { d: ImageDraft }) {
  const {
    src,
    setSrc,
    popular,
    picked,
    image,
    setImage,
    setPicked,
    tag,
    setTag,
    builds,
    buildItem,
    setBuild,
    version,
    setVersion,
    versions,
  } = d;
  const digest = hasDigest(image);
  return (
    <div className="grid gap-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SegmentedControl<'image' | 'build'> aria-label={t('apps.source')} value={src} onValueChange={setSrc}>
          <SegmentedControlItem value="image">{t('apps.anImage')}</SegmentedControlItem>
          <SegmentedControlItem value="build">
            {builds.length ? t('apps.oneOfYourBuilds') : t('apps.oneOfYourBuildsNone')}
          </SegmentedControlItem>
        </SegmentedControl>
        <Button variant="ghost" size="sm" onClick={(e) => go('/apps/new', { from: e.currentTarget })}>
          <FileTextIcon aria-hidden="true" />
          {t('apps.fromComposeInstead')}
        </Button>
      </div>
      {src === 'image' ? (
        <>
          {popular.value?.length ? (
            <Choices
              label={t('apps.popularImages')}
              value={popular.value.some((x) => x.id === picked && x.image === image) ? picked : ''}
              onChange={(id) => {
                const x = popular.value?.find((p) => p.id === id);
                if (x) d.applyPick(x);
              }}
              min={280}
            >
              {popular.value.map((x) => (
                <Choice
                  key={x.id}
                  value={x.id}
                  icon={namedIcon(x.icon)}
                  title={x.name}
                  line={<span className="font-mono">{`${x.image}:${x.tag}`}</span>}
                  label={x.name}
                />
              ))}
            </Choices>
          ) : null}
          {/* an image and its tag: one thing, so the two stand on one line */}
          <div className="grid gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
            <TextInput
              label={t('apps.image')}
              value={image}
              onInput={(v) => {
                setImage(v);
                setPicked('');
              }}
              onEnter={d.settleRef}
              onBlur={d.settleRef}
              placeholder={t('apps.nginxGhcrIoOwnerApp')}
              mono
              error={d.imageProblem || undefined}
              description={
                d.domain !== 'docker.io' && image.trim() ? t('apps.fromDomain', { domain: d.domain }) : t('apps.fromDockerHubOrName')
              }
            />
            <TextInput
              label={t('apps.tag')}
              value={digest ? '' : tag}
              onInput={setTag}
              readOnly={digest}
              placeholder={digest ? undefined : t('apps.latest2')}
              mono
              error={d.tagProblem || undefined}
              description={digest ? t('apps.digestNeedsNoTag') : t('apps.aVersionToPinOr')}
            />
          </div>
          {/* only when there is an account to pull with: with none, "None" was all it could say */}
          {d.regAccounts.length ? (
            <SelectInput
              className="max-w-sm"
              label={t('apps.registryAccount')}
              value={d.regAccount}
              onChange={d.setRegAccount}
              options={[
                { value: '', label: t('apps.noneAPublicImage') },
                ...d.regAccounts.map((a) => ({ value: a.username, label: a.username })),
              ]}
              description={t('apps.forPrivateImagesOnDomain', { domain: d.domain })}
            />
          ) : null}
        </>
      ) : builds.length ? (
        <>
          {/* a build at a version: one thing, so the two stand on one line */}
          <div className="grid gap-3 sm:grid-cols-2">
            <SelectInput
              label={t('apps.build')}
              value={buildItem?.id ?? ''}
              onChange={(v) => {
                setBuild(v);
                setVersion(LATEST);
              }}
              placeholder={t('apps.chooseABuild')}
              options={builds.map((b) => ({ value: b.id, label: b.name }))}
            />
            <SelectInput
              label={t('apps.version')}
              value={version}
              onChange={setVersion}
              options={[
                { value: LATEST, label: t('apps.latest') },
                ...(versions.value ?? []).map((v) => ({ value: versionString(v.version), label: versionString(v.version) })),
              ]}
            />
          </div>
          {buildItem ? (
            <p className="text-meta text-muted-foreground">
              <Msg
                k="apps.runsImage"
                values={{
                  image: d.imageRef,
                  built: buildItem.info.last_built_at ? 'yes' : 'no',
                  mono: (inner) => <span className="font-mono text-foreground">{inner}</span>,
                }}
              />
            </p>
          ) : null}
        </>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-ui text-muted-foreground">{t('apps.noBuildsYetABuild')}</p>
          <Button variant="outline" size="sm" onClick={(e) => go('/builds/new', { from: e.currentTarget })}>
            <TYPE_ICON.Build aria-hidden="true" />
            {t('apps.newBuild')}
          </Button>
        </div>
      )}
      <NameField
        n={d.name}
        description={d.name.name ? t('apps.alsoTheContainerSName') : t('apps.fromTheVAndThe', { src: src === 'build' ? 'build' : 'image' })}
      />
    </div>
  );
}

export const sourceStep = (d: ImageDraft): FlowStep => ({
  id: 'source',
  title: t('apps.imgWhatItRuns'),
  ask: t('apps.anImageFromARegistry'),
  done: `${d.src === 'build' ? `${d.buildItem?.name ?? ''} · ${d.version === LATEST ? t('apps.latest') : d.version}` : d.imageRef} · ${d.name.final}`,
  body: <SourceBody d={d} />,
  why: d.whys.source,
});
