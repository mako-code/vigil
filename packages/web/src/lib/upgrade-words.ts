import type { UpgradeHow } from '@vigil/shared';
import { t } from '../i18n';

/** why the app cannot upgrade a Core or an agent, in the person's language (Core's `code`); an error's own text as it came */
export function howWords(how: UpgradeHow): string {
  switch (how.code) {
    case 'no-container':
      return t('server.howNoContainer', { want: how.want ?? 'agent' });
    case 'other-image':
      return t('server.howOtherImage', { container: how.container ?? '', image: how.image ?? '' });
    case 'embedded':
      return t('server.howEmbedded');
    case 'no-agent':
      return t('server.howNoAgent');
    case 'not-connected':
      return t('server.howNotConnected', { name: how.name ?? '' });
    case 'unknown':
      return t('server.howUnknown');
    default:
      return how.reason ?? '';
  }
}
