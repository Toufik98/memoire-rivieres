/** Réponses de l'API et calendrier. Partout, « day » est un rang de 0 à 365 dans un calendrier bissextile. */
export type Lang = "fr" | "en";
export const REFERENCES = ["1991-2020", "1971-2000"] as const;
export type Reference = (typeof REFERENCES)[number];
export type FlowClass = "below_p10" | "usual" | "above_p90";

export interface Period { from: string; to: string }
export interface Run extends Period { days: number; m3s: number }
interface Codes {
  status: "raw" | "corrected" | "prevalidated" | "validated" | "unknown" | null;
  method: "reconstituted" | "computed" | "expert" | "unknown" | null;
  quality: "doubtful" | "unqualified" | "good" | "unknown" | null;
}
export interface Day extends Codes {
  date: string;
  m3s: number | null;
  p10: number | null;
  median: number | null;
  p90: number | null;
  class: FlowClass | null;
}
export interface ReferenceState { from: number; to: number; window_days: number; status: "normal" | "partial" | "disabled"; min_percent: number }
export interface Year {
  station: string;
  year: number;
  period: Period;
  reference: ReferenceState;
  days: Day[];
  summary: { days: number; filled: number; complete: boolean; in_progress: boolean; revisable: boolean; unvalidated_days: number; status_days: Record<string, number>; flat_runs: Run[] };
  revision: string;
}
export interface DateYear extends Codes { year: number; m3s: number | null; class: FlowClass | null }
export interface DateCut {
  station: string;
  date: string;
  period: Period;
  reference: ReferenceState;
  thresholds: { p10: number; median: number; p90: number; values: number; possible: number } | null;
  years: DateYear[];
}
export interface Grid { station: string; first_year: number; last_year: number; leap_day_index: number; period: Period; max_m3s: number; m3s: (number | null)[][] }
export interface Station {
  code: string;
  name: string;
  basin_km2: number;
  group: "regional" | "large_river";
  influence: { local: string; general: string };
  period: Period;
  complete_years: number;
  longest_gap: (Period & { days: number }) | null;
  low_month: number | null;
  default_reference: Reference;
  references: Record<Reference, { status: ReferenceState["status"]; min_percent: number }>;
}

export interface Meta {
  /** Dernier import réussi, même si une station a été refusée. */
  checked_at: string;
  stale: boolean;
  sample: boolean;
  /** Stations dont la copie précédente reste servie, avec la date de cette copie. Absent avant la 1.0.3. */
  refused_stations?: { code: string; checked_at: string }[];
  stations: number;
  findings: {
    lowest_summers: { reference: Reference; from_year: number; to_year: number; stations: number; excluded: { code: string; name: string; reason: string }[]; years: { year: number; percent: number }[] };
    low_months: Record<string, number>;
    reference_change: { stations: number; lower: number; median_percent: number; min_percent: number; max_percent: number } | null;
  };
}

export const LEAP_DAY = 59;
/** Rang du premier jour de chaque mois. */
export const MONTHS = [0, 31, 60, 91, 121, 152, 182, 213, 244, 274, 305, 335] as const;
export const isLeap = (year: number): boolean => (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
export const exists = (year: number, day: number): boolean => day !== LEAP_DAY || isLeap(year);

const two = (n: number) => String(n).padStart(2, "0");
/** « 08-15 » pour 227. */
export function monthDay(day: number): string {
  const month = MONTHS.findLastIndex((first) => first <= day);
  return `${two(month + 1)}-${two(day - MONTHS[month]! + 1)}`;
}
/** Rang d'une date « mm-jj » ou « aaaa-mm-jj », null si elle n'existe dans aucun calendrier. */
export function rankOf(date: string): number | null {
  const found = /^(?:\d{4}-)?(\d\d)-(\d\d)$/.exec(date);
  if (!found) return null;
  const [month, day] = [Number(found[1]) - 1, Number(found[2])];
  const first = MONTHS[month];
  if (first === undefined || day < 1 || day > (MONTHS[month + 1] ?? 366) - first) return null;
  return first + day - 1;
}
/** Jour voisin qui existe cette année-là ; null aux bouts de l'année. */
export function neighbour(year: number, day: number, step: 1 | -1): number | null {
  const next = day + step + (exists(year, day + step) ? 0 : step);
  return next < 0 || next > 365 ? null : next;
}
