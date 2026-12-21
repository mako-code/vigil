import { lazyTranslated } from '../i18n/lazy';
import { Suspense, type ComponentProps } from 'react';

// These forms and menus also appear on lists. Load CodeMirror only when a field or export opens.
const Editor = lazyTranslated(() => import('./CodeEditor').then((m) => ({ default: m.CodeEditor })));

export function LazyCodeEditor(props: ComponentProps<typeof Editor>) {
  return (
    <Suspense fallback={<div aria-busy="true" style={{ minHeight: props.minHeight ?? 96 }} />}>
      <Editor {...props} />
    </Suspense>
  );
}
