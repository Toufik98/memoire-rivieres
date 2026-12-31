/** Paysage 3D : le module seul, dans une page minimale servie avec la CSP du site, puis la vraie page.
 * Même serveur que le parcours (test.sh). La carte graphique est émulée : les durées affichées ne disent
 * rien d'un téléphone. */
import { expect, type Page, test } from "@playwright/test";
import { type Grid, rankOf } from "../../src/data.ts";
import type { Landscape, Mount, Options, Selection, Viewpoint } from "../../src/landscape.ts";

const DOUBS = "U251201001", SAONE = "U430001001", LOIRE = "M530001010";
/** Rang 227 : le 29 février a sa case toutes les années. */
const AUGUST_15 = rankOf("08-15")!;
/** La grille telle que l'API la donne. */
async function gridOf(page: Page, code: string): Promise<Grid | null> {
  const response = await page.request.get(`api/v1/stations/${code}/landscape`);
  return response.ok() ? await response.json() as Grid : null;
}

interface Bench { picked: Selection[]; lost: number; frames: number; view: Landscape | null; open(options: Partial<Options>): Promise<number> }
declare global { interface Window { bench: Bench } }

const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; connect-src 'self'";
const RUN = `import { mount } from "../app/landscape3d.js";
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
  await page.route("**/essai/**", async (route) => {
    const path = new URL(route.request().url()).pathname.split("/essai/")[1]!;
    if (path === "") return route.fulfill({ contentType: "text/html", headers: { "content-security-policy": CSP },
      body: `<!doctype html><meta name="viewport" content="width=device-width"><link rel="icon" href="../favicon.svg"><link rel="stylesheet" href="../style.css"><div id="scene" class="scene"></div><script type="module" src="run.js"></script>` });
    if (path === "run.js") return route.fulfill({ contentType: "text/javascript", body: RUN });
    return route.fulfill({ json: grid });
  });
  await page.goto("essai/");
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

test.describe.configure({ timeout: 120_000 });
test.use({ launchOptions: { args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] }, viewport: { width: 1000, height: 336 } });

for (const viewpoint of ["front", "side", "top"] as const) test(`${viewpoint} : la crête touchée est celle qui se colore`, async ({ page }) => {
  const grid = (await gridOf(page, DOUBS))!;
  const errors = await bench(page, grid);
  await open(page, viewpoint, 2022, AUGUST_15);
  const spots: [number, number][] = [[203, 120], [420, 150], [780, 190], [520, 240]];
  for (const [x, y] of spots) {
    // Toujours depuis 2022, dont la crête ne passe par aucun de ces points.
    await page.evaluate(() => window.bench.view!.update({ selection: { year: 2022, day: 227, reference: "1991-2020" } }));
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

test("le 15 août 2022 est au rang 227 de la grille : 8,688 au Doubs", async ({ page }) => {
  const grid = (await gridOf(page, DOUBS))!;
  expect([AUGUST_15, grid.m3s[2022 - grid.first_year]![AUGUST_15]]).toEqual([227, 8.688]);
});

test("toucher : désigne une crête à 360 px", async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 360, height: 336 }, hasTouch: true, isMobile: true, deviceScaleFactor: 3 });
  const page = await context.newPage();
  await bench(page, (await gridOf(page, DOUBS))!);
  await open(page, "front", 2022, AUGUST_15);
  await page.touchscreen.tap(180, 200);
  expect(await page.evaluate(() => window.bench.picked.length)).toBe(1);
  expect(await page.evaluate(() => document.querySelector("canvas")!.width), "deux pixels par pixel CSS au plus").toBe(720);
  await context.close();
});

test("Saône à Mâcon : 1985 et 1986 restent vides", async ({ page }) => {
  const grid = (await gridOf(page, SAONE))!;
  await bench(page, grid);
  await open(page, "top", 2010, AUGUST_15);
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
  // De face, les autres crêtes cachent ce vide : il est écrit.
  const absent = page.locator("#scene").getByText("pas de mesure", { exact: true });
  await expect(absent).toBeAttached();
  await page.evaluate(() => window.bench.view!.update({ viewpoint: "front" }));
  await expect(absent).toBeAttached();
  await page.evaluate(() => window.bench.view!.update({ selection: { year: 1987, day: 227, reference: "1991-2020" } }));
  await expect(absent).toHaveCount(0);
});

test("mouvement réduit : une image par changement, aucune au repos", async ({ page }) => {
  await bench(page, (await gridOf(page, DOUBS))!);
  await open(page, "front", 2022, AUGUST_15);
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
  await open(page, "front", 2022, AUGUST_15, { reducedMotion: false });
  expect(await frames("side", 1500)).toBeGreaterThan(2);
  // Sur une machine chargée, la dernière image peut tarder ; sans repos, l'attente échoue.
  await expect.poll(() => page.evaluate(async () => { window.bench.frames = 0; await new Promise((done) => setTimeout(done, 500)); return window.bench.frames; })).toBe(0);
});

test("contexte perdu : la page est prévenue une fois", async ({ page }) => {
  await bench(page, (await gridOf(page, DOUBS))!);
  await open(page, "front", 2022, AUGUST_15);
  await page.evaluate(() => document.querySelector("canvas")!.getContext("webgl2")!.getExtension("WEBGL_lose_context")!.loseContext());
  await expect.poll(() => page.evaluate(() => window.bench.lost)).toBe(1);
  await page.evaluate(() => window.bench.view!.destroy());
  await page.waitForTimeout(200);
  expect(await page.evaluate(() => [window.bench.lost, document.getElementById("scene")!.childElementCount])).toEqual([1, 0]);
});

test("destroy : vingt ouvertures sans contexte retenu ni reste dans la page", async ({ page }) => {
  const errors = await bench(page, (await gridOf(page, DOUBS))!);
  const left = await page.evaluate(async () => {
    const contexts: WebGL2RenderingContext[] = [];
    for (let i = 0; i < 20; i++) {
      await window.bench.open({ selection: { year: 2022, day: 227, reference: "1991-2020" } });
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
  await bench(page, (await gridOf(page, DOUBS))!);
  expect(await page.evaluate(async () => {
    const { mount } = await import(new URL("../app/landscape3d.js", location.href).href) as { mount: Mount };
    const scene = document.getElementById("scene")!;
    const view = await mount(scene, { grid: await (await fetch("grid.json")).json(), selection: { year: 2022, day: 227, reference: "1991-2020" }, viewpoint: "front", lang: "fr", reducedMotion: true, onSelect() {}, onLost() {} });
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
  await bench(page, (await gridOf(page, DOUBS))!);
  await open(page, "front", 2022, AUGUST_15);
  await page.waitForTimeout(300);
  await page.evaluate(() => { window.bench.frames = 0; });
  await page.mouse.move(420, 150);
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => [document.querySelector("canvas")!.getContext("webgl2")!.getContextAttributes()!.antialias, window.bench.frames])).toEqual([false, 0]);
  await page.mouse.click(420, 150);
  expect(await page.evaluate(() => window.bench.picked.length)).toBe(1);
});

test("taille suivie, et rien n'est dessiné dans un onglet fermé", async ({ page }) => {
  await bench(page, (await gridOf(page, DOUBS))!);
  await open(page, "front", 2022, AUGUST_15);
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
  const grid = await gridOf(page, LOIRE);
  test.skip(!grid, "la Loire n'est pas dans l'extrait de six stations");
  if (!grid) return;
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

// ------------------------------------------------------------------ la vraie page
const START = "?s=U251201001&y=2022&d=08-15&v=paysage";
async function visit(page: Page, size: { width: number; height: number }, kind: "3d" | "2d"): Promise<void> {
  await page.setViewportSize(size);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(START);
  await expect(page.locator("#paysage")).toHaveAttribute("data-kind", kind, { timeout: 30_000 });
  await expect(page.locator("#scene canvas")).toHaveCount(1);
}
const written = (page: Page) => page.locator("#paysage-valeur");
const NO_3D = "Le paysage ne peut pas s'afficher ici. Toutes les valeurs restent dans les graphiques.";

for (const width of [360, 1440]) test(`page, ${width} px : flèches, clic et points de vue changent la même sélection`, async ({ page }) => {
  await visit(page, { width, height: 800 }, "3d");
  const scene = page.locator("#scene");
  // L'étiquette de la date est écrite par le module : elle suit la page.
  await expect(written(page)).toContainText(/15 août 2022\s: 8,688/);
  await expect(scene.getByText("15 août", { exact: true })).toBeAttached();
  await scene.focus();
  await page.keyboard.press("ArrowRight");
  await expect(written(page)).toContainText(/16 août 2022\s: 8,813/, { timeout: 20_000 });
  await expect(scene.getByText("16 août", { exact: true })).toBeAttached({ timeout: 20_000 });
  await page.getByRole("button", { name: "De côté" }).click();
  await page.getByRole("button", { name: "De dessus" }).click();
  await expect(scene.getByText("m³/s")).toHaveCount(0, { timeout: 20_000 });
  const grid = (await gridOf(page, DOUBS))!;
  await scene.scrollIntoViewIfNeeded();
  const box = (await scene.boundingBox())!;
  // Rangée de 1976, colonne du 15 août, dans le cadre de la vue de dessus.
  await page.mouse.click(box.x + 40 + ((AUGUST_15 + 0.5) / 366) * (box.width - 40), box.y + ((1976 - grid.first_year + 0.5) / grid.m3s.length) * (box.height - 24));
  await expect(scene.getByText("1976", { exact: true })).toBeAttached({ timeout: 20_000 });
  // À 360 px, un jour fait moins d'un pixel : la valeur écrite doit être celle du jour que la page annonce.
  const [, day] = /^(\d+) août 1976/.exec(await written(page).innerText())!;
  expect(Math.abs(Number(day) - 15)).toBeLessThanOrEqual(width === 360 ? 1 : 0);
  const value = grid.m3s[1976 - grid.first_year]![AUGUST_15 + Number(day) - 15]!;
  await expect(written(page)).toContainText(value.toLocaleString("fr-FR", { minimumFractionDigits: 3 }));
});

test("page, contexte perdu : message, vue 2D, sélection gardée", async ({ page }) => {
  await visit(page, { width: 360, height: 800 }, "3d");
  await page.evaluate(() => document.querySelector<HTMLCanvasElement>("#scene canvas")!.getContext("webgl2")!.getExtension("WEBGL_lose_context")!.loseContext());
  await expect(page.locator("#paysage")).toHaveAttribute("data-kind", "2d");
  await expect(page.locator("#scene canvas.cells")).toHaveCount(1);
  await expect(page.locator("#paysage-etat")).toHaveText(NO_3D);
  await expect(written(page)).toContainText(/15 août 2022\s: 8,688/);
});

test("page, sans WebGL : message, vue 2D, sélection gardée", async ({ page }) => {
  await page.addInitScript(() => {
    const get = HTMLCanvasElement.prototype.getContext as (...all: unknown[]) => unknown;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, kind: string, ...more: unknown[]) {
      return kind.startsWith("webgl") ? null : get.call(this, kind, ...more);
    } as never;
  });
  await visit(page, { width: 360, height: 800 }, "2d");
  await expect(page.locator("#scene canvas.cells")).toHaveCount(1);
  await expect(page.locator("#paysage-etat")).toHaveText(NO_3D);
  await expect(written(page)).toContainText(/15 août 2022\s: 8,688/);
});
