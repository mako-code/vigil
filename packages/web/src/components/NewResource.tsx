/**
 * Making a resource of a type with no guided flow (a swarm): a small dialog with a name, and a template to start from
 * if there are any. Created, the dialog hands over to the new resource's page.
 */
import { useState } from 'react';
import type { ResourceType } from '@vigil/shared';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/etro/ui/dialog';
import { Button } from '@/etro/ui/button';
import { Input } from '@/etro/ui/input';
import { Field, FieldError, FieldLabel } from '@/etro/ui/field';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/etro/ui/select';
import { write, ApiError } from '../lib/api';
import { store, useList } from '../lib/store';
import { go } from '../lib/router';
import { SLUG } from '../lib/paths';
import { t } from '../i18n';

/** the select's value for "no template" (a select's value is never empty) */
const NONE = '·none';

export function NewResource({ type, open, onClose }: { type: ResourceType; open: boolean; onClose: () => void }) {
  const [name, setName] = useState('');
  const [tpl, setTpl] = useState(NONE);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const templates = useList(type).filter((r) => r.template);
  const create = async () => {
    if (!name.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const made = await write(`Create${type}`, {
        name: name.trim(),
        config: {},
        from_template: tpl === NONE ? undefined : tpl,
      });
      onClose();
      setName('');
      setTpl(NONE);
      await store.refreshType(type);
      go(`/${SLUG[type]}/${made.id}`);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const options = [{ value: NONE, label: t('parts.nothingTheDefaults') }, ...templates.map((it) => ({ value: it.id, label: it.name }))];
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t('fleet.newOne', { type })}</DialogTitle>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void create();
          }}
        >
          <Field invalid={!!error}>
            <FieldLabel>{t('parts.name')}</FieldLabel>
            <Input value={name} onValueChange={(v) => setName(String(v))} placeholder={t('parts.somethingYouLlRecognise')} autoFocus />
            {error ? <FieldError match>{error}</FieldError> : null}
          </Field>
          {templates.length ? (
            <Field>
              <FieldLabel>{t('parts.startFrom')}</FieldLabel>
              <Select<string> items={options} value={tpl} onValueChange={(v) => v !== null && setTpl(v)}>
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {options.map((o) => (
                    <SelectItem key={o.value} value={o.value}>
                      {o.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              {t('parts.cancel')}
            </Button>
            <Button type="submit" disabled={!name.trim()} working={busy}>
              {t('parts.create')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
