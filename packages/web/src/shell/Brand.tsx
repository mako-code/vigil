import { useState } from 'react';
import { VigilMark, VigilWordmark } from './VigilMark';

export const PRODUCT = 'Vigil'; // i18n-ignore: the product's name

export interface CoreBrand {
  title?: string;
  logo_url?: string;
  version?: string;
}

export function Brand({ core, sidebar = false }: { core?: CoreBrand; sidebar?: boolean }) {
  const [failed, setFailed] = useState('');
  const title = core?.title || PRODUCT;
  const logo = core?.logo_url;
  if (!logo && title === PRODUCT) return <VigilWordmark className={sidebar ? 'h-5.5 text-foreground' : 'h-10 text-foreground sm:h-11'} />;
  const size = sidebar ? 'size-5.5 shrink-0 text-foreground' : 'size-8 shrink-0 text-foreground';
  return (
    <>
      {logo && failed !== logo ? (
        <img
          src={logo}
          alt=""
          referrerPolicy="no-referrer"
          decoding="async"
          draggable={false}
          onError={() => setFailed(logo)}
          className={`object-contain ${size}`}
        />
      ) : (
        <VigilMark className={size} />
      )}
      <span className={sidebar ? 'truncate text-title font-semibold' : 'min-w-0 text-title wrap-anywhere'} title={title}>
        {title}
      </span>
    </>
  );
}
