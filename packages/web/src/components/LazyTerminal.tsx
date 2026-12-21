import { Suspense, type ReactNode } from 'react';
import { Spinner } from '@/etro/ui/spinner';
import { lazyTranslated } from '../i18n/lazy';

export const ContainerShell = lazyTranslated(() => import('./ContainerShell').then((m) => ({ default: m.ContainerShell })));

export function TerminalBoundary({ children }: { children: ReactNode }) {
  return (
    <Suspense
      fallback={
        <div className="grid min-h-48 place-items-center" aria-busy="true">
          <Spinner />
        </div>
      }
    >
      {children}
    </Suspense>
  );
}
