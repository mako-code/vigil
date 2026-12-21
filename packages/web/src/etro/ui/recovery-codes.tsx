"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { DownloadIcon, RefreshIcon } from "@/etro/ui/icons-status";
import { useSeal, useSleight } from "@/etro/hooks/use-sleight";
import { WORK, useCipher } from "@/etro/lib/cipher";
import { useParadigm } from "@/etro/lib/motion";
import type { WorkContext } from "@/etro/lib/sleight";
import { cn } from "@/etro/lib/utils";
import { Button } from "@/etro/ui/button";
import { Checkbox } from "@/etro/ui/checkbox";
import { CopyButton } from "@/etro/ui/copy-button";
import { CipherText } from "@/etro/ui/decrypt-text";
import { Label } from "@/etro/ui/label";
import { Roll, RollNumber } from "@/etro/ui/roll";
import { defineMessages, useEtroMessages } from "@/etro/lib/etro-locale";

/** recovery-codes's words in German, keyed by the English it writes. */
const i18n = defineMessages("recovery-codes", {
  de: {
    "Recovery codes": "Wiederherstellungscodes",
    "Making new codes": "Neue Codes werden erstellt",
    "No new codes were made. The old ones still work.": "Es wurden keine neuen Codes erstellt. Die alten funktionieren weiterhin.",
    "New codes ready. The old ones no longer work.": "Neue Codes bereit. Die alten funktionieren nicht mehr.",
    "Each code works once, if you lose your other ways in.": "Jeder Code funktioniert einmal, falls Sie Ihre anderen Zugänge verlieren.",
    "of {codeCount} left": "von {codeCount} übrig",
    "Codes copied": "Codes kopiert",
    "Copy": "Kopieren",
    "Download": "Herunterladen",
    "Make new codes": "Neue Codes erstellen",
    "I saved these codes": "Ich habe diese Codes gespeichert",
    "Continue": "Weiter",
    ", used": ", verwendet",
  },
});

const NONE: string[] = [];

/** The codes as a file or the clipboard holds them: numbered, one a line. */
export function codesText(codes: readonly string[]): string {
  return codes.map((c, i) => `${String(i + 1).padStart(2, "0")}  ${c}`).join("\n");
}

export type RecoveryCodesProps = Omit<React.ComponentProps<"div">, "children"> & {
  /** The server's codes. When this or `used` changes, the list follows it, replacing any set made here. */
  codes: string[];
  /** Codes already spent. Each keeps its place, struck through. */
  used?: string[];
  /** Makes a new set. The old set stops working once it resolves. */
  regenerate: (ctx: WorkContext) => Promise<string[]>;
  /** Asks for a tick that says they are saved before going on. */
  onSaved?: () => void;
  /** The file Download saves. */
  fileName?: string;
  /** The title the file starts with. */
  title?: string;
};

/**
 * Recovery codes. They decode into place one after another when shown. Spent codes keep their place, struck through by
 * a drawn line. Making new ones scrambles the old set while the request runs, then the new codes decode in as it
 * completes. Going on waits for a tick that says they are saved.
 */
function RecoveryCodes({ codes: given, used = NONE, regenerate, onSaved, fileName = "recovery-codes.txt", title: titleProp, className, ...props }: RecoveryCodesProps) {
  // The codes are the server's. A set made here shows until the server's codes or spent list next change.
  const tr = useEtroMessages(i18n);
  const title = titleProp === undefined ? tr("Recovery codes") : titleProp;
  const [made, setMade] = React.useState<string[] | null>(null);
  const [saved, setSaved] = React.useState(false);
  const key = `${given.join(" ")}|${used.join(" ")}`;
  const [seen, setSeen] = React.useState(key);
  if (seen !== key) {
    setSeen(key);
    setMade(null);
    if (seen.split("|")[0] !== key.split("|")[0]) setSaved(false);
  }
  const codes = made ?? given;
  const spent = made ? NONE : used;
  const [said, setSaid] = React.useState("");
  const make = useSleight({ pace: 900, failure: "halt" }, { name: "recovery-codes-renew" });
  const seal = useSeal(make.status, 1100);
  const [turns, setTurns] = React.useState(0);
  const working = make.status === "working";
  const left = codes.filter((c) => !spent.includes(c)).length;

  const renew = async () => {
    setTurns((t) => t + 1);
    setSaid(tr("Making new codes"));
    const r = await make.run((ctx) => regenerate(ctx));
    if (!r.ok) {
      if (!r.superseded) setSaid(tr("No new codes were made. The old ones still work."));
      return;
    }
    setMade(r.value);
    setSaved(false);
    setSaid(tr("New codes ready. The old ones no longer work."));
  };

  const text = codesText(codes);
  const download = () => {
    const url = URL.createObjectURL(new Blob([`${title}\nEach works once.\n\n${text}\n`], { type: "text/plain" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = fileName;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div data-slot="recovery-codes" className={cn("grid gap-4", className)} {...props}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-ui text-muted-foreground">{tr("Each code works once, if you lose your other ways in.")}</p>
        <span className="text-meta text-muted-foreground">
          <RollNumber value={left} />{" "}{tr("of {codeCount} left", { codeCount: codes.length })}
        </span>
      </div>
      <ol data-slot="recovery-codes-list" aria-busy={working || undefined} className="grid grid-cols-2 gap-x-6 gap-y-2 rounded-lg border border-border bg-background px-4 py-3">
        {codes.map((c, i) => (
          <Code key={i} index={i} code={c} spent={spent.includes(c)} working={working} />
        ))}
      </ol>
      <div className="flex flex-wrap items-center gap-2">
        <CopyButton variant="outline" size="sm" value={text} copiedLabel={tr("Codes copied")}>
          {tr("Copy")}
        </CopyButton>
        <Button variant="outline" size="sm" onClick={download}>
          <DownloadIcon aria-hidden="true" />
          {tr("Download")}
        </Button>
        <Button variant="ghost" size="sm" className="ms-auto" working={working} seal={seal} onClick={() => void renew()}>
          <RefreshIcon aria-hidden="true" className="transition-transform duration-(--etro-dur-morph) ease-morph reduced:transition-none" style={{ rotate: `${turns * 180}deg` }} />
          <Roll k={working ? "w" : "i"}>{working ? tr("Making new codes") : tr("Make new codes")}</Roll>
        </Button>
      </div>
      {onSaved ? (
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
          <span className="flex items-center gap-2">
            <Checkbox id="recovery-codes-saved" checked={saved} onCheckedChange={(v) => setSaved(v === true)} />
            <Label htmlFor="recovery-codes-saved">{tr("I saved these codes")}</Label>
          </span>
          <Button disabled={!saved} onClick={onSaved}>
            {tr("Continue")}
          </Button>
        </div>
      ) : null}
      <span role="status" className="sr-only">
        {said}
      </span>
    </div>
  );
}

/** One code: it decodes in a beat after the one before it, scrambles while new ones are made, and a spent one is struck through. */
function Code({ index, code, spent, working }: { index: number; code: string; spent: boolean; working: boolean }) {
  const tr = useEtroMessages(i18n);
  const still = useParadigm() === "reduced";
  const [shown, setShown] = React.useState("");
  React.useEffect(() => {
    if (still) return setShown(code);
    const t = setTimeout(() => setShown(code), index * 45);
    return () => clearTimeout(t);
  }, [code, index, still]);
  const cipher = useCipher(working ? WORK.repeat(code.length) : shown, { pool: "kind", stagger: 18, spin: 220 });
  return (
    <li data-spent={spent || undefined} className="flex min-w-0 items-center gap-3">
      <span aria-hidden="true" className="w-5 shrink-0 text-meta text-muted-foreground tabular-nums">
        {String(index + 1).padStart(2, "0")}
      </span>
      <span className={cn("relative min-w-0 font-mono text-ui", spent && "text-muted-foreground")}>
        <CipherText cipher={cipher} className="whitespace-nowrap" />
        <span className="sr-only">
          {code}
          {spent ? tr(", used") : ""}
        </span>
        {spent ? <span aria-hidden="true" className="absolute inset-x-0 top-1/2 h-px origin-left bg-muted-foreground transition-transform duration-(--etro-dur-draw) ease-out starting:scale-x-0 reduced:transition-none" /> : null}
      </span>
    </li>
  );
}

export { RecoveryCodes };
