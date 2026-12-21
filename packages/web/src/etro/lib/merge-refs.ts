import type * as React from "react";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

type Ref<T> = React.Ref<T> | undefined;
type Node = { next: WeakMap<object, Node>; merged?: React.RefCallback<never> };

/** Callbacks already made, keyed by the refs they set in order, so the same refs always give the same callback. */
const made: Node = { next: new WeakMap() };

/**
 * Joins refs into one, so a component can keep its own ref on an element and still hand that element to the ref
 * its consumer passed. Spread props after a ref replace it, so take `ref` out of the props and pass both here:
 * `ref={mergeRefs(own, ref)}`.
 *
 * Refs left out (null or undefined) are skipped, and a single ref comes back as it is. The same refs always give
 * back the same callback, so React never detaches and reattaches them between renders. A callback ref's cleanup
 * (React 19) runs when the element goes; otherwise it is called with null, and an object ref is set to null.
 */
export function mergeRefs<T>(...refs: Ref<T>[]): Ref<T> {
  const given = refs.filter((ref): ref is NonNullable<React.Ref<T>> => ref != null);
  if (given.length < 2) return given[0];
  let node = made;
  for (const ref of given) {
    let next = node.next.get(ref);
    if (!next) node.next.set(ref, (next = { next: new WeakMap() }));
    node = next;
  }
  node.merged ??= ((el: T | null) => {
    const cleanups = given.map((ref) => {
      if (typeof ref === "function") {
        const cleanup = ref(el);
        return typeof cleanup === "function" ? cleanup : () => void ref(null);
      }
      ref.current = el;
      return () => void (ref.current = null);
    });
    return () => {
      for (const cleanup of cleanups) cleanup();
    };
  }) as React.RefCallback<never>;
  return node.merged as React.RefCallback<T>;
}
