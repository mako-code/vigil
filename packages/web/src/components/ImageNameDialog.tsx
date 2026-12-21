/**
 * A name:tag for an image, asked in a dialog: "Add a tag" on a server's image (TagImage) and "Save as an image" on a
 * container (CommitContainer). The name is checked as Docker reads one before the run is offered; the run's button
 * follows it, and the dialog closes when the run is done. A run that fails says why under the field.
 */
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/etro/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/etro/ui/dialog';
import { Label } from '@/etro/ui/label';
import { toast } from '@/etro/ui/toast';
import { validImageReference } from '@vigil/shared';
import type { ExecParams } from '../lib/api';
import { TextField } from './ConfigForm';
import { ExecButton, waitForRun } from './run';
import { t } from '../i18n';

export function ImageNameDialog(p: {
  open: boolean;
  onClose: () => void;
  title: string;
  description: string;
  /** TagImage or CommitContainer */
  exec: 'TagImage' | 'CommitContainer';
  /** what it acts on: the image, or the container, on its server */
  params: Omit<ExecParams<'TagImage'>, 'target'> | Omit<ExecParams<'CommitContainer'>, 'target'>;
  initial: string;
  label: string;
  working: string;
  done: string;
  onDone?: (target: string) => void;
}) {
  const [name, setName] = useState(p.initial);
  const [err, setErr] = useState('');
  const box = useRef<HTMLDivElement>(null);
  // each opening starts from the name it was opened with
  useEffect(() => {
    if (!p.open) return;
    setName(p.initial);
    setErr('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.open]);
  const target = name.trim();
  const valid = validImageReference(target);
  const params = { ...p.params, target } as ExecParams<'TagImage'> & ExecParams<'CommitContainer'>;
  return (
    <Dialog open={p.open} onOpenChange={(o) => !o && p.onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{p.title}</DialogTitle>
          <DialogDescription>{p.description}</DialogDescription>
        </DialogHeader>
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor="image-name">{t('parts.imageNameAndTag')}</Label>
          <TextField
            id="image-name"
            value={name}
            onInput={(v) => {
              setName(v);
              setErr('');
            }}
            mono
            autoFocus
            onEnter={() => valid && box.current?.querySelector('button')?.click()}
          />
          <p className="text-meta text-muted-foreground">
            {target && !valid ? t('parts.notANameDockerTakes') : t('parts.nameTagOrRegistryExample')}
          </p>
          {err ? (
            <p role="alert" className="text-meta text-destructive-text">
              {t('parts.errTheRunSaysWhy', { err })}
            </p>
          ) : null}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={p.onClose}>
            {t('parts.cancel')}
          </Button>
          <div ref={box}>
            <ExecButton
              name={p.exec}
              params={params}
              label={p.label}
              variant="default"
              disabled={!valid}
              why={t('parts.notANameDockerTakes')}
              onStarted={(u) =>
                void waitForRun(u.id).then(
                  () => {
                    toast.success(`${p.done}: ${target}`);
                    p.onDone?.(target);
                    setTimeout(p.onClose, 600);
                  },
                  (e) => setErr(e instanceof Error ? e.message : String(e)),
                )
              }
            />
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
