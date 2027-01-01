/** Une station refusée à l'import garde sa copie et sa date ; les autres sont à jour. La réponse « meta » est simulée. */
import { readFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";

const LAY = "N300161010", DOUBS = "U251201001";
const reference = JSON.parse(readFileSync(new URL("../reference/meta.json", import.meta.url), "utf8"));
const refused = [{ code: LAY, checked_at: "2027-01-01T11:00:00Z" }];
async function open(page: Page, meta: object, path = "./"): Promise<void> {
  await page.route("**/app/landscape3d.js", (route) => route.fulfill({ contentType: "text/javascript", body: "export const mount = null;" }));
  await page.route("**/api/v1/meta", (route) => route.fulfill({ json: { ...reference, checked_at: "2027-01-15T11:00:00Z", stale: false, sample: false, refused_stations: [], ...meta } }));
  await page.goto(path);
  await expect(page.locator("#station")).toBeEnabled();
}
async function choose(page: Page, code: string): Promise<void> {
  await page.locator("#station").selectOption(code);
  await expect(page.locator("body")).not.toHaveAttribute("aria-busy");
  await expect(page.locator("#phrase b")).toBeVisible();
}
const date = (page: Page) => page.locator("#extrait");
const note = (page: Page) => page.locator("#fraicheur");

for (const [lang, path, day, old, said] of [
  ["fr", "./", "15 janvier 2027", "1er janvier 2027", "Données extraites le 1er janvier 2027. Depuis, le producteur a publié une série incomplète pour cette station."],
  ["en", "en/", "15 January 2027", "1 January 2027", "Data extracted on 1 January 2027. Since then, the producer has published an incomplete series for this station."],
] as const) {
  test(`station en retard : elle seule garde sa date et le dit (${lang})`, async ({ page }) => {
    await open(page, { refused_stations: refused }, path);
    await expect(date(page)).toHaveText(day);
    await expect(note(page)).toBeEmpty();
    await choose(page, LAY);
    await expect(date(page)).toHaveText(old);
    await expect(note(page)).toHaveText(said);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    await choose(page, DOUBS);
    await expect(date(page)).toHaveText(day);
    await expect(note(page)).toBeEmpty();
  });
}

test("imports arrêtés : toutes les stations le disent, celle en retard garde aussi sa date", async ({ page }) => {
  await open(page, { stale: true, refused_stations: refused });
  await expect(note(page)).toHaveText("Dernière vérification réussie le 15 janvier 2027.");
  await choose(page, LAY);
  await expect(note(page)).toHaveText(/^Dernière vérification réussie le 15 janvier 2027\. Données extraites le 1er janvier 2027\. /);
  await expect(date(page)).toHaveText("1er janvier 2027");
});
