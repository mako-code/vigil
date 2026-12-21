/**
 * A server's agent behind Vigil's release channel (its Overview, first, only while a newer agent is out): the
 * versions, how the agent runs, and Upgrade agent (Manage on the server, which Core says as `may`) or how to upgrade it
 * by hand.
 */
import { UploadIcon } from '@/etro/ui/icons';
import { read } from '../../lib/api';
import { useList } from '../../lib/store';
import { useRead } from '../../lib/reads';
import { howWords } from '../../lib/upgrade-words';
import { Section } from '../../components/page';
import { FaultNotice } from '../../components/FaultNotice';
import { AGENT_STEPS, UpgradeButton, UPGRADING } from '../../components/Upgrade';
import { Tile } from './Overview';
import { Msg, t } from '../../i18n';

export function AgentUpgrade({ server }: { server: { id: string; name: string } }) {
  const info = useList('Server').find((x) => x.id === server.id)?.info;
  const newer: string | undefined = info?.local ? undefined : info?.version_newer;
  const a = useRead(() => read('GetAgentUpgrade', { server: server.id }), newer ? [server.id, newer] : null);
  if (!newer) return null;
  const how = a.value?.how;
  return (
    <Section
      title={t('server.agentUpgrade')}
      description={`${info?.version ?? '?'} → ${newer}`}
      actions={
        how?.kind === 'container' && a.value?.may ? (
          <UpgradeButton
            name="UpgradeAgent"
            params={{ server: server.id }}
            what={t('parts.nameSAgent', { name: server.name })}
            from={info?.version}
            to={newer}
            crossesMajor={a.value?.crosses_major}
            outsideWindow={a.value?.windows > 0 && a.value?.in_window === false}
            steps={AGENT_STEPS()}
            label={t('server.upgradeAgent')}
            size="sm"
            onStarted={() => setTimeout(() => a.refetch(), 1000)}
          />
        ) : null
      }
    >
      <FaultNotice of={a} />
      <div className="flex min-w-0 items-start gap-3">
        <Tile icon={UploadIcon} />
        <div className="grid min-w-0 gap-1">
          <p className="text-ui font-medium">{t('server.agentNewerIsOut', { newer })}</p>
          <p className="text-ui text-muted-foreground">
            {!how
              ? t('server.readingHowItsAgentRuns')
              : how.kind === 'container'
                ? t('server.itRunsVersionInThe', { version: info?.version ?? t('server.anOlderVersion'), container: how.container, newer })
                : t('server.itRunsVersionReason', { version: info?.version ?? t('server.anOlderVersion'), reason: howWords(how) })}
          </p>
          {how && how.kind !== 'container' ? (
            <p className="text-ui text-muted-foreground">
              <Msg
                k="server.upgradeItByHandPull"
                values={{
                  newer,
                  link: (inner) => (
                    <a href={UPGRADING} target="_blank" rel="noopener" className="text-foreground underline underline-offset-4">
                      {inner}
                    </a>
                  ),
                }}
              />
            </p>
          ) : null}
        </div>
      </div>
    </Section>
  );
}
