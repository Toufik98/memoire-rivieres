import assert from "node:assert/strict";
import { test } from "node:test";
import { exists, type Grid } from "../src/data.ts";
import { camera, type Camera, outline, VIEWS } from "../src/landscape3d-camera.ts";
import { crest, dayAt, FACE, graduations, heightAt, mesh, relief, section, share } from "../src/landscape3d-geometry.ts";

/** Petite rivière inventée, de 2017 à 2024 : crues d'hiver, étiage d'été, une année entière sans mesure. */
function river(change: (year: number, day: number) => number | null | undefined = () => undefined, period = { from: "2017-01-01", to: "2024-12-31" }): Grid {
  const m3s = Array.from({ length: 8 }, (_, i) => Array.from({ length: 366 }, (_, day) => {
    const year = 2017 + i;
    if (!exists(year, day)) return null;
    const chosen = change(year, day);
    return chosen === undefined ? 50 + 30 * Math.cos((day / 366) * 2 * Math.PI) + 12 * Math.sin(day / 5 + i * 2) : chosen;
  }));
  return { station: "X", first_year: 2017, last_year: 2024, leap_day_index: 59, period, max_m3s: 100, m3s };
}

test("une absence coupe la crête, sans zéro ni raccord", () => {
  const { rows } = relief(river((year, day) => (year === 2020 && day >= 100 && day < 110 ? null : undefined)));
  assert.deepEqual(rows[3]!.runs.map((r) => [r.from, r.to]), [[0, 100], [110, 366]]);
  assert.deepEqual(rows[3]!.holes, [{ from: 100, to: 110 }]);
  assert.equal(heightAt(rows[3]!, 105), null);
  assert.ok(rows[3]!.runs.every((r) => r.h.every((h) => h > 0)));
  const ends = crest({ firstYear: 2017, rows }, 3).filter((_, i) => i % 3 === 0);
  for (let i = 0; i < ends.length; i += 2) assert.ok(ends[i + 1]! <= 100 || ends[i]! >= 110);
});

test("29 février : relié les années ordinaires, trou seulement s'il devait exister", () => {
  const whole = relief(river()).rows;
  for (const row of whole) assert.deepEqual([row.runs.length, row.holes.length], [1, 0]);
  const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ${b}`);
  near(heightAt(whole[5]!, 59.5)!, (heightAt(whole[5]!, 58.5)! + heightAt(whole[5]!, 60.5)!) / 2);
  assert.equal(whole[5]!.runs[0]!.x.includes(59.5), false);
  assert.equal(whole[3]!.runs[0]!.x.includes(59.5), true);
  const missing = relief(river((_, day) => (day === 59 ? null : undefined))).rows;
  assert.deepEqual(missing[3]!.holes, [{ from: 59, to: 60 }]);
  assert.deepEqual([dayAt(2022, 59.7), dayAt(2020, 59.7), dayAt(2022, 366), dayAt(2022, -1)], [58, 59, 365, 0]);
});

test("un débit nul est dessiné au niveau 0, une absence ne l'est pas", () => {
  const shape = relief(river((year, day) => (year === 2019 && day > 200 && day < 230 ? 0 : year === 2021 && day > 200 && day < 230 ? null : undefined)));
  assert.equal(heightAt(shape.rows[2]!, 215), 0);
  assert.equal(shape.rows[2]!.holes.length, 0);
  assert.equal(heightAt(shape.rows[4]!, 215), null);
  const cut = section(shape, 215);
  const levels = (row: number) => cut.filter((_, i) => i % 3 === 1 && cut[i + 1]! > row && cut[i + 1]! < row + 1.01);
  assert.ok(levels(2).includes(0));
  // La marche de 2021 n'existe pas : aucun segment ne traverse sa bande.
  for (let i = 0; i < cut.length; i += 6) assert.ok(!(cut[i + 2]! < 5 && cut[i + 5]! > 4), "segment dans le trou");
});

test("hauteurs : racine carrée du débit, exacte à chaque jour", () => {
  const grid = river();
  const shape = relief(grid);
  grid.m3s.forEach((cells, i) => cells.forEach((value, day) => {
    if (value !== null) assert.equal(heightAt(shape.rows[i]!, day + 0.5), Math.sqrt(value / 100));
  }));
  assert.equal(share(25, 100), 0.5);
  assert.equal(share(0, 0), 0);
  assert.deepEqual(graduations(1284.778), [1000, 200]);
  assert.deepEqual(graduations(36.26), [20, 5]);
});

test("hors de la période : ni crête ni trou", () => {
  const { rows } = relief(river((year, day) => (year === 2017 && day < 60 ? null : year === 2024 && day > 300 ? null : undefined), { from: "2017-03-01", to: "2024-10-27" }));
  assert.deepEqual([rows[0]!.holes, rows[0]!.runs[0]!.from], [[], 60]);
  assert.deepEqual([rows[7]!.holes, rows[7]!.runs[0]!.to], [[], 301]);
});

test("un jour isolé garde sa largeur", () => {
  const { rows } = relief(river((year, day) => (year === 2018 && day !== 40 ? null : undefined)));
  assert.deepEqual(rows[1]!.runs.map((r) => [r.from, r.to, r.x]), [[40, 41, [40, 40.5, 41]]]);
});

test("maillage : entiers de 16 bits, trous au sol", () => {
  const shape = relief(river((year) => (year === 2020 ? null : undefined)));
  const data = mesh(shape);
  assert.equal(data.length % 4, 0);
  const seen = new Set<number>();
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 2] !== 3) continue;
    seen.add(data[i + 3]! >> 2);
    assert.equal(data[i + 1], 0);
  }
  assert.deepEqual([...seen], [FACE.hole]);
});

/** Contre-épreuve indépendante : on avance à petits pas depuis l'œil jusqu'à entrer dans la matière. */
function walk(grid: Grid, eye: Camera, px: number, py: number): { year: number; day: number } | null {
  const shape = relief(grid);
  const m = eye.matrix, n = shape.rows.length;
  // Inverse numérique : le point (x, h, rangée) d'un pixel pour une hauteur h donnée.
  const solve = (h: number): [number, number] => {
    const [u, v] = [(2 * px) / 900 - 1, 1 - (2 * py) / 336];
    const line = (axis: number, w: number) => [m[axis]! - w * m[3]!, m[8 + axis]! - w * m[11]!, -(m[12 + axis]! - w * m[15]! + h * (m[4 + axis]! - w * m[7]!))];
    const [a, b] = [line(0, u), line(1, v)];
    const det = a[0]! * b[1]! - a[1]! * b[0]!;
    return [(a[2]! * b[1]! - a[1]! * b[2]!) / det, (a[0]! * b[2]! - a[2]! * b[0]!) / det];
  };
  for (let h = 1.0005; h >= 0; h -= 0.0005) {
    const [x, r] = solve(h);
    const row = shape.rows[Math.floor(r)];
    if (r < 0 || r >= n || !row || x < 0 || x > 366) continue;
    const top = heightAt(row, x);
    if (top !== null && h <= top) return { year: 2017 + Math.floor(r), day: dayAt(2017 + Math.floor(r), x) };
  }
  const [x, r] = solve(0);
  const hole = shape.rows[Math.floor(r)]?.holes.some((o) => x >= o.from && x <= o.to);
  return hole ? { year: 2017 + Math.floor(r), day: dayAt(2017 + Math.floor(r), x) } : null;
}

for (const name of ["front", "side", "top"] as const) test(`sélection exacte, point de vue ${name}`, () => {
  const grid = river((year, day) => (year === 2020 ? null : year === 2022 && day > 150 && day < 260 ? null : undefined));
  const shape = relief(grid);
  const eye = camera(VIEWS[name], shape, outline(shape), 900, 336);
  const years = new Set<number>();
  let hits = 0, wrong = 0, total = 0;
  for (let px = 3; px < 900; px += 23) for (let py = 2; py < 336; py += 9) {
    const [found, expected] = [eye.pick(px, py), walk(grid, eye, px, py)];
    total++;
    if (found) { hits++; years.add(found.year); }
    // Les pas de la contre-épreuve sont finis : au bord d'une arête, elle peut manquer la bande de peu.
    if (found?.year !== expected?.year || (found && Math.abs(found.day - expected!.day) > 1)) wrong++;
  }
  assert.ok(hits > 400 && wrong / total < 0.01, `${wrong} écarts sur ${total}, ${hits} touches`);
  // De face, les crêtes plus proches cachent ce sol vide : il ne peut alors pas être désigné.
  assert.equal(years.has(2020), name !== "front");
  // Viser le point dessiné d'un jour rend ce jour, quand rien ne le cache.
  const [x, y] = eye.project([200.5, heightAt(shape.rows[7]!, 200.5)!, name === "top" ? 7.5 : 8]);
  assert.deepEqual(eye.pick(x, y + 0.3), { year: 2024, day: 200 });
});

test("vue de dessus : une rangée de même hauteur par année, un jour par colonne", () => {
  const grid = river();
  const shape = relief(grid);
  const eye = camera(VIEWS.top, shape, outline(shape), 406, 184);
  for (let i = 0; i < 8; i++) for (const day of [0, 58, 60, 226, 365])
    assert.deepEqual(eye.pick(40 + day + 0.5, (i + 0.5) * 20), { year: 2017 + i, day });
  assert.equal(eye.pick(20, 100), null);
});
