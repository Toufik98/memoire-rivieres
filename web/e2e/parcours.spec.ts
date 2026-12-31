/** Parcours d'acceptation, sur le serveur de test.sh et l'extrait de six stations. */
import { expect, type Page, test } from "@playwright/test";

const at = (s: string, y: number, d: string, more = "") => `?s=${s}&y=${y}&d=${d}${more}`;
const DOUBS = "U251201001", OYAPOCK = "6020000101", LAY = "N300161010", SAONE = "U430001001", BOURBRE = "V177401001", RHONE = "V720001001";
const DESKTOP = { width: 1440, height: 900 };

test.beforeEach(({ page }) => { page.on("pageerror", (error) => { throw error; }); });
async function open(page: Page, path = ""): Promise<void> {
  await page.goto(path || "./");
  await expect(page.locator("#station")).toBeEnabled();
  await expect(page.locator("body")).not.toHaveAttribute("aria-busy");
}
/** Sans le relief : ces essais ne portent pas sur lui, et une carte émulée le dessine lentement. */
const flat = (page: Page) => page.route("**/app/landscape3d.js", (route) => route.fulfill({ contentType: "text/javascript", body: "export const mount = async () => null;" }));
const answer = (page: Page) => page.locator("#phrase");
const state = (page: Page) => page.locator("#etat");
const reading = (page: Page) => page.locator("#lecture");

test("B1, état initial sur téléphone, sans code 3D", async ({ page }) => {
  const asked: string[] = [];
  page.on("request", (request) => asked.push(request.url()));
  await open(page);
  await expect(answer(page)).toHaveText(/^Le 15 août 2022, le Doubs à Besançon débitait 8,69\sm³\/s\s: sous le 10e centile de 1991-2020 pour cette date \(12,00\)\. Médiane\s: 22,43\.$/);
  await expect(page.locator(".narrow .mark-text")).toHaveText(["90 % 98,37", "médiane 22,43", "10 % 12,00", "8,688"]);
  await expect(page.locator(".narrow .cut")).toBeInViewport();
  await expect(reading(page)).toContainText("Mesure validée, calculée, bonne.");
  await expect(reading(page)).toContainText("Comparé à 1991-2020, 15 jours autour de cette date");
  await page.waitForLoadState("networkidle");
  expect(asked.filter((url) => /landscape|topview/.test(url))).toEqual([]);
});

for (const lang of ["", "en/"]) test(`B1, sans JavaScript ${lang}`, async ({ browser, baseURL }) => {
  const context = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 360, height: 640 } });
  const page = await context.newPage();
  await page.goto(baseURL + lang);
  await expect(answer(page)).toContainText(lang ? "8.69" : "8,69");
  await expect(answer(page)).toBeInViewport({ ratio: 1 });
  await expect(page.locator(".narrow .mark-text.value")).toBeInViewport();
  await expect(page.locator("#constats h3").first()).toBeVisible();
  await expect(page.locator("#station")).toBeHidden();
  await context.close();
});

test("B2, seuils", async ({ page }) => {
  await open(page, at(DOUBS, 2020, "02-29"));
  await page.locator("#tableau-annee summary").click();
  for (const [date, p10, median, p90] of [["1er janvier 2020", "35,392", "150,345", "454,896"], ["28 février 2020", "46,028", "105,375", "344,877"], ["29 février 2020", "46,771", "107,208", "344,877"], ["1er mars 2020", "48,390", "112,993", "347,937"], ["15 août 2020", "11,996", "22,430", "98,373"]] as const) {
    const cells = await page.locator("#table-annee tr").filter({ has: page.getByRole("rowheader", { name: date, exact: true }) }).locator("td").allTextContents();
    // 0,0005 près : la demi-unité du dernier chiffre affiché.
    [p10, median, p90].forEach((value, i) => expect(Math.abs(Number(cells[i + 1]!.replace(",", ".")) - Number(value.replace(",", ".")))).toBeLessThan(0.0011));
  }
});

test("B3, 29 février", async ({ page }) => {
  await open(page, at(DOUBS, 2020, "02-29"));
  await expect(reading(page)).toContainText(/217,611\sm³\/s/);
  await expect(reading(page)).toContainText("Dans la plage habituelle");
  await page.getByRole("button", { name: "Année suivante" }).click();
  await expect(state(page)).toContainText("Le 29 février n'existe pas en 2021.");
  await page.getByRole("button", { name: "Voir le 28 février" }).click();
  await expect(answer(page)).toContainText("Le 28 février 2021");
  await open(page, at(DOUBS, 2022, "02-29"));
  await expect(state(page)).toContainText("Le 29 février n'existe pas en 2022.");
  await page.getByRole("button", { name: "Voir le 28 février" }).click();
  await expect(answer(page)).toContainText("Le 28 février 2022");
  await page.getByRole("button", { name: "Jour suivant" }).click();
  await expect(answer(page)).toContainText("Le 1er mars 2022");
});

test("B6, la référence change partout à la fois ; une référence désactivée le dit", async ({ page }) => {
  await open(page);
  await page.getByRole("radio", { name: "1971-2000" }).check();
  await expect(answer(page)).toContainText("1971-2000");
  await expect(answer(page)).not.toContainText("22,43");
  await expect(reading(page)).toContainText("Comparé à 1971-2000");
  await expect(page.locator(".narrow .mark-text.median")).not.toHaveText("médiane 22,43");
  await page.getByLabel("Rivière", { exact: true }).selectOption(LAY);
  await expect(reading(page)).toContainText(/Référence partielle\s: au moins 82\s% des valeurs/);
  await page.getByRole("radio", { name: "1991-2020" }).check();
  await page.getByLabel("Rivière", { exact: true }).selectOption(OYAPOCK);
  await expect(page.getByRole("radio", { name: "1971-2000" })).toBeChecked();
  await expect(page.getByRole("radio", { name: "1991-2020" })).toBeDisabled();
  await expect(page.locator("#raison-1991-2020")).toHaveText("Pas assez de données sur 1991-2020 pour cette station");
});

test("B8, trous et débits nuls", async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  await open(page, at(SAONE, 1985, "08-15"));
  await expect(answer(page)).toContainText("pas de mesure publiée. Ce n'est pas un débit nul.");
  await expect(page.locator("#coupe-annee .hole")).toHaveAttribute("d", "M0 0H366V1000H0z");
  await expect(page.locator("#coupe-annee .year")).toHaveAttribute("d", "");
  // 1952-1953, 1957, 1976 et 1985-1986 : quatre bandes, deux de deux ans.
  await expect(page.locator(".standing .hole")).toHaveCount(4);
  await open(page, at(BOURBRE, 1980, "08-15"));
  await expect(reading(page)).toContainText("Année incomplète : 0 jour renseigné");
  await expect(page.locator("#paysage-valeur")).toContainText("Pas de mesure publiée");
});

test("B9, fins de série", async ({ page }) => {
  await open(page, at(RHONE, 2024, "08-15"));
  await page.getByRole("button", { name: "Année suivante" }).click();
  await expect(state(page)).toContainText("Pas de données en 2025. Cette station : 1er janvier 1920 à 31 décembre 2024.");
  await expect(page.getByLabel("Année", { exact: true })).toHaveValue("2024");
  await open(page, at(RHONE, 2025, "08-15"));
  await expect(state(page)).toContainText("Pas de données en 2025.");
  await expect(answer(page)).toContainText("Le 15 août 2024, le Rhône à Tarascon");
  await open(page, at("K4180010", 2022, "08-15"));
  await expect(state(page)).toContainText("K4180010 est un code de site");
  await open(page, at(DOUBS, 2026, "08-15"));
  await expect(reading(page)).toContainText("Données encore révisables");
  // Selon la date de l'import, 2026 est en cours ou finie : la page suit l'API.
  const { summary } = await (await page.request.get(`api/v1/stations/${DOUBS}/years/2026`)).json();
  if (summary.in_progress) await expect(reading(page)).toContainText("Année en cours");
  else await expect(reading(page)).not.toContainText("Année en cours");
});

test("B11, qualité", async ({ page }) => {
  await open(page, at(DOUBS, 2005, "08-15"));
  await expect(reading(page)).toContainText(/15,390\sm³\/s/);
  await expect(reading(page)).toContainText("Mesure qualifiée de douteuse par le producteur");
});

test("B12, un jour de plus partout", async ({ page }) => {
  await flat(page);
  await page.setViewportSize(DESKTOP);
  await open(page);
  await page.locator("#tableau-annee summary").click();
  await page.locator("#tableau-date summary").click();
  await expect(page.locator("#paysage-valeur")).toContainText("8,688");
  await page.locator("#scene").focus();
  await page.keyboard.press("ArrowRight");
  for (const place of ["#paysage-valeur", "#profil .wide .mark-text.value", "#date-dessin .standing .mark-text.value", "#table-annee .here", "#table-date .here", "#lecture"])
    await expect(page.locator(place)).toContainText("8,813");
  await page.keyboard.press("ArrowUp");
  await expect(answer(page)).toContainText("Le 16 août 2021");
});

for (const [name, body] of [
  ["absent", "export const mount = async () => null;"],
  ["perdu", "export const mount = async (host, o) => { setTimeout(o.onLost, 50); return { update() {}, destroy() { host.replaceChildren(); } }; };"],
  ["en panne", "throw new Error('module');"],
] as const) test(`B13, WebGL ${name} : message, vue 2D, sélection gardée`, async ({ page }) => {
  await page.route("**/app/landscape3d.js", (route) => route.fulfill({ contentType: "text/javascript", body }));
  await open(page, at(DOUBS, 1976, "07-01"));
  await page.getByRole("tab", { name: "Paysage" }).click();
  await expect(page.locator("#paysage-etat")).toHaveText("Le paysage ne peut pas s'afficher ici. Toutes les valeurs restent dans les graphiques.");
  await expect(page.locator("#scene canvas")).toHaveCount(1);
  await expect(page.locator("#paysage-valeur")).toContainText("1er juillet 1976");
});

test("contrat 3D : le module reçoit la scène, ses mises à jour et les points de vue", async ({ page }) => {
  await page.route("**/app/landscape3d.js", (route) => route.fulfill({ contentType: "text/javascript", body: `
    export const mount = async (host, o) => {
      const say = (s) => { host.dataset.said = [s.selection?.year, s.selection?.day, s.viewpoint].join(" "); };
      say(o); host.addEventListener("click", () => o.onSelect({ ...o.selection, year: 2003, day: 0 }));
      return { update: say, destroy: () => host.replaceChildren() };
    };` }));
  await open(page);
  await page.getByRole("tab", { name: "Paysage" }).click();
  const scene = page.locator("#scene");
  await expect(scene).toHaveAttribute("data-said", "2022 227 front");
  await expect(page.locator("#paysage-etat")).toHaveText("");
  await expect(page.getByText("Une crête par année")).toBeVisible();
  await expect(page.getByText("Une ligne par année")).toBeHidden();
  await page.getByRole("button", { name: "De dessus" }).click();
  await expect(scene).toHaveAttribute("data-said", "2022 227 top");
  await scene.click();
  await expect(answer(page)).toContainText("Le 1er janvier 2003");
  await expect(scene).toHaveAttribute("data-said", "2003 0 top");
});

test("B14, clavier seul à 360 px, tableau égal au CSV", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await open(page);
  await page.getByRole("tab", { name: "Profil" }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("tab", { name: "Paysage" })).toBeFocused();
  await expect(page.locator("#scene canvas").first()).toBeVisible();
  // Avec le relief, les points de vue précèdent la scène ; sans WebGL, ils n'existent pas.
  await page.keyboard.press("Tab");
  if (await page.locator("#points-de-vue").isVisible()) {
    await expect(page.getByRole("button", { name: "De face" })).toBeFocused();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("button", { name: "De dessus" })).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("Tab");
  }
  await expect(page.locator("#scene")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(answer(page)).toContainText("Le 15 août 2023");
  await page.keyboard.press("Tab");
  await expect(page.getByLabel("Rivière", { exact: true })).toBeFocused();
  await page.getByRole("tab", { name: "Paysage" }).focus();
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Tab");
  await expect(page.locator("#curseur")).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(answer(page)).toContainText("Le 14 août 2023");
  await expect(page.locator("#curseur")).toHaveAttribute("aria-valuetext", /Le 14 août 2023/);

  await page.locator("#tableau-annee summary").click();
  const table = await page.locator("#table-annee tbody tr td:nth-of-type(1)").allTextContents();
  const csv = await (await page.request.get(await page.locator("#csv").evaluate((a: HTMLAnchorElement) => a.href))).text();
  const lines = csv.split(/\r?\n/).filter((line) => line.startsWith(`${DOUBS},2023-`)).map((line) => line.split(",")[2]!);
  expect(table.map((v) => Number(v.replace(/\s/g, "").replace(",", ".")))).toEqual(lines.map(Number));
  expect(lines).toHaveLength(365);
});

/** Clique et lit dans la même tâche : ce que montre le volet au moment où il s'ouvre. */
const openedNow = (page: Page, id: string) => page.locator(`#${id}`).evaluate((details) => {
  details.querySelector("summary")!.click();
  return { rows: details.querySelectorAll("tbody tr").length, text: details.querySelector(".scroll")!.textContent };
});
/** Compte les demandes d'une date et les retient jusqu'à l'appel de release. */
async function heldDates(page: Page): Promise<{ asked: string[]; release: () => void }> {
  const asked: string[] = [];
  let release = () => {};
  const free = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/dates/**", async (route) => { asked.push(route.request().url()); await free; await route.continue(); });
  return { asked, release };
}

test("tableau de l'année : rempli dès le clic", async ({ page }) => {
  await open(page);
  expect((await openedNow(page, "tableau-annee")).rows).toBe(365);
});

test("tableau de la date : dit qu'il charge dès le clic, une seule demande", async ({ page }) => {
  const { asked, release } = await heldDates(page);
  await open(page);
  expect(await openedNow(page, "tableau-date")).toEqual({ rows: 0, text: "Chargement…" });
  await expect.poll(() => asked.length).toBe(1);
  release();
  await expect(page.locator("#table-date .here")).toContainText("8,688");
  await expect(page.locator("#table-date")).not.toContainText("Chargement");
  await page.locator("#tableau-date summary").click();
  await expect(page.locator("#table-date")).toBeHidden();
  expect((await openedNow(page, "tableau-date")).rows).toBeGreaterThan(50);
  await page.waitForLoadState("networkidle");
  expect(asked).toHaveLength(1);
});

test("tableau de la date : un échec s'écrit dans le volet, Réessayer le remplit", async ({ page }) => {
  await page.route("**/dates/**", (route) => route.fulfill({ status: 503, body: "" }), { times: 1 });
  await open(page);
  await page.locator("#tableau-date summary").click();
  await expect(page.locator("#table-date")).toContainText("n'a pas pu être chargée");
  await page.locator("#table-date").getByRole("button", { name: "Réessayer" }).click();
  await expect(page.locator("#table-date .here")).toContainText("8,688");
});

test("tableau de la date : ouvert pendant le chargement d'un lien, il garde la sélection du lien", async ({ page }) => {
  const { asked, release } = await heldDates(page);
  let go = () => {};
  const free = new Promise<void>((resolve) => { go = resolve; });
  await page.route("**/years/1976**", async (route) => { await free; await route.continue(); });
  await page.goto(at(DOUBS, 1976, "07-01"));
  await expect(page.locator("body")).toHaveAttribute("aria-busy", "true");
  expect((await openedNow(page, "tableau-date")).text).toBe("Chargement…");
  go();
  release();
  await expect(answer(page)).toContainText("Le 1er juillet 1976");
  await expect(page.locator("#table-date .here")).toContainText("1976");
  expect(asked.map((url) => url.match(/dates\/([\d-]+)/)![1])).toEqual(["07-01"]);
});

test("les deux tableaux se remplissent aussi sans clic", async ({ page }) => {
  const { asked, release } = await heldDates(page);
  release();
  await open(page);
  await page.evaluate(() => { for (const details of document.querySelectorAll<HTMLDetailsElement>("#tableau-annee, #tableau-date")) details.open = true; });
  await expect(page.locator("#table-annee tbody tr")).toHaveCount(365);
  await expect(page.locator("#table-date .here")).toContainText("8,688");
  expect(asked).toHaveLength(1);
});

for (const width of [320, 360, 768, 1024, 1440]) test(`aucun débordement, aucune cible trop petite à ${width} px`, async ({ page }) => {
  await flat(page); // Avec le relief : à 360 et 1440 px, dans landscape3d.spec.ts.
  for (const path of ["", at(OYAPOCK, 2005, "11-15", "&v=date"), "methode/", "en/"]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(path || "./");
    await page.waitForLoadState("networkidle");
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), `${path} à ${width}`).toBeLessThanOrEqual(0);
    const small = await page.locator("button:visible, select:visible, summary:visible, [type=number]:visible").evaluateAll((all) => all.filter((e) => e.getBoundingClientRect().height < 40).map((e) => e.outerHTML.slice(0, 80)));
    expect(small).toEqual([]);
  }
});

test("chaque étiquette tient dans son fond, donc la courbe ne la traverse pas", async ({ page }) => {
  await flat(page);
  for (const width of [360, 1440]) for (const path of ["", at(LAY, 2009, "09-20"), at(OYAPOCK, 2005, "11-15"), at(DOUBS, 2022, "01-01"), at(DOUBS, 2022, "12-31", "&v=date"), "en/"]) {
    await page.setViewportSize({ width, height: 800 });
    await open(page, path);
    const out = await page.locator(".plate:visible").evaluateAll((all) => all.flatMap((plate) => {
      const text = plate.nextElementSibling!;
      const [a, b] = [plate.getBoundingClientRect(), text.getBoundingClientRect()];
      return b.left >= a.left && b.right <= a.right && getComputedStyle(text).stroke === "none" ? [] : [text.textContent];
    }));
    expect(out, `${path} à ${width}`).toEqual([]);
    expect(await page.locator(".plate:visible").count()).toBeGreaterThan(4);
  }
});

test("en-tête : les collines gardent leur style quand la rivière change", async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  await open(page);
  await page.getByLabel("Rivière", { exact: true }).selectOption(LAY);
  await expect(answer(page)).toContainText("le Lay à Saint-Prouant");
  expect(await page.locator(".ridges path").evaluateAll((all) => all.map((hill) => getComputedStyle(hill).stroke))).toEqual(["none", "none", "none"]);
});

test("B16, le lien rend la même vue dans une session neuve et signale une révision", async ({ browser, page, baseURL }) => {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await open(page, at(SAONE, 2003, "08-10", "&ref=1971-2000&v=date"));
  await page.getByRole("button", { name: "Copier le lien" }).click();
  await expect(page.locator("#lien-etat")).toHaveText("Lien copié.");
  const link = await page.evaluate(() => navigator.clipboard.readText());
  expect(link).toMatch(/\?s=U430001001&y=2003&d=08-10&ref=1971-2000&v=date&snap=[0-9a-f]+$/);
  const sentence = await answer(page).textContent();
  const context = await browser.newContext({ baseURL: baseURL!, viewport: { width: 360, height: 640 } });
  const fresh = await context.newPage();
  await open(fresh, link);
  await expect(answer(fresh)).toHaveText(sentence!);
  await expect(fresh.getByRole("tab", { name: "Cette date" })).toHaveAttribute("aria-selected", "true");
  await expect(fresh.getByRole("radio", { name: "1971-2000" })).toBeChecked();
  await expect(state(fresh)).not.toContainText("révisées");
  await open(fresh, link.replace(/snap=.*/, "snap=000000000000"));
  await expect(state(fresh)).toContainText("Données révisées depuis la création de ce lien.");
  await context.close();
});

test("langue : la sélection suit ; lien abîmé : cas de départ", async ({ page }) => {
  await open(page, at(LAY, 1990, "09-01"));
  await page.getByRole("link", { name: "English" }).click();
  await expect(answer(page)).toContainText("On 1 September 1990, the Lay at Saint-Prouant");
  await open(page, "?s=U251201001&y=20x&d=08-15");
  await expect(state(page)).toContainText("Ce lien est incomplet");
  await expect(answer(page)).toContainText("Le 15 août 2022");
});

test("latence et erreur : aucun ancien chiffre, rien ne saute, puis Réessayer", async ({ page }) => {
  await open(page);
  const list = page.locator("#station");
  await list.scrollIntoViewIfNeeded();
  const before = (await list.boundingBox())!.y;
  await page.route("**/years/2021*", (route) => route.abort());
  await page.getByRole("button", { name: "Année précédente" }).click();
  await expect(state(page)).toContainText("Le débit du 15 août 2021 n'a pas pu être chargé.");
  await expect(answer(page)).toHaveText(/^Le Doubs à Besançon, 15 août 2021\s: débit non chargé\.$/);
  await expect(reading(page)).not.toContainText("m³/s");
  await expect(page.locator("#profil-dessin")).toBeHidden();
  await expect(page.locator("#annee")).toHaveValue("2021");
  expect(Math.abs((await list.boundingBox())!.y - before)).toBeLessThanOrEqual(1);
  await page.unroute("**/years/2021*");
  await page.route("**/years/2021*", async (route) => { await new Promise((done) => setTimeout(done, 400)); await route.continue(); });
  await page.getByRole("button", { name: "Réessayer" }).click();
  await expect(page.locator("body")).toHaveAttribute("aria-busy", "true");
  await expect(answer(page)).toContainText("Le 15 août 2021");
  await expect(state(page)).not.toContainText("n'a pas pu");
});

test("avant le premier import : la première réponse reste lisible", async ({ page }) => {
  await page.route("**/api/v1/**", (route) => route.fulfill({ status: 503, json: { detail: { code: "no_snapshot", message: "" } } }));
  await page.goto("./");
  await expect(state(page)).toContainText("n'a pas pu être chargée");
  await expect(answer(page)).toContainText("8,69");
});

test("curseur : glisser, puis fenêtre de 90 jours recentrée", async ({ page }) => {
  await open(page);
  const box = (await page.locator("#curseur").boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + 100);
  await page.mouse.down();
  await page.mouse.move(box.x + 4, box.y + 100, { steps: 6 });
  await page.mouse.up();
  await expect(answer(page)).toContainText(/Le \d+(er)? juillet 2022/);
  await expect(page.locator(".narrow .cut")).toHaveAttribute("x1", /^50/);
  await page.getByRole("button", { name: "Voir l'année entière" }).click();
  await expect(page.locator("#profil .wide")).toBeVisible();
  await expect(page.locator("#curseur")).toHaveAttribute("max", "365");
});

test("constats : voir un été, comparer à l'autre époque", async ({ page }) => {
  await open(page);
  await page.locator("#constats [data-show-year]").first().click();
  await expect(answer(page)).not.toContainText("2022");
  await page.locator("#constats [data-show-reference]").click();
  await expect(answer(page)).toContainText("1971-2000");
});
