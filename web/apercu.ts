/** Écrit public/apercu-fr.png et apercu-en.png, les images des liens partagés : le vrai dessin et la vraie phrase, en grand.
 * À relancer si l'un d'eux change : npm run apercu (Chromium de Playwright). */
import { readFileSync } from "node:fs";
import { chromium } from "@playwright/test";
import { SIZE } from "./share.ts";
import { profile } from "./src/chart.ts";
import { TEXT } from "./src/text.ts";
import * as view from "./src/view.ts";

const file = (path: string) => new URL(path, import.meta.url);
const read = (name: string) => JSON.parse(readFileSync(file(`reference/${name}.json`), "utf8"));
const [year, stations] = [read("doubs-2022"), read("stations")];
const { name } = stations.find((s: { code: string }) => s.code === year.station);
const browser = await chromium.launch();
for (const lang of ["fr", "en"] as const) {
  const page = await browser.newPage({ viewport: SIZE });
  await page.route("**/*", (route) => {
    const path = new URL(route.request().url()).pathname;
    return path === "/" ? route.fulfill({ contentType: "text/html; charset=utf-8", body: `<!doctype html><html lang="${lang}"><link rel="stylesheet" href="/style.css"><style>
body { height: 630px; overflow: hidden; display: flex; flex-direction: column; }
h1 { font: 700 34px/1 Literata; padding: 34px 48px 0; }
.phrase { font-size: 45px; line-height: 1.2; padding: 18px 48px 0; max-width: none; }
.frame { zoom: 2; margin-top: auto; }
.plot.wide { display: block; height: 157px; margin-bottom: 25px; }
.narrow, .scale-name { display: none; }
/* Dans ce dessin moins haut, deux des quatre étiquettes se couvriraient ; la phrase dit déjà le 10e centile. */
.mark-text:is(.p10, .p90), .plate:has(+ :is(.p10, .p90)) { display: none; }
</style><body><h1>${TEXT[lang].title}</h1><p class="phrase">${view.answer(name, view.dayOf(year, "08-15")!, "1991-2020", lang)}</p><div class="frame">${profile(year, 227, "log", lang)}</div>` })
      : route.fulfill({ body: readFileSync(file(`public${path}`)), contentType: path.endsWith(".css") ? "text/css" : "font/woff2" });
  });
  await page.goto("http://apercu.localhost/");
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: file(`public/apercu-${lang}.png`).pathname });
}
await browser.close();
