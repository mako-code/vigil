/**
 * `vigil approvals …`: approval requests, policies and break-glass from a terminal.
 *
 * A request is made by the call it stands for (`vigil app deploy` on a protected app prints the request and exits 2);
 * here it is read, decided by someone else, or taken back. Break-glass is started in Vigil itself, signed in, with the
 * password again: an API key starts none, so this CLI only shows and ends windows.
 */
import type { ApprovalPolicy, ApprovalRequest, ApprovalRequestDetail, BreakGlass } from '@vigil/shared';

export interface ApprovalsCli {
  api<T = any>(name: string, params?: object): Promise<T>;
  die(msg: string, code?: number): never;
  table(rows: string[][]): void;
  flags: Record<string, string | boolean>;
  json: boolean;
  dim(s: string): string;
  amber(s: string): string;
  bold(s: string): string;
  /** the address of Vigil, for the link to a request's page */
  url: string;
}

const USAGE = `Usage:
  vigil approvals [list] [--status pending|approved|rejected|withdrawn|expired|stale|all] [--mine] [--decidable]
  vigil approvals show ID
  vigil approvals approve ID [--comment "…"]
  vigil approvals reject ID [--comment "…"]
  vigil approvals withdraw ID
  vigil approvals policy APP | --env E                       (show)
  vigil approvals policy set APP | --env E [--groups a,b] [--required N] [--covers deploy,destroy,config] [--expires HOURS]
  vigil approvals policy remove APP | --env E
  vigil approvals break-glass [history]
  vigil approvals break-glass end [ID]`;

const ago = (ts: number) => {
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
  return s < 90
    ? `${s} s ago`
    : s < 5400
      ? `${Math.round(s / 60)} min ago`
      : s < 129_600
        ? `${Math.round(s / 3600)} h ago`
        : `${Math.round(s / 86_400)} d ago`;
};
const until = (ts: number) => {
  const s = Math.round((ts - Date.now()) / 1000);
  return s <= 0 ? 'now' : s < 5400 ? `in ${Math.max(1, Math.round(s / 60))} min` : `in ${Math.round(s / 3600)} h`;
};
const WHAT: Record<string, (name: string) => string> = {
  DeployApp: (n) => `Deploy ${n}`,
  RollbackApp: (n) => `Roll back ${n}`,
  RunAppService: (n) => `Run a service of ${n}`,
  DestroyApp: (n) => `Destroy ${n}`,
  DeleteApp: (n) => `Delete ${n}`,
  UpdateApp: (n) => `Change the config of ${n}`,
  RenameApp: (n) => `Rename ${n}`,
  WriteAppFile: (n) => `Write a file of ${n}`,
  '': (n) => `Change secrets in ${n}`,
  // a change that weakens what protects something: decided like any other request
  SetApprovalPolicy: (n) => `Weaken the approval policy of ${n}`,
  DeleteApprovalPolicy: (n) => `Remove the approval policy of ${n}`,
  UpdateSecretEnvironment: (n) => `Unprotect the secret environment ${n}`,
  DeleteSecretEnvironment: (n) => `Delete the protected secret environment ${n}`,
};
const WHY_NOT: Record<string, string> = {
  own: 'you asked for it',
  service: 'a service user decides nothing',
  not_approver: 'you are not one of its approvers',
  no_permission: 'you lack the permission on its target',
  decided: 'you already decided',
  limited_key: 'this API key decides no such request',
  changed: 'what it is about changed since',
  closed: 'it no longer waits',
};

/** Two texts as a line diff: what left, what came (the middle that is the same is left out but for two lines around). */
function diffLines(before: string, after: string): string[] {
  const a = before.split('\n');
  const b = after.split('\n');
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const out: string[] = [];
  for (const l of a.slice(Math.max(0, start - 2), start)) out.push(`  ${l}`);
  for (const l of a.slice(start, endA)) out.push(`- ${l}`);
  for (const l of b.slice(start, endB)) out.push(`+ ${l}`);
  for (const l of a.slice(endA, endA + 2)) out.push(`  ${l}`);
  return out;
}

export async function approvalsCommand(rest: string[], cli: ApprovalsCli): Promise<void> {
  const { flags, die, api } = cli;
  const [sub = 'list', a1, a2] = rest;
  const comment = typeof flags.comment === 'string' ? flags.comment : undefined;
  const target = (ref: string | undefined) => {
    if (typeof flags.env === 'string') return { type: 'SecretEnvironment', id: flags.env };
    return { type: 'App', id: ref ?? die(USAGE) };
  };
  const line = (r: ApprovalRequest) => WHAT[r.operation]?.(r.target_name) ?? `${r.operation} ${r.target_name}`;

  switch (sub) {
    case 'ls':
    case 'list': {
      const status = typeof flags.status === 'string' ? flags.status : 'pending';
      const rows = await api<ApprovalRequest[]>('ListApprovalRequests', {
        ...(status === 'all' ? {} : { status }),
        mine: !!flags.mine,
        decidable: !!flags.decidable,
      });
      if (cli.json) return console.log(JSON.stringify(rows, null, 2));
      if (!rows.length) return console.log(status === 'pending' ? 'No request waits.' : 'No such requests.');
      cli.table([
        ['ID', 'WHAT', 'ASKED BY', 'WHEN', 'APPROVALS', 'STATUS'],
        ...rows.map((r) => [
          r.id,
          line(r),
          r.requested_by_name || '(gone)',
          ago(r.requested_at),
          `${r.approvals}/${r.required}`,
          r.status === 'pending'
            ? r.may_decide
              ? cli.amber('yours to decide')
              : r.changed
                ? 'pending (changed since)'
                : `pending, closes ${until(r.expires_at)}`
            : r.status,
        ]),
      ]);
      return;
    }
    case 'show': {
      const r = await api<ApprovalRequestDetail>('GetApprovalRequest', { id: a1 ?? die(USAGE) });
      if (cli.json) return console.log(JSON.stringify(r, null, 2));
      console.log(cli.bold(line(r)));
      console.log(
        `${r.status}${r.status === 'pending' ? `, closes ${until(r.expires_at)}` : r.closed_reason ? ` (${r.closed_reason})` : ''} · asked by ${r.requested_by_name || '(gone)'} ${ago(r.requested_at)} · ${r.origin} · ${r.approvals} of ${r.required} approvals`,
      );
      if (r.comment) console.log(`"${r.comment}"`);
      for (const d of r.decisions)
        console.log(
          `  ${d.decision === 'approve' ? 'approved' : 'rejected'} by ${d.username} ${ago(d.ts)}${d.comment ? `: "${d.comment}"` : ''}`,
        );
      if (r.changed)
        console.log(cli.amber('What it is about changed since it was asked for: it can no longer be approved. Ask for it again.'));
      if (r.params && Object.keys(r.params).length) console.log(`\nParams: ${JSON.stringify(r.params)}`);
      if (r.lines) {
        console.log('');
        cli.table([
          ['NAME', 'CHANGE'],
          ...r.lines.map((l) => [
            l.key + (l.target_name ? ` (${l.target_name})` : ''),
            l.change === 'new'
              ? 'a first value'
              : l.change === 'removed'
                ? 'value removed'
                : `value changed (was version ${l.prev_version})`,
          ]),
        ]);
        console.log(cli.dim('Values are never shown here.'));
      }
      if (r.file) console.log(`\nFile ${r.file.path}:\n${r.file.after}`);
      if (r.before !== undefined && r.after !== undefined && !r.file) {
        const d = r.before === r.after ? [] : diffLines(r.before, r.after);
        console.log(
          `\n${r.kind === 'protection' ? 'The protection, as it is and as this leaves it' : r.kind === 'config' ? 'The change' : r.before ? `Since the last deploy${r.last_deployed_at ? ` (${ago(r.last_deployed_at)})` : ''}` : 'The config (never deployed with approvals on)'}:`,
        );
        console.log(d.length ? d.join('\n') : r.before ? cli.dim('  the config is the one last deployed') : r.after);
      }
      console.log('');
      console.log(
        r.may_decide
          ? `Yours to decide: vigil approvals approve ${r.id}   or   vigil approvals reject ${r.id}`
          : r.status === 'pending'
            ? cli.dim(`Not yours to decide: ${WHY_NOT[r.why_not] ?? r.why_not}.`)
            : '',
      );
      console.log(cli.dim(`${cli.url}/approvals/${r.id}`));
      return;
    }
    case 'approve':
    case 'reject': {
      const r = await api<{ request: ApprovalRequest; run_id?: string }>(sub === 'approve' ? 'ApproveRequest' : 'RejectRequest', {
        id: a1 ?? die(USAGE),
        ...(comment ? { comment } : {}),
      });
      if (cli.json) return console.log(JSON.stringify(r, null, 2));
      const q = r.request;
      if (sub === 'reject') return console.log(`Rejected: ${line(q)}. Nothing runs.`);
      if (q.status !== 'approved')
        return console.log(`Approved (${q.approvals} of ${q.required}): ${line(q)} waits for ${q.required - q.approvals} more.`);
      console.log(
        `Approved: ${line(q)}${r.run_id ? ` started as ${q.requested_by_name} (run ${r.run_id})` : q.kind === 'secret_change' ? ': the change is applied' : ': the change is made'}.`,
      );
      if (r.run_id) console.log(cli.dim(`${cli.url}/activity/${r.run_id}`));
      return;
    }
    case 'withdraw': {
      const r = await api<{ request: ApprovalRequest }>('WithdrawApprovalRequest', { id: a1 ?? die(USAGE) });
      return console.log(cli.json ? JSON.stringify(r, null, 2) : `Withdrawn: ${line(r.request)}.`);
    }
    case 'policy': {
      const verb = a1 === 'set' || a1 === 'remove' ? a1 : 'show';
      const t = target(verb === 'show' ? a1 : a2);
      // a change that weakens the protection in force is not made here: Core answers with a request, which is said
      // (with its id and who decides it) where every waiting call is, and the exit status is 2
      if (verb === 'remove') {
        await api('DeleteApprovalPolicy', { target: t });
        return console.log(
          t.type === 'App'
            ? `${t.id} is no longer protected. What waited on it is withdrawn.`
            : `${t.id} has no approval policy of its own any more: the admins approve its changes while it is protected.`,
        );
      }
      if (verb === 'set') {
        const list = (f: string) =>
          typeof flags[f] === 'string'
            ? String(flags[f])
                .split(',')
                .map((s) => s.trim())
                .filter(Boolean)
            : undefined;
        const num = (f: string) => (flags[f] === undefined ? undefined : Number(flags[f]));
        const p = await api<ApprovalPolicy>('SetApprovalPolicy', {
          target: t,
          approver_groups: list('groups'),
          required: num('required'),
          covers: list('covers'),
          expires_hours: num('expires'),
        });
        if (cli.json) return console.log(JSON.stringify(p, null, 2));
        return console.log(
          `${p.target_name}: ${p.required} of ${p.approver_groups.length ? p.approver_groups.map((g) => g.name).join(' or ') : t.type === 'App' ? 'those who manage it' : 'the admins'} approve${p.covers.length ? ` ${p.covers.join(', ')}` : ' its changes'}; a request closes after ${p.expires_hours} h.`,
        );
      }
      const r = await api<{ policy: ApprovalPolicy | null; protected: boolean; waiting?: string | null }>('GetApprovalPolicy', {
        target: t,
      });
      if (cli.json) return console.log(JSON.stringify(r, null, 2));
      if (r.waiting) console.log(cli.amber(`A change that weakens this protection waits for approval: vigil approvals show ${r.waiting}`));
      if (!r.policy)
        return console.log(
          r.protected ? `${t.id} is protected: the admins approve its changes (no policy of its own).` : `${t.id} is not protected.`,
        );
      const p = r.policy;
      console.log(`${p.target_name} is ${r.protected ? 'protected' : 'not protected (the policy applies once it is)'}.`);
      console.log(
        `  approvers   ${p.approver_groups.length ? p.approver_groups.map((g) => g.name).join(', ') : t.type === 'App' ? 'whoever holds Manage on it' : 'the admins'}`,
      );
      console.log(`  required    ${p.required}`);
      if (t.type === 'App') console.log(`  covers      ${p.covers.join(', ')}`);
      console.log(`  closes      after ${p.expires_hours} h`);
      return;
    }
    case 'break-glass':
    case 'breakglass': {
      if (a1 === 'end') {
        const bg = await api<BreakGlass>('EndBreakGlass', a2 ? { id: a2 } : {});
        return console.log(
          cli.json
            ? JSON.stringify(bg, null, 2)
            : `Ended the break-glass window of ${bg.username}: ${bg.bypassed} action${bg.bypassed === 1 ? '' : 's'} went through without approval.`,
        );
      }
      if (a1 === 'start')
        die(
          'Break-glass is started in Vigil itself, signed in, with your password again (Security › Approvals › Break glass): an API key starts none.',
        );
      if (a1 === 'history') {
        const rows = await api<BreakGlass[]>('ListBreakGlass', {});
        if (cli.json) return console.log(JSON.stringify(rows, null, 2));
        if (!rows.length) return console.log('No break-glass window was ever opened.');
        cli.table([
          ['WHO', 'STARTED', 'ENDED', 'WENT THROUGH', 'REASON'],
          ...rows.map((b) => [
            b.username || '(gone)',
            new Date(b.started_at).toISOString(),
            b.ended_at ? `${new Date(b.ended_at).toISOString()} (${b.ended_reason})` : cli.amber('open'),
            String(b.bypassed),
            b.reason,
          ]),
        ]);
        return;
      }
      const r = await api<{ mine: BreakGlass | null; active: BreakGlass[] }>('GetBreakGlass', {});
      if (cli.json) return console.log(JSON.stringify(r, null, 2));
      if (!r.active.length) return console.log('No break-glass window is open.');
      for (const b of r.active)
        console.log(
          cli.amber(
            `${b.username} has break-glass open until ${new Date(b.expires_at).toISOString()} (${b.bypassed} went through): ${b.reason}  [${b.id}]`,
          ),
        );
      return;
    }
    default:
      die(USAGE);
  }
}
