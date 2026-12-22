/**
 * A volume's files beyond browsing them: a file shown in the browser's last column (its language read from its name),
 * the top of the volume while nothing is chosen (its README, else what changed last), and with Manage on the server
 * Upload (into the folder open now), New folder, and for the chosen file or folder Rename or move and Delete; a text
 * file edited under the browser, saved with the save bar (Cmd/Ctrl-S too). Core does each change through a helper
 * confined to the volume; each is recorded in Activity, which names the path, never the contents.
 */
import { useRef, useState, type ReactNode } from 'react';
import { VOLUME_UPLOAD_MAX } from '@vigil/shared';
import { Button } from '@/etro/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/etro/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/etro/ui/dropdown-menu';
import { Field, FieldLabel } from '@/etro/ui/field';
import { Input } from '@/etro/ui/input';
import { toast } from '@/etro/ui/toast';
import {
  CloseIcon,
  FileTextIcon,
  FolderIcon,
  FolderOpenIcon,
  FolderPlusIcon,
  MoreVerticalIcon,
  PencilIcon,
  TrashIcon,
  UploadIcon,
} from '@/etro/ui/icons';
import { reach, read, write, errorText } from '../../lib/api';
import { useRead } from '../../lib/reads';
import { mayLeave, useTextDraft } from '../../lib/drafts';
import { ago, bytes, dateTime } from '../../lib/format';
import { useAsk } from '../../components/AskFirst';
import { CodeEditor, type Lang } from '../../components/CodeEditor';
import { SaveBar } from '../../components/ConfigForm';
import { FaultNotice } from '../../components/FaultNotice';
import { useWork } from '../../components/use-work';
import { Why } from '../../components/why';
import { t } from '../../i18n';

/** Says so when a folder has more than one answer holds: the browser shows the first of them. */
export function saidOfMore(shown: number, total: number | undefined, dir: string) {
  if (total && total > shown)
    toast.info(t('volume.onlyTheFirst', { shown }), { description: t('volume.folderHasMore', { path: dir, total }) });
}

/** an entry of a folder in a volume, as BrowseVolume answers it */
export interface Entry {
  name: string;
  dir: boolean;
  size: number;
  mtime: number;
}

/** a volume's path as Core takes it ('/a/b' → 'a/b') */
const rel = (path: string) => path.replace(/^\/+/, '');
export const parentOf = (path: string) => {
  const i = path.lastIndexOf('/');
  return i <= 0 ? '/' : path.slice(0, i);
};
export const joinPath = (dir: string, name: string) => `${dir === '/' ? '' : dir}/${name}`;
const baseOf = (path: string) => path.split('/').pop() ?? path;

/** the language a file is written in, from its name */
function langOf(path: string): Lang {
  const name = baseOf(path).toLowerCase();
  if (/\.(ya?ml)$/.test(name)) return 'yaml';
  if (/\.(json|jsonc|json5)$/.test(name)) return 'json';
  if (/\.(m?[jt]sx?|cjs)$/.test(name)) return 'ts';
  if (/\.toml$/.test(name)) return 'toml';
  if (/^dockerfile|\.dockerfile$|^containerfile/.test(name)) return 'dockerfile';
  if (/^\.env|\.env$|\.(ini|conf|cfg|properties)$/.test(name)) return 'env';
  if (/\.(sh|bash|zsh|ash)$|^(entrypoint|docker-entrypoint)/.test(name)) return 'shell';
  return 'text';
}

/** what changed in the volume: the folders to read again, where the browser goes, and the path that went */
export type Changed = (dirs: string[], to?: string, gone?: string) => void;

/** Upload, New folder and the chosen entry's More (Rename or move, Delete), for someone with Manage on the server. */
export function FileActions(p: {
  server: string;
  volume: string;
  /** the folder new things go into ('/' is the top) */
  folder: string;
  chosen: { path: string; dir: boolean } | null;
  onChanged: Changed;
}) {
  const input = useRef<HTMLInputElement>(null);
  const upload = useWork();
  const { ask, Asking } = useAsk();
  const [making, setMaking] = useState(false);
  const [moving, setMoving] = useState<string | null>(null);

  const send = (file: File) => {
    const target = joinPath(p.folder, file.name);
    if (file.size > VOLUME_UPLOAD_MAX) {
      toast.error(t('volume.nameIsTooLarge', { name: file.name }), {
        description: t('volume.aFileUploadedIntoA', { bytes: bytes(VOLUME_UPLOAD_MAX) }),
      });
      return;
    }
    void upload.run(async () => {
      const q = new URLSearchParams({ server: p.server, volume: p.volume, path: rel(target) });
      const r = await reach(`/volume-data/files/upload?${q}`, {
        method: 'POST',
        headers: { 'content-type': 'application/octet-stream', 'x-vigil-upload': '1' },
        body: file,
      }).catch((e: unknown) => {
        toast.error(t('volume.nameWasNotUploaded', { name: file.name }), { description: errorText(e) });
        throw e;
      });
      if (!r.ok) {
        const why = ((await r.json().catch(() => null)) as { error?: string } | null)?.error ?? `${r.status}`;
        toast.error(t('volume.nameWasNotUploaded', { name: file.name }), { description: why });
        throw new Error(why);
      }
      p.onChanged([p.folder], target);
    });
  };

  const remove = async (c: { path: string; dir: boolean }) => {
    const ok = await ask({
      title: t('volume.deletePop', { pop: baseOf(c.path) }),
      body: c.dir ? t('volume.theFolderPathAndEverything', { path: c.path }) : t('volume.pathGoesForGood', { path: c.path }),
      confirm: c.dir ? t('volume.deleteFolder2') : t('volume.deleteFile2'),
      danger: true,
    });
    if (!ok) return;
    try {
      await write('DeleteVolumeFile', { server: p.server, volume: p.volume, path: rel(c.path) });
      toast.success(t('volume.deletedPop', { pop: baseOf(c.path) }), { description: t('volume.fromVolume', { volume: p.volume }) });
      p.onChanged([parentOf(c.path), ...(c.dir ? [c.path] : [])], parentOf(c.path), c.path);
    } catch (e) {
      toast.error(t('volume.popWasNotDeleted', { pop: baseOf(c.path) }), { description: errorText(e) });
    }
  };

  const more = p.chosen ? t('volume.moreForPath', { path: p.chosen.path }) : t('volume.chooseAFileOrFolder');
  return (
    <>
      <input
        ref={input}
        type="file"
        hidden
        onChange={(e) => {
          const f = e.currentTarget.files?.[0];
          e.currentTarget.value = '';
          if (f) send(f);
        }}
      />
      <Button
        variant="outline"
        size="sm"
        title={t('volume.intoFolder', { folder: p.folder })}
        working={upload.working}
        seal={upload.seal}
        onClick={() => !upload.working && input.current?.click()}
      >
        <UploadIcon aria-hidden="true" />
        {upload.working ? t('work.uploading') : upload.status === 'done' ? t('volume.uploaded') : t('volume.upload')}
      </Button>
      <Button variant="ghost" size="sm" onClick={() => setMaking(true)}>
        <FolderPlusIcon aria-hidden="true" />
        {t('volume.newFolder')}
      </Button>
      {p.chosen ? (
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label={more} title={more} />}>
            <MoreVerticalIcon aria-hidden="true" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-48">
            <DropdownMenuItem onClick={() => setMoving(p.chosen!.path)}>
              <PencilIcon aria-hidden="true" />
              {t('volume.renameOrMove')}
            </DropdownMenuItem>
            <DropdownMenuItem variant="destructive" onClick={() => void remove(p.chosen!)}>
              <TrashIcon aria-hidden="true" />
              {p.chosen.dir ? t('volume.deleteFolder') : t('volume.deleteFile')}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        <Why why={more}>
          <Button variant="ghost" size="icon-sm" aria-label={more}>
            <MoreVerticalIcon aria-hidden="true" />
          </Button>
        </Why>
      )}
      <NameDialog
        open={making}
        onClose={() => setMaking(false)}
        title={t('volume.newFolder')}
        description={t('volume.inVItBelongsTo', {
          v: p.folder === '/' ? t('volume.theTopOfVolume', { volume: p.volume }) : p.folder,
        })}
        label={t('volume.name')}
        start=""
        placeholder={t('volume.config')}
        confirm={t('volume.makeFolder')}
        ready={(v) => !!v.trim() && !v.includes('/')}
        need={t('volume.typeANameWithoutASlash')}
        onSave={async (v) => {
          const made = joinPath(p.folder, v.trim());
          await write('CreateVolumeFolder', { server: p.server, volume: p.volume, path: rel(made) });
          p.onChanged([p.folder], made);
        }}
      />
      <NameDialog
        open={moving !== null}
        onClose={() => setMoving(null)}
        title={t('volume.renameOrMovePop', { pop: baseOf(moving ?? '') })}
        description={t('volume.itsNewPathInThe')}
        label={t('volume.newPath')}
        start={moving ?? ''}
        confirm={t('volume.move')}
        ready={(v) => !!v.trim() && v.trim() !== moving}
        need={t('volume.typeAnotherPath')}
        onSave={async (v) => {
          const from = moving!;
          const dir = p.chosen?.dir;
          const dest = `/${rel(v.trim())}`;
          await write('MoveVolumeFile', { server: p.server, volume: p.volume, from: rel(from), to: rel(dest) });
          p.onChanged([parentOf(from), parentOf(dest), ...(dir ? [from] : [])], dest, from);
        }}
      />
      <Asking />
    </>
  );
}

/** One field in a dialog (a new folder's name, a new path): Core's refusal said under it, the words kept. */
function NameDialog(p: {
  open: boolean;
  onClose: () => void;
  title: string;
  description: string;
  label: string;
  start: string;
  placeholder?: string;
  confirm: string;
  ready: (v: string) => boolean;
  /** why it cannot be saved yet (said on the button while `ready` is false) */
  need: string;
  onSave: (v: string) => Promise<void>;
}) {
  const [value, setValue] = useState(p.start);
  const [refused, setRefused] = useState('');
  const work = useWork();
  // each opening starts from what it was opened with
  const [was, setWas] = useState(p.open);
  if (was !== p.open) {
    setWas(p.open);
    if (p.open) {
      setValue(p.start);
      setRefused('');
    }
  }
  const save = async () => {
    if (!p.ready(value) || work.working) return;
    setRefused('');
    const r = await work.run(() => p.onSave(value));
    if (r.ok) p.onClose();
    else setRefused(errorText(r.error));
  };
  return (
    <Dialog open={p.open} onOpenChange={(o) => !o && p.onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{p.title}</DialogTitle>
          <DialogDescription>{p.description}</DialogDescription>
        </DialogHeader>
        <form
          className="grid min-w-0 gap-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <Field>
            <FieldLabel>{p.label}</FieldLabel>
            <Input
              value={value}
              onValueChange={(v) => setValue(String(v))}
              placeholder={p.placeholder}
              className="font-mono"
              autoFocus
              spellCheck={false}
              autoCapitalize="off"
              autoComplete="off"
            />
          </Field>
          {refused ? (
            <p role="alert" className="text-ui text-destructive-text">
              {refused}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={p.onClose}>
              {t('volume.cancel')}
            </Button>
            <Why why={p.ready(value) ? undefined : p.need}>
              <Button type="submit" working={work.working} seal={work.seal}>
                {p.confirm}
              </Button>
            </Why>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** A file in the browser's last column: its name, size and time, its contents (text only), Edit for Manage. */
export function Preview(p: {
  server: string;
  volume: string;
  path: string;
  entry?: Entry;
  /** counts up when the file was saved: it is read again */
  rev: number;
  onEdit?: () => void;
  editing?: boolean;
}) {
  const file = useRead(
    () => read('ReadVolumeFile', { server: p.server, volume: p.volume, path: p.path }),
    p.entry && !p.entry.dir ? [p.server, p.volume, p.path, p.rev] : null,
  );
  const binary = /\u0000/.test(file.value?.contents ?? '');
  // not UTF-8: what could not be read is U+FFFD here, and saving would write that into the file. An agent before 1.1.4
  // does not say, and a file with one of those in it is then taken for such a file
  const otherText = !!file.value && !binary && !(file.value.utf8 ?? !file.value.contents.includes('\uFFFD'));
  // only what is shown whole as text is edited (256 KB at most, no NUL)
  const editable = !!p.onEdit && !!file.value && !binary && !otherText && !file.value.truncated;
  return (
    <div className="grid min-w-0 content-start gap-3">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <span className="inline-flex min-w-0 items-center gap-2 font-medium">
          <FileTextIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
          <span className="truncate">{baseOf(p.path)}</span>
        </span>
        {p.entry ? (
          <span className="text-meta text-muted-foreground tabular-nums">
            {bytes(p.entry.size)} · {dateTime(p.entry.mtime)}
          </span>
        ) : null}
        {editable ? (
          <Why why={p.editing ? t('volume.editingBelow') : undefined}>
            <Button variant="outline" size="xs" className="ms-auto" onClick={() => !p.editing && p.onEdit?.()}>
              <PencilIcon aria-hidden="true" />
              {t('volume.edit2')}
            </Button>
          </Why>
        ) : null}
      </div>
      <FaultNotice of={file} />
      {file.value ? (
        binary ? (
          <p className="text-ui text-muted-foreground">{t('volume.aBinaryFileItIs')}</p>
        ) : (
          <>
            <CodeEditor
              label={t('volume.contentsOfPath', { path: p.path })}
              value={file.value.contents}
              lang={langOf(p.path)}
              readOnly
              minHeight={200}
            />
            {otherText ? <p className="text-meta text-muted-foreground">{t('volume.notUtf8')}</p> : null}
            {file.value.truncated ? <p className="text-meta text-muted-foreground">{t('volume.theFirst256KbAre')}</p> : null}
          </>
        )
      ) : file.fault ? null : (
        <p role="status" className="text-ui text-muted-foreground">
          {t('volume.reading')}
        </p>
      )}
    </div>
  );
}

/**
 * What the volume holds at the top, in the browser's free room while nothing is chosen: how many folders and files,
 * its size, and its README when it has one, else what changed last (each opens in the columns).
 */
export function AtTop(p: { entries: Entry[]; size?: number; readme?: ReactNode; onOpen: (path: string) => void }) {
  const folders = p.entries.filter((e) => e.dir).length;
  const files = p.entries.length - folders;
  const recent = [...p.entries].sort((a, b) => b.mtime - a.mtime).slice(0, 10);
  return (
    <aside aria-label={t('volume.atTheTopOfThe')} className="grid min-w-0 content-start gap-3">
      <p className="inline-flex items-center gap-2 font-medium">
        <FolderOpenIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        <span>
          {t('volume.foldersFilesAtTop', { folders: t('count.folder', { n: folders }), files: t('count.file', { n: files }) })}
          {p.size !== undefined ? ` ${t('volume.bytesInAll', { bytes: bytes(p.size) })}` : ''}
        </span>
      </p>
      {p.readme ?? (
        <>
          <p className="text-ui text-muted-foreground">{t('volume.changedLastNewestFirstChoose')}</p>
          <div role="list" aria-label={t('volume.changedLastAtTheTop')} className="grid gap-px">
            {recent.map((e) => (
              <div role="listitem" key={e.name}>
                <button
                  type="button"
                  onClick={() => p.onOpen(joinPath('/', e.name))}
                  className="flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left text-ui hover:bg-accent focus-visible:focus-ring focus-visible:outline-none"
                >
                  {e.dir ? (
                    <FolderIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                  ) : (
                    <FileTextIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                  )}
                  <span className="min-w-0 truncate font-medium">{e.name}</span>
                  <span className="ms-auto shrink-0 text-meta text-muted-foreground">
                    {t('volume.entryChanged', { what: e.dir ? t('volume.folderWord') : bytes(e.size), ago: ago(e.mtime) })}
                  </span>
                </button>
              </div>
            ))}
          </div>
        </>
      )}
    </aside>
  );
}

/** One text file open for editing, the width of the card; saved with the save bar (Cmd/Ctrl-S too). */
export function FileEditor(p: { server: string; volume: string; path: string; onClose: () => void; onSaved: () => void }) {
  const file = useRead(() => read('ReadVolumeFile', { server: p.server, volume: p.volume, path: p.path }), [p.server, p.volume, p.path]);
  const d = useTextDraft(file.value?.contents);
  const save = async () => {
    await write('WriteVolumeFile', { server: p.server, volume: p.volume, path: rel(p.path), contents: d.value });
    file.refetch();
    p.onSaved();
  };
  const close = () => void mayLeave().then((ok) => ok && p.onClose());
  return (
    <section aria-label={t('volume.editingPath', { path: p.path })} className="grid min-w-0 gap-3 border-t border-border px-4 py-4">
      <div className="flex min-w-0 items-center gap-2">
        <PencilIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        <span className="font-medium">{t('volume.editing')}</span>
        <span className="min-w-0 truncate font-mono text-ui text-muted-foreground">{p.path}</span>
        <Why why={d.dirty ? t('volume.saveOrDiscardTheChange') : undefined}>
          <Button variant="ghost" size="xs" className="ms-auto" onClick={() => !d.dirty && close()}>
            <CloseIcon aria-hidden="true" />
            {t('volume.close')}
          </Button>
        </Why>
      </div>
      <FaultNotice of={file} />
      {file.value ? (
        <CodeEditor label={t('volume.editPath', { path: p.path })} value={d.value} onChange={d.set} lang={langOf(p.path)} minHeight={320} />
      ) : file.fault ? null : (
        <p role="status" className="text-ui text-muted-foreground">
          {t('volume.reading')}
        </p>
      )}
      <SaveBar dirty={d.dirty} count={1} label={t('volume.saveFile')} onReset={d.reset} conflict={d.conflictBar} onSave={save} />
    </section>
  );
}
