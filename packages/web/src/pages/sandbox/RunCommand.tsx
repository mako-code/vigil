/**
 * A sandbox's Run tab (SandboxPage.tsx): a one-off command, run with sh -c inside the microVM with its environment
 * (RunSandboxCommand), with a working folder and a time limit, a few examples a press away; then its output as it
 * streams. The tab opens on the output of the last command anyone ran here.
 */
import { useState } from 'react';
import { Button } from '@/etro/ui/button';
import { Field, FieldLabel } from '@/etro/ui/field';
import { Input } from '@/etro/ui/input';
import { NumberField, NumberFieldDecrement, NumberFieldGroup, NumberFieldIncrement, NumberFieldInput } from '@/etro/ui/number-field';
import { PlayIcon } from '@/etro/ui/icons';
import { store } from '../../lib/store';
import { useValue } from '../../lib/signal';
import { Section } from '../../components/page';
import { CodeEditor } from '../../components/CodeEditor';
import { ExecButton } from '../../components/run';
import { UpdateLog } from '../../components/RunBrowser';
import type { SandboxRecord } from './shape';
import { locale, t } from '../../i18n';

/** commands to try, as they are typed in a shell */
const EXAMPLES = ['uname -a', 'cat /etc/os-release', 'df -h /', 'ps', 'env | sort']; // i18n-ignore

export function RunCommand({ sb }: { sb: SandboxRecord }) {
  const [command, setCommand] = useState('');
  const [workdir, setWorkdir] = useState('');
  const [timeout, setTimeoutS] = useState(0);
  const [current, setCurrent] = useState<string | null>(null);
  // the latest command run here (by anyone), so the tab opens on its output
  const updates = useValue(store.updates);
  const latest = updates.find((u) => u.operation === 'RunSandboxCommand' && u.target.id === sb.id)?.id ?? null;
  const shown = current ?? latest;
  return (
    <div className="grid min-w-0 gap-5">
      <Section title={t('sandbox.runACommand')} description={t('sandbox.shCInsideTheMicrovm')}>
        <div className="grid min-w-0 gap-4">
          <p className="max-w-[90ch] text-ui text-pretty text-muted-foreground">{t('sandbox.itStopsAtTheTime')}</p>
          <CodeEditor
            label={t('sandbox.command')}
            lang="shell"
            value={command}
            onChange={setCommand}
            placeholder={t('sandbox.python3CPrint67')}
            minHeight={96}
          />
          <div role="group" aria-label={t('sandbox.try')} className="flex flex-wrap gap-1.5">
            {EXAMPLES.map((x) => (
              <Button key={x} variant="outline" size="xs" className="font-mono" onClick={() => setCommand(x)}>
                {x}
              </Button>
            ))}
          </div>
          <div className="grid min-w-0 items-end gap-3 sm:grid-cols-[minmax(0,1fr)_auto_auto]">
            <Field>
              <FieldLabel>{t('sandbox.workingFolder')}</FieldLabel>
              <Input
                value={workdir}
                onValueChange={(v) => setWorkdir(String(v))}
                placeholder={sb.config.workdir || t('sandbox.itsOwn')}
                className="font-mono"
                spellCheck={false}
                autoComplete="off"
              />
            </Field>
            <Field>
              <FieldLabel>{t('sandbox.timeLimit')}</FieldLabel>
              <span className="flex items-center gap-2">
                <NumberField locale={locale()} value={timeout} onValueChange={(v) => setTimeoutS(v ?? 0)} min={0} className="w-36">
                  <NumberFieldGroup>
                    <NumberFieldDecrement />
                    <NumberFieldInput />
                    <NumberFieldIncrement />
                  </NumberFieldGroup>
                </NumberField>
                <span className="text-ui text-muted-foreground">{t('when.s')}</span>
              </span>
            </Field>
            <ExecButton
              name="RunSandboxCommand"
              params={{ sandbox: sb.id, command, workdir: workdir || undefined, timeout_s: timeout || undefined }}
              label={t('sandbox.run')}
              icon={<PlayIcon aria-hidden="true" />}
              // as tall as the fields beside it
              size="default"
              disabled={!command.trim()}
              why={t('sandbox.writeACommandFirst')}
              onStarted={(u) => setCurrent(u.id)}
            />
          </div>
        </div>
      </Section>
      {shown ? (
        <Section
          key={shown}
          title={t('sandbox.output')}
          description={current ? t('sandbox.ofTheCommandYouRan') : t('sandbox.ofTheLastCommandRun')}
        >
          <UpdateLog id={shown} open />
        </Section>
      ) : null}
    </div>
  );
}
