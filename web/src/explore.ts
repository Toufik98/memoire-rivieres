/** Fiche d'une station et constats sur le panel : écrits au build, puis à jour des données servies. */
import type { Lang, Meta, Reference, Station } from "./data.ts";
import { longDate, monthName, periodYears, shortName } from "./text.ts";
import { escape } from "./view.ts";

const number = (value: number, lang: Lang, digits = 0) =>
  value.toLocaleString(lang === "fr" ? "fr-FR" : "en-GB", { minimumFractionDigits: digits, maximumFractionDigits: digits });
const share = (value: number, lang: Lang) => `${number(value, lang, 1).replace("-", "−")}${lang === "fr" ? "\u00a0" : ""}%`;
const list = (items: string[], lang: Lang) => new Intl.ListFormat(lang === "fr" ? "fr-FR" : "en-GB", { type: "conjunction" }).format(items);
export const river = (name: string) => escape(shortName(name));

const INFLUENCE = {
  fr: { none: "aucune déclarée", low_flows: "en basses eaux seulement", strong: "forte", high_flows: "en hautes eaux seulement", unknown: "non précisée" },
  en: { none: "none declared", low_flows: "at low flow only", strong: "strong", high_flows: "at high flow only", unknown: "not stated" },
} as const;
export function influence(station: Station, lang: Lang): string {
  const words = INFLUENCE[lang] as Record<string, string>;
  const { local, general } = station.influence;
  return words[general !== "none" ? general : local] ?? words.unknown!;
}
export function gap(station: Station, lang: Lang): string {
  const hole = station.longest_gap;
  if (!hole) return lang === "fr" ? "aucun" : "none";
  const days = `${number(hole.days, lang)}\u00a0${lang === "fr" ? "jour" : "day"}${hole.days > 1 ? "s" : ""}`;
  if (hole.days === 1) return `${days}, ${lang === "fr" ? "le" : "on"} ${longDate(hole.from, lang)}`;
  return lang === "fr" ? `${days}, du ${longDate(hole.from, lang)} au ${longDate(hole.to, lang)}` : `${days}, ${longDate(hole.from, lang)} to ${longDate(hole.to, lang)}`;
}

export function card(station: Station, lang: Lang): string {
  const fr = lang === "fr";
  const [first, last] = periodYears(station.period);
  const rows = [
    [fr ? "Mesures" : "Readings", fr ? `${first} à ${last}, ${station.complete_years} années complètes` : `${first} to ${last}, ${station.complete_years} complete years`],
    [fr ? "Plus long trou" : "Longest gap", gap(station, lang)],
    [fr ? "Mois le plus bas" : "Lowest month", station.low_month ? monthName(station.low_month - 1, lang) : fr ? "inconnu de 1991 à 2020" : "unknown for 1991-2020"],
    [fr ? "Bassin" : "Catchment", `${number(station.basin_km2, lang)}\u00a0km²`],
    [fr ? "Influence humaine" : "Human influence", influence(station, lang)],
  ];
  return `<dl>${rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join("")}</dl>`;
}

/** Les étés restent dans l'ordre des dates : ce n'est pas un classement. */
export function findings(meta: Meta, lang: Lang): string {
  const fr = lang === "fr";
  const { lowest_summers: summers, low_months, reference_change: change } = meta.findings;
  const names = list(summers.years.map((y) => String(y.year)), lang);
  const count = summers.years.length === 4 ? (fr ? "quatre" : "four") : String(summers.years.length);
  const oyapock = summers.excluded.some((s) => s.code === "6020000101");
  const others = list(summers.excluded.filter((s) => s.code !== "6020000101").map((s) => river(s.name)), lang);
  const months = Object.entries(low_months).sort(([a], [b]) => Number(a) - Number(b));
  const guyane = !meta.sample && low_months["11"] === 2;
  const bars = summers.years.map(({ year, percent }) => `<li><span class="when">${year}</span><svg class="bar" aria-hidden="true"><rect class="full" width="100%" height="100%"/><rect class="part" width="${percent}%" height="100%"/><line x1="10%" x2="10%" y1="0" y2="100%"/></svg><span class="share">${share(percent, lang)}</span><button type="button" class="link" data-show-year="${year}">${fr ? "Voir" : "See"} ${year}</button></li>`).join("");
  const parts = [
    `<div class="finding"><h3>${fr
      ? `${names} sont les ${count} étés les plus bas du panel, de ${summers.from_year} à ${summers.to_year}, par rapport à ${summers.reference}.`
      : `${names} are the ${count} lowest summers of the panel, from ${summers.from_year} to ${summers.to_year}, compared with ${summers.reference}.`}</h3>
<ul class="summers">${bars}</ul>
<p>${fr
      ? `Part des jours de juin à septembre sous le 10e centile de leur station, sur ${summers.stations} stations. Le trait marque 10 %. Les étés sont dans l'ordre des dates, sans classement : retirer une seule station suffit parfois à changer leur ordre.`
      : `Share of days from June to September below their station's 10th percentile, over ${summers.stations} stations. The line marks 10%. Summers are in date order, not ranked: removing a single station is sometimes enough to change their order.`}${oyapock ? (fr
      ? ` L'Oyapock n'est pas compté : il n'a que 84 % des jours de 1991-2020.` : ` The Oyapock is left out: it has only 84% of the days of 1991-2020.`) : ""}${others ? (fr
      ? ` Sans assez de mesures de 1991 à 2020, non plus : ${others}.` : ` Also left out, without enough readings in 1991-2020: ${others}.`) : ""}${meta.sample ? "" : fr
      ? " En Guyane, ces quatre mois ne sont pas la même saison." : " In French Guiana, these four months are not the same season."}</p></div>`,
    `<div class="finding"><h3>${fr ? "Les basses eaux n'arrivent pas partout au même moment." : "Low water does not come at the same time everywhere."}</h3>
<p>${fr ? "Mois au débit médian le plus bas, 1991-2020." : "Month with the lowest median flow, 1991-2020."}</p>
<ul class="months">${months.map(([month, n]) => `<li><b>${n}</b> ${fr ? `station${n > 1 ? "s" : ""} en` : `station${n > 1 ? "s" : ""} in`} ${monthName(Number(month) - 1, lang)}${month === "11" && guyane ? (fr ? ", les deux de Guyane" : ", the two in French Guiana") : ""}</li>`).join("")}</ul></div>`,
  ];
  if (change) parts.push(`<div class="finding"><h3>${fr ? "L'époque de comparaison change la réponse." : "The period you compare with changes the answer."}</h3>
<p>${fr
    ? `De juin à septembre, la médiane de 1991-2020 est plus basse que celle de 1971-2000 pour ${change.lower} stations sur ${change.stations}. Écart médian : ${share(change.median_percent, lang)}, de ${share(change.min_percent, lang)} à +${share(change.max_percent, lang)}. Ces chiffres n'en donnent pas la cause.`
    : `From June to September, the 1991-2020 median is lower than the 1971-2000 one at ${change.lower} of ${change.stations} stations. Median difference: ${share(change.median_percent, lang)}, from ${share(change.min_percent, lang)} to +${share(change.max_percent, lang)}. These figures do not give the cause.`}</p>
<p><button type="button" class="link" data-show-reference="${"1971-2000" satisfies Reference}">${fr ? "Comparer à 1971-2000" : "Compare with 1971-2000"}</button></p></div>`);
  return `<h2>${fr ? `Sur ${meta.stations} stations` : `Across ${meta.stations} stations`}</h2><div class="findings">${parts.join("")}</div>`;
}
