/** Du débit au volume, sans WebGL : chaque année est une bande dont le dessus suit la courbe des débits.
 *
 * Repère du relief : x de 0 à 366 (un jour par unité, valeur au milieu), h de 0 à 1 (racine carrée du débit
 * sur le maximum), rangée de 0 (année la plus ancienne, au fond) à n (la plus récente, devant). */
import { exists, type Grid, LEAP_DAY, rankOf } from "./data.ts";

/** Jours consécutifs mesurés : la courbe ne sort jamais de [from, to]. */
export interface Run { from: number; to: number; x: number[]; h: number[] }
export interface Row { runs: Run[]; holes: { from: number; to: number }[] }
export interface Relief { firstYear: number; rows: Row[] }

export const share = (value: number, max: number): number => (max > 0 ? Math.min(1, Math.sqrt(value / max)) : 0);

export function relief(grid: Grid): Relief {
  const { from, to } = grid.period;
  const rows = grid.m3s.map((cells, i): Row => {
    const year = grid.first_year + i;
    const row: Row = { runs: [], holes: [] };
    // Hors de la période, il n'y a pas de trou : la série n'existe pas.
    const first = year < Number(from.slice(0, 4)) ? 366 : year === Number(from.slice(0, 4)) ? rankOf(from)! : 0;
    const last = year > Number(to.slice(0, 4)) ? -1 : year === Number(to.slice(0, 4)) ? rankOf(to)! : 365;
    let run: Run | null = null;
    for (let day = 0; day < 366; day++) {
      const value = cells[day] ?? null;
      const real = exists(year, day);
      if (real && value !== null) {
        const h = share(value, grid.max_m3s);
        if (!run) row.runs.push(run = { from: day, to: day + 1, x: [day], h: [h] });
        run.x.push(day + 0.5);
        run.h.push(h);
        run.to = day + 1;
      } else if (!real && run) {
        run.to = day + 1; // Un 29 février qui n'existe pas prolonge la veille, il n'interrompt rien.
      } else {
        run = null;
        const hole = row.holes.at(-1);
        if (day < first || day > last) continue;
        if (hole?.to === day) hole.to = day + 1;
        else row.holes.push({ from: day, to: day + 1 });
      }
    }
    for (const { to: end, x, h } of row.runs) {
      x.push(end);
      h.push(h.at(-1)!);
    }
    return row;
  });
  return { firstYear: grid.first_year, rows };
}

/** Hauteur de la courbe en x, null là où rien n'est mesuré. */
export function heightAt(row: Row, x: number): number | null {
  const run = row.runs.find((r) => x >= r.from && x <= r.to);
  if (!run) return null;
  const k = Math.max(1, run.x.findIndex((v) => v >= x));
  const [a, b] = [run.x[k - 1]!, run.x[k]!];
  return b === a ? run.h[k]! : run.h[k - 1]! + ((run.h[k]! - run.h[k - 1]!) * (x - a)) / (b - a);
}

export const FACE = { front: 0, top: 1, end: 2, hole: 3 } as const;
/** Quatre entiers de 16 bits par sommet : 2x, hauteur de la courbe, rangée, puis face x 4 + (au sol) + 2 (au fond). */
export function mesh({ rows }: Relief): Uint16Array {
  const data: number[] = [];
  const strip = (points: [x: number, h: number, row: number, flags: number][]) => {
    const all = [points[0]!, ...points, points.at(-1)!]; // Bouts doublés : une seule bande pour tout le relief.
    for (const [x, h, row, flags] of all) data.push(Math.round(x * 2), Math.round(h * 65535), row, flags);
  };
  // De l'avant vers le fond : ce qui est caché est écarté avant d'être colorié.
  for (let row = rows.length - 1; row >= 0; row--) {
    const { runs, holes } = rows[row]!;
    for (const { from, to, x, h } of runs) {
      strip(x.flatMap((at, k): [number, number, number, number][] => [[at, h[k]!, row, FACE.front * 4 + 1], [at, h[k]!, row, FACE.front * 4]]));
      strip(x.flatMap((at, k): [number, number, number, number][] => [[at, h[k]!, row, FACE.top * 4], [at, h[k]!, row, FACE.top * 4 + 2]]));
      for (const [at, height] of [[from, h[0]!], [to, h.at(-1)!]] as const)
        strip([1, 0, 3, 2].map((corner) => [at, height, row, FACE.end * 4 + corner]));
    }
    for (const { from, to } of holes) strip(([[from, 1], [from, 3], [to, 1], [to, 3]] as const).map(([at, corner]) => [at, 0, row, FACE.hole * 4 + corner]));
  }
  return new Uint16Array(data);
}

/** Deux graduations rondes en m³/s : une près du sommet, une vers le tiers de la hauteur. */
export function graduations(max: number): number[] {
  const round = [-3, -2, -1, 0, 1, 2, 3, 4].flatMap((power) => [1, 2, 5].map((unit) => Number(`${unit}e${power}`)));
  return [...new Set([1, 0.16].map((part) => round.findLast((value) => value <= max * part)))].filter((value) => value !== undefined);
}

export type Point = [x: number, h: number, row: number];
/** Segments de la crête d'une année, interrompus aux absences. « at » : du bord avant (1) au bord arrière (0) de la bande. */
export function crest(relief: Relief, row: number, at = 1): number[] {
  return (relief.rows[row]?.runs ?? []).flatMap(({ x, h }) => x.slice(1).flatMap((to, k) => [x[k]!, h[k]!, row + at, to, h[k + 1]!, row + at]));
}
/** Coupe du relief à une date : une marche par année, rien là où la mesure manque. */
export function section(relief: Relief, day: number): number[] {
  const x = day + 0.5;
  const heights = relief.rows.map((row) => heightAt(row, x));
  return heights.flatMap((h, row) => {
    if (h === null) return [];
    const before = heights[row - 1];
    return [...(before === null || before === undefined ? [] : [x, before, row, x, h, row]), x, h, row, x, h, row + 1];
  });
}
/** Jour désigné par une abscisse : toujours une date qui existe cette année-là. */
export function dayAt(year: number, x: number): number {
  const day = Math.min(Math.max(Math.floor(x), 0), 365);
  return exists(year, day) ? day : LEAP_DAY - 1;
}
