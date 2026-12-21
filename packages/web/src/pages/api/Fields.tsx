import { useState } from 'react';
import { Collapsible, CollapsibleContent, CollapsibleIcon, CollapsibleTrigger } from '@/etro/ui/collapsible';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/etro/ui/select';
import { cn } from '@/etro/lib/utils';
import { t } from '../../i18n';
import type { Call } from './calls';
import { fieldsOf, replies, typeOf, valuesOf, type Components, type Field } from './schema';

type Group = { name: string; fields: Field[]; components: Components; input?: boolean; depth?: number };

function Choices({ values }: { values: unknown[] }) {
  return (
    <ul className="flex flex-wrap gap-1.5 px-3 py-2" aria-label={t('apiref.allowedValues')}>
      {values.map((value) => (
        <li key={JSON.stringify(value)} className="min-w-0 rounded-sm bg-muted px-1.5 py-0.5 font-mono text-meta wrap-anywhere">
          {JSON.stringify(value)}
        </li>
      ))}
    </ul>
  );
}

function FieldRow({ field, components, depth = 0, input }: Pick<Group, 'components' | 'depth' | 'input'> & { field: Field }) {
  const { key, schema, required } = field;
  const fields = fieldsOf(schema, components);
  const values = valuesOf(schema, components);
  const nested = fields.length > 0 || values.length > 0;
  const marker = input && required ? t('apiref.required') : !input && required === false ? t('apiref.optional') : '';
  const row = (
    <div
      role="row"
      className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-3 py-2 @md:grid @md:grid-cols-2 @xl:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)_minmax(0,1.3fr)]"
    >
      <div role="cell" className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1 font-mono text-meta wrap-anywhere">
        {nested ? (
          <CollapsibleTrigger className="inline-flex min-w-0 items-center gap-1 rounded-sm text-left hover:text-mark focus-visible:focus-ring">
            <CollapsibleIcon />
            <span className="min-w-0 wrap-anywhere">{key}</span>
          </CollapsibleTrigger>
        ) : (
          <span>{key}</span>
        )}
        {marker ? (
          <span
            className={cn('rounded-full px-1.5 font-sans text-meta', input ? 'bg-mark-wash text-mark' : 'bg-muted text-muted-foreground')}
          >
            {marker}
          </span>
        ) : null}
      </div>
      <span role="cell" className="min-w-0 font-mono text-meta wrap-anywhere text-mark">
        {typeOf(schema)}
      </span>
      {schema.description ? (
        <span
          role="cell"
          lang="en"
          className="min-w-0 basis-full text-meta wrap-anywhere text-muted-foreground @md:col-span-2 @xl:col-span-1"
        >
          {schema.description}
        </span>
      ) : null}
    </div>
  );
  if (!nested) return row;
  return (
    <Collapsible role="rowgroup" defaultOpen={input && depth < 2 && fields.length > 0 && fields.length <= 10}>
      {row}
      <CollapsibleContent role="row">
        <div role="cell" aria-colspan={3} className={cn('border-l-2 border-mark/40 bg-muted/30', depth < 2 && 'ml-3')}>
          {values.length > 0 ? <Choices values={values} /> : null}
          {fields.length > 0 ? <FieldTable name={key} fields={fields} components={components} input={input} depth={depth + 1} /> : null}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

export function FieldTable({ name, fields, components, depth = 0, input }: Group) {
  return (
    <div
      role="table"
      aria-label={name}
      className={cn('grid min-w-0 divide-y divide-border @container', !depth && 'overflow-hidden rounded-lg border border-border bg-card')}
    >
      {fields.map((field) => (
        <FieldRow key={field.key} field={field} components={components} depth={depth} input={input} />
      ))}
    </div>
  );
}

type Responses = ReturnType<typeof replies>;

function description({ status, description }: Responses[number]) {
  switch (status) {
    case '202':
      return t('apiref.waitingForApproval');
    case '400':
      return t('apiref.invalidParams');
    case '401':
      return t('apiref.signIn');
    case '403':
      return t('apiref.permissionDenied');
    case '404':
      return t('apiref.resourceNotFound');
    case 'default':
      return t('apiref.couldNotComplete');
    default:
      return description && description !== 'OK' ? <span lang="en">{description}</span> : null;
  }
}

function ResponseBody({ options, components }: { options: Responses; components: Components }) {
  const [status, setStatus] = useState(options[0].status);
  const answer = options.find((r) => r.status === status) ?? options[0];
  const note = description(answer);
  const fields = fieldsOf(answer.schema, components);
  const values = valuesOf(answer.schema, components);
  const labels = options.map(({ status }) => ({
    value: status,
    label: status === 'default' ? t('apiref.otherStatuses') : t('apiref.httpStatus', { status }),
  }));
  return (
    <div className="grid min-w-0 gap-3 pt-3">
      <div className="flex flex-wrap items-center gap-3 text-ui">
        <Select<string> items={labels} value={answer.status} onValueChange={(v) => v && setStatus(v)}>
          <SelectTrigger aria-label={t('apiref.responseStatus')} className="w-fit min-w-32 max-w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {labels.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <code className="min-w-0 font-mono text-meta wrap-anywhere text-mark">{typeOf(answer.schema)}</code>
      </div>
      {note ? <p className="text-ui text-muted-foreground">{note}</p> : null}
      {fields.length ? <FieldTable key={answer.status} name={t('apiref.responseFields')} components={components} fields={fields} /> : null}
      {values.length ? <Choices values={values} /> : null}
    </div>
  );
}

export function ResponseFields({ call }: { call: Call }) {
  const options = replies(call.responses, call.components);
  if (!options.length) return null;
  return (
    <Collapsible className="min-w-0 rounded-lg border border-border bg-card p-3">
      <CollapsibleTrigger className="flex w-full min-w-0 flex-wrap items-center gap-x-3 gap-y-1 rounded-sm text-left text-ui focus-visible:focus-ring">
        <span className="inline-flex items-center gap-1.5 font-medium">
          <CollapsibleIcon /> {t('apiref.responseFields')}
        </span>
        <code className="min-w-0 font-mono text-meta wrap-anywhere text-muted-foreground group-data-panel-open/collapsible-trigger:hidden">
          {typeOf(options[0].schema)}
        </code>
        {call.responses?.['202'] ? (
          <span className="text-meta text-muted-foreground group-data-panel-open/collapsible-trigger:hidden">
            {t('apiref.approvalPossible')}
          </span>
        ) : null}
      </CollapsibleTrigger>
      <CollapsibleContent>
        <ResponseBody options={options} components={call.components} />
      </CollapsibleContent>
    </Collapsible>
  );
}
