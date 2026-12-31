/** Paysage 3D : le module seul, dans une page minimale servie avec la CSP du site, puis la vraie page.
 * Même serveur que le parcours (test.sh). La carte graphique est émulée : les durées affichées ne disent
 * rien d'un téléphone, et une image coûte selon sa surface et le lissage des bords. Une seule page sert donc à tous
 * les essais du module, sans lissage sauf s'il est l'objet de l'essai, sur un petit canevas dès que la taille ne
 * compte pas. On attend l'arrêt des images, jamais un délai. */
import { expect, type Page, test } from "@playwright/test";
import { type Grid, rankOf } from "../../src/data.ts";
import type { Landscape, Options, Selection, Viewpoint } from "../../src/landscape.ts";

const DOUBS = "U251201001", SAONE = "U430001001", LOIRE = "M530001010";
/** Rang 227 : le 29 février a sa case toutes les années. */
const AUGUST_15 = rankOf("08-15")!;
type Size = [width: number, height: number];
const SMALL: Size = [160, 120];

interface Bench {
  picked: Selection[]; lost: number; frames: number; view: Landscape | null;
  /** Ce que le module croit avoir : une vraie carte, une carte émulée, ou aucun WebGL. */
  card: "real" | "emulated" | "none";
  open(code: string, options: Partial<Options>): Promise<number>;
  /** Rend le nombre d'images dessinées jusqu'à l'arrêt : six tours d'affichage de suite sans dessin. */
  still(): Promise<number>;
  /** Couleur d'un point du dessin, lue dans l'image que ce changement fait dessiner : bien plus vite qu'une capture. */
  colour(change: Parameters<Landscape["update"]>[0], x: number, y: number): Promise<[number, number, number]>;
}
declare global { interface Window { bench: Bench } }

const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; connect-src 'self'";
const RUN = `import { mount } from "../app/landscape3d.js";
const clear = WebGL2RenderingContext.prototype.clear, get = HTMLCanvasElement.prototype.getContext, grids = {};
const bench = window.bench = { picked: [], lost: 0, frames: 0, view: null, card: "emulated",
  async open(code, options) {
    bench.view?.destroy();
    const grid = grids[code] ??= await (await fetch(code + ".json")).json();
    Object.assign(bench, { picked: [], lost: 0, frames: 0 });
    const start = performance.now();
    bench.view = await mount(document.getElementById("scene"), { grid, lang: "fr", reducedMotion: true, viewpoint: "front", ...options,
      onSelect(selection) { bench.picked.push(selection); bench.view.update({ selection }); }, onLost() { bench.lost++; } });
    if (bench.view) await bench.still();
    return performance.now() - start;
  },
  async still() {
    const before = bench.frames;
    for (let quiet = 0, seen = before; quiet < 6; quiet++) {
      await new Promise((done) => requestAnimationFrame(done));
      if (bench.frames !== seen) { seen = bench.frames; quiet = -1; }
    }
    return bench.frames - before;
  },
  async colour(change, x, y) {
    bench.view.update(change);
    await new Promise((done) => requestAnimationFrame(done)); // Demandée après celle du module : le dessin est encore là.
    const canvas = document.querySelector("canvas"), gl = canvas.getContext("webgl2"), pixel = new Uint8Array(4);
    gl.readPixels(x, canvas.height - 1 - y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
    return [...pixel.slice(0, 3)];
  } };
WebGL2RenderingContext.prototype.clear = function (mask) { bench.frames++; clear.call(this, mask); };
HTMLCanvasElement.prototype.getContext = function (kind, wish) {
  return kind === "webgl2" && (bench.card === "none" || (bench.card === "emulated" && wish?.failIfMajorPerformanceCaveat)) ? null : get.call(this, kind, wish);
};`;

const grids = new Map<string, Grid | null>();
/** La grille telle que l'API la donne, demandée une fois. */
async function gridOf(page: Page, code: string): Promise<Grid | null> {
  if (!grids.has(code)) {
    const response = await page.request.get(`api/v1/stations/${code}/landscape`);
    grids.set(code, response.ok() ? await response.json() as Grid : null);
  }
  return grids.get(code)!;
}
async function bench(page: Page): Promise<string[]> {
  const errors: string[] = [];
  // Chromium signale nos propres lectures de couleur, pas un défaut du module.
  page.on("console", (message) => { if (message.type() !== "log" && !message.text().includes("GPU stall due to ReadPixels")) errors.push(message.text()); });
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/essai/**", async (route) => {
    const path = new URL(route.request().url()).pathname.split("/essai/")[1]!;
    if (path === "") return route.fulfill({ contentType: "text/html", headers: { "content-security-policy": CSP },
      body: `<!doctype html><meta name="viewport" content="width=device-width"><link rel="icon" href="../favicon.svg"><link rel="stylesheet" href="../style.css"><div id="scene" class="scene"></div><script type="module" src="run.js"></script>` });
    if (path === "run.js") return route.fulfill({ contentType: "text/javascript", body: RUN });
    return route.fulfill({ json: await gridOf(page, path.replace(".json", "")) });
  });
  await page.goto("essai/");
  await expect.poll(() => page.evaluate(() => typeof window.bench)).toBe("object");
  errors.length = 0;
  return errors;
}
async function open(page: Page, [width, height]: Size, viewpoint: Viewpoint, year: number, day: number, more: Partial<Options> = {}, code = DOUBS): Promise<number> {
  await page.setViewportSize({ width, height });
  return await page.evaluate(([c, h, v, y, d, m]) => {
    document.getElementById("scene")!.style.height = `${h}px`;
    return window.bench.open(c, { viewpoint: v, selection: { year: y, day: d, reference: "1991-2020" }, ...m });
  }, [code, height, viewpoint, year, day, more] as const);
}
const still = (page: Page) => page.evaluate(() => window.bench.still());
/** Change la scène, attend l'arrêt, rend le nombre d'images. */
const update = (page: Page, change: Parameters<Landscape["update"]>[0]) =>
  page.evaluate((c) => { window.bench.view!.update(c); return window.bench.still(); }, change);
const picked = (page: Page) => page.evaluate(() => window.bench.picked);

const colour = (page: Page, change: Parameters<Landscape["update"]>[0], x: number, y: number) =>
  page.evaluate(([c, px, py]) => window.bench.colour(c, px, py), [change, x, y] as const);

/** Couleurs à l'écran, fond hachuré compris, sans étiquettes. */
async function pixels(page: Page, at: [number, number][]): Promise<[number, number, number][]> {
  const labels = (shown: boolean) => page.evaluate((s) => { document.querySelector<HTMLElement>("#scene > div")!.style.visibility = s ? "" : "hidden"; }, shown);
  await labels(false);
  const shot = (await page.screenshot()).toString("base64");
  await labels(true);
  return await page.evaluate(async ([data, points]) => {
    const image = await createImageBitmap(new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))]));
    const context = new OffscreenCanvas(image.width, image.height).getContext("2d")!;
    context.drawImage(image, 0, 0);
    return points.map(([x, y]) => [...context.getImageData(x, y, 1, 1).data.slice(0, 3)] as [number, number, number]);
  }, [shot, at] as const);
}
/** Brume et encre ont plus de vert que de rouge ; la garance, l'inverse. */
const isMadder = ([r, g]: [number, number, number]) => r - g > 30;

test.use({ launchOptions: { args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] } });

test.describe("module", () => {
  let page: Page, errors: string[];
  test.beforeAll(async ({ browser, baseURL }) => {
    page = await browser.newPage({ baseURL: baseURL! });
    errors = await bench(page);
  });
  test.beforeEach(async () => {
    errors.length = 0;
    await page.evaluate(() => { window.bench.card = "emulated"; });
  });
  test.afterAll(() => page.close());

  for (const [viewpoint, columns] of [["front", [117, 220, 390, 267]], ["side", [121, 226, 401, 275]], ["top", [122, 230, 410, 280]]] as const) test(`${viewpoint} : la crête touchée est celle qui se colore`, async () => {
    const [width, height]: Size = [520, 336];
    await open(page, [width, height], viewpoint, 2022, AUGUST_15);
    const spots = columns.map((x, i): [number, number] => [x, [120, 150, 190, 240][i]!]);
    for (const [x, y] of spots) {
      // Toujours depuis 2022, dont la crête ne passe par aucun de ces points.
      const before = await colour(page, { selection: { year: 2022, day: AUGUST_15, reference: "1991-2020" } }, x, y);
      await page.mouse.click(x + 0.5, y + 0.5); // Le milieu du pixel relu.
      const chosen = (await picked(page)).at(-1)!;
      // Le plan de la date et la coupe passent maintenant sous le pointeur : on les écarte pour voir la crête.
      const after = await colour(page, { selection: { ...chosen, day: chosen.day > 180 ? chosen.day - 150 : chosen.day + 150 } }, x, y);
      expect(isMadder(before), `${x},${y} avant`).toBe(false);
      expect(isMadder(after), `${x},${y} : ${chosen.year}, ${after}`).toBe(true);
      if (viewpoint !== "top") continue;
      // De dessus, l'année et le jour se calculent à la main.
      expect(chosen.year).toBe(1921 + Math.floor(((y + 0.5) / (height - 24)) * 106));
      expect(chosen.day).toBe(Math.floor(((x - 39.5) / (width - 40)) * 366));
    }
    expect(await picked(page)).toHaveLength(spots.length);
    await page.mouse.click(5, 5);
    expect(await picked(page), "le vide ne désigne rien").toHaveLength(spots.length);
    expect(errors).toEqual([]);
  });

  test("le 15 août 2022 est au rang 227 de la grille : 8,688 au Doubs", async () => {
    const grid = (await gridOf(page, DOUBS))!;
    expect([AUGUST_15, grid.m3s[2022 - grid.first_year]![AUGUST_15]]).toEqual([227, 8.688]);
  });

  test("Saône à Mâcon : 1985 et 1986 restent vides, et c'est écrit", async () => {
    const grid = (await gridOf(page, SAONE))!;
    await open(page, [520, 336], "top", 2010, AUGUST_15, {}, SAONE);
    const rows = grid.m3s.length, middle = (year: number) => Math.round(((year - grid.first_year + 0.5) / rows) * 312);
    const line = (year: number) => Array.from({ length: 90 }, (_, i): [number, number] => [50 + i * 5 + (i % 4), middle(year)]);
    // Hachures : seulement du blanc et de la brume. Une année mesurée est plus sombre.
    const all = await pixels(page, [1985, 1986, 1984].flatMap(line));
    const dark = [0, 90, 180].map((from) => all.slice(from, from + 90).filter(([r]) => r < 215).length);
    expect(dark[0]).toBeLessThan(3); // Le plan de la date traverse la rangée.
    expect(dark[1]).toBeLessThan(3);
    expect(dark[2]).toBeGreaterThan(60);
    await page.mouse.click(160, middle(1985));
    const chosen = (await picked(page))[0]!;
    expect([chosen.year, grid.m3s[chosen.year - grid.first_year]![chosen.day]]).toEqual([1985, null]);
    // De face, les autres crêtes cachent ce vide : il est écrit.
    const absent = page.locator("#scene").getByText("pas de mesure", { exact: true });
    await expect(absent).toBeAttached();
    await update(page, { viewpoint: "front" });
    await expect(absent).toBeAttached();
    await update(page, { selection: { year: 1987, day: AUGUST_15, reference: "1991-2020" } });
    await expect(absent).toHaveCount(0);
  });

  test("mouvement réduit : une image par changement, aucune au repos", async () => {
    await open(page, SMALL, "side", 2022, AUGUST_15);
    expect(await update(page, { viewpoint: "front" })).toBe(1);
    expect(await update(page, { viewpoint: "side" })).toBe(1);
    expect(await still(page)).toBe(0);
    await open(page, SMALL, "front", 2022, AUGUST_15, { reducedMotion: false });
    expect(await update(page, { viewpoint: "side" })).toBeGreaterThan(2);
    expect(await still(page)).toBe(0);
  });

  test("contexte perdu : la page est prévenue une fois", async () => {
    await open(page, SMALL, "front", 2022, AUGUST_15);
    await page.evaluate(() => document.querySelector("canvas")!.getContext("webgl2")!.getExtension("WEBGL_lose_context")!.loseContext());
    await expect.poll(() => page.evaluate(() => window.bench.lost)).toBe(1);
    await page.evaluate(() => window.bench.view!.destroy());
    await still(page);
    expect(await page.evaluate(() => [window.bench.lost, document.getElementById("scene")!.childElementCount])).toEqual([1, 0]);
  });

  test("destroy : vingt ouvertures sans contexte retenu ni reste dans la page", async () => {
    await page.setViewportSize({ width: 100, height: 80 });
    const left = await page.evaluate(async (code) => {
      document.getElementById("scene")!.style.height = "80px";
      const contexts: WebGL2RenderingContext[] = [];
      for (let i = 0; i < 20; i++) {
        await window.bench.open(code, { selection: { year: 2022, day: 227, reference: "1991-2020" } });
        contexts.push(document.querySelector("canvas")!.getContext("webgl2")!);
        window.bench.view!.destroy();
        window.bench.view!.destroy();
      }
      await window.bench.still();
      return { children: document.getElementById("scene")!.childElementCount, alive: contexts.filter((gl) => !gl.isContextLost()).length, lost: window.bench.lost };
    }, DOUBS);
    expect(left).toEqual({ children: 0, alive: 0, lost: 0 });
    // Au-delà de 16 contextes vivants, Chromium l'écrirait ici.
    expect(errors).toEqual([]);
  });

  const card = (kind: Bench["card"]) => page.evaluate((k) => { window.bench.card = k; }, kind);

  test("sans WebGL : null, et rien dans l'élément", async () => {
    await card("none");
    await open(page, SMALL, "front", 2022, AUGUST_15);
    expect(await page.evaluate(() => [window.bench.view, document.getElementById("scene")!.childElementCount])).toEqual([null, 0]);
  });

  test("sans carte graphique : bords non lissés, et la souris ne fait rien dessiner ; avec, l'inverse", async () => {
    const smooth = () => page.evaluate(() => document.querySelector("canvas")!.getContext("webgl2")!.getContextAttributes()!.antialias);
    /** Images dessinées quand la souris arrive sur une crête. */
    const hover = async () => {
      await page.mouse.move(0, 0);
      await open(page, SMALL, "front", 2022, AUGUST_15);
      const before = await page.evaluate(() => window.bench.frames);
      await page.mouse.move(80, 60);
      await still(page);
      return await page.evaluate(() => window.bench.frames) - before;
    };
    expect(await hover()).toBe(0);
    expect(await smooth()).toBe(false);
    await page.mouse.click(80, 60);
    expect(await picked(page)).toHaveLength(1);
    await card("real");
    expect(await hover()).toBe(1);
    expect(await smooth()).toBe(true);
  });

  test("taille suivie, et rien n'est dessiné dans un onglet fermé", async () => {
    await open(page, SMALL, "front", 2022, AUGUST_15);
    const size = () => page.evaluate(() => { const c = document.querySelector("canvas")!; return [c.width, c.height]; });
    expect(await size()).toEqual(SMALL);
    await page.setViewportSize({ width: 130, height: 120 });
    await expect.poll(size).toEqual([130, 120]);
    const hide = (hidden: boolean) => page.evaluate((h) => { document.getElementById("scene")!.hidden = h; return window.bench.still(); }, hidden);
    await hide(true);
    expect(await update(page, { viewpoint: "top" })).toBe(0);
    expect(await hide(false)).toBe(1);
  });

  test("impression : une copie du dessin, jamais un cadre noir, retirée ensuite", async () => {
    await open(page, SMALL, "front", 2022, AUGUST_15);
    const { corner, tones, left } = await page.evaluate(() => {
      const canvases = () => [...document.querySelectorAll<HTMLCanvasElement>("#scene canvas")];
      dispatchEvent(new Event("beforeprint"));
      const copy = canvases().at(-1)!, { data } = copy.getContext("2d")!.getImageData(0, 0, copy.width, copy.height);
      const seen = new Set<string>();
      for (let at = 0; at < data.length; at += 4) seen.add(data.slice(at, at + 3).join());
      dispatchEvent(new Event("afterprint"));
      return { corner: [...data.slice(0, 3)], tones: seen.size, left: canvases().length };
    });
    expect(corner).toEqual([220, 232, 232]);
    expect(tones).toBeGreaterThan(50);
    expect(left).toBe(1);
  });

  test("Loire, 127 années : durées en émulation", async () => {
    const grid = await gridOf(page, LOIRE);
    test.skip(!grid, "la Loire n'est pas dans l'extrait de six stations");
    if (!grid) return;
    const opening = await open(page, [1000, 336], "front", 1976, 182, {}, LOIRE);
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
});

test("toucher : désigne une crête à 360 px", async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL: baseURL!, viewport: { width: 360, height: 336 }, hasTouch: true, isMobile: true, deviceScaleFactor: 3 });
  const page = await context.newPage();
  await bench(page);
  await open(page, [360, 336], "front", 2022, AUGUST_15);
  await page.touchscreen.tap(180, 200);
  expect(await picked(page)).toHaveLength(1);
  expect(await page.evaluate(() => document.querySelector("canvas")!.width), "deux pixels par pixel CSS au plus").toBe(720);
  await context.close();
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

for (const width of [360, 1440]) test(`page, ${width} px : flèches, clic et points de vue changent la même sélection, sans débordement`, async ({ page }) => {
  await visit(page, { width, height: 800 }, "3d");
  const scene = page.locator("#scene");
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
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
