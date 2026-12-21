/**
 * Running an execution from anywhere: start it, and let Activity and the page follow it. A failure to start
 * (no permission, already running) is said in a toast in Core's own words.
 */
import { execute, ApiError, ApprovalWaits, type ExecParams, type ExecuteName } from './api';
import { opWords } from './format';
import { failed, succeeded } from './outcome';
import { t } from '../i18n';

export async function runExecution<N extends ExecuteName>(name: N, params: ExecParams<N>, what?: string) {
  // the same execution on the same target: its start takes away the failure an earlier try left
  const key = `run:${name}:${JSON.stringify(params)}`;
  try {
    const u = await execute(name, params);
    succeeded(key);
    return u;
  } catch (e) {
    // approvals: asked for, not run (the app has said so): no failure
    if (e instanceof ApprovalWaits) return null;
    failed(key, {
      title: t('app.opwordsVDidnTStart', { opWords: opWords(name), name: what || 'none' }),
      body: e instanceof ApiError ? e.message : String(e),
    });
    return null;
  }
}
