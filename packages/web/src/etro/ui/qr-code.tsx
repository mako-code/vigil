"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { encodeQr, finderAt, type Ecl } from "@/etro/lib/scan-codes";
import { cn } from "@/etro/lib/utils";

/** Light modules round the code, so a camera finds its edge on any ground. */
const QUIET = 3;

/** One square per run of dark modules in a row, and the three finder eyes as rings with their centers. */
function draw(value: string, level: Ecl) {
  const qr = encodeQr(value, level);
  const n = qr.size;
  let modules = "";
  for (let y = 0; y < n; y++) {
    let x = 0;
    while (x < n) {
      if (!qr.dark[y]![x] || finderAt(n, x, y)) {
        x++;
        continue;
      }
      let w = 1;
      while (x + w < n && qr.dark[y]![x + w] && !finderAt(n, x + w, y)) w++;
      modules += `M${x + QUIET} ${y + QUIET}h${w}v1h-${w}Z`;
      x += w;
    }
  }
  const eye = (x: number, y: number) => `M${x} ${y}h7v7h-7ZM${x + 1} ${y + 1}v5h5v-5ZM${x + 2} ${y + 2}h3v3h-3Z`;
  const finders = eye(QUIET, QUIET) + eye(n - 7 + QUIET, QUIET) + eye(QUIET, n - 7 + QUIET);
  return { side: n + QUIET * 2, modules, finders };
}

type Layer = { id: number; value: string; level: Ecl };

export type QrCodeProps = Omit<React.ComponentProps<"div">, "children"> & {
  /** The text or link the code holds, as UTF-8. Level M holds up to 106 bytes, level L up to 134. */
  value: string;
  /** What scanning it opens, for screen readers. Show the same link or text beside the code. */
  label: string;
  /** Error correction. M survives more damage; L holds more text. */
  level?: Ecl;
  /** The plate's side in px, quiet zone included. */
  size?: number;
};

/**
 * A QR code that scans, on a light plate in both themes so every camera reads dark on light. It forms as it arrives:
 * the code sweeps in from its top-left corner on the unfold spring. A new value sweeps in over
 * the old one, so the plate never goes blank. Under reduced motion the new code fades in over 120ms.
 */
function QrCode({ value, label, level = "M", size = 160, className, style, ref, ...props }: QrCodeProps) {
  const ids = React.useRef(0);
  const [layers, setLayers] = React.useState<Layer[]>(() => [{ id: 0, value, level }]);
  const top = layers[layers.length - 1]!;
  if (top.value !== value || top.level !== level) setLayers([...layers, { id: ++ids.current, value, level }]);
  // Once the newest code has swept in, the ones under it go.
  React.useEffect(() => {
    if (layers.length < 2) return;
    const t = setTimeout(() => setLayers((all) => all.slice(-1)), 420);
    return () => clearTimeout(t);
  }, [layers]);

  return (
    <div
      ref={ref}
      data-slot="qr-code"
      className={cn("relative inline-grid shrink-0 overflow-hidden rounded-lg border border-border bg-white", className)}
      style={{ width: size, height: size, ...style }}
      {...props}
    >
      {layers.map((layer, i) => (
        <QrLayer key={layer.id} layer={layer} label={label} current={i === layers.length - 1} />
      ))}
    </div>
  );
}

function QrLayer({ layer, label, current }: { layer: Layer; label: string; current: boolean }) {
  const { side, modules, finders } = React.useMemo(() => draw(layer.value, layer.level), [layer.value, layer.level]);
  return (
    <svg
      data-slot="qr-code-face"
      viewBox={`0 0 ${side} ${side}`}
      role={current ? "img" : undefined}
      aria-label={current ? label : undefined}
      aria-hidden={current ? undefined : true}
      shapeRendering="crispEdges"
      className={cn(
        "col-start-1 row-start-1 size-full bg-white fill-[oklch(0.21_0.02_240)]",
        // The sweep: a triangle from the top-left corner whose legs grow to twice the side, so it covers the plate.
        "[clip-path:polygon(0_0,200%_0,0_200%)] starting:[clip-path:polygon(0_0,0_0,0_0)]",
        "[transition:clip-path_var(--etro-dur-unfold)_var(--etro-spring-unfold),opacity_var(--etro-dur-fade)_ease-out]",
        "reduced:[clip-path:none] reduced:starting:[clip-path:none] reduced:starting:opacity-0",
      )}
    >
      <path d={finders} fillRule="evenodd" />
      <path d={modules} />
    </svg>
  );
}

export { QrCode };
