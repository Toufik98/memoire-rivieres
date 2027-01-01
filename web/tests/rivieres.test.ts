import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { home, method, missing, type Source } from "../pages.ts";
import { dateCut, profile, scale, snapDay } from "../src/chart.ts";
import { type DateCut, exists, monthDay, neighbour, rankOf, type Year } from "../src/data.ts";
import { findings } from "../src/explore.ts";
import { decode, encode } from "../src/link.ts";
import { flow, freshness } from "../src/text.ts";
import * as view from "../src/view.ts";

const read = (name: string) => JSON.parse(readFileSync(new URL(`../reference/${name}.json`, import.meta.url), "utf8"));
const source: Source = { year: read("doubs-2022"), meta: read("meta"), stations: read("stations") };
const doubs = source.year;
const text = (html: string) => html.replace(/<(script|style)[\s\S]*?<\/\1>/g, " ").replace(/<\/?(?:b|em|a|span|strong)\b[^>]*>/g, "").replace(/<[^>]+>/g, " ").replace(/[\s\u00a0\u202f]+/g, " ").trim();
/** Même année, avec d'autres valeurs. */
const changed = (change: Partial<Year>, days: Record<string, object> = {}): Year =>
  ({ ...doubs, ...change, days: doubs.days.map((d) => ({ ...d, ...days[d.date.slice(5)] })) });
const path = (html: string, name: string) => new RegExp(`class="${name}" d="([^"]*)"`).exec(html)![1]!;

test("calendrier : rangs, 29 février et bouts d'année", () => {
  for (const [date, rank] of [["01-01", 0], ["02-28", 58], ["02-29", 59], ["03-01", 60], ["08-15", 227], ["12-31", 365]] as const) {
    assert.equal(rankOf(date), rank);
    assert.equal(monthDay(rank), date);
  }
  for (const wrong of ["02-30", "13-01", "00-10", "4-1", ""]) assert.equal(rankOf(wrong), null);
  assert.deepEqual([exists(2020, 59), exists(2022, 59), exists(1900, 59), exists(2000, 59)], [true, false, false, true]);
  assert.deepEqual([neighbour(2022, 58, 1), neighbour(2022, 60, -1), neighbour(2020, 58, 1), neighbour(2022, 365, 1)], [60, 58, 59, null]);
  assert.equal(snapDay(2022, 59.2), 58);
});

test("B1, la première réponse est dans le HTML, en français et en anglais", () => {
  assert.match(text(home(source, "fr")), /Le 15 août 2022, le Doubs à Besançon débitait 8,69 m³\/s : sous le 10e centile de 1991-2020 pour cette date \(12,00\)\. Médiane : 22,43\./);
  assert.match(text(home(source, "en")), /On 15 August 2022, the Doubs at Besançon carried 8\.69 m³\/s: below the 10th percentile of 1991-2020 for this date \(12\.00\)\. Median: 22\.43\./);
});

test("B4 et formats : valeur exacte et valeur de lecture", () => {
  assert.equal(flow(257, "fr"), "257,0");
  assert.equal(flow(0.04, "fr"), "0,040");
  assert.equal(flow(8.688, "en", true), "8.688");
  assert.equal(flow(0, "fr"), "0,00");
});

test("B8, un trou coupe le trait sans zéro ni raccord ; le 29 février absent ne le coupe pas", () => {
  const whole = profile(doubs, 227, "log", "fr");
  assert.equal(path(whole, "year").match(/M/g)!.length, 1);
  assert.equal(path(whole, "hole"), "");
  const broken = profile(changed({}, { "08-14": { m3s: null }, "08-16": { m3s: null } }), 227, "log", "fr");
  assert.equal(path(broken, "year").match(/M/g)!.length, 3);
  assert.equal(path(broken, "hole").match(/M/g)!.length, 2);
  // Avant le début de la série, ce n'est pas un trou.
  const late = profile(changed({ period: { from: "2022-08-20", to: "2026-12-30" } }, { "08-14": { m3s: null } }), 227, "log", "fr");
  assert.equal(path(late, "hole"), "");
});

test("échelles : zéro sur sa ligne en logarithme, à sa place en linéaire", () => {
  const log = scale("log", [0, 1, 100, null]);
  assert.ok(log.zero !== null && log.y(0) === log.zero && log.y(1) < log.zero && log.y(100) < log.y(1));
  assert.equal(scale("log", [1, 100]).zero, null);
  assert.equal(scale("linear", [0, 100]).y(0), 1000);
});

test("coupe date : un point par valeur, une bande par trou, référence désactivée sans repère", () => {
  const codes = { status: null, method: null, quality: null, class: null };
  const cut: DateCut = { station: "X", date: "08-15", period: { from: "2000-01-01", to: "2005-12-31" }, reference: { ...doubs.reference, status: "disabled" }, thresholds: null,
    years: [5, null, null, 0, 7, 9].map((m3s, i) => ({ year: 2000 + i, m3s, ...codes })) };
  const html = dateCut(cut, 2005, "log", "fr", [2000, 2005]);
  assert.equal(html.match(/class="dot"/g)!.length, 6, "trois points dans chacun des deux dessins");
  assert.equal(html.match(/class="hole"/g)!.length, 2);
  assert.doesNotMatch(html, /class="median"|hill/);
});

test("réserves du jour : qualité, zéro, palier, référence partielle, validation", () => {
  const notes = (year: Year, date = "08-15") => text(view.reading(year, view.dayOf(year, date)!, "1991-2020", "fr"));
  assert.match(notes(changed({}, { "08-15": { quality: "doubtful" } })), /Mesure qualifiée de douteuse par le producteur/);
  assert.match(notes(changed({}, { "08-15": { m3s: 0 } })), /Débit nul publié/);
  assert.match(notes(changed({}, { "08-15": { m3s: null, class: null } })), /Pas de mesure publiée\. Ce n'est pas un débit nul\./);
  assert.match(notes(changed({ reference: { ...doubs.reference, status: "partial", min_percent: 86 } })), /Référence partielle : au moins 86 % des valeurs/);
  const summary = (change: object) => changed({ summary: { ...doubs.summary, ...change } });
  assert.match(notes(summary({ flat_runs: [{ from: "2022-08-01", to: "2022-09-04", days: 35, m3s: 2 }] })), /Valeur identique pendant 35 jours/);
  assert.match(notes(summary({ complete: false, in_progress: true, filled: 364, revisable: true, unvalidated_days: 300 })), /Année en cours : 364 jours renseignés\s*Données encore révisables$/);
  assert.match(notes(summary({ unvalidated_days: 1 })), /1 jour non encore validé par le producteur$/);
  assert.match(notes(summary({ complete: false, filled: 0 })), /Année incomplète : 0 jour renseigné/);
  assert.doesNotMatch(notes(doubs), /révisables|validés/);
});

test("B16, le lien se relit à l'identique ; un lien abîmé est signalé", () => {
  const shared = { station: "U251201001", year: 2022, day: 227, reference: "1971-2000", tab: "date", revision: "43961e6abc7f" } as const;
  assert.deepEqual(decode(encode(shared, "08-15")), shared);
  assert.equal(decode(""), null);
  for (const wrong of ["?s=U251201001", "?s=U251201001&y=2022&d=02-30", "?s=<b>&y=2022&d=08-15", "?s=U251201001&y=2022&d=08-15&ref=1900-1930", "?s=U251201001&y=2022&d=08-15&v=autre", "?s=U251201001&y=2022&d=08-15&snap=%22"])
    assert.equal(decode(wrong), "broken", wrong);
  // Lien entier, année ou station absente du site : c'est la réponse de l'API qui dit pourquoi.
  for (const [search, station, year] of [["?s=U251201001&y=1850&d=08-15", "U251201001", 1850], ["?s=K4180010&y=2022&d=08-15", "K4180010", 2022]] as const) {
    const found = decode(search);
    assert.ok(found && found !== "broken");
    assert.deepEqual([found.station, found.year], [station, year]);
  }
  assert.equal(decode("?s=U25120100&y=20222&d=08-15"), "broken");
  assert.equal(decode("?s=U25120100&y=2022&d=08-15"), "broken");
});

test("constats : étés dans l'ordre des dates, toujours avec leur référence", () => {
  const html = text(findings(source.meta, "fr"));
  assert.match(html, /1976, 1990, 2003 et 2022 sont les quatre étés les plus bas du panel, de 1970 à 2025, par rapport à 1991-2020/);
  assert.match(html, /25 stations/);
  assert.match(html, /L'Oyapock n'est pas compté : il n'a que 84 % des jours de 1991-2020/);
  assert.match(html, /11 stations en août 13 stations en septembre 2 stations en novembre, les deux de Guyane/);
  assert.doesNotMatch(html, /non plus/);
  const { lowest_summers } = source.meta.findings;
  const more = { ...source.meta, findings: { ...source.meta.findings, lowest_summers: { ...lowest_summers, excluded: [...lowest_summers.excluded, { code: "N300161010", name: "Le Lay à Mareuil - Pont", reason: "reference_disabled" }] } } };
  assert.match(text(findings(more, "fr")), /Sans assez de mesures de 1991 à 2020, non plus : Le Lay à Mareuil\./);
  assert.match(text(findings(more, "en")), /Also left out, without enough readings in 1991-2020: Le Lay à Mareuil\./);
});

test("méthode : tous les critères du choix des stations, et la vraie raison de l'absence de la Seine", () => {
  const section = (lang: "fr" | "en") => text(/<section id="stations">([\s\S]*?)<div class="scroll"/.exec(method(source, lang))![1]!);
  // Mêmes seuils que choisir_panel, dans analyse/explorer.py.
  for (const words of ["en service, ouvertes avant 1970", "au plus 2 % de leurs jours", "au moins 30 jours au même débit non nul", "huit stations les plus anciennes", "nulle ou faible", "au moins 95 % de jours", "au moins 14 000 km²", "au moins 90 % de jours", "sur le Loing et le Therain"]) assert.ok(section("fr").includes(words), words);
  for (const words of ["still in service, opened before 1970", "at most 2% of their days", "30 days or more at the same non-zero flow", "eight oldest stations", "no or little declared human influence", "at least 95% of days", "at least 14,000 km²", "at least 90% of days", "on the Loing and the Therain"]) assert.ok(section("en").includes(words), words);
  assert.doesNotMatch(section("fr") + section("en"), /aucune de ses stations|none of its stations/);
  // Les stations citées sont bien dans le panel, et la Seine n'y est pas.
  for (const code of ["F439000101", "H774202001"]) assert.ok(source.stations.some((s) => s.code === code), code);
  assert.ok(!source.stations.some((s) => s.name.startsWith("La Seine")));
});

test("station en retard : elle seule garde sa date, et elle le dit", () => {
  const [lay, moselle] = ["N300161010", "A443064001"];
  const meta = { ...source.meta, checked_at: "2027-01-15T11:00:00Z", stale: false, sample: false, refused_stations: [{ code: lay, checked_at: "2027-01-01T11:00:00Z" }] };
  assert.deepEqual(freshness(meta, moselle, "fr"), { date: "15 janvier 2027", note: "" });
  assert.deepEqual(freshness(meta, lay, "fr"), { date: "1er janvier 2027", note: "Données extraites le 1er janvier 2027. Depuis, le producteur a publié une série incomplète pour cette station." });
  assert.deepEqual(freshness(meta, lay, "en"), { date: "1 January 2027", note: "Data extracted on 1 January 2027. Since then, the producer has published an incomplete series for this station." });
  // Arrêt des imports : toutes les stations le disent, et la station en retard garde en plus sa propre date.
  const stopped = { ...meta, stale: true };
  assert.deepEqual(freshness(stopped, moselle, "fr"), { date: "15 janvier 2027", note: "Dernière vérification réussie le 15 janvier 2027." });
  assert.match(freshness(stopped, lay, "fr").note, /^Dernière vérification réussie le 15 janvier 2027\. Données extraites le 1er janvier 2027\. /);
  // API 1.0.2, sans la liste.
  const { refused_stations: _, ...old } = meta;
  assert.deepEqual(freshness(old, lay, "fr"), { date: "15 janvier 2027", note: "" });
});

test("méthode : la règle d'une station en retard, en français et en anglais", () => {
  assert.match(text(method(source, "fr")), /Si la nouvelle série d'une station a perdu trop de valeurs, nous gardons sa copie précédente et sa page en donne la date\. Les autres stations restent à jour\./);
  assert.match(text(method(source, "en")), /If a station's new series has lost too many values, we keep its previous copy and its page gives the date of that copy\. The other stations stay up to date\./);
});

test("B10, vocabulaire de toutes les pages", () => {
  for (const html of [home(source, "fr"), home(source, "en"), method(source, "fr"), method(source, "en"), missing(source)]) {
    const words = text(html).replace("Ce site décrit le passé : ni alerte, ni prévision. Risque de crue : consultez Vigicrues.", "").replace("This site describes the past: no alerts, no forecasts. For flood risk, see Vigicrues.", "");
    assert.doesNotMatch(words, /\brecord|jamais vu|le plus bas de|sécheresse|drought|alerte|\balerts?\b|climat|\bcrues?\b|flood|les rivières françaises|supprimées/i);
    assert.doesNotMatch(words, /undefined|NaN|\[object/);
    assert.doesNotMatch(html, / style="/, "la CSP refuse les styles écrits dans le HTML");
  }
});
