/** Points relevés par les recettes indépendantes du 31 décembre 2026 : G1 à G5, M1 à M4, N1 à N3. */
import { expect, type Page, type Route, test } from "@playwright/test";

const DOUBS = "U251201001", LAY = "N300161010", BOURBRE = "V177401001", OYAPOCK = "6020000101";
const DESKTOP = { width: 1440, height: 900 };
test.beforeEach(async ({ page }) => {
  page.on("pageerror", (error) => { throw error; });
  // Une demande coupée par la machine, et non par l'essai, dit pourquoi : ERR_NETWORK_CHANGED vient du réseau de Docker.
  page.on("requestfailed", (request) => {
    const why = request.failure()!.errorText;
    if (!/ERR_FAILED|ERR_ABORTED/.test(why)) console.log(`${why} ${request.url()}`);
  });
  // Vue 2D : ces essais portent sur la page, pas sur le relief.
  await page.route("**/app/landscape3d.js", (route) => route.fulfill({ contentType: "text/javascript", body: "export const mount = null;" }));
});
const ready = async (page: Page) => {
  await expect(page.locator("#station")).toBeEnabled();
  await expect(page.locator("body")).not.toHaveAttribute("aria-busy");
};
const open = async (page: Page, path = "./") => { await page.goto(path); await ready(page); };
const answer = (page: Page) => page.locator("#phrase");
const state = (page: Page) => page.locator("#etat");
const cells = (page: Page) => page.locator("#scene canvas");
const written = (page: Page) => page.locator("#paysage-valeur");
const wait = (page: Page) => page.locator("#paysage-etat");
/** Retient une demande jusqu'à ce que l'essai décide de sa fin. */
async function hold(page: Page, url: string | RegExp): Promise<(end?: "fail") => Promise<void>> {
  let give = (_: "fail" | undefined) => {};
  const end = new Promise<"fail" | undefined>((resolve) => { give = resolve; });
  const handler = async (route: Route) => { if (await end) await route.abort(); else await route.continue(); };
  await page.route(url, handler);
  return async (how) => { give(how); await page.unroute(url, handler); };
}

test("G1, le paysage de l'ancienne rivière disparaît pendant le chargement et après un échec", async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  await open(page);
  await expect(cells(page)).toBeVisible();
  await expect(written(page)).toContainText("8,688");
  const end = await hold(page, `**/${BOURBRE}/landscape`);
  await page.locator("#station").selectOption(BOURBRE);
  await expect(answer(page)).toContainText("la Bourbre");
  const blank = async () => {
    await expect(cells(page)).toBeHidden();
    await expect(written(page)).not.toContainText("8,688");
  };
  await blank();
  await expect(wait(page)).toHaveText("Chargement du paysage…");
  await end("fail");
  await expect(wait(page)).toContainText("Le paysage de cette rivière n'a pas pu être chargé.");
  await blank();
  await wait(page).getByRole("button", { name: "Réessayer" }).click();
  await expect(cells(page)).toBeVisible();
  await expect(wait(page)).toBeEmpty();
});

/** Tout ce qui se lit dans la page, volets compris, hors constats : ils parlent de tout le panel. */
const readable = (page: Page, except = "#rien") => page.evaluate((except) => [...document.querySelectorAll<HTMLElement>("#phrase, #lecture, #profil-dessin, #date-dessin, #paysage-valeur, #table-annee, #table-date, #fiche")]
  .filter((node) => !node.matches(except) && node.checkVisibility({ visibilityProperty: true })).map((node) => node.innerText).join("\n"), except);
/** Débits du Doubs le 15 août 2022, et sa fiche. */
const OF_DOUBS = /8,69|8,688|12,00|22,43|11,996|4\s690|1921 à 2026|Doubs/;

for (const [width, height] of [[360, 640], [1440, 900]] as const) {
  test(`G1, à ${width} px : dès le choix d'une rivière, plus aucun chiffre de l'ancienne`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await open(page);
    for (const id of ["tableau-annee", "tableau-date"]) await page.locator(`#${id} summary`).click();
    await expect(page.locator("#table-date .here")).toContainText("8,688");
    const slow = async (route: Route) => { await new Promise((done) => setTimeout(done, 1500)); await route.continue(); };
    await page.route(/\/(years|dates|landscape)/, slow);
    const list = page.locator("#station");
    await list.scrollIntoViewIfNeeded();
    const before = (await list.boundingBox())!.y;
    await list.selectOption(BOURBRE);
    // Lu tout de suite : les réponses ne sont pas encore là.
    expect(await readable(page)).not.toMatch(OF_DOUBS);
    await expect(page.locator("body")).toHaveAttribute("aria-busy", "true");
    for (const place of [answer(page), page.locator("#lecture")]) await expect(place).toHaveText(/^La Bourbre à Tignieu-Jameyzieu, 15 août 2022\s: chargement…$/);
    await expect(page.locator("#lecture")).toBeInViewport();
    await expect(cells(page)).toHaveCount(width === 360 ? 0 : 1);
    if (width > 360) await expect(cells(page)).toBeHidden();
    // La liste ne bouge pas sous le doigt.
    expect(Math.abs((await list.boundingBox())!.y - before)).toBeLessThanOrEqual(1);
    await expect(answer(page)).toContainText("Le 15 août 2022, la Bourbre");
    await expect(page.locator("#lecture")).toContainText("m³/s");
    await page.unroute(/\/(years|dates|landscape)/, slow);

    // Échec : la rivière demandée reste, sans chiffre, avec « Réessayer ».
    const down = (route: Route) => route.abort();
    await page.route(`**/${LAY}/**`, down);
    await list.selectOption(LAY);
    const retry = state(page).getByRole("button", { name: "Réessayer" });
    await expect(retry).toBeVisible();
    for (const place of [answer(page), page.locator("#lecture")]) await expect(place).toHaveText(/^Le Lay à Saint-Prouant, 15 août 2022\s: débit non chargé\.$/);
    expect(await readable(page)).not.toMatch(/Bourbre|m³|\d,\d{2}/);
    await expect(list).toHaveValue(LAY);
    expect(new URL(page.url()).search).toContain(`s=${LAY}`);
    await page.unroute(`**/${LAY}/**`, down);
    await retry.click();
    await expect(answer(page)).toContainText("Le 15 août 2022, le Lay à Saint-Prouant");
    await ready(page);
    await expect(page.locator("#table-date .here")).toContainText("2022");
  });

  const moves: [string, (page: Page) => Promise<unknown>, string, string][] = [
    ["d'année", (page) => page.locator("#annee").fill("1976").then(() => page.locator("#annee").press("Enter")), "15 août 1976", "Comparé à 1991-2020"],
    ["de date", (page) => page.locator("#jour").fill("1990-12-01").then(() => page.locator("#jour").blur()), "1er décembre 1990", "Comparé à 1991-2020"],
    ["d'époque", (page) => page.getByRole("radio", { name: "1971-2000" }).check(), "15 août 2022", "Comparé à 1971-2000"],
  ];
  for (const [what, move, date, compared] of moves) test(`Même rivière, à ${width} px, changement ${what} : rien avant 300 ms, puis « chargement… » et aucun ancien chiffre`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.clock.install();
    await open(page);
    for (const id of ["tableau-annee", "tableau-date"]) await page.locator(`#${id} summary`).click();
    await expect(page.locator("#table-date .here")).toContainText("8,688");
    // L'horloge n'avance plus que sur ordre : l'essai ne dépend pas de la vitesse de la machine.
    await page.clock.pauseAt(new Date(Date.now() + 3_600_000));
    const end = await hold(page, /\/(years|dates)\//), list = page.locator("#station");
    await list.scrollIntoViewIfNeeded();
    const before = (await list.boundingBox())!.y;
    await move(page);
    await expect(page.locator("body")).toHaveAttribute("aria-busy", "true");
    await page.clock.runFor(250);
    await expect(answer(page)).toContainText("Le 15 août 2022, le Doubs à Besançon débitait 8,69");
    // Même alors, le débit porte sa date : à 360 px, la phrase est hors de l'écran.
    await expect(page.locator("#lecture")).toHaveText(/^15 août 2022\s*8,688\sm³\/s/);
    await page.clock.runFor(100);
    for (const place of [answer(page), page.locator("#lecture")]) await expect(place).toHaveText(`Le Doubs à Besançon, ${date}\u00a0: chargement…`);
    expect(await readable(page, "#fiche")).not.toMatch(/m³|\d,\d{2}/);
    const still = async () => expect(Math.abs((await list.boundingBox())!.y - before)).toBeLessThanOrEqual(1);
    await still();
    await end();
    await page.clock.resume();
    await expect(answer(page)).toContainText(`Le ${date}, le Doubs à Besançon débitait`);
    await expect(page.locator("#lecture")).toContainText(compared);
    await ready(page);
    await expect(page.locator("#table-date .here")).toBeVisible();
  });

  test(`Même rivière, à ${width} px : jour voisin déjà reçu, seul le graphique de la date attend`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await open(page, `?s=${DOUBS}&y=2022&d=08-15&v=date`);
    const end = await hold(page, "**/dates/08-16**");
    await page.getByRole("button", { name: "Jour suivant" }).click();
    await expect(answer(page)).toContainText("Le 16 août 2022");
    await expect(page.locator("#lecture")).toContainText("8,813");
    await expect(page.locator("#date-dessin")).toHaveText(/^Le Doubs à Besançon, 16 août 2022\s: chargement…$/);
    await end("fail");
    await expect(page.locator("#date-dessin")).toHaveText(/^Le Doubs à Besançon, 16 août\s: graphique non chargé\.$/);
    await expect(state(page)).toContainText("La vue « Cette date » du 16 août n'a pas pu être chargée.");
    await state(page).getByRole("button", { name: "Réessayer" }).click();
    await expect(page.locator("#date-dessin .mark-text.value:visible")).toContainText("8,813");
    await expect(state(page)).toBeEmpty();
  });

  test(`Même rivière, à ${width} px, en anglais : l'échec nomme la date demandée`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await open(page, "en/");
    await expect(page.locator("#lecture")).toHaveText(/^15 August 2022\s*8\.688\sm³\/s/);
    const end = await hold(page, "**/years/2003**");
    await page.locator("#jour").fill("2003-08-20");
    await page.locator("#jour").blur();
    for (const place of [answer(page), page.locator("#lecture")]) await expect(place).toHaveText("Le Doubs à Besançon, 20 August 2003: loading…");
    await end("fail");
    for (const place of [answer(page), page.locator("#lecture")]) await expect(place).toHaveText("Le Doubs à Besançon, 20 August 2003: flow not loaded.");
    await expect(state(page)).toContainText("The flow for 20 August 2003 could not be loaded.");
    expect(await readable(page, "#fiche")).not.toMatch(/m³|\d\.\d{2}/);
    await state(page).getByRole("button", { name: "Retry" }).click();
    await expect(page.locator("#lecture")).toHaveText(/^20 August 2003\s*11\.806\sm³\/s\s*Within the usual range/);
  });

  test(`N3, à ${width} px : autre rivière, jour suivant, puis retour avant la réponse`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await open(page, `?s=${DOUBS}&y=2022&d=08-15&v=date`);
    if (width > 360) await expect(cells(page)).toBeVisible();
    await hold(page, `**/${BOURBRE}/**`);
    const end = await hold(page, `**/${DOUBS}/dates/08-16**`);
    await page.locator("#station").selectOption(BOURBRE);
    await page.getByRole("button", { name: "Jour suivant" }).click();
    await page.locator("#station").selectOption(DOUBS);
    // Tout de suite d'accord avec la liste, sans attendre le graphique de la date.
    const agreed = async () => {
      await expect(answer(page)).toContainText("Le 16 août 2022, le Doubs à Besançon");
      await expect(page.locator("#lecture")).toContainText("8,813");
      await expect(page.locator("#fiche")).toContainText(/4\s690/);
      await expect(page.locator("#csv")).toHaveAttribute("href", new RegExp(DOUBS));
      await expect(page.locator("#station")).toHaveValue(DOUBS);
      if (width > 360) await expect(cells(page)).toBeVisible();
      await expect(wait(page)).not.toContainText(width > 360 ? "Chargement" : "Réessayer");
    };
    await agreed();
    await end("fail");
    await expect(state(page).getByRole("button", { name: "Réessayer" })).toBeVisible();
    await agreed();
  });

  test(`G1, à ${width} px : revenir à la première rivière avant l'arrivée de la seconde`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await open(page);
    const end = await hold(page, `**/${BOURBRE}/**`);
    await page.locator("#station").selectOption(BOURBRE);
    await expect(answer(page)).toContainText("chargement…");
    await page.locator("#station").selectOption(DOUBS);
    await expect(answer(page)).toContainText("le Doubs à Besançon débitait 8,69");
    await end();
    await ready(page);
    await expect(answer(page)).toContainText("Doubs");
    await expect(page.locator("#lecture")).toContainText("8,688");
    if (width > 360) await expect(cells(page)).toBeVisible();
  });

  test(`N1, à ${width} px : lien vers un 29 février qui n'existe pas`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.route("**/api/v1/**", async (route) => { await new Promise((done) => setTimeout(done, 400)); await route.continue(); });
    await open(page, `?s=${DOUBS}&y=2022&d=02-29`);
    for (const place of [answer(page), page.locator("#lecture")]) await expect(place).toHaveText(/^Le Doubs à Besançon, 29 février 2022\s: cette date n'existe pas\.$/);
    await expect(state(page)).toContainText("Le 29 février n'existe pas en 2022.");
    await expect(page.locator("main")).not.toContainText(/non chargé|chargement/i);
    if (width > 360) {
      await expect(page.locator("#date-dessin")).toContainText("cette date n'existe pas");
      await expect(wait(page)).toContainText("Le 29 février n'existe pas en 2022.");
      await wait(page).getByRole("button", { name: "Voir le 28 février" }).click();
    } else {
      // Un pas d'une année garde le 29 février : 2023 ne l'a pas, 2024 oui.
      await page.getByRole("button", { name: "Année suivante" }).click();
      await expect(answer(page)).toContainText(/29 février 2023\s: cette date n'existe pas/);
      await page.getByRole("button", { name: "Année suivante" }).click();
      await expect(answer(page)).toContainText("Le 29 février 2024, le Doubs");
      await open(page, `?s=${DOUBS}&y=2022&d=02-29`);
      await state(page).getByRole("button", { name: "Voir le 28 février" }).click();
    }
    await expect(answer(page)).toContainText("Le 28 février 2022, le Doubs");
    await expect(state(page)).toBeEmpty();
    if (width > 360) await expect(cells(page)).toBeVisible();
  });
}

test("Même rivière, réseau lent : une année sans données ramène à la dernière année lue", async ({ page }) => {
  await open(page, `?s=${DOUBS}&y=2000&d=08-15`);
  const end = await hold(page, "**/years/1850**");
  await page.locator("#annee").fill("1850");
  await page.locator("#annee").press("Enter");
  await expect(answer(page)).toContainText("15 août 1850\u00a0: chargement…");
  await end();
  await expect(state(page)).toContainText("Pas de données en 1850.");
  await expect(answer(page)).toContainText("Le 15 août 2000, le Doubs");
  await expect(page.locator("#annee")).toHaveValue("2000");
});

test("Même rivière, réseau lent : le paysage suit et le clavier garde sa place", async ({ page }) => {
  await open(page, `?s=${DOUBS}&y=2021&d=12-31&v=paysage`);
  await expect(cells(page)).toBeVisible();
  const end = await hold(page, "**/years/20**"), last = () => page.locator("#scene .crossing i").last().evaluate((line: HTMLElement) => line.style.top);
  const before = await last();
  await page.locator("#scene").focus();
  await page.keyboard.press("ArrowRight");
  await expect(answer(page)).toContainText("1er janvier 2022\u00a0: chargement…");
  await expect(cells(page)).toBeVisible();
  expect(await last()).not.toBe(before);
  await expect(written(page)).toBeEmpty();
  await expect(page.locator("#scene")).toBeFocused();
  await end();
  await expect(written(page)).toContainText("1er janvier 2022");
  await page.getByRole("tab", { name: "Profil" }).click();
  await page.locator("#curseur").focus();
  const again = await hold(page, "**/years/2021**");
  await page.keyboard.press("ArrowLeft");
  await expect(answer(page)).toContainText("31 décembre 2021");
  await again();
  await page.locator("#curseur").focus();
  const third = await hold(page, "**/years/2020**");
  await page.getByRole("button", { name: "Année précédente" }).click();
  await page.locator("#curseur").focus();
  await expect(answer(page)).toContainText("2020\u00a0: chargement…");
  await expect(page.locator("#curseur")).toBeFocused();
  await third();
  await expect(answer(page)).toContainText("Le 31 décembre 2020");
});

test("G1, une rivière changée pendant l'ouverture du paysage ne laisse pas voir la première", async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  const view = await hold(page, "**/app/topview.js"), grid = await hold(page, `**/${BOURBRE}/landscape`);
  const asked = page.waitForRequest("**/app/topview.js");
  await open(page);
  await asked;
  await page.locator("#station").selectOption(BOURBRE);
  await expect(answer(page)).toContainText("la Bourbre");
  await view();
  await expect(cells(page)).toBeAttached();
  await expect(cells(page)).toBeHidden();
  await expect(wait(page)).toHaveText("Chargement du paysage…");
  await grid();
  await expect(cells(page)).toBeVisible();
});

for (const [name, cut] of [["les stations", /\/(meta|stations)$/], ["l'année", /\/years\//]] as const) test(`G2, lien ouvert pendant une panne qui touche ${name} : adresse et sélection gardées`, async ({ page }) => {
  const search = `?s=${LAY}&y=1990&d=12-01&ref=1971-2000&v=date&snap=000000000000`;
  const down = (route: Route) => route.abort();
  await page.route(cut, down);
  await page.goto(search);
  await expect(state(page).getByRole("button", { name: "Réessayer" })).toBeVisible();
  const kept = async () => {
    expect(new URL(page.url()).search).toBe(search);
    await expect(answer(page)).toContainText("1er décembre 1990");
    await expect(answer(page)).not.toContainText("Doubs");
    expect(await readable(page)).not.toMatch(/Doubs|m³|\d,\d{2}/);
    await expect(page.locator("#station")).toHaveValue(LAY);
    await expect(page.locator("#annee")).toHaveValue("1990");
    await expect(page.locator("#csv")).toHaveAttribute("href", new RegExp(LAY));
    await expect(page.locator("#langue")).toHaveAttribute("href", /y=1990&d=12-01/);
  };
  await kept();
  // Le tableau de l'année ne montre pas non plus le Doubs, et un essai raté ne perd rien.
  await page.locator("#tableau-annee summary").click();
  await expect(page.locator("#table-annee tr")).toHaveCount(0);
  await state(page).getByRole("button", { name: "Réessayer" }).click();
  await expect(state(page).getByRole("button", { name: "Réessayer" })).toBeVisible();
  await kept();
  await page.unroute(cut, down);
  await state(page).getByRole("button", { name: "Réessayer" }).click();
  await expect(answer(page)).toContainText("Le 1er décembre 1990, le Lay à Saint-Prouant");
  await ready(page);
  await expect(page.locator("#table-annee tbody tr")).toHaveCount(365);
  await expect(page.getByRole("radio", { name: "1971-2000" })).toBeChecked();
  await expect(page.getByRole("tab", { name: "Cette date" })).toHaveAttribute("aria-selected", "true");
  await expect(state(page)).toContainText("Données révisées");
  expect(new URL(page.url()).search).toBe(search.replace(/&snap=.*/, ""));
});

test("G2, panne sans lien : changer d'onglet garde Réessayer", async ({ page }) => {
  const down = (route: Route) => route.abort();
  await page.route("**/api/v1/**", down);
  await page.goto("./");
  await expect(answer(page)).toContainText("8,69");
  await page.getByRole("tab", { name: "Paysage" }).click();
  await expect(state(page).getByRole("button", { name: "Réessayer" })).toBeVisible();
  await page.unroute("**/api/v1/**", down);
  await state(page).getByRole("button", { name: "Réessayer" }).click();
  await ready(page);
  await expect(cells(page)).toBeVisible();
});

test("G3, chargement et échec du paysage : un mot, aucune hachure", async ({ page }) => {
  const frame = () => page.locator("#scene").evaluate((scene) => getComputedStyle(scene).backgroundImage);
  await open(page);
  const end = await hold(page, "**/landscape");
  await page.getByRole("tab", { name: "Paysage" }).click();
  await expect(wait(page)).toHaveText("Chargement du paysage…");
  await expect(wait(page)).toBeInViewport();
  expect(await frame()).toBe("none");
  await end("fail");
  await expect(wait(page).getByRole("button", { name: "Réessayer" })).toBeInViewport();
  expect(await frame()).toBe("none");
  // M3 : le message ne touche pas le bord.
  expect(await wait(page).evaluate((p) => { const range = document.createRange(); range.selectNodeContents(p); return range.getBoundingClientRect().left; })).toBeGreaterThanOrEqual(16);
  await wait(page).getByRole("button", { name: "Réessayer" }).click();
  // Les vraies absences, elles, restent hachurées.
  await expect(cells(page)).toBeVisible();
  expect(await cells(page).evaluate((canvas) => getComputedStyle(canvas).backgroundImage)).toContain("repeating-linear-gradient");
});

test("M3, message sous le paysage : écarté du bord", async ({ page }) => {
  await page.route("**/app/landscape3d.js", (route) => route.fulfill({ contentType: "text/javascript", body: "export const mount = async () => null;" }));
  await open(page);
  await page.getByRole("tab", { name: "Paysage" }).click();
  await expect(wait(page)).toContainText("Le paysage ne peut pas s'afficher ici.");
  expect(await wait(page).evaluate((p) => { const range = document.createRange(); range.selectNodeContents(p); return range.getBoundingClientRect().left; })).toBeGreaterThanOrEqual(16);
});

for (const width of [320, 360]) test(`G4 et N2, texte à 200 % à ${width} px : rien ne dépasse, rien n'est coupé`, async ({ playwright, baseURL }) => {
  const browser = await playwright.chromium.launch({ args: ["--blink-settings=defaultFontSize=32"] });
  try {
    const page = await browser.newPage({ baseURL: baseURL!, viewport: { width, height: 740 }, locale: "fr-FR" });
    for (const path of ["./", "en/", `?s=${OYAPOCK}&y=2005&d=11-15&v=paysage`, "methode/", "en/method/"]) {
      await page.goto(path);
      if (!path.includes("method")) await ready(page);
      expect(await page.evaluate(() => getComputedStyle(document.documentElement).fontSize)).toBe("32px");
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), path).toBeLessThanOrEqual(0);
      if (path.includes("method")) continue;
      const cut = await page.evaluate(() => {
        const found: string[] = [], ruler = document.createElement("canvas").getContext("2d")!;
        const date = document.getElementById("jour")!, style = getComputedStyle(date);
        ruler.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
        // La date et l'icône du calendrier, large d'un peu plus d'une lettre.
        if (date.clientWidth < ruler.measureText("15/08/2022").width + 1.5 * parseFloat(style.fontSize)) found.push("date");
        for (const year of document.querySelectorAll<HTMLElement>(".when")) if (year.offsetHeight > 60) found.push(`année ${year.textContent}`);
        for (const bar of document.querySelectorAll(".bar")) if (bar.getBoundingClientRect().width < 100) found.push("barre");
        for (const text of document.querySelectorAll<HTMLElement>(".choice span, .tabs button")) if (text.scrollWidth > text.clientWidth + 1 || text.getBoundingClientRect().right > innerWidth) found.push(text.textContent!);
        return found;
      });
      expect(cut, path).toEqual([]);
    }
  } finally {
    await browser.close();
  }
});

test("G5, impression : choix actif, légende, tableau entier, paysage à sa taille", async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  await open(page, `?s=${DOUBS}&y=2022&d=08-15&v=paysage`);
  await expect(cells(page)).toBeVisible();
  await page.locator("#tableau-annee summary").click();
  await expect(page.locator("#table-annee tbody tr")).toHaveCount(365);
  const width = await page.locator("#scene").evaluate((scene: HTMLElement) => scene.offsetWidth);
  await page.evaluate(() => dispatchEvent(new Event("beforeprint")));
  await page.emulateMedia({ media: "print" });
  await page.setViewportSize({ width: 718, height: 1000 }); // Une page A4 et ses marges.
  const chosen = page.locator("[name=reference]:checked + span");
  const [ink, paper, adjust] = await chosen.evaluate((span) => { const style = getComputedStyle(span); return [style.color, style.backgroundColor, style.getPropertyValue("print-color-adjust")]; });
  // Lisible même si le navigateur n'imprime pas les fonds.
  expect([ink, paper]).toEqual(["rgb(18, 50, 74)", "rgb(255, 255, 255)"]);
  expect(adjust).toBe("exact");
  await expect(page.getByText("1971-2000", { exact: true })).toBeHidden();
  for (const id of ["points-de-vue", "copier", "langue", "onglet-landscape"]) await expect(page.locator(`#${id}`)).toBeHidden();
  expect(await page.locator("#table-annee").evaluate((box) => [box.scrollHeight - box.clientHeight, box.scrollWidth - box.clientWidth].every((over) => over <= 1))).toBe(true);
  // Les étiquettes du relief sont posées au pixel : la scène garde sa taille, puis tout est réduit ensemble.
  const scene = await page.locator("#scene").evaluate((node: HTMLElement) => ({ own: node.offsetWidth, right: node.getBoundingClientRect().right, room: node.parentElement!.offsetHeight - node.getBoundingClientRect().height }));
  expect(scene.own).toBe(width);
  expect(scene.right).toBeLessThanOrEqual(718);
  expect(Math.abs(scene.room)).toBeLessThanOrEqual(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await page.evaluate(() => dispatchEvent(new Event("afterprint")));
  await page.emulateMedia({ media: "screen" });
  await page.setViewportSize(DESKTOP);
  await expect.poll(() => page.locator("#scene").evaluate((node: HTMLElement) => [node.offsetWidth, node.style.transform])).toEqual([width, ""]);
});

test("M1, dix clics rapides sur un réseau lent : dix pas", async ({ page }) => {
  await open(page);
  await page.route(/\/(years|dates)\//, async (route) => { await new Promise((done) => setTimeout(done, 300)); await route.continue(); });
  for (let i = 0; i < 10; i++) await page.getByRole("button", { name: "Année précédente" }).click();
  for (let i = 0; i < 10; i++) await page.getByRole("button", { name: "Jour suivant" }).click();
  await expect(answer(page)).toContainText("Le 25 août 2012");
  // Au bout de la série, les clics de trop s'arrêtent à la dernière année.
  await open(page, `?s=${LAY}&y=2024&d=08-15`);
  const last = Number(await page.locator("#station option:checked").evaluate((option) => /-(\d{4})\)$/.exec(option.textContent!)![1]));
  await page.goto(`?s=${LAY}&y=${last - 2}&d=08-15`);
  await ready(page);
  for (let i = 0; i < 5; i++) await page.getByRole("button", { name: "Année suivante" }).click();
  await expect(answer(page)).toContainText(`Le 15 août ${last}`);
});

test("M1, changer d'onglet pendant un chargement ne perd pas le jour demandé", async ({ page }) => {
  await open(page);
  const end = await hold(page, "**/years/2021**");
  await page.getByRole("button", { name: "Année précédente" }).click();
  await page.getByRole("tab", { name: "Paysage" }).click();
  await end();
  await expect(answer(page)).toContainText("Le 15 août 2021");
  await expect(page.getByRole("tab", { name: "Paysage" })).toHaveAttribute("aria-selected", "true");
});

test("M2, à 360 px, un échec se voit depuis les commandes", async ({ page }) => {
  await open(page);
  await page.locator("#tableau-date summary").click();
  await expect(page.locator("#table-date .here")).toBeVisible();
  const down = (route: Route) => route.abort();
  await page.route("**/dates/**", down);
  const next = page.getByRole("button", { name: "Jour suivant" });
  await next.scrollIntoViewIfNeeded();
  await next.click();
  const retry = state(page).getByRole("button", { name: "Réessayer" });
  await expect(retry).toBeInViewport({ ratio: 1 });
  await expect(next).toBeInViewport();
  await page.unroute("**/dates/**", down);
  await retry.click();
  await expect(answer(page)).toContainText("Le 16 août 2022");
});

test("M4, lien entier vers une station ou une année absente : la page dit ce qui ne convient pas", async ({ page }) => {
  await open(page, "?s=ZZZZZZZZZZ&y=2020&d=08-15");
  await expect(state(page)).toContainText("La station ZZZZZZZZZZ n'est pas sur ce site");
  await expect(state(page)).not.toContainText("incomplet");
  await expect(answer(page)).toContainText("Le 15 août 2022, le Doubs");
  await open(page, "?s=K4180010&y=2022&d=08-15");
  await expect(state(page)).toContainText("K4180010 est un code de site");
  await expect(answer(page)).toContainText("Le 15 août 2022, le Doubs");
  for (const code of [DOUBS, LAY]) {
    await open(page, `?s=${code}&y=1850&d=08-15`);
    await expect(state(page)).toContainText("Pas de données en 1850. Cette station");
    await expect(page.locator("#station")).toHaveValue(code);
  }
  await open(page, "?s=ZZZ&y=2020&d=08-15");
  await expect(state(page)).toContainText("Ce lien est incomplet");
});
