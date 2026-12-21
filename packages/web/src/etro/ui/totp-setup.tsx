"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { ArrowRightIcon } from "@/etro/ui/icons-direction";
import { ChevronDownIcon } from "@/etro/ui/icons-navigation";
import { ShieldCheckIcon } from "@/etro/ui/icons-files";
import { useNow } from "@/etro/hooks/use-now";
import type { WorkContext } from "@/etro/lib/sleight";
import { SECOND } from "@/etro/lib/time-words";
import { otpauthUri, totp, totpMatches } from "@/etro/lib/totp";
import { cn } from "@/etro/lib/utils";
import { Button } from "@/etro/ui/button";
import { CopyButton } from "@/etro/ui/copy-button";
import { InputOTP } from "@/etro/ui/input-otp";
import { Label } from "@/etro/ui/label";
import { QrCode } from "@/etro/ui/qr-code";
import { Roll } from "@/etro/ui/roll";
import { Wane } from "@/etro/ui/wane";
import { defineMessages, useEtroMessages } from "@/etro/lib/etro-locale";

/** totp-setup's words in German, keyed by the English it writes. */
const i18n = defineMessages("totp-setup", {
  de: {
    "Authenticator added": "Authenticator hinzugefügt",
    "Next time you sign in, you’re asked for a code from {issuer} in your app.": "Bei der nächsten Anmeldung werden Sie nach einem Code von {issuer} aus Ihrer App gefragt.",
    "QR code that adds {issuer}, {account} to an authenticator app": "QR-Code, der {issuer}, {account} zu einer Authenticator-App hinzufügt",
    "Scan with your authenticator app": "Mit Ihrer Authenticator-App scannen",
    "Any app that makes six-digit codes works. They change every 30 seconds.": "Jede App, die sechsstellige Codes erzeugt, funktioniert. Sie ändern sich alle 30 Sekunden.",
    "Hide the key": "Schlüssel verbergen",
    "Can’t scan? Enter the key": "Scannen nicht möglich? Schlüssel eingeben",
    "Key: {secret}": "Schlüssel: {secret}",
    "Copy the key": "Schlüssel kopieren",
    "Key copied": "Schlüssel kopiert",
    "Code from the app": "Code aus der App",
    "Use the code showing now. A code that doesn’t match clears itself.": "Verwenden Sie den gerade angezeigten Code. Ein Code, der nicht passt, löscht sich selbst.",
    "Current code {code}, {left} seconds left.": "Aktueller Code {code}, noch {left} Sekunden.",
  },
});

/** A base32 key in groups of four, for typing by hand. */
export function keyGroups(secret: string): string[] {
  return secret.replace(/\s+/g, "").match(/.{1,4}/g) ?? [];
}

export type TotpSetupProps = Omit<React.ComponentProps<"div">, "children"> & {
  /** Who issues the codes, as the app lists it. */
  issuer: string;
  /** The account the codes are for. */
  account: string;
  /** The shared secret, in base32. In samples, a made-up test value. */
  secret: string;
  /** Checks a code on your server. Without it, the code is checked in the browser against the same secret. */
  verify?: (code: string, ctx: WorkContext) => Promise<boolean>;
  /** Called once the code checks out. */
  onAdded?: () => void;
  /** The next step, offered once the app is added, such as saving recovery codes. */
  next?: { label: string; onSelect: () => void };
};

/**
 * Setting up an authenticator app. The QR code sweeps in from its corner, at error correction level L so the link
 * fits. The key underneath unfolds in groups of four for typing by hand. The code field checks itself as the sixth
 * digit lands: a teal line runs along the cells until the answer comes, and the cells seal green in turn.
 */
function TotpSetup({ issuer, account, secret, verify, onAdded, next, className, ...props }: TotpSetupProps) {
  const tr = useEtroMessages(i18n);
  const id = React.useId();
  const [manual, setManual] = React.useState(false);
  const [done, setDone] = React.useState(false);
  const uri = otpauthUri({ issuer, account, secret });
  const groups = keyGroups(secret);

  const check = React.useCallback(
    (code: string, ctx: WorkContext) =>
      verify
        ? verify(code, ctx)
        : new Promise<boolean>((resolve, reject) => {
            const t = setTimeout(() => void totpMatches(secret, code).then(resolve, reject), 500);
            ctx.signal.addEventListener("abort", () => (clearTimeout(t), reject(ctx.signal.reason)), { once: true });
          }),
    [verify, secret],
  );

  return (
    <div data-slot="totp-setup" data-state={done ? "added" : "scanning"} className={cn("grid grid-cols-[minmax(0,1fr)]", className)} {...props}>
      {/* Both faces share one cell, so the added face takes the scan's place without the card changing size. */}
      <div
        inert={!done || undefined}
        aria-hidden={!done || undefined}
        className={cn(
          "col-start-1 row-start-1 grid content-start justify-items-start gap-3 transition-[opacity,translate] duration-(--etro-dur-morph) ease-morph reduced:translate-x-0 reduced:duration-100",
          done ? "translate-x-0 opacity-100" : "pointer-events-none translate-x-6 opacity-0",
        )}
      >
        <span className="grid size-10 place-items-center rounded-full border border-border bg-card text-success">
          <ShieldCheckIcon size={20} aria-hidden="true" className="size-5" />
        </span>
        <h3 className="text-display text-2xl">{tr("Authenticator added")}</h3>
        <p className="text-body text-muted-foreground">{tr("Next time you sign in, you’re asked for a code from {issuer} in your app.", { issuer })}</p>
        {next ? (
          <Button onClick={next.onSelect}>
            {next.label}
            <ArrowRightIcon aria-hidden="true" />
          </Button>
        ) : null}
      </div>
      <div
        inert={done || undefined}
        aria-hidden={done || undefined}
        className={cn(
          "col-start-1 row-start-1 grid gap-5 transition-[opacity,translate] duration-(--etro-dur-morph) ease-morph sm:grid-cols-[auto_minmax(0,1fr)] reduced:translate-x-0 reduced:duration-100",
          done ? "pointer-events-none -translate-x-6 opacity-0" : "translate-x-0 opacity-100",
        )}
      >
        <QrCode value={uri} level="L" size={164} label={tr("QR code that adds {issuer}, {account} to an authenticator app", { issuer, account })} className="justify-self-center sm:justify-self-start" />
        <div className="grid min-w-0 content-start gap-4">
          <div className="grid gap-1">
            <h3 className="text-title">{tr("Scan with your authenticator app")}</h3>
            <p className="text-ui text-muted-foreground">{tr("Any app that makes six-digit codes works. They change every 30 seconds.")}</p>
          </div>
          <div className="grid gap-2">
            <Button variant="ghost" size="sm" className="-ms-3 h-auto min-h-7 max-w-full justify-self-start py-1 text-start whitespace-normal" aria-expanded={manual} aria-controls={`${id}-key`} onClick={() => setManual((m) => !m)}>
              <ChevronDownIcon aria-hidden="true" className={cn("transition-transform duration-(--etro-dur-morph) ease-morph reduced:transition-none", manual && "rotate-180")} />
              <Roll k={manual ? "hide" : "show"}>{manual ? tr("Hide the key") : tr("Can’t scan? Enter the key")}</Roll>
            </Button>
            {manual ? (
              <div id={`${id}-key`} data-slot="totp-setup-key" className="flex min-w-0 items-center gap-2 rounded-lg border border-border bg-background ps-3 pe-1 py-1">
                <code className="flex min-w-0 flex-1 flex-wrap gap-x-2 font-mono text-ui" aria-label={tr("Key: {secret}", { secret: secret.split("").join(" ") })}>
                  {groups.map((g, i) => (
                    <span key={i} aria-hidden="true" className="animate-materialize reduced:animate-none" style={{ animationDelay: `${i * 20}ms` }}>
                      {g}
                    </span>
                  ))}
                </code>
                <CopyButton value={secret} size="icon-sm" aria-label={tr("Copy the key")} copiedLabel={tr("Key copied")} />
              </div>
            ) : null}
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-code`}>{tr("Code from the app")}</Label>
            <InputOTP
              id={`${id}-code`}
              length={6}
              verify={check}
              onVerified={() => {
                setTimeout(() => setDone(true), 520);
                onAdded?.();
              }}
              aria-describedby={`${id}-hint`}
            />
            <p id={`${id}-hint`} className="text-meta text-muted-foreground">
              {tr("Use the code showing now. A code that doesn’t match clears itself.")}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}

export type TotpTickerProps = Omit<React.ComponentProps<"div">, "children"> & {
  issuer: string;
  account: string;
  secret: string;
};

/**
 * What an authenticator app shows for an account: the current code, and a ring that empties over each 30-second window.
 * When the window turns, the new code rolls in. Live, so it belongs where a person asked to see it.
 */
function TotpTicker({ issuer, account, secret, className, ...props }: TotpTickerProps) {
  const t = useEtroMessages(i18n);
  const now = useNow(SECOND);
  const slot = Math.floor(now / 30_000);
  const [code, setCode] = React.useState("······");
  React.useEffect(() => {
    let live = true;
    void totp(secret, slot * 30_000).then((c) => live && setCode(c));
    return () => {
      live = false;
    };
  }, [secret, slot]);
  const left = Math.ceil(30 - (now % 30_000) / SECOND);
  return (
    <div data-slot="totp-ticker" data-low={left <= 5 || undefined} className={cn("flex min-w-0 items-center gap-3 rounded-lg border border-border bg-card px-3 py-2", className)} {...props}>
      <div className="grid min-w-0 flex-1 gap-0.5">
        <span className="truncate text-meta text-muted-foreground">
          {issuer} · {account}
        </span>
        <span aria-hidden="true" className="font-mono text-heading tabular-nums">
          <Roll k={code} nowrap>
            {code.slice(0, 3)} {code.slice(3)}
          </Roll>
        </span>
      </div>
      <Wane fraction={left / 30} size={20} />
      <span className="sr-only">
        {t("Current code {code}, {left} seconds left.", { code: code.split("").join(" "), left })}
      </span>
    </div>
  );
}

export { TotpSetup, TotpTicker };
