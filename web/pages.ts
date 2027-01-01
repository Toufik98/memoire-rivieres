/** Pages complètes, écrites au build. La première réponse existe donc sans JavaScript. */
import { profile } from "./src/chart.ts";
import { type Lang, type Meta, type Reference, REFERENCES, type Station, type Year } from "./src/data.ts";
import * as explore from "./src/explore.ts";
import { longDate, TEXT } from "./src/text.ts";
import * as view from "./src/view.ts";
import { type App, share, sitemap as write } from "./share.ts";

export const BASE = "/projects/memoire-rivieres/";
const SITE = "https://tferhat.com";
const PATHS = { home: { fr: "", en: "en/" }, method: { fr: "methode/", en: "en/method/" }, missing: { fr: "", en: "en/" } } as const;
export interface Source { year: Year; meta: Meta; stations: Station[] }
const APP: App = {
  root: SITE + BASE,
  home: PATHS.home,
  name: { fr: TEXT.fr.title, en: TEXT.en.title },
  summary: {
    fr: "Ce jour-là, le débit de cette rivière était-il bas, habituel ou haut pour la saison, et par rapport à quelle époque ?",
    en: "On that day, was this river's flow low, usual or high for the time of year, and compared with which period?",
  },
  category: "EducationalApplication",
  picture: {
    fr: "Le Doubs à Besançon en 2022 : son débit jour après jour, sous la médiane et la plage habituelle de 1991-2020. Le 15 août, 8,69 m³/s.",
    en: "The Doubs at Besançon in 2022: its flow day by day, against the median and the usual range of 1991-2020. On 15 August, 8.69 m³/s.",
  },
  data: [{
    name: { fr: "API Hydrométrie, base PHyC", en: "Hydrometry API, PHyC database" },
    description: { fr: "Débits moyens journaliers mesurés par les stations hydrométriques françaises.", en: "Daily average flows measured by French hydrometric stations." },
    url: "https://hubeau.eaufrance.fr/page/api-hydrometrie",
    by: { provider: { fr: "Hub'Eau", en: "Hub'Eau" } },
    license: { fr: "Licence ouverte", en: "Open Licence" },
  }],
};
export const sitemap = (): string => write(APP, [PATHS.home, PATHS.method]);

/** Espaces insécables : ni signe double en début de ligne, ni nombre séparé de son unité. */
const nb = (html: string) => html.replace(/(\d) (?=km|ans\b|jours\b|days\b|%|m³)/g, "$1\u00a0").replace(/ (?=[:;?!»])/g, "\u00a0").replace(/« /g, "«\u00a0");

/** Trois collines dans la brume : 90e centile, médiane et 10e centile du Doubs sur l'année, sans valeur à lire. */
function ridges({ days }: Year): string {
  const all = days.flatMap((d) => [d.p10!, d.p90!]);
  const [low, high] = [Math.log(Math.min(...all) * 0.8), Math.log(Math.max(...all))];
  const hill = (key: "p10" | "median" | "p90") => `<path class="ridge-${key}" d="M0 100${days.filter((_, i) => i % 4 === 0 || i === 364).map((d) => `L${days.indexOf(d)} ${(100 - ((Math.log(d[key]!) - low) / (high - low)) * 100).toFixed(1)}`).join("")}V100z"/>`;
  return `<svg class="ridges" viewBox="0 0 364 100" preserveAspectRatio="none" aria-hidden="true">${hill("p90")}${hill("median")}${hill("p10")}</svg>`;
}

function shell(source: Source, lang: Lang, page: keyof typeof PATHS, title: string, description: string, body: string, head = ""): string {
  const fr = lang === "fr";
  const other = fr ? "en" : "fr";
  const t = TEXT[lang];
  const name = page === "home" ? `<h1>${t.title}</h1><p>${nb(t.subtitle)}</p>` : `<p class="home"><a href="${BASE}${PATHS.home[lang]}">${t.title}</a></p>`;
  return `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<meta name="description" content="${description}">
<meta name="theme-color" content="#dce8e8">
${page === "missing" ? `<meta name="robots" content="noindex">` : share(APP, lang, PATHS[page], title, description)}
<link rel="icon" href="${BASE}favicon.svg" type="image/svg+xml">
<link rel="preload" href="${BASE}fonts/literata-6.0.3.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="${BASE}style.css">
${head}</head>
<body data-tab="profile" data-range="near">
<a class="skip" href="#contenu">${fr ? "Aller au contenu" : "Skip to content"}</a>
<header>${ridges(source.year)}<div class="top"><div>${name}</div><a id="langue" class="lang" href="${BASE}${PATHS[page][other]}" lang="${other}" hreflang="${other}">${fr ? "English" : "Français"}</a></div></header>
<main id="contenu">
${body}
</main>
<footer class="foot">
<p><strong>${fr
    ? `Ce site décrit le passé : ni alerte, ni prévision. Risque de crue : consultez <a href="https://www.vigicrues.gouv.fr">Vigicrues</a>.`
    : `This site describes the past: no alerts, no forecasts. For flood risk, see <a href="https://www.vigicrues.gouv.fr">Vigicrues</a>.`}</strong></p>
<p>${fr ? "Hub'Eau, base PHyC, Licence ouverte. Extrait le" : "Hub'Eau, PHyC database, Open Licence. Extracted on"} <span id="extrait">${longDate(source.meta.checked_at, lang)}</span>. ${
  page !== "method" ? `<a href="${BASE}${PATHS.method[lang]}">${fr ? "Méthode et limites" : "Method and limits"}</a>` : `<a href="${BASE}${PATHS.home[lang]}">${fr ? "Retour aux rivières" : "Back to the rivers"}</a>`}</p>
<p>${fr ? "Un projet de" : "A project by"} <a href="https://tferhat.com/me/">Toufik Ferhat</a>.</p>
</footer>
</body>
</html>
`;
}

export function home(source: Source, lang: Lang): string {
  const { year, meta, stations } = source;
  const station = stations.find((s) => s.code === year.station)!;
  const { name } = station;
  const fr = lang === "fr";
  const t = TEXT[lang];
  const day = view.dayOf(year, "08-15")!;
  const tab = (id: string, name: string, on: boolean) => `<button type="button" role="tab" id="onglet-${id}" data-tab="${id}" aria-controls="${{ profile: "profil", landscape: "paysage", date: "date" }[id]}" aria-selected="${on}"${on ? "" : ' tabindex="-1"'}>${name}</button>`;
  const step = (move: string, sign: string, label: string) => `<button type="button" data-step="${move}" aria-label="${label}">${sign}</button>`;
  const names = fr ? ["Profil", "Paysage", "Cette date"] : ["Profile", "Landscape", "This date"];
  const body = `<div class="reply">
<section class="answer" aria-label="${fr ? "Réponse" : "Answer"}">
<p id="phrase" class="phrase">${view.answer(name, day, "1991-2020", lang)}</p>
<p id="fraicheur" class="status"></p>
<noscript><p class="status">${fr ? "Sans JavaScript, cette page montre une seule date." : "Without JavaScript, this page shows a single date."}</p></noscript>
</section>
<p id="etat" class="status notice" role="status"></p>
<div class="tabs" role="tablist" aria-label="${fr ? "Vues" : "Views"}">${tab("profile", names[0]!, true)}${tab("landscape", names[1]!, false)}${tab("date", names[2]!, false)}</div>
<div class="board">
<section id="profil" class="panel" role="tabpanel" aria-labelledby="onglet-profile">
<h2>${fr ? "L'année, jour après jour" : "The year, day by day"}</h2>
<div class="frame"><div id="profil-dessin">${profile(year, 227, "log", lang)}</div>
<input id="curseur" type="range" min="0" max="365" value="227" step="1" aria-label="${fr ? "Date dans l'année" : "Date in the year"}" aria-valuetext="${view.answer(name, day, "1991-2020", lang).replace(/<[^>]+>/g, "")}"></div>
<p class="legend">${[["year", fr ? "année choisie" : "chosen year"], ["median", fr ? "médiane" : "median"], ["far", fr ? "plage habituelle, du 10e au 90e centile" : "usual range, 10th to 90th percentile"], ["near", t.below], ["hole", fr ? "pas de mesure" : "no reading"]].map(([key, name]) => `<span><span class="key ${key}"></span>${name}</span>`).join(" ")}</p>
<p class="tools"><button type="button" class="link narrow-only" data-action="range" aria-pressed="false">${fr ? "Voir l'année entière" : "Show the whole year"}</button></p>
</section>
<section id="paysage" class="panel" role="tabpanel" aria-labelledby="onglet-landscape" data-kind="2d">
<h2>${fr ? "Toutes les années" : "Every year"}</h2>
<div id="points-de-vue" class="choice viewpoints" hidden>${([["front", "De face", "Front"], ["side", "De côté", "Side"], ["top", "De dessus", "Top"]] as const).map(([id, a, b], i) => `<button type="button" data-viewpoint="${id}" aria-pressed="${!i}">${fr ? a : b}</button>`).join("")}</div>
<div id="cadre" class="stage"><div id="scene" class="scene" tabindex="0" role="group" aria-label="${fr ? "Paysage des années. Flèches gauche et droite : un jour. Haut et bas : une année." : "Landscape of the years. Left and right arrows: one day. Up and down: one year."}"></div>
<p id="paysage-etat" class="status" role="status"></p></div>
<p id="paysage-valeur" class="written"></p>
<p class="scale-name flat-only">${t.topScale}</p>
<p class="scale-name solid-only">${t.ridgeScale}</p>
</section>
<section id="date" class="panel" role="tabpanel" aria-labelledby="onglet-date">
<h2>${fr ? "Cette date, année après année" : "This date, year after year"}</h2>
<div id="date-dessin" class="frame"></div>
</section>
<aside class="side">
<div class="about"><div id="lecture" class="reading">${view.reading(year, day, "1991-2020", lang)}</div>
<div id="fiche" class="card">${explore.card(station, lang)}</div></div>
<fieldset class="controls" disabled><legend class="visually-hidden">${fr ? "Choisir" : "Choose"}</legend>
<div class="field"><label for="station">${fr ? "Rivière" : "River"}</label><select id="station">${view.stationOptions([station], year.station)}</select></div>
<div class="field"><label for="jour">Date</label><span class="stepper">${step("day-1", "‹", fr ? "Jour précédent" : "Previous day")}<input id="jour" type="date" value="${day.date}">${step("day+1", "›", fr ? "Jour suivant" : "Next day")}</span></div>
<div class="field"><label for="annee">${fr ? "Année" : "Year"}</label><span class="stepper">${step("year-1", "‹", fr ? "Année précédente" : "Previous year")}<input id="annee" type="number" inputmode="numeric" value="${year.year}">${step("year+1", "›", fr ? "Année suivante" : "Next year")}</span></div>
<div class="field" role="radiogroup" aria-labelledby="titre-reference"><span id="titre-reference" class="label">${fr ? "Comparer à" : "Compare with"}</span><span class="choice">${["1991-2020", "1971-2000"].map((ref, i) => `<label><input type="radio" name="reference" value="${ref}"${i ? "" : " checked"} aria-describedby="raison-${ref}"><span>${ref}</span></label>`).join("")}</span><span id="raison-1991-2020" class="why"></span><span id="raison-1971-2000" class="why"></span></div>
<div class="field" role="radiogroup" aria-labelledby="titre-echelle"><span id="titre-echelle" class="label">${fr ? "Échelle des débits" : "Flow scale"}</span><span class="choice"><label><input type="radio" name="echelle" value="log" checked><span>${fr ? "Logarithmique" : "Logarithmic"}</span></label><label><input type="radio" name="echelle" value="linear"><span>${fr ? "Linéaire" : "Linear"}</span></label></span></div>
</fieldset>
</aside>
</div>
</div>
<p id="annonce" class="visually-hidden" role="status"></p>
<section class="more" aria-label="${fr ? "Données exactes" : "Exact data"}">
<div class="actions"><button id="copier" type="button" class="button">${fr ? "Copier le lien" : "Copy link"}</button><a id="csv" class="button quiet" href="${BASE}api/v1/stations/${year.station}/export.csv" download>${fr ? "Télécharger le CSV" : "Download CSV"}</a></div>
<p id="lien-etat" class="status" role="status"></p><input id="lien" class="copy" readonly hidden aria-label="${fr ? "Lien à copier" : "Link to copy"}">
<details id="tableau-annee"><summary>${fr ? "Tableau de l'année" : "Table of the year"}</summary><div id="table-annee" class="scroll" tabindex="0" role="region" aria-label="${fr ? "Tableau de l'année" : "Table of the year"}"></div></details>
<details id="tableau-date"><summary>${fr ? "Tableau de cette date" : "Table of this date"}</summary><div id="table-date" class="scroll" tabindex="0" role="region" aria-label="${fr ? "Tableau de cette date" : "Table of this date"}"></div></details>
</section>
<section id="constats" class="wide-text">${nb(explore.findings(meta, lang))}</section>
<script type="application/json" id="premier">${JSON.stringify({ name, year }).replace(/</g, "\\u003c")}</script>`;
  return shell(source, lang, "home", t.title, APP.summary[lang], body,
  `<script type="module" src="${BASE}app/app.js"></script>\n${["chart", "data", "explore", "link", "text", "view"].map((m) => `<link rel="modulepreload" href="${BASE}app/${m}.js">\n`).join("")}`);
}

type Section = [id: string, title: string, html: string];
const page = (title: string, intro: string, sections: Section[]) =>
  nb(`<div class="text"><h1>${title}</h1><p class="lead">${intro}</p>${sections.map(([id, name, html]) => `<section id="${id}"><h2>${name}</h2>${html}</section>`).join("\n")}</div>`);

/** Références partielles ou désactivées, relues dans la réponse de l'API. */
function weakReferences(stations: Station[], lang: Lang): string {
  const fr = lang === "fr";
  const words = { normal: "", partial: fr ? "partielle" : "partial", disabled: fr ? "désactivée" : "disabled" };
  const rows = stations.flatMap((s) => REFERENCES.filter((r: Reference) => s.references[r].status !== "normal").map((r) =>
    `<tr><th scope="row">${explore.river(s.name)}</th><td>${r}</td><td>${s.references[r].min_percent}</td><td>${words[s.references[r].status]}</td></tr>`));
  return `<div class="scroll" tabindex="0" role="region" aria-label="${fr ? "Références incomplètes" : "Incomplete references"}"><table class="small"><thead><tr>${(fr ? ["Station", "Référence", "Au moins, en %", "État"] : ["Station", "Reference", "At least, in %", "State"]).map((h) => `<th scope="col">${h}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table></div>`;
}
function panel(stations: Station[], lang: Lang): string {
  const fr = lang === "fr";
  const heads = fr ? ["Station", "Code", "Bassin, km²", "Début", "Fin", "Années complètes", "Influence", "Plus long trou"] : ["Station", "Code", "Catchment, km²", "Start", "End", "Complete years", "Influence", "Longest gap"];
  return `<div class="scroll" tabindex="0" role="region" aria-label="${fr ? "Les 26 stations" : "The 26 stations"}"><table><thead><tr>${heads.map((h) => `<th scope="col">${h}</th>`).join("")}</tr></thead><tbody>${view.sorted(stations).map((s) =>
    `<tr><th scope="row">${explore.river(s.name)}</th><td>${s.code}</td><td>${Math.round(s.basin_km2).toLocaleString(fr ? "fr-FR" : "en-GB")}</td><td>${longDate(s.period.from, lang)}</td><td>${longDate(s.period.to, lang)}</td><td>${s.complete_years}</td><td>${explore.influence(s, lang)}</td><td>${explore.gap(s, lang)}</td></tr>`).join("")}</tbody></table></div>`;
}

export function method(source: Source, lang: Lang): string {
  const { stations, meta } = source;
  const date = longDate(meta.checked_at, lang);
  const fr: Section[] = [
    ["phrase-lue", "Ce que dit la phrase", `<p>Pour chaque date, on prend les débits des 15 jours autour d'elle (7 avant, 7 après), sur les 30 années de la référence : 450 valeurs au plus. Rangées de la plus petite à la plus grande, elles donnent trois repères.</p>
<ul><li><strong>10e centile</strong> : une valeur sur dix est plus basse.</li><li><strong>Médiane</strong> : la moitié des valeurs est plus basse.</li><li><strong>90e centile</strong> : une valeur sur dix est plus haute.</li></ul>
<p>Entre le 10e et le 90e centile, bornes comprises, le débit est « dans la plage habituelle ». Sous le 10e centile, il est bas pour cette date, et rien de plus : par construction, cela arrive environ un jour sur dix.</p>`],
    ["references", "Deux époques de comparaison", `<p>1991-2020 par défaut, 1971-2000 au choix. Les deux ont dix années en commun, de 1991 à 2000. On juge une référence sur sa date la moins fournie, pas sur l'année entière.</p>
<ul><li>90 % des valeurs ou plus : affichage normal.</li><li>De 80 à 90 % : « Référence partielle », avec le pourcentage.</li><li>Moins de 80 % : référence désactivée. Les débits restent affichés, sans comparaison.</li></ul>
${weakReferences(stations, lang)}
<p>L'Oyapock n'a que 84 % des jours de 1991-2020, et 74 % à sa date la moins fournie. Cette station s'ouvre donc sur 1971-2000.</p>`],
    ["stations", "Les 26 stations", `<p>Elles ont été choisies pour la longueur et la régularité de leurs mesures. Toutes sont des stations de débit en service, ouvertes avant 1970. De 1970 à 2025, au plus 2 % de leurs jours sont dans une suite d'au moins 30 jours au même débit non nul. Il y a eu deux choix :</p>
<ul><li><strong>Une station par région hydrographique</strong>, quand c'était possible. La région est le premier caractère du code. On part des huit stations les plus anciennes dont l'influence humaine déclarée est nulle ou faible. On les essaie en commençant par celles qui ont le plus de lignes de 1970 à 2025 et, à égalité, le plus grand bassin. La première qui a au moins 95 % de jours renseignés est gardée.</li>
<li><strong>De grands cours d'eau</strong> absents du premier choix : bassin d'au moins 14\u00a0000 km², et au moins 90 % de jours renseignés. Si plusieurs stations d'un cours d'eau conviennent, on garde celle au plus grand bassin. Son influence humaine est indiquée, sans être un critère.</li></ul>
<p><strong>Ce panel ne représente pas toutes les rivières de France.</strong> Il favorise les stations anciennes. La Seine n'y est pas. Dans ses deux régions, les stations gardées sont sur le Loing et le Therain. Ses stations à bassin d'au moins 14\u00a0000 km² n'ont pas assez de mesures. En amont, plusieurs ont pourtant une série presque complète.</p>
${panel(stations, lang)}`],
    ["valeurs", "Lire une valeur", `<ul><li><strong>Débit</strong> : moyenne de la journée, en mètres cubes par seconde. La source donne des litres par seconde ; nous divisons par 1 000.</li>
<li><strong>Trou</strong> : pas de mesure publiée. Le trait s'interrompt, rien n'est reconstitué.</li>
<li><strong>Débit nul</strong> : un zéro publié par le producteur. Il a sa propre ligne sur l'échelle logarithmique.</li>
<li><strong>Valeur identique</strong> : signalée à partir de 30 jours de suite au même débit non nul.</li>
<li><strong>Année incomplète</strong> : moins de 350 jours renseignés.</li>
<li><strong>29 février</strong> : une date à part, avec ses propres repères. Il n'existe pas les autres années.</li></ul>
<p>Le producteur qualifie chaque valeur par trois codes, que nous affichons :</p>
<ul><li>statut : brute, corrigée, prévalidée ou validée ;</li><li>méthode : calculée, reconstituée ou expertisée ;</li><li>qualité : bonne, non qualifiée ou douteuse.</li></ul>
<p>Les années récentes peuvent encore être révisées. Le lien partagé garde une empreinte des valeurs : si elles changent, la page le dit.</p>`],
    ["echelles", "Les échelles", `<p>Une rivière peut débiter cinquante fois plus un jour qu'un autre. Le profil utilise donc une échelle logarithmique : chaque graduation multiplie le débit au lieu de l'augmenter. L'échelle linéaire est au choix. Dans la vue de toutes les années, l'intensité suit la racine carrée du débit. Le tableau et le CSV donnent les valeurs exactes.</p>`],
    ["limites", "Ce que ce site ne dit pas", `<ul><li>Pourquoi un débit est bas ou haut. Météo, prélèvements, barrages et changements de mesure ne sont pas séparés.</li><li>Ce que sera le débit demain.</li><li>Quelle rivière va mieux qu'une autre : leurs débits ne se comparent pas directement.</li><li>Ce qu'est un été en Guyane : de juin à septembre, la saison n'y est pas la même.</li></ul>`],
    ["sources", "Sources et crédits", `<p>Hub'Eau, API Hydrométrie, base PHyC, Licence ouverte. Extrait le ${date}. Une vérification est prévue chaque semaine ; après 14 jours sans succès, la page l'indique. Si la nouvelle série d'une station a perdu trop de valeurs, nous gardons sa copie précédente et sa page en donne la date. Les autres stations restent à jour. <a href="https://hubeau.eaufrance.fr/page/api-hydrometrie">Page de la source</a>.</p>
<p>Des archives sont aussi annoncées sur data.gouv.fr. Elles étaient inaccessibles le 31 décembre 2026 : elles n'ont pas servi.</p>
<p>Caractères : <a href="${BASE}fonts/LICENSE-Literata.txt">Literata</a> et <a href="${BASE}fonts/LICENSE-Inter.txt">Inter</a>, licence SIL Open Font 1.1.</p>`],
  ];
  const en: Section[] = [
    ["phrase-lue", "What the sentence says", `<p>For each date, we take the flows of the 15 days around it (7 before, 7 after) over the 30 years of the reference: 450 values at most. Sorted from lowest to highest, they give three marks.</p>
<ul><li><strong>10th percentile</strong>: one value in ten is lower.</li><li><strong>Median</strong>: half of the values are lower.</li><li><strong>90th percentile</strong>: one value in ten is higher.</li></ul>
<p>From the 10th to the 90th percentile, both included, the flow is “within the usual range”. Below the 10th percentile it is low for that date, and nothing more: by construction, this happens about one day in ten.</p>`],
    ["references", "Two periods to compare with", `<p>1991-2020 by default, 1971-2000 as an option. They share ten years, 1991 to 2000. A reference is judged on its least covered date, not on the whole year.</p>
<ul><li>90% of values or more: shown as normal.</li><li>80 to 90%: “Partial reference”, with the percentage.</li><li>Less than 80%: reference disabled. Flows are still shown, without comparison.</li></ul>
${weakReferences(stations, lang)}
<p>The Oyapock has only 84% of the days of 1991-2020, and 74% on its least covered date. This station therefore opens on 1971-2000.</p>`],
    ["stations", "The 26 stations", `<p>They were chosen for long and regular readings. All are flow stations still in service, opened before 1970. From 1970 to 2025, at most 2% of their days fall in a run of 30 days or more at the same non-zero flow. There were two selections:</p>
<ul><li><strong>One station per hydrographic region</strong>, where possible. The region is the first character of the code. We start from the eight oldest stations with no or little declared human influence. We try them starting with those that have the most rows from 1970 to 2025 and, when equal, the largest catchment. The first one with data on at least 95% of days is kept.</li>
<li><strong>Large rivers</strong> missing from the first selection: a catchment of at least 14,000 km², and data on at least 90% of days. If several stations on a river qualify, we keep the one with the largest catchment. Its human influence is stated, but is not a criterion.</li></ul>
<p><strong>This panel does not represent every river in France.</strong> It favours old stations. The Seine is missing. In its two regions, the stations kept are on the Loing and the Therain. Its stations with a catchment of at least 14,000 km² have too few readings. Upstream, several do have an almost complete series.</p>
${panel(stations, lang)}`],
    ["valeurs", "Reading a value", `<ul><li><strong>Flow</strong>: the day's average, in cubic metres per second. The source gives litres per second; we divide by 1,000.</li>
<li><strong>Gap</strong>: no published reading. The line breaks and nothing is filled in.</li>
<li><strong>Zero flow</strong>: a zero published by the producer. It has its own line on the logarithmic scale.</li>
<li><strong>Same value</strong>: flagged from 30 days in a row at the same non-zero flow.</li>
<li><strong>Incomplete year</strong>: fewer than 350 days with data.</li>
<li><strong>29 February</strong>: a date of its own, with its own marks. It does not exist in other years.</li></ul>
<p>The producer rates each value with three codes, which we show:</p>
<ul><li>status: raw, corrected, pre-validated or validated;</li><li>method: computed, reconstituted or expert estimate;</li><li>quality: good, not rated or doubtful.</li></ul>
<p>Recent years may still be revised. A shared link keeps a fingerprint of the values: if they change, the page says so.</p>`],
    ["echelles", "The scales", `<p>A river can carry fifty times more on one day than on another. The profile therefore uses a logarithmic scale: each mark multiplies the flow instead of adding to it. A linear scale is available. In the view of every year, shading follows the square root of the flow. The table and the CSV give exact values.</p>`],
    ["limites", "What this site does not say", `<ul><li>Why a flow is low or high. Weather, water use, dams and changes in measurement are not separated.</li><li>What the flow will be tomorrow.</li><li>Which river is doing better than another: their flows cannot be compared directly.</li><li>What a summer is in French Guiana: June to September is not the same season there.</li></ul>`],
    ["sources", "Sources and credits", `<p>Hub'Eau, Hydrometry API, PHyC database, Open Licence. Extracted on ${date}. A check is planned every week; after 14 days without success, the page says so. If a station's new series has lost too many values, we keep its previous copy and its page gives the date of that copy. The other stations stay up to date. <a href="https://hubeau.eaufrance.fr/page/api-hydrometrie">Source page</a> (in French).</p>
<p>Archives are also listed on data.gouv.fr. They could not be accessed on 31 December 2026 and were not used.</p>
<p>Typefaces: <a href="${BASE}fonts/LICENSE-Literata.txt">Literata</a> and <a href="${BASE}fonts/LICENSE-Inter.txt">Inter</a>, SIL Open Font License 1.1.</p>`],
  ];
  return lang === "fr"
    ? shell(source, lang, "method", "Méthode et limites - Mémoire des rivières", "D'où viennent les débits, comment ils sont comparés et ce que ce site ne dit pas.", page("Méthode et limites", "D'où viennent les débits, comment ils sont comparés, et ce que ce site ne dit pas.", fr))
    : shell(source, lang, "method", "Method and limits - River memory", "Where the flows come from, how they are compared and what this site does not say.", page("Method and limits", "Where the flows come from, how they are compared, and what this site does not say.", en));
}

export const missing = (source: Source): string => shell(source, "fr", "missing", "Page introuvable - Mémoire des rivières", "Cette page n'existe pas.",
  `<div class="text"><h1>Cette page n'existe pas</h1><p class="lead"><a href="${BASE}">Revenir aux rivières</a></p><p lang="en">This page does not exist. <a href="${BASE}en/">Back to the rivers</a></p></div>`);
