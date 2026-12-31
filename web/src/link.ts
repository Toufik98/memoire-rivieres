/** Lien partageable : ?s=U251201001&y=2022&d=08-15&ref=1991-2020&v=profil&snap=<révision de l'année>. */
import { rankOf, type Reference, REFERENCES } from "./data.ts";

export const TABS = { profile: "profil", landscape: "paysage", date: "date" } as const;
export type Tab = keyof typeof TABS;
export interface Shared { station: string; year: number; day: number; reference: Reference | null; tab: Tab; revision: string | null }

export function encode(s: Shared, monthDay: string): string {
  const parts = [`s=${s.station}`, `y=${s.year}`, `d=${monthDay}`];
  if (s.reference) parts.push(`ref=${s.reference}`);
  parts.push(`v=${TABS[s.tab]}`);
  if (s.revision) parts.push(`snap=${s.revision}`);
  return `?${parts.join("&")}`;
}

/** null sans paramètre ; "broken" si le lien est incomplet ou altéré. Une station ou une année absente du site est refusée plus tard, avec sa raison. */
export function decode(search: string): Shared | "broken" | null {
  const values = new URLSearchParams(search);
  if (!values.has("s")) return null;
  const day = rankOf(values.get("d") ?? "");
  const reference = REFERENCES.find((r) => r === values.get("ref")) ?? null;
  const tab = (Object.keys(TABS) as Tab[]).find((key) => TABS[key] === (values.get("v") ?? "profil"));
  const snap = values.get("snap");
  if (!/^([A-Z0-9]{8}|[A-Z0-9]{10})$/.test(values.get("s")!) || !/^[12]\d{3}$/.test(values.get("y") ?? "") || day === null || !tab
    || (values.has("ref") && !reference) || (snap !== null && !/^[0-9a-f]{6,64}$/.test(snap))) return "broken";
  return { station: values.get("s")!, year: Number(values.get("y")), day, reference, tab, revision: snap };
}
