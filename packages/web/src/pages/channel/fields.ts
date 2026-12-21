/**
 * What a notification channel of each kind asks for, as one table both the channel's Endpoint tab and New channel read:
 * each kind's fields in order (its label, an example, its help on the page and in the flow, whether it is a credential
 * or code-like), and the checks the flow runs as it is typed (what is missing holds the step; what only looks wrong
 * says so). Every field also takes a variable (`${{ secret.NAME }}`), which no check questions.
 */
import { hasSecretRef } from '@vigil/shared';
import type { NotificationChannelKind } from '../../lib/alerter-kinds';
import { t } from '../../i18n';

export type Kind = NotificationChannelKind;
export interface Params {
  url: string;
  email: string;
  token: string;
  chat_id: string;
  smtp_host: string;
  smtp_port: number;
  smtp_user: string;
  smtp_password: string;
  smtp_from: string;
  smtp_tls: boolean;
  secret: string;
  body_template: string;
}
type TextKey = Exclude<keyof Params, 'smtp_port' | 'smtp_tls' | 'body_template'>;

export interface FieldSpec {
  k: TextKey;
  label: () => string;
  placeholder?: () => string;
  /** its help on the channel's page */
  line?: () => string;
  /** its help in New channel (the flow says it for a first-time reader) */
  flowLine?: () => string;
  /** a credential: dots, and the eye */
  secret?: boolean;
  mono?: boolean;
}

/** the fields of each kind, in order; Email's port and TLS, and a webhook's body template, are drawn apart */
export const FIELDS: Record<Kind, FieldSpec[]> = {
  Browser: [],
  Slack: [
    {
      k: 'url',
      label: () => t('alerter.webhookAddress'),
      placeholder: () => 'https://hooks.slack.com/services/…',
      line: () => t('alerter.fromYourSlackAppIncoming'),
      flowLine: () => t('alerter.inYourSlackAppIncoming'),
      mono: true,
    },
  ],
  Discord: [
    {
      k: 'url',
      label: () => t('alerter.webhookAddress'),
      placeholder: () => 'https://discord.com/api/webhooks/…',
      line: () => t('alerter.inTheChannelSSettings'),
      flowLine: () => t('alerter.inTheChannelSSettings2'),
      mono: true,
    },
  ],
  Teams: [
    {
      k: 'url',
      label: () => t('alerter.webhookAddress'),
      placeholder: () => 'https://….logic.azure.com/workflows/…',
      line: () => t('alerter.fromATeamsWorkflowThat'),
      flowLine: () => t('alerter.inTheChannelWorkflowsThen'),
      mono: true,
    },
  ],
  GoogleChat: [
    {
      k: 'url',
      label: () => t('alerter.webhookAddress'),
      placeholder: () => 'https://chat.googleapis.com/v1/spaces/…',
      line: () => t('alerter.fromTheSpaceAppsAnd'),
      flowLine: () => t('alerter.inTheSpaceAppsAnd'),
      mono: true,
    },
  ],
  Ntfy: [
    {
      k: 'url',
      label: () => t('alerter.topicAddress'),
      placeholder: () => 'https://ntfy.sh/your-topic',
      flowLine: () => t('alerter.theServerAndTheTopic'),
      mono: true,
    },
    {
      k: 'token',
      label: () => t('alerter.accessToken'),
      line: () => t('alerter.forAProtectedTopic'),
      flowLine: () => t('alerter.onlyForAProtectedTopic'),
      secret: true,
      mono: true,
    },
    {
      k: 'email',
      label: () => t('alerter.alsoEmail'),
      placeholder: () => 'you@example.com',
      line: () => t('alerter.ntfyForwardsEachAlertTo2'),
      flowLine: () => t('alerter.ntfyForwardsEachAlertTo'),
    },
  ],
  Pushover: [
    {
      k: 'token',
      label: () => t('alerter.appToken'),
      line: () => t('alerter.yourApplicationSApiToken'),
      flowLine: () => t('alerter.makeAnApplicationOnPushover'),
      secret: true,
      mono: true,
    },
    {
      k: 'chat_id',
      label: () => t('alerter.userKey'),
      line: () => t('alerter.theUserOrGroupThat'),
      flowLine: () => t('alerter.theUserOrGroupThat2'),
      mono: true,
    },
    {
      k: 'url',
      label: () => t('alerter.apiAddress'),
      placeholder: () => 'https://api.pushover.net/1/messages.json',
      line: () => t('alerter.leaveEmptyForPushoverS'),
      mono: true,
    },
  ],
  Telegram: [
    {
      k: 'token',
      label: () => t('alerter.botToken'),
      placeholder: () => t('alerter.bcDef'),
      line: () => t('alerter.fromBotfather'),
      flowLine: () => t('alerter.talkToBotfatherNewbotGives'),
      secret: true,
      mono: true,
    },
    {
      k: 'chat_id',
      label: () => t('alerter.chatId'),
      placeholder: () => '-1001234567890',
      line: () => t('alerter.theChatOrChannelThe'),
      flowLine: () => t('alerter.theChatOrChannelIt'),
      mono: true,
    },
    {
      k: 'url',
      label: () => t('alerter.apiAddress'),
      placeholder: () => 'https://api.telegram.org',
      line: () => t('alerter.onlyForABotApi'),
      mono: true,
    },
  ],
  Gotify: [
    { k: 'url', label: () => t('alerter.serverAddress'), placeholder: () => 'https://gotify.example.com', mono: true },
    {
      k: 'token',
      label: () => t('alerter.appToken'),
      line: () => t('alerter.fromGotifySAppsPage'),
      flowLine: () => t('alerter.onYourGotifyServerApps'),
      secret: true,
      mono: true,
    },
  ],
  Matrix: [
    { k: 'url', label: () => t('alerter.homeserver'), placeholder: () => 'https://matrix.org', mono: true },
    {
      k: 'token',
      label: () => t('alerter.accessToken'),
      line: () => t('alerter.aBotAccountSToken2'),
      flowLine: () => t('alerter.aBotAccountSToken'),
      secret: true,
      mono: true,
    },
    {
      k: 'chat_id',
      label: () => t('alerter.roomId'),
      placeholder: () => t('alerter.abc123MatrixOrg'),
      line: () => t('alerter.theRoomSInternalId'),
      flowLine: () => t('alerter.inTheRoomSSettings'),
      mono: true,
    },
  ],
  Email: [
    {
      k: 'email',
      label: () => t('alerter.to'),
      placeholder: () => t('alerter.opsExampleComOncallExample'),
      line: () => t('alerter.separateAddressesWithCommas'),
    },
    { k: 'smtp_from', label: () => t('alerter.from'), placeholder: () => t('alerter.vigil') },
    { k: 'smtp_host', label: () => t('alerter.smtpHost'), placeholder: () => 'smtp.example.com', mono: true },
    { k: 'smtp_user', label: () => t('alerter.user'), placeholder: () => t('alerter.emptySendsWithoutSigningIn') },
    { k: 'smtp_password', label: () => t('alerter.password'), secret: true },
  ],
  Custom: [
    {
      k: 'url',
      label: () => t('alerter.address'),
      placeholder: () => 'https://example.com/hooks/vigil',
      line: () => t('alerter.eachAlertIsPostedAs'),
      flowLine: () => t('alerter.eachAlertIsPostedAs2'),
      mono: true,
    },
    {
      k: 'secret',
      label: () => t('alerter.signingSecret'),
      placeholder: () => t('alerter.alertSigningKey'),
      line: () => t('alerter.signsEachRequestXVigil'),
      flowLine: () => t('alerter.signsEveryRequestXVigil'),
      secret: true,
      mono: true,
    },
  ],
};

export const blank = (): Params => ({
  url: '',
  email: '',
  token: '',
  chat_id: '',
  smtp_host: '',
  smtp_port: 587,
  smtp_user: '',
  smtp_password: '',
  smtp_from: '',
  smtp_tls: true,
  secret: '',
  body_template: '',
});

// ---------------------------------------------------------------- checks as it is typed (New channel)

export type Problem = { level: 'error' | 'warn'; text: string };
const isHttp = (s: string) => /^https?:\/\/[^/\s]+/i.test(s);
const isEmail = (s: string) => /^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/.test(s.trim());

/** what each field is, as the summary's "Still needed" says it */
export const FIELD_NEED: Partial<Record<keyof Params, () => string>> = {
  url: () => t('alerter.needItsAddress'),
  token: () => t('alerter.needAToken'),
  chat_id: () => t('alerter.whereItWrites'),
  email: () => t('alerter.whoGetsTheAlerts'),
  smtp_from: () => t('alerter.whoTheAlertsComeFrom'),
  smtp_host: () => t('alerter.needAMailServer'),
};

/** what is wrong with each field for this kind, in words; errors hold the step, warnings only say */
export function problemsOf(kind: Kind, p: Params): Partial<Record<keyof Params, Problem>> {
  const out: Partial<Record<keyof Params, Problem>> = {};
  const need = (k: keyof Params, text: string) => {
    if (!String(p[k]).trim()) out[k] = { level: 'error', text };
  };
  const http = (k: keyof Params, what: string) => {
    const v = String(p[k]).trim();
    if (v && !hasSecretRef(v) && !isHttp(v)) out[k] = { level: 'error', text: t('alerter.whatStartsWithHttpOr', { what }) };
  };
  const looks = (k: keyof Params, re: RegExp, text: string) => {
    const v = String(p[k]).trim();
    if (v && !hasSecretRef(v) && !out[k] && !re.test(v)) out[k] = { level: 'warn', text };
  };
  switch (kind) {
    case 'Slack':
      need('url', t('alerter.pasteTheWebhookAddressFrom'));
      http('url', t('alerter.aWebhookAddress'));
      looks('url', /^https:\/\/hooks\.slack\.com\//, t('alerter.slackSWebhooksStartWith'));
      break;
    case 'Discord':
      need('url', t('alerter.pasteTheChannelSWebhook'));
      http('url', t('alerter.aWebhookAddress'));
      looks('url', /^https:\/\/(\w+\.)?discord(app)?\.com\/api\/webhooks\//, t('alerter.discordSWebhooksLookLike'));
      break;
    case 'Teams':
      need('url', t('alerter.pasteTheWorkflowSWebhook'));
      http('url', t('alerter.aWebhookAddress'));
      break;
    case 'GoogleChat':
      need('url', t('alerter.pasteTheSpaceSWebhook'));
      http('url', t('alerter.aWebhookUrl'));
      looks('url', /^https:\/\/chat\.googleapis\.com\/v1\/spaces\//, t('alerter.aSpaceSWebhooksStart'));
      break;
    case 'Ntfy':
      need('url', t('alerter.giveTheTopicSAddress'));
      http('url', t('alerter.aTopicAddress'));
      looks('url', /^https?:\/\/[^/]+\/[\w-]+/, t('alerter.addTheTopicAfterThe'));
      if (p.email.trim() && !hasSecretRef(p.email) && !isEmail(p.email))
        out.email = { level: 'error', text: t('alerter.thatIsNotAnEmail') };
      break;
    case 'Pushover':
      need('token', t('alerter.giveYourApplicationSApi'));
      need('chat_id', t('alerter.giveTheUserOrGroup'));
      looks('token', /^[A-Za-z0-9]{30}$/, t('alerter.pushoverTokensAre30Letters'));
      looks('chat_id', /^[A-Za-z0-9]{30}$/, t('alerter.pushoverKeysAre30Letters'));
      http('url', t('alerter.anApiAddress'));
      break;
    case 'Telegram':
      need('token', t('alerter.giveTheBotSToken'));
      need('chat_id', t('alerter.giveTheChatTheBot'));
      looks('token', /^\d+:[\w-]{20,}$/, t('alerter.aBotTokenLooksLike'));
      looks('chat_id', /^(-?\d+|@\w+)$/, t('alerter.aChatIdIsA'));
      http('url', t('alerter.anApiAddress'));
      break;
    case 'Gotify':
      need('url', t('alerter.giveYourGotifyServerS'));
      http('url', t('alerter.aServerAddress'));
      need('token', t('alerter.giveAnAppTokenFrom'));
      break;
    case 'Matrix':
      need('url', t('alerter.giveTheHomeserverSAddress'));
      http('url', t('alerter.aHomeserverAddress'));
      need('token', t('alerter.giveTheBotAccountS'));
      need('chat_id', t('alerter.giveTheRoomSId'));
      looks('chat_id', /^!.+:.+$/, t('alerter.aRoomIdLooksLike'));
      break;
    case 'Email': {
      need('email', t('alerter.sayWhoGetsTheAlerts'));
      if (p.email.trim() && !hasSecretRef(p.email)) {
        const bad = p.email
          .split(',')
          .map((x) => x.trim())
          .filter((x) => x && !isEmail(x));
        if (bad.length) out.email = { level: 'error', text: t('alerter.badIsNotAnEmail', { bad: bad[0] }) };
      }
      need('smtp_from', t('alerter.sayWhoTheAlertsCome'));
      if (p.smtp_from.trim() && !hasSecretRef(p.smtp_from) && !isEmail(p.smtp_from.replace(/^.*<(.+)>$/, '$1')))
        out.smtp_from = { level: 'error', text: t('alerter.thatIsNotAnEmail') };
      need('smtp_host', t('alerter.giveYourSmtpServerS'));
      if (p.smtp_host.includes('://')) out.smtp_host = { level: 'error', text: t('alerter.onlyTheHostSmtpExample') };
      break;
    }
    case 'Custom':
      need('url', t('alerter.giveTheAddressAlertsAre'));
      http('url', t('alerter.anAddress'));
      if (p.secret && !hasSecretRef(p.secret) && p.secret.length < 16)
        out.secret = { level: 'warn', text: t('alerter.aSigningSecretOf16') };
      break;
  }
  return out;
}

// ---------------------------------------------------------------- words

export const LEVELS = [
  { value: 'Critical', label: () => t('alerter.critical') },
  { value: 'Warning', label: () => t('alerter.warning') },
  { value: 'Ok', label: () => t('alerter.resolved') },
] as const;
/** a level as a channel's filter says it (Ok is the resolved alert's level) */
export const levelWord = (l: string) =>
  l === 'Ok' ? t('alerter.resolved2') : l === 'Critical' ? t('alerter.critical') : l === 'Warning' ? t('alerter.warning') : l;
