/** Each kind of notification channel drawn with Etro's icons (lib/alerter-kinds.ts holds their words and order). */
import {
  BellDotIcon,
  BellRingIcon,
  BracesIcon,
  HashIcon,
  MailIcon,
  MessageIcon,
  MessagesIcon,
  RadioIcon,
  SendIcon,
  SmartphoneIcon,
  UsersIcon,
  WebhookIcon,
} from '@/etro/ui/icons';
import type { NotificationChannelKind } from '../../lib/alerter-kinds';
import type { Icon } from '../../lib/icons';

const KIND_ICON: Record<NotificationChannelKind, Icon> = {
  Browser: BellRingIcon,
  Slack: HashIcon,
  Discord: MessagesIcon,
  GoogleChat: MessageIcon,
  Ntfy: BellDotIcon,
  Pushover: SmartphoneIcon,
  Telegram: SendIcon,
  Gotify: RadioIcon,
  Teams: UsersIcon,
  Email: MailIcon,
  Matrix: BracesIcon,
  Custom: WebhookIcon,
};

/** a kind's icon (an unknown one is a webhook's) */
export const channelIcon = (kind: string | undefined): Icon => KIND_ICON[kind as NotificationChannelKind] ?? WebhookIcon;
