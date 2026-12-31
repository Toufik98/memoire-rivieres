/** Les deux coupes, en SVG exact. Fonctions pures : le build et le navigateur écrivent le même dessin.
 *
 * Les tracés vivent dans un repère de 366 (ou n) unités sur 1000, étiré à la taille de la page ; textes et points
 * sont placés en pourcentage par-dessus, donc jamais déformés. */
import { type DateCut, exists, type Lang, LEAP_DAY, MONTHS, type Year } from "./data.ts";
import { flow, monthName, TEXT } from "./text.ts";

export type ScaleKind = "log" | "linear";
export interface Scale {
  kind: ScaleKind;
  /** Hauteur de 0 (haut) à 1000 (bas). */
  y(value: number): number;
  ticks: number[];
  /** Ligne « 0 » à part : un logarithme ne peut pas la placer. */
  zero: number | null;
}

const steps = (from: number, to: number): number[] => {
  const found: number[] = [];
  for (let power = Math.floor(Math.log10(from)); power <= Math.ceil(Math.log10(to)); power++)
    for (const unit of [1, 2, 5]) found.push(Number((unit * 10 ** power).toPrecision(1)));
  return found;
};

export function scale(kind: ScaleKind, values: (number | null)[]): Scale {
  const known = values.filter((v): v is number => v !== null);
  const high = Math.max(...known, 0.001);
  if (kind === "linear") {
    const step = steps(high / 10, high).find((s) => high / s <= 5)!;
    const top = high * 1.08;
    const ticks = Array.from({ length: Math.floor(top / step) + 1 }, (_, i) => Number((i * step).toPrecision(6)));
    return { kind, y: (v) => 1000 - (v / top) * 1000, ticks, zero: null };
  }
  const low = Math.min(...known.filter((v) => v > 0), high);
  const hasZero = known.includes(0);
  const floor = hasZero ? 900 : 1000;
  const [a, b] = [Math.log(low * 0.72), Math.log(high * 1.45)];
  const inside = steps(low, high).filter((s) => s > low * 0.8 && s < high * 1.3);
  const ticks = inside.length > 7 ? inside.filter((s) => /^[^1-9]*1[^1-9]*$/.test(String(s))) : inside;
  return { kind, y: (v) => (v > 0 ? floor - ((Math.log(v) - a) / (b - a)) * floor : 965), ticks, zero: hasZero ? 965 : null };
}

/** Suites de cases vraies, bornes comprises. */
function runs(flags: boolean[]): [number, number][] {
  const found: [number, number][] = [];
  flags.forEach((flag, i) => { if (flag) { if (i && flags[i - 1]) found.at(-1)![1] = i; else found.push([i, i]); } });
  return found;
}

const n1 = (value: number) => String(Math.round(value * 10) / 10);
const percent = (value: number, total: number) => `${Math.round((value / total) * 10_000) / 100}%`;

/** Trait interrompu à chaque absence. Une valeur isolée reste visible : bout de trait arrondi. */
function line(points: ([number, number] | null)[]): string {
  let path = "", open = false;
  points.forEach((point, i) => {
    if (point) path += `${open ? "L" : "M"}${n1(point[0])} ${n1(point[1])}${!open && !points[i + 1] ? "h.01" : ""}`;
    open = point !== null;
  });
  return path;
}
const area = (points: [number, number][]) =>
  points.length ? `M${n1(points[0]![0])} 1000${points.map(([x, y]) => `L${n1(x)} ${n1(y)}`).join("")}L${n1(points.at(-1)![0])} 1000z` : "";

/** Motif de la zone basse : des rides horizontales, comme une surface d'eau. */
const ripples = (id: string, height: number, thick: number) => `<pattern id="${id}" width="24" height="${height}" patternUnits="userSpaceOnUse"><rect class="ripple" width="24" height="${thick}"/></pattern>`;

/** Texte sur un fond : ni la courbe ni les rides ne passent dessous. Largeur estimée au plus large, vérifiée dans le navigateur. */
function plate(x: string, y: string, text: string, name: string, offset: number, left = false): string {
  const [letter, height] = name.endsWith("value") ? [10.2, 22] : [7.1, 16];
  const width = Math.ceil(text.length * letter) + 8;
  return `<rect class="plate" x="${x}" y="${y}" width="${width}" height="${height}" rx="2" transform="translate(${left ? -offset - width : offset} ${-height / 2})"/>`
    + `<text class="${name}" x="${x}" y="${y}" dx="${left ? -offset - 4 : offset + 4}" dy=".35em" text-anchor="${left ? "end" : "start"}">${text}</text>`;
}
const tick = (y: string, text: string) => plate("0", y, text, "tick", 2);

export interface Marks { value: number | null; p10: number | null; median: number | null; p90: number | null }
/** Étiquettes à droite du plan de coupe, écartées pour ne pas se recouvrir. */
function labels(s: Scale, marks: Marks, x: string, left: boolean, lang: Lang): string {
  const t = TEXT[lang];
  const wanted = ([["p90", marks.p90], ["median", marks.median], ["p10", marks.p10], ["value", marks.value]] as const)
    .filter((mark): mark is [typeof mark[0], number] => mark[1] !== null)
    .map(([name, value]) => ({ name, value, y: s.y(value), at: s.y(value) })).sort((a, b) => a.y - b.y);
  const gap = 78;
  wanted.forEach((mark, i) => { if (i) mark.at = Math.max(mark.at, wanted[i - 1]!.at + gap); });
  for (let i = wanted.length - 1, low = 985; i >= 0; low = wanted[i--]!.at - gap) wanted[i]!.at = Math.min(wanted[i]!.at, low);
  return wanted.map(({ name, value, y, at }) => `<circle class="mark ${name}" cx="${x}" cy="${percent(y, 1000)}" r="${name === "value" ? 6 : 3.5}"/>`
    + plate(x, percent(at, 1000), `${name === "value" ? "" : `${t.marks[name]} `}${flow(value, lang, name === "value")}`, `mark-text ${name}`, 9, left)).join("");
}

// ------------------------------------------------------------------ coupe année
export const NARROW = 90;
export const windowStart = (day: number): number => Math.min(Math.max(day - NARROW / 2, 0), 366 - NARROW);

export function profileScale(year: Year, kind: ScaleKind): Scale {
  return scale(kind, year.days.flatMap((d) => [d.m3s, d.p10, d.p90]));
}

export function profile(year: Year, day: number, kind: ScaleKind, lang: Lang): string {
  const s = profileScale(year, kind);
  const t = TEXT[lang];
  // Le 29 février n'a pas de case les autres années : le trait passe de 58 à 60 sans coupure.
  const ranks = year.days.map((_, i) => (year.days.length === 365 && i >= LEAP_DAY ? i + 1 : i));
  const curve = (key: "m3s" | "p10" | "median" | "p90") => year.days.map((d, i): [number, number] | null => (d[key] === null ? null : [ranks[i]! + 0.5, s.y(d[key])]));
  const edge = (key: "p10" | "p90") => curve(key).filter((p) => p !== null);
  const holes: string[] = [];
  for (const [from, to] of runs(year.days.map((d) => d.m3s === null && d.date >= year.period.from && d.date <= year.period.to)))
    holes.push(`M${ranks[from]} 0H${ranks[to]! + 1}V1000H${ranks[from]}z`);
  const chosen = year.days[ranks.indexOf(day)];

  const shapes = `<g id="coupe-annee"><path class="hill far" d="${area(edge("p90"))}"/><path class="hill near" d="${area(edge("p10"))}"/><path fill="url(#rides)" d="${area(edge("p10"))}"/>`
    + `<path class="hole" d="${holes.join("")}"/><path class="median" d="${line(curve("median"))}"/><path class="year-halo" d="${line(curve("m3s"))}"/><path class="year" d="${line(curve("m3s"))}"/></g>`;
  const frame = (name: "wide" | "narrow", start: number, length: number) => {
    const at = (rank: number) => percent(rank - start, length);
    const months = MONTHS.map((first, i) => ({ first, last: MONTHS[i + 1] ?? 366, i })).filter((m) => m.last > start && m.first < start + length);
    const x = at(day + 0.5);
    const share = (day + 0.5 - start) / length;
    return `<div class="plot ${name}"><svg class="shapes" viewBox="${start} 0 ${length} 1000" preserveAspectRatio="none" aria-hidden="true"><use href="#coupe-annee"/></svg>`
      + `<svg class="marks" aria-hidden="true">${s.ticks.map((v) => `<line class="grid" x1="0" x2="100%" y1="${percent(s.y(v), 1000)}" y2="${percent(s.y(v), 1000)}"/>${tick(percent(s.y(v), 1000), flow(v, lang, false, true))}`).join("")}`
      + (s.zero === null ? "" : `<line class="grid zero" x1="0" x2="100%" y1="${percent(s.zero, 1000)}" y2="${percent(s.zero, 1000)}"/>${tick(percent(s.zero, 1000), "0")}`)
      + `${months.map((m) => (m.first > start ? `<line class="month" x1="${at(m.first)}" x2="${at(m.first)}" y1="0" y2="100%"/>` : "")).join("")}`
      + `<line class="cut" x1="${x}" x2="${x}" y1="0" y2="100%"/>${chosen ? labels(s, { value: chosen.m3s, p10: chosen.p10, median: chosen.median, p90: chosen.p90 }, x, share > 0.62, lang) : ""}</svg>`
      + `<svg class="axis" aria-hidden="true">${months.map((m) => {
        const [a, b] = [Math.max(m.first, start), Math.min(m.last, start + length)];
        return b - a < length / 14 ? "" : `<text x="${at((a + b) / 2)}" y="16" text-anchor="middle">${monthName(m.i, lang, name === "wide")}</text>`;
      }).join("")}</svg></div>`;
  };
  return `<svg class="defs" aria-hidden="true"><defs>${ripples("rides", 34, 5)}${shapes}</defs></svg>${frame("wide", 0, 366)}${frame("narrow", windowStart(day), NARROW)}`
    + `<p class="scale-name">${t.scaleName(kind)}</p>`;
}

// ------------------------------------------------------------------ coupe date
/** Un point par année. Couchée sur téléphone ; debout sur ordinateur, où ses années suivent celles du paysage. */
export function dateCut(cut: DateCut, year: number, kind: ScaleKind, lang: Lang, span: [number, number]): string {
  const [first, last] = span;
  const total = last - first + 1;
  const s = scale(kind, [...cut.years.map((y) => y.m3s), cut.thresholds?.p10 ?? null, cut.thresholds?.p90 ?? null]);
  const t = TEXT[lang];
  const decades = Array.from({ length: total }, (_, i) => first + i).filter((y) => y % 20 === 0);
  const from = Math.max(cut.reference.from, first), to = Math.min(cut.reference.to, last);
  const draw = (standing: boolean) => {
    const along = (y: number) => percent(y - first + 0.5, total);
    const across = (v: number) => percent(standing ? 1000 - s.y(v) : s.y(v), 1000);
    const rect = (a0: string, a1: string, b0: string, b1: string, name: string) => standing
      ? `<rect class="${name}" y="${a0}" height="${a1}" x="${b0}" width="${b1}"/>` : `<rect class="${name}" x="${a0}" width="${a1}" y="${b0}" height="${b1}"/>`;
    const rule = (at: string, name: string) => standing
      ? `<line class="${name}" y1="0" y2="100%" x1="${at}" x2="${at}"/>` : `<line class="${name}" x1="0" x2="100%" y1="${at}" y2="${at}"/>`;
    const cross = (at: string, name: string) => standing
      ? `<line class="${name}" x1="0" x2="100%" y1="${at}" y2="${at}"/>` : `<line class="${name}" y1="0" y2="100%" x1="${at}" x2="${at}"/>`;
    const low = cut.thresholds;
    const size = (value: number) => `${Math.round(value * 10) / 1000 * 10}%`;
    const bands = low ? (standing
      ? rect("0", "100%", "0", size(1000 - s.y(low.p90)), "hill far") + rect("0", "100%", "0", size(1000 - s.y(low.p10)), "hill near") + rect("0", "100%", "0", size(1000 - s.y(low.p10)), "rides")
      : rect("0", "100%", size(s.y(low.p90)), size(1000 - s.y(low.p90)), "hill far") + rect("0", "100%", size(s.y(low.p10)), size(1000 - s.y(low.p10)), "hill near") + rect("0", "100%", size(s.y(low.p10)), size(1000 - s.y(low.p10)), "rides"))
      + rule(across(low.median), "median") : "";
    const empty = new Set(cut.years.filter((y) => y.m3s === null).map((y) => y.year));
    const holes = runs(Array.from({ length: total }, (_, i) => empty.has(first + i))).map(([a, b]) => rect(percent(a, total), percent(b - a + 1, total), "0", "100%", "hole")).join("");
    const dots = cut.years.filter((y) => y.m3s !== null && y.year !== year).map((y) => standing
      ? `<circle class="dot" cx="${across(y.m3s!)}" cy="${along(y.year)}" r="2.4"/>` : `<circle class="dot" cx="${along(y.year)}" cy="${across(y.m3s!)}" r="2.4"/>`).join("");
    const chosen = cut.years.find((y) => y.year === year);
    const value = chosen && chosen.m3s !== null ? chosen.m3s : null;
    const spot = value === null ? "" : (() => {
      const [x, y] = standing ? [across(value), along(year)] : [along(year), across(value)];
      const far = standing ? 1 - s.y(value) / 1000 > 0.6 : (year - first) / total > 0.6;
      return `<circle class="mark value" cx="${x}" cy="${y}" r="6"/>${plate(x!, y!, flow(value, lang, true), "mark-text value", 9, far)}`;
    })();
    const ticks = s.ticks.map((v) => rule(across(v), "grid") + (standing ? "" : tick(across(v), flow(v, lang, false, true)))).join("");
    const base = (standing
      ? `<line class="base" x1="1.5" x2="1.5" y1="${percent(from - first, total)}" y2="${percent(to + 1 - first, total)}"/>`
      : `<line class="base" y1="99.5%" y2="99.5%" x1="${percent(from - first, total)}" x2="${percent(to + 1 - first, total)}"/>`);
    const axis = standing
      ? s.ticks.map((v) => `<text x="${across(v)}" y="16" text-anchor="middle">${flow(v, lang, false, true)}</text>`).join("")
      : decades.map((y) => `<text x="${along(y)}" y="16" text-anchor="middle">${y}</text>`).join("");
    return `<div class="plot ${standing ? "standing" : "lying"}"><svg class="marks" aria-hidden="true"><defs>${ripples(standing ? "rides-d" : "rides-c", 9, 1.5)}</defs>${bands}${ticks}${
      s.zero === null ? "" : rule(percent(standing ? 1000 - s.zero : s.zero, 1000), "grid zero")}${holes}${cross(along(year), "cut")}${base}${dots}${spot}</svg><svg class="axis" aria-hidden="true">${axis}</svg></div>`;
  };
  return `${draw(true)}${draw(false)}<p class="scale-name">${t.scaleName(kind)} ${t.baseMark(`${cut.reference.from}-${cut.reference.to}`)}</p>`;
}

/** Rang visé par un pointeur, ramené à une date qui existe. */
export const snapDay = (year: number, rank: number): number => {
  const day = Math.min(Math.max(Math.round(rank), 0), 365);
  return exists(year, day) ? day : LEAP_DAY - 1;
};
