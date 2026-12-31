/** Les trois points de vue et le calcul inverse : du point touché à la crête. Sans WebGL. */
import type { Viewpoint } from "./landscape.ts";
import { dayAt, heightAt, type Point, type Relief } from "./landscape3d-geometry.ts";

/** Angles en radians. perspective 0 : projection parallèle. flat 1 : couleurs de la vue de dessus. */
export interface View { yaw: number; pitch: number; perspective: number; height: number; flat: number; left: number; right: number; top: number; bottom: number }
export const VIEWS: Record<Viewpoint, View> = {
  front: { yaw: 0, pitch: 0.5, perspective: 0.14, height: 0.3, flat: 0, left: 40, right: 50, top: 12, bottom: 24 },
  side: { yaw: 1.05, pitch: 0.6, perspective: 0.22, height: 0.3, flat: 0, left: 44, right: 24, top: 12, bottom: 24 },
  top: { yaw: 0, pitch: Math.PI / 2, perspective: 0, height: 0.3, flat: 1, left: 40, right: 0, top: 0, bottom: 24 },
};
export const blend = (a: View, b: View, t: number): View =>
  Object.fromEntries(Object.entries(a).map(([key, from]) => [key, from + (b[key as keyof View] - from) * t])) as unknown as View;

export interface Camera {
  /** Du repère du relief à celui de WebGL, colonne par colonne. */
  matrix: Float32Array;
  /** Position en pixels dans l'élément. */
  project(point: Point): [x: number, y: number];
  /** Première surface rencontrée sous un pixel ; null dans le vide. */
  pick(x: number, y: number): { year: number; day: number } | null;
}

/** Points hauts de chaque mois : assez pour cadrer sans parcourir toute la grille à chaque image. */
export function outline({ rows }: Relief): Point[] {
  const points: Point[] = [[0, 0, 0], [366, 0, 0], [0, 0, rows.length], [366, 0, rows.length]];
  rows.forEach(({ runs }, row) => {
    const tops = new Map<number, Point>();
    for (const run of runs) run.x.forEach((x, k) => {
      const month = Math.floor(x / 30.5);
      if (run.h[k]! > (tops.get(month)?.[1] ?? -1)) tops.set(month, [x, run.h[k]!, row]);
    });
    points.push(...tops.values());
  });
  return points;
}

export function camera(view: View, relief: Relief, edges: Point[], width: number, height: number): Camera {
  const n = relief.rows.length;
  const [cy, sy, cp, sp] = [Math.cos(view.yaw), Math.sin(view.yaw), Math.cos(view.pitch), Math.sin(view.pitch)];
  // Sur un écran étroit les jours se serrent : des crêtes moins hautes restent des collines.
  const lift = view.height * Math.min(Math.max(width / height / 2.4, 0.5), 1);
  /** Avant cadrage : droite, haut, vers l'œil. */
  const turn = ([x, h, row]: Point): Point => {
    const [a, b, c] = [x / 366 - 0.5, h * lift, row / n - 0.5];
    const z = c * cy - a * sy;
    return [a * cy + c * sy, b * cp - z * sp, b * sp + z * cp];
  };
  let [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity];
  for (const edge of edges) {
    const [a, b, c] = turn(edge);
    const w = 1 - view.perspective * c;
    x0 = Math.min(x0, a / w);
    x1 = Math.max(x1, a / w);
    y0 = Math.min(y0, b / w);
    y1 = Math.max(y1, b / w);
  }
  // Le relief remplit toujours le cadre, à 360 comme à 1440 pixels.
  const kx = Math.max(width - view.left - view.right, 1) / (x1 - x0), ky = Math.max(height - view.top - view.bottom, 1) / (y1 - y0);
  const project = (point: Point): [number, number] => {
    const [a, b, c] = turn(point);
    const w = 1 - view.perspective * c;
    return [view.left + (a / w - x0) * kx, view.top + (y1 - b / w) * ky];
  };
  /** Point du relief sous un pixel, à la profondeur c. */
  const back = (px: number, py: number, c: number): Point => {
    const w = 1 - view.perspective * c;
    const a = ((px - view.left) / kx + x0) * w, b = (y1 - (py - view.top) / ky) * w;
    const z = c * cp - b * sp;
    return [(a * cy - z * sy + 0.5) * 366, (b * cp + c * sp) / lift, (a * sy + z * cy + 0.5) * n];
  };

  const clip = (point: Point): [number, number, number, number] => {
    const [a, b, c] = turn(point);
    const w = 1 - view.perspective * c;
    const [ox, oy] = [(2 * (view.left - x0 * kx)) / width - 1, 1 - (2 * (view.top + y1 * ky)) / height];
    return [(2 * kx * a) / width + ox * w, (2 * ky * b) / height + oy * w, -0.4 * c, w];
  };
  const origin = clip([0, 0, 0]);
  const axes = ([[1, 0, 0], [0, 1, 0], [0, 0, 1]] as Point[]).map((axis) => clip(axis).map((v, i) => v - origin[i]!));
  return { matrix: new Float32Array([...axes.flat(), ...origin]), project, pick: (px, py) => march(relief, back(px, py, 1), back(px, py, -1)) };
}

/** Suit le regard de a vers b, bande après bande, jusqu'au premier volume ou au premier trou au sol. */
export function march(relief: Relief, a: Point, b: Point): { year: number; day: number } | null {
  const n = relief.rows.length;
  const [dx, dh, dr] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  /** Intervalle de t où une coordonnée reste entre deux bornes. */
  const within = (from: number, step: number, low: number, high: number): [number, number] => {
    if (Math.abs(step) < 1e-9) return from >= low && from <= high ? [-Infinity, Infinity] : [1, 0];
    const [p, q] = [(low - from) / step, (high - from) / step];
    return p < q ? [p, q] : [q, p];
  };
  const across = within(a[0], dx, 0, 366), above = within(a[1], dh, 0, 1.001), deep = within(a[2], dr, 0, n);
  const start = Math.max(across[0], above[0], deep[0]), end = Math.min(across[1], above[1], deep[1]);
  if (!(start <= end)) return null;
  const rowAt = (t: number) => Math.min(Math.max(Math.floor(a[2] + dr * t), 0), n - 1);
  const [first, last] = [rowAt(start + 1e-9), rowAt(end - 1e-9)];
  for (let row = first; dr > 0 ? row <= last : row >= last; row += dr > 0 ? 1 : -1) {
    const [enter, leave] = within(a[2], dr, row, row + 1);
    const [from, to] = [Math.max(start, enter), Math.min(end, leave)];
    if (from > to) continue;
    const hit = through(relief, row, a, [dx, dh], from, to);
    if (hit !== null) return { year: relief.firstYear + row, day: dayAt(relief.firstYear + row, hit) };
  }
  return null;
}

/** Abscisse de l'entrée dans la matière d'une bande, entre deux instants du regard. */
function through(relief: Relief, row: number, a: Point, [dx, dh]: [number, number], from: number, to: number): number | null {
  const bands = relief.rows[row]!;
  const at = (t: number) => a[0] + dx * t, height = (t: number) => a[1] + dh * t;
  const stops = [from, to];
  if (Math.abs(dx) > 1e-9) {
    const [low, high] = [Math.min(at(from), at(to)), Math.max(at(from), at(to))];
    for (const { x } of bands.runs) for (const edge of x) if (edge > low && edge < high) stops.push((edge - a[0]) / dx);
  }
  stops.sort((p, q) => p - q);
  for (let k = 0; k + 1 < stops.length; k++) {
    const [p, q] = [stops[k]!, stops[k + 1]!];
    const middle = at((p + q) / 2);
    if (heightAt(bands, middle) === null) continue;
    // Entre deux arrêts, la crête et le regard sont droits : l'écart l'est aussi.
    const run = bands.runs.find((r) => middle >= r.from && middle <= r.to)!;
    const inside = (t: number) => height(t) - heightAt({ runs: [run], holes: [] }, Math.min(Math.max(at(t), run.from), run.to))!;
    const [u, v] = [inside(p), inside(q)];
    if (u <= 0) return at(p);
    if (v <= 0) return at(p + ((q - p) * u) / (u - v));
  }
  // Le regard touche le sol dans cette bande : un trou s'y dessine en hachures et peut être désigné.
  const floor = at(to);
  return height(to) <= 1e-6 && bands.holes.some((hole) => floor >= hole.from && floor <= hole.to) ? floor : null;
}
