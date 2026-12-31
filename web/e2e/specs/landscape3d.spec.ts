/** Paysage 3D seul, dans une page minimale avec la CSP du site. Aucun serveur : tout vient de dist/ (npm run build
 * d'abord, ou DIST=<dossier>) et de l'extrait Hub'Eau versionné. La carte graphique est émulée : les durées
 * affichées ne disent rien d'un téléphone. */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { expect, type Page, test } from "@playwright/test";
import { type Grid, rankOf } from "../../src/data.ts";
import type { Landscape, Mount, Options, Selection, Viewpoint } from "../../src/landscape.ts";

const root = join(import.meta.dirname, "../../..");
const dist = process.env.DIST ?? join(root, "web/dist");
const DOUBS = "U251201001", SAONE = "U430001001", LOIRE = "M530001010";
const folder = (code: string) => ["data/raw/QmnJ", "api/app/sample/QmnJ"].map((path) => join(root, path)).find((path) => existsSync(join(path, `${code}-2000.json.gz`)));

/** Même grille que l'API, refaite depuis les réponses de Hub'Eau. */
function gridOf(code: string): Grid {
  const flows = new Map<string, number>();
  for (const start of [1800, 1960, 2000]) {
    const file = join(folder(code)!, `${code}-${start}.json.gz`);
    if (!existsSync(file)) continue;
    for (const row of JSON.parse(gunzipSync(readFileSync(file)).toString()) as { date_obs_elab: string; resultat_obs_elab: number | null }[])
      if (row.resultat_obs_elab !== null) flows.set(row.date_obs_elab, row.resultat_obs_elab / 1000);
  }
  const dates = [...flows.keys()].sort();
  const [from, to] = [dates[0]!, dates.at(-1)!];
  const first = Number(from.slice(0, 4)), last = Number(to.slice(0, 4));
  const m3s = Array.from({ length: last - first + 1 }, () => new Array<number | null>(366).fill(null));
  let max = 0;
  for (const [date, flow] of flows) {
    m3s[Number(date.slice(0, 4)) - first]![rankOf(date)!] = flow;
    max = Math.max(max, flow);
  }
  return { station: code, first_year: first, last_year: last, leap_day_index: 59, period: { from, to }, max_m3s: max, m3s };
}

interface Bench { picked: Selection[]; lost: number; frames: number; view: Landscape | null; open(options: Partial<Options>): Promise<number> }
declare global { interface Window { bench: Bench } }

const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; connect-src 'self'";
const RUN = `import { mount } from "./app/landscape3d.js";
const clear = WebGL2RenderingContext.prototype.clear;
const bench = window.bench = { picked: [], lost: 0, frames: 0, view: null, async open(options) {
  bench.grid ??= await (await fetch("grid.json")).json();
  const start = performance.now();
  bench.view = await mount(document.getElementById("scene"), { grid: bench.grid, lang: "fr", reducedMotion: true, viewpoint: "front", ...options,
    onSelect(selection) { bench.picked.push(selection); bench.view.update({ selection }); }, onLost() { bench.lost++; } });
  await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  return performance.now() - start;
} };
WebGL2RenderingContext.prototype.clear = function (mask) { bench.frames++; clear.call(this, mask); };`;

async function bench(page: Page, grid: Grid): Promise<string[]> {
  const errors: string[] = [];
  page.on("console", (message) => { if (message.type() !== "log") errors.push(message.text()); });
  page.on("pageerror", (error) => errors.push(error.message));
  const types = { js: "text/javascript", css: "text/css", woff2: "font/woff2" };
  await page.route("**/*", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/") return route.fulfill({ contentType: "text/html", headers: { "content-security-policy": CSP },
      body: `<!doctype html><meta name="viewport" content="width=device-width"><link rel="icon" href="data:,"><link rel="stylesheet" href="style.css"><div id="scene" class="scene"></div><script type="module" src="run.js"></script>` });
    if (path === "/run.js") return route.fulfill({ contentType: types.js, body: RUN });
    if (path === "/grid.json") return route.fulfill({ json: grid });
    const file = join(path === "/style.css" || path.startsWith("/fonts/") ? join(root, "web/public") : dist, path);
    return existsSync(file) ? route.fulfill({ contentType: types[path.split(".").at(-1) as "js"], body: readFileSync(file) }) : route.fulfill({ status: 404 });
  });
  await page.goto("http://relief.test/");
  await expect.poll(() => page.evaluate(() => typeof window.bench)).toBe("object");
  errors.length = 0;
  return errors;
}
const open = (page: Page, viewpoint: Viewpoint, year: number, day: number, more: Partial<Options> = {}) =>
  page.evaluate(([v, y, d, m]) => window.bench.open({ viewpoint: v, selection: { year: y, day: d, reference: "1991-2020" }, ...m }), [viewpoint, year, day, more] as const);

/** Couleurs du dessin seul, sans étiquettes, lues dans une page sans CSP. */
async function pixels(page: Page, at: [number, number][]): Promise<[number, number, number][]> {
  await page.evaluate(() => new Promise((done) => {
    document.querySelector<HTMLElement>("#scene > div")!.style.visibility = "hidden";
    requestAnimationFrame(() => requestAnimationFrame(done));
  }));
  const shot = (await page.screenshot()).toString("base64");
  await page.evaluate(() => { document.querySelector<HTMLElement>("#scene > div")!.style.visibility = ""; });
  const reader = await page.context().newPage();
  const found = await reader.evaluate(async ([data, points]) => {
    const image = await createImageBitmap(new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))]));
    const context = new OffscreenCanvas(image.width, image.height).getContext("2d")!;
    context.drawImage(image, 0, 0);
    return points.map(([x, y]) => [...context.getImageData(x, y, 1, 1).data.slice(0, 3)] as [number, number, number]);
  }, [shot, at] as const);
  await reader.close();
  return found;
}
/** Brume et encre ont plus de vert que de rouge ; la garance, l'inverse. */
const isMadder = ([r, g]: [number, number, number]) => r - g > 30;

test.use({ launchOptions: { args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] }, viewport: { width: 1000, height: 336 } });

for (const viewpoint of ["front", "side", "top"] as const) test(`${viewpoint} : la crête touchée est celle qui se colore`, async ({ page }) => {
  const grid = gridOf(DOUBS);
  const errors = await bench(page, grid);
  await open(page, viewpoint, 2022, 226);
  const spots: [number, number][] = [[203, 120], [420, 150], [640, 170], [330, 210], [780, 190], [520, 240]];
  for (const [x, y] of spots) {
    // Toujours depuis 2022, dont la crête ne passe par aucun de ces points.
    await page.evaluate(() => window.bench.view!.update({ selection: { year: 2022, day: 226, reference: "1991-2020" } }));
    const before = (await pixels(page, [[x, y]]))[0]!;
    await page.mouse.click(x + 0.5, y + 0.5); // Le milieu du pixel relu.
    const chosen = await page.evaluate(() => window.bench.picked.at(-1)!);
    // Le plan de la date et la coupe passent maintenant sous le pointeur : on les écarte pour voir la crête.
    await page.evaluate((s) => window.bench.view!.update({ selection: { ...s, day: s.day > 180 ? s.day - 150 : s.day + 150 } }), chosen);
    const after = (await pixels(page, [[x, y]]))[0]!;
    expect(isMadder(before), `${x},${y} avant`).toBe(false);
    expect(isMadder(after), `${x},${y} : ${chosen.year}, ${after}`).toBe(true);
    if (viewpoint !== "top") continue;
    // De dessus, l'année et le jour se calculent à la main.
    expect(chosen.year).toBe(1921 + Math.floor(((y + 0.5) / 312) * 106));
    expect(chosen.day).toBe(Math.floor(((x - 39.5) / 960) * 366));
  }
  expect(await page.evaluate(() => window.bench.picked.length)).toBe(spots.length);
  await page.mouse.click(5, 5);
  expect(await page.evaluate(() => window.bench.picked.length), "le vide ne désigne rien").toBe(spots.length);
  expect(errors).toEqual([]);
});

test("toucher : désigne une crête à 360 px", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 360, height: 336 }, hasTouch: true, isMobile: true, deviceScaleFactor: 3 });
  const page = await context.newPage();
  await bench(page, gridOf(DOUBS));
  await open(page, "front", 2022, 226);
  await page.touchscreen.tap(180, 200);
  expect(await page.evaluate(() => window.bench.picked.length)).toBe(1);
  expect(await page.evaluate(() => document.querySelector("canvas")!.width), "deux pixels par pixel CSS au plus").toBe(720);
  await context.close();
});

test("Saône à Mâcon : 1985 et 1986 restent vides", async ({ page }) => {
  const grid = gridOf(SAONE);
  await bench(page, grid);
  await open(page, "top", 2010, 226);
  const rows = grid.m3s.length, middle = (year: number) => Math.round(((year - grid.first_year + 0.5) / rows) * 312);
  const line = (year: number) => Array.from({ length: 90 }, (_, i): [number, number] => [50 + i * 10 + (i % 7), middle(year)]);
  // Hachures : seulement du blanc et de la brume. Une année mesurée est plus sombre.
  const tones = async (year: number) => (await pixels(page, line(year))).filter(([r]) => r < 215).length;
  expect(await tones(1985)).toBeLessThan(3); // Le plan de la date traverse la rangée.
  expect(await tones(1986)).toBeLessThan(3);
  expect(await tones(1984)).toBeGreaterThan(60);
  await page.mouse.click(300, middle(1985));
  const chosen = await page.evaluate(() => window.bench.picked[0]!);
  expect([chosen.year, grid.m3s[chosen.year - grid.first_year]![chosen.day]]).toEqual([1985, null]);
});

test("mouvement réduit : une image par changement, aucune au repos", async ({ page }) => {
  await bench(page, gridOf(DOUBS));
  await open(page, "front", 2022, 226);
  const frames = (viewpoint: Viewpoint, wait: number) => page.evaluate(async ([v, ms]) => {
    window.bench.frames = 0;
    if (v) window.bench.view!.update({ viewpoint: v });
    await new Promise((done) => setTimeout(done, ms));
    return window.bench.frames;
  }, [viewpoint, wait] as const);
  await page.waitForTimeout(300);
  expect(await frames("front", 500)).toBe(1);
  expect(await frames("side", 900)).toBe(1);
  await page.evaluate(() => window.bench.view!.destroy());
  await open(page, "front", 2022, 226, { reducedMotion: false });
  expect(await frames("side", 1500)).toBeGreaterThan(2);
  await page.waitForTimeout(500);
  expect(await page.evaluate(async () => { window.bench.frames = 0; await new Promise((done) => setTimeout(done, 500)); return window.bench.frames; })).toBe(0);
});

test("contexte perdu : la page est prévenue une fois", async ({ page }) => {
  await bench(page, gridOf(DOUBS));
  await open(page, "front", 2022, 226);
  await page.evaluate(() => document.querySelector("canvas")!.getContext("webgl2")!.getExtension("WEBGL_lose_context")!.loseContext());
  await expect.poll(() => page.evaluate(() => window.bench.lost)).toBe(1);
  await page.evaluate(() => window.bench.view!.destroy());
  await page.waitForTimeout(200);
  expect(await page.evaluate(() => [window.bench.lost, document.getElementById("scene")!.childElementCount])).toEqual([1, 0]);
});

test("destroy : trente ouvertures sans contexte retenu ni reste dans la page", async ({ page }) => {
  const errors = await bench(page, gridOf(DOUBS));
  const left = await page.evaluate(async () => {
    const contexts: WebGL2RenderingContext[] = [];
    for (let i = 0; i < 30; i++) {
      await window.bench.open({ selection: { year: 2022, day: 226, reference: "1991-2020" } });
      contexts.push(document.querySelector("canvas")!.getContext("webgl2")!);
      window.bench.view!.destroy();
      window.bench.view!.destroy();
    }
    await new Promise((done) => setTimeout(done, 200));
    return { children: document.getElementById("scene")!.childElementCount, alive: contexts.filter((gl) => !gl.isContextLost()).length, lost: window.bench.lost };
  });
  expect(left).toEqual({ children: 0, alive: 0, lost: 0 });
  // Au-delà de 16 contextes vivants, Chromium l'écrirait ici.
  expect(errors).toEqual([]);
});

test("sans WebGL : null, et rien dans l'élément", async ({ page }) => {
  await page.addInitScript(() => { HTMLCanvasElement.prototype.getContext = (() => null) as never; });
  await bench(page, gridOf(DOUBS));
  expect(await page.evaluate(async () => {
    const { mount } = await import("/app/landscape3d.js" as string) as { mount: Mount };
    const scene = document.getElementById("scene")!;
    const view = await mount(scene, { grid: await (await fetch("grid.json")).json(), selection: { year: 2022, day: 226, reference: "1991-2020" }, viewpoint: "front", lang: "fr", reducedMotion: true, onSelect() {}, onLost() {} });
    return [view, scene.childElementCount];
  })).toEqual([null, 0]);
});

test("sans carte graphique : bords non lissés, et la souris ne fait rien dessiner", async ({ page }) => {
  await page.addInitScript(() => {
    const get = HTMLCanvasElement.prototype.getContext as (...all: unknown[]) => unknown;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, kind: string, wish?: { failIfMajorPerformanceCaveat?: boolean }) {
      return wish?.failIfMajorPerformanceCaveat ? null : get.call(this, kind, wish);
    } as never;
  });
  await bench(page, gridOf(DOUBS));
  await open(page, "front", 2022, 226);
  await page.waitForTimeout(300);
  await page.evaluate(() => { window.bench.frames = 0; });
  await page.mouse.move(420, 150);
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => [document.querySelector("canvas")!.getContext("webgl2")!.getContextAttributes()!.antialias, window.bench.frames])).toEqual([false, 0]);
  await page.mouse.click(420, 150);
  expect(await page.evaluate(() => window.bench.picked.length)).toBe(1);
});

test("taille suivie, et rien n'est dessiné dans un onglet fermé", async ({ page }) => {
  await bench(page, gridOf(DOUBS));
  await open(page, "front", 2022, 226);
  const size = () => page.evaluate(() => { const c = document.querySelector("canvas")!; return [c.width, c.height]; });
  expect(await size()).toEqual([1000, 336]);
  await page.setViewportSize({ width: 500, height: 336 });
  await expect.poll(size).toEqual([500, 336]);
  await page.evaluate(() => { document.getElementById("scene")!.hidden = true; });
  await page.waitForTimeout(200);
  expect(await page.evaluate(async () => {
    window.bench.frames = 0;
    window.bench.view!.update({ viewpoint: "top" });
    await new Promise((done) => setTimeout(done, 200));
    return window.bench.frames;
  })).toBe(0);
  await page.evaluate(() => { document.getElementById("scene")!.hidden = false; });
  await expect.poll(() => page.evaluate(() => window.bench.frames)).toBe(1);
});

test("Loire, 127 années : durées en émulation", async ({ page }) => {
  test.skip(!folder(LOIRE), "data/raw absent : la Loire n'est pas dans l'extrait versionné");
  const grid = gridOf(LOIRE);
  await bench(page, grid);
  const opening = await open(page, "front", 1976, 182);
  const times = await page.evaluate(async () => {
    const gl = document.querySelector("canvas")!.getContext("webgl2")!;
    const pixel = new Uint8Array(4), scripts: number[] = [], images: number[] = [];
    const ask = window.requestAnimationFrame;
    for (let i = 0; i < 12; i++) {
      let draw: FrameRequestCallback = () => {};
      window.requestAnimationFrame = (callback) => { draw = callback; return 1; };
      window.bench.view!.update({ selection: { year: 1950 + i, day: 100 + i, reference: "1991-2020" } });
      window.requestAnimationFrame = ask;
      const start = performance.now();
      draw(start);
      scripts.push(performance.now() - start);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel); // Attend la fin du dessin.
      images.push(performance.now() - start);
    }
    const middle = (all: number[]) => all.sort((a, b) => a - b)[6]!;
    return { script: middle(scripts), image: middle(images), smooth: gl.getContextAttributes()!.antialias };
  });
  console.log(`Loire, ${grid.m3s.length} années, 1000 x 336, carte émulée, bords ${times.smooth ? "lissés" : "non lissés"} : ouverture ${opening.toFixed(0)} ms ; image, médiane de 12 : ${times.image.toFixed(0)} ms, dont ${times.script.toFixed(1)} ms de script`);
  expect(opening).toBeLessThan(10_000);
});
