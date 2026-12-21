/** Where an alerter sends: each kind's name, its one line and its mark, in one order for the new flow, the
 * alerter's page, its empty list and the list's cards. */
import { t } from '../i18n';

export type NotificationChannelKind =
  'Browser' | 'Slack' | 'Discord' | 'Ntfy' | 'Pushover' | 'Telegram' | 'Gotify' | 'Teams' | 'GoogleChat' | 'Email' | 'Matrix' | 'Custom';

export const ALERTER_KINDS: { value: NotificationChannelKind; title: string; line: string }[] = [
  // Vigil: Web Push to the browsers (and installed apps) people turn it on in, on https or localhost
  {
    value: 'Browser',
    get title() {
      return t('app.browserNotifications');
    },
    get line() {
      return t('app.onThisBrowserAndAny');
    },
  },
  {
    value: 'Slack',
    get title() {
      return t('app.slack');
    },
    get line() {
      return t('app.anIncomingWebhookPostsTo');
    },
  },
  {
    value: 'Discord',
    get title() {
      return t('app.discord');
    },
    get line() {
      return t('app.aChannelWebhook');
    },
  },
  {
    value: 'GoogleChat',
    get title() {
      return t('app.googleChat');
    },
    get line() {
      return t('app.aSpaceSIncomingWebhook');
    },
  },
  {
    value: 'Ntfy',
    title: 'ntfy',
    get line() {
      return t('app.pushToATopicOn');
    },
  },
  {
    value: 'Pushover',
    get title() {
      return t('app.pushover');
    },
    get line() {
      return t('app.pushToPhonesAndDesktops');
    },
  },
  {
    value: 'Telegram',
    get title() {
      return t('app.telegram');
    },
    get line() {
      return t('app.aBotWritesToA');
    },
  },
  {
    value: 'Gotify',
    get title() {
      return t('app.gotify');
    },
    get line() {
      return t('app.yourOwnPushServer');
    },
  },
  {
    value: 'Teams',
    get title() {
      return t('app.microsoftTeams');
    },
    get line() {
      return t('app.aWorkflowPostsToA');
    },
  },
  {
    value: 'Email',
    get title() {
      return t('app.email');
    },
    get line() {
      return t('app.throughYourSmtpServer');
    },
  },
  {
    value: 'Matrix',
    get title() {
      return t('app.matrix');
    },
    get line() {
      return t('app.aMessageInARoom');
    },
  },
  {
    value: 'Custom',
    get title() {
      return t('app.webhook');
    },
    get line() {
      return t('app.signedJsonToAnyAddress');
    },
  },
];

/** a kind by its value (an unknown one reads as a webhook) */
export const kindOf = (it: string | undefined) => ALERTER_KINDS.find((k) => k.value === it) ?? ALERTER_KINDS[ALERTER_KINDS.length - 1]!;
