import { dateCut, NARROW, profile, type ScaleKind, snapDay, windowStart } from "./chart.ts";
import { type DateCut, exists, type Grid, type Lang, LEAP_DAY, type Meta, monthDay, neighbour, rankOf, type Reference, type Station, type Year } from "./data.ts";
import type { Landscape, Mount, Selection, Viewpoint } from "./landscape.ts";
import { decode, encode, type Tab } from "./link.ts";
import { cubic, dayName, longDate, periodYears, shortName, TEXT } from "./text.ts";
import * as explore from "./explore.ts";
import * as view from "./view.ts";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const lang = document.documentElement.lang as Lang;
const t = TEXT[lang];
const API = new URL("../api/v1/", import.meta.url);
const wide = matchMedia("(min-width: 64rem)");
const controls = { station: $<HTMLSelectElement>("station"), year: $<HTMLInputElement>("annee"), date: $<HTMLInputElement>("jour"), cursor: $<HTMLInputElement>("curseur") };

const embedded = JSON.parse($("premier").textContent!) as { year: Year; name: string };
const state = {
  station: embedded.year.station, year: embedded.year.year, day: 227, reference: "1991-2020" as Reference,
  tab: "profile" as Tab, scale: "log" as ScaleKind, viewpoint: "front" as Viewpoint, whole: false,
};
type Choice = Pick<typeof state, "station" | "year" | "day" | "reference" | "tab">;
const choice = (): Choice => ({ station: state.station, year: state.year, day: state.day, reference: state.reference, tab: state.tab });
const first = choice();
/** Dernière sélection demandée, peut-être pas encore arrivée : un nouveau pas part d'elle, jamais de l'ancienne. */
let target = first;
/** Données affichées : toujours une réponse entière, jamais le mélange de deux sélections. */
let shown: { year: Year; cut: DateCut | null } = { year: embedded.year, cut: null };
let stations: Station[] = [];
let meta: Meta | null = null;
let grid: Grid | null = null;
/** Année du lien ouvert et empreinte de ses valeurs. */
let promised: { station: string; year: number; revision: string } | null = null;
let notice = "";
/** Une réponse est attendue ; « start » : la page s'ouvre. */
let awaited: "start" | "selection" | null = null;
/** Volets de tableau ouverts, ou que le clic en cours ouvre. */
const panels = new Set<string>();

class Refused extends Error {
  detail: { code?: string; from?: string; to?: string };
  constructor(detail: Refused["detail"]) { super(detail.code); this.detail = detail; }
}
const kept = new Map<string, Promise<unknown>>();
function get<T>(path: string): Promise<T> {
  let found = kept.get(path) as Promise<T> | undefined;
  if (!found) {
    found = fetch(new URL(path, API), { signal: AbortSignal.timeout(20_000) }).then(async (response) => {
      if (response.ok) return await response.json() as T;
      throw new Refused((await response.json().catch(() => ({})) as { detail?: Refused["detail"] }).detail ?? {});
    });
    found.catch(() => kept.delete(path));
    kept.set(path, found);
    if (kept.size > 60) kept.delete(kept.keys().next().value!);
  }
  return found;
}

const station = () => stations.find((s) => s.code === state.station);
const name = () => station()?.name ?? (state.station === embedded.year.station ? embedded.name : `Station ${state.station}`);
const holds = (year: Year, want: Choice) => year.station === want.station && year.year === want.year && `${year.reference.from}-${year.reference.to}` === want.reference;
/** Faux tant que les données demandées ne sont pas là : la page ne montre alors ni une autre rivière, ni une autre année. */
const ready = () => holds(shown.year, state) && exists(state.year, state.day);

// ------------------------------------------------------------------ affichage
/** L'adresse désigne-t-elle déjà cette sélection ? */
function addressed(): boolean {
  const address = decode(location.search);
  return address !== null && address !== "broken" && address.station === state.station && address.year === state.year && address.day === state.day;
}
/** Un mot à la place de chiffres. La hauteur reste, pour que les commandes ne bougent pas sous le doigt. */
function say(id: string, why: string, hold = true): void {
  const place = $(id);
  place.style.minHeight = hold ? place.style.minHeight || `${place.offsetHeight}px` : "";
  if (id === "phrase") place.textContent = why;
  else place.innerHTML = `<p class="exact none">${view.escape(why)}</p>`;
}
/** Sans débit à montrer : quelle rivière, quelle date, et pourquoi. */
function explain(): void {
  const river = shortName(name()), date = `${dayName(state.day, lang)} ${state.year}`;
  const known = exists(state.year, state.day);
  const why = !known ? t.noDate(river, date) : awaited ? t.loadingDay(river, date) : t.unread(river, date);
  for (const id of ["phrase", "lecture", "date-dessin"]) say(id, why, known);
  $("paysage-valeur").textContent = "";
}
let announcement = 0;
function render(announce = false): void {
  const { year } = shown;
  const date = monthDay(state.day);
  const day = ready() ? view.dayOf(year, date)! : null;
  document.body.toggleAttribute("data-unread", !day);
  if (day) {
    for (const id of ["phrase", "lecture"]) $(id).style.minHeight = "";
    $("phrase").innerHTML = view.answer(name(), day, state.reference, lang);
    $("lecture").innerHTML = view.reading(year, day, state.reference, lang);
    $("profil-dessin").innerHTML = profile(year, state.day, state.scale, lang);
    // Même jour, même réponse que la phrase : cette valeur ne dépend pas du chargement du paysage.
    $("paysage-valeur").textContent = `${longDate(day.date, lang)}${lang === "fr" ? "\u00a0" : ""}: ${day.m3s === null ? t.gap : cubic(day.m3s, lang, true)}`;
    const cut = shownCut();
    if (cut || !(wide.matches || state.tab === "date")) {
      $("date-dessin").style.minHeight = "";
      $("date-dessin").innerHTML = cut ? dateCut(cut, state.year, state.scale, lang, periodYears(cut.period)) : "";
    } else {
      // Le débit du jour est déjà là ; il ne manque que les autres années.
      const river = shortName(name()), dated = dayName(state.day, lang);
      say("date-dessin", awaited ? t.loadingDay(river, `${dated} ${state.year}`) : t.unreadDate(river, dated));
    }
  } else explain();
  tables();

  controls.year.value = String(state.year);
  controls.date.value = `${state.year}-${date}`;
  if (!stations.length && controls.station.value !== state.station) controls.station.innerHTML = `<option value="${state.station}">${state.station}</option>`;
  controls.station.value = state.station;
  for (const input of document.querySelectorAll<HTMLInputElement>("[name=reference]")) {
    const known = station()?.references[input.value as Reference];
    input.checked = input.value === state.reference;
    input.disabled = known?.status === "disabled";
    $(`raison-${input.value}`).textContent = input.disabled ? t.noReference(input.value) : "";
  }
  const start = state.whole || wide.matches ? 0 : windowStart(state.day);
  if (document.activeElement !== controls.cursor || !dragging) {
    controls.cursor.min = String(start);
    controls.cursor.max = String(start + (state.whole || wide.matches ? 365 : NARROW - 1));
  }
  controls.cursor.value = String(state.day);
  controls.cursor.setAttribute("aria-valuetext", $("phrase").textContent!);
  document.body.dataset.range = state.whole ? "whole" : "near";
  document.body.dataset.tab = state.tab;
  for (const tab of document.querySelectorAll<HTMLElement>("[role=tab]")) {
    const on = tab.dataset.tab === state.tab;
    tab.setAttribute("aria-selected", String(on));
    tab.tabIndex = on ? 0 : -1;
  }
  $("fraicheur").textContent = [meta?.stale ? t.stale(longDate(meta.checked_at, lang)) : "", meta?.sample ? t.sample : ""].filter(Boolean).join(" ");
  $("etat").innerHTML = notice;
  const known = station();
  if (known) $("fiche").innerHTML = explore.card(known, lang);
  else if (!day) $("fiche").replaceChildren();
  if (meta) $("extrait").textContent = longDate(meta.checked_at, lang);
  $<HTMLAnchorElement>("csv").href = new URL(`stations/${state.station}/export.csv`, API).href;
  const query = encode({ ...state, revision: null }, date);
  // Un lien pas encore lu garde son adresse, empreinte comprise : la recharger redemande la même chose.
  const keep = !day && (!meta || addressed());
  if (meta && !keep) history.replaceState(null, "", location.pathname + query);
  $<HTMLAnchorElement>("langue").search = keep ? location.search : query;
  if (announce) {
    clearTimeout(announcement);
    announcement = window.setTimeout(() => { $("annonce").textContent = $("phrase").textContent; }, 500);
  }
}
function tables(): void {
  if (panels.has("tableau-annee")) $("table-annee").innerHTML = !ready() ? `<p>${awaited ? t.loading : notice}</p>` : view.yearTable(shown.year, `${state.year}-${monthDay(state.day)}`, lang);
  dateTable();
}
/** La coupe de la date affichée, jamais celle d'une autre rivière. */
const shownCut = () => (ready() && shown.cut?.date === monthDay(state.day) ? shown.cut : null);
/** Sans données, le volet dit qu'il charge, ou pourquoi il n'a rien. */
function dateTable(): void {
  if (!panels.has("tableau-date")) return;
  const cut = shownCut();
  $("table-date").innerHTML = cut ? view.dateTable(cut, state.year, lang) : `<p>${awaited ? t.loading : notice}</p>`;
}

// ------------------------------------------------------------------ sélection
const PATIENCE = 300;
/** Début de l'attente en cours : des pas rapides ne la prolongent pas. */
let since = 0;
/** Dernière sélection affichée en entier. */
let settled: Choice | null = null;
let turn = 0;
const button = (action: string, label: string) => ` <button type="button" class="link" data-action="${action}">${label}</button>`;
/**
 * Réponse rapide : tout change ensemble, sans clignoter. Au-delà de PATIENCE, ou dès le choix d'une autre rivière,
 * la page passe à la sélection demandée, sans aucun chiffre de l'ancienne ; un échec l'y laisse, avec « Réessayer ».
 * Rend vrai si la sélection est affichée.
 */
async function select(change: Partial<Choice>, announce = true): Promise<boolean> {
  const mine = ++turn;
  const next = { ...target, ...change };
  const other = stations.find((s) => s.code === next.station);
  if (other && change.station && change.station !== target.station && !change.year) {
    const [from, to] = periodYears(other.period);
    next.year = Math.min(Math.max(next.year, from), to);
  }
  if (other && other.code !== shown.year.station && !change.reference && other.references[next.reference].status === "disabled") next.reference = other.default_reference;
  target = next;
  // Sans la liste des stations, les commandes sont fermées : « Réessayer » doit rester.
  if (meta) notice = "";
  since ||= performance.now();
  const left = since + PATIENCE - performance.now();
  const now = next.station !== state.station || !ready() || left <= 0;
  if (now) Object.assign(state, next);
  if (!exists(next.year, next.day)) {
    target = choice();
    leap = next;
    awaited = null;
    since = 0;
    document.body.removeAttribute("aria-busy");
    notice = t.noLeapDay(next.year) + button("february28", t.seeFebruary28);
    if (!ready()) blank("absent");
    render();
    return false;
  }
  document.body.setAttribute("aria-busy", "true");
  awaited = "selection";
  const move = () => {
    if (mine !== turn) return;
    Object.assign(state, next);
    follow("loading");
    render(announce);
  };
  if (now) move();
  else if (!shownCut()) dateTable();
  const late = now ? 0 : setTimeout(move, left);
  try {
    const ref = `ref=${next.reference}`;
    const cutNeeded = wide.matches || next.tab === "date" || panels.has("tableau-date");
    const [year, cut] = await Promise.all([
      holds(shown.year, next) ? shown.year : get<Year>(`stations/${next.station}/years/${next.year}?${ref}`),
      cutNeeded ? get<DateCut>(`stations/${next.station}/dates/${monthDay(next.day)}?${ref}`) : null,
    ]);
    if (mine !== turn) return false;
    awaited = null;
    since = 0;
    if (promised && promised.station === year.station && promised.year === year.year && promised.revision !== year.revision) notice = t.revised;
    promised = null;
    shown = { year, cut };
    Object.assign(state, next);
    settled = choice();
    render(announce);
    void landscape();
    return true;
  } catch (error) {
    if (mine !== turn) return false;
    awaited = null;
    since = 0;
    retry = () => (meta ? select(next, announce) : start());
    const detail = error instanceof Refused ? error.detail : {};
    if (detail.code === "no_data_in_year") {
      const [from, to] = periodYears({ from: detail.from!, to: detail.to! });
      // Même rivière : retour à la dernière sélection lue. Un lien, ou une autre rivière, s'ouvre sur l'année la plus proche.
      if (ready()) target = choice();
      else if (!await select(settled?.station === next.station ? { ...settled, tab: next.tab } : { ...next, year: Math.min(Math.max(next.year, from), to) }, announce)) return false;
      notice = t.noYear(next.year, longDate(detail.from!, lang), longDate(detail.to!, lang));
    } else if (detail.code === "unknown_station" || detail.code === "site_code") {
      notice = detail.code === "site_code" ? t.siteCode(next.station) : t.unknownStation(next.station);
      Object.assign(state, first);
      target = first;
      promised = null;
      void landscape();
    } else {
      Object.assign(state, next);
      const dated = dayName(state.day, lang);
      // Une autre rivière est nommée par la phrase ; sinon, c'est cette date qui manque.
      notice = (ready() ? t.errorDate(dated) : settled?.station === next.station ? t.errorDay(`${dated} ${state.year}`) : t.error) + button("retry", t.retry);
      target = choice();
      follow("failed");
    }
    render();
    return false;
  } finally {
    clearTimeout(late);
    if (mine === turn) document.body.removeAttribute("aria-busy");
  }
}
let retry: () => Promise<unknown> = () => start();
let leap: Partial<Choice> = {};

// ------------------------------------------------------------------ paysage
let scene: Landscape | null = null;
let solid = false;
let failed = false;
let opening = false;
const selection = (): Selection => ({ year: state.year, day: state.day, reference: state.reference });
const still = matchMedia("(prefers-reduced-motion: reduce)");
/** Pendant l'attente, après un échec ou pour une date qui n'existe pas, rien n'est dessiné : ni l'ancienne rivière, ni des hachures, réservées aux absences. */
function blank(kind: "loading" | "failed" | "absent"): void {
  $("cadre").dataset.wait = kind;
  $("paysage-etat").innerHTML = kind === "loading" ? t.landscapeLoading : kind === "absent" ? notice : t.landscapeError + button("landscape", t.retry);
}

/** Le paysage a déjà toutes les années de cette rivière : il suit sans attendre le reste. */
const covered = () => grid?.station === state.station && state.year >= grid.first_year && state.year <= grid.last_year && exists(state.year, state.day);
function follow(kind: "loading" | "failed"): void {
  if (ready() || covered()) void landscape();
  else blank(kind);
}

/** Ouvre ou met à jour le paysage. Le module 3D n'est demandé que si l'onglet est visible, une fois le profil affiché. */
async function landscape(): Promise<void> {
  if ((!wide.matches && state.tab !== "landscape") || !(ready() || covered())) return;
  const code = state.station;
  if (grid?.station !== code) {
    grid = null;
    blank("loading");
    try {
      const found = await get<Grid>(`stations/${code}/landscape`);
      if (code !== state.station) return;
      grid = found;
    } catch {
      if (code === state.station) blank("failed");
      return;
    }
  }
  if (!scene) {
    if (opening) return;
    opening = true;
    try {
      await openScene(grid);
    } catch {
      return blank("failed");
    } finally {
      opening = false;
    }
  }
  // La rivière a pu changer pendant l'ouverture : sa propre demande a écrit où elle en est.
  if (!scene || !grid || grid.station !== state.station) return;
  delete $("cadre").dataset.wait;
  $("paysage-etat").textContent = failed ? t.no3d : "";
  scene.update({ grid, selection: selection(), viewpoint: state.viewpoint });
}
async function openScene(grid: Grid): Promise<void> {
  const options = { grid, selection: selection(), viewpoint: state.viewpoint, lang, reducedMotion: still.matches,
    onSelect: (chosen: Selection) => { void select({ year: chosen.year, day: chosen.day }); }, onLost: () => { failed = true; close(); void landscape(); } };
  let mount: Mount | null = null;
  if (!failed) {
    try {
      ({ mount } = await import("./landscape3d.js") as { mount: Mount | null });
      if (mount) scene = await mount($("scene"), options);
      failed = mount !== null && scene === null;
    } catch {
      failed = true;
    }
  }
  solid = scene !== null;
  if (!scene) {
    $("scene").replaceChildren();
    scene = await (await import("./topview.js")).mount($("scene"), options);
  }
  $("points-de-vue").hidden = !solid;
  $("paysage").dataset.kind = solid ? "3d" : "2d";
}
function close(): void {
  scene?.destroy();
  scene = null;
}
still.addEventListener("change", () => { close(); void landscape(); });

// ------------------------------------------------------------------ commandes
controls.station.addEventListener("change", () => void select({ station: controls.station.value }));
controls.year.addEventListener("change", () => {
  const year = Number(controls.year.value);
  if (Number.isInteger(year) && year > 1800 && year < 2200) void select({ year });
  else render();
});
controls.date.addEventListener("change", () => {
  const day = rankOf(controls.date.value);
  if (day !== null) void select({ year: Number(controls.date.value.slice(0, 4)), day });
});
const stepYear = (step: 1 | -1, day = target.day) => {
  const year = target.year + step;
  const period = stations.find((s) => s.code === target.station)?.period;
  // Clics plus rapides que le réseau : ils s'arrêtent au bout de la série, sans perdre ceux d'avant.
  if (awaited && period && (year < periodYears(period)[0] || year > periodYears(period)[1])) return;
  void select({ year, day });
};
const stepDay = (step: 1 | -1) => {
  const next = neighbour(target.year, target.day, step);
  if (next === null) stepYear(step, step > 0 ? 0 : 365);
  else void select({ day: next });
};
let dragging = false;
controls.cursor.addEventListener("pointerdown", () => { dragging = true; });
addEventListener("pointerup", () => { if (dragging) { dragging = false; render(); } });
controls.cursor.addEventListener("input", () => void select({ day: snapDay(state.year, Number(controls.cursor.value)) }));
controls.cursor.addEventListener("keydown", (event) => {
  const step = ({ ArrowLeft: -1, ArrowRight: 1 } as const)[event.key as "ArrowLeft"];
  if (!step) return;
  event.preventDefault();
  stepDay(step);
});
$("scene").addEventListener("keydown", (event) => {
  const act = { ArrowLeft: () => stepDay(-1), ArrowRight: () => stepDay(1), ArrowUp: () => stepYear(-1), ArrowDown: () => stepYear(1) }[event.key];
  if (!act) return;
  event.preventDefault();
  act();
});
for (const input of document.querySelectorAll<HTMLInputElement>("[name=reference]"))
  input.addEventListener("change", () => void select({ reference: input.value as Reference }));
for (const input of document.querySelectorAll<HTMLInputElement>("[name=echelle]"))
  input.addEventListener("change", () => { state.scale = input.value as ScaleKind; render(); });
function openPanel(id: string): void {
  if (panels.has(id)) return;
  panels.add(id);
  // Une sélection en route est redemandée avec la date en plus ; au départ, start s'en charge.
  if (id === "tableau-date" && !shownCut() && awaited !== "start") void select({});
  else tables();
}
for (const id of ["tableau-annee", "tableau-date"]) {
  const details = $<HTMLDetailsElement>(id);
  // Écrit dès le clic : « toggle » n'arrive qu'après l'ouverture, qui montrerait un volet vide. Il reste utile aux autres façons d'ouvrir.
  details.querySelector("summary")!.addEventListener("click", () => { if (!details.open) openPanel(id); });
  details.addEventListener("toggle", () => { if (details.open) openPanel(id); else panels.delete(id); });
}

function openTab(tab: Tab): void { void select({ tab }, false); }
for (const tab of document.querySelectorAll<HTMLElement>("[role=tab]")) {
  tab.addEventListener("click", () => openTab(tab.dataset.tab as Tab));
  tab.addEventListener("keydown", (event) => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (!step) return;
    const all = [...document.querySelectorAll<HTMLElement>("[role=tab]")];
    const next = all[(all.indexOf(tab) + step + all.length) % all.length]!;
    next.focus();
    openTab(next.dataset.tab as Tab);
  });
}
wide.addEventListener("change", () => void select({}, false));

document.addEventListener("click", (event) => {
  const target = (event.target as Element).closest<HTMLElement>("[data-action],[data-step],[data-viewpoint],[data-show-year],[data-show-reference]");
  if (!target) return;
  const { action, step, viewpoint, showYear, showReference } = target.dataset;
  if (showYear || showReference) {
    void select(showYear ? { year: Number(showYear) } : { reference: showReference as Reference });
    $("contenu").scrollIntoView({ behavior: still.matches ? "auto" : "smooth" });
  }
  if (step === "day-1") stepDay(-1);
  if (step === "day+1") stepDay(1);
  if (step === "year-1") stepYear(-1);
  if (step === "year+1") stepYear(1);
  if (action === "retry") void retry();
  if (action === "landscape") void (ready() && meta ? landscape() : retry());
  if (action === "february28") void select({ ...leap, day: LEAP_DAY - 1 });
  if (action === "range") {
    state.whole = !state.whole;
    target.setAttribute("aria-pressed", String(state.whole));
    render();
  }
  if (viewpoint) {
    state.viewpoint = viewpoint as Viewpoint;
    for (const other of document.querySelectorAll("[data-viewpoint]")) other.setAttribute("aria-pressed", String(other === target));
    void landscape();
  }
});
$("copier").addEventListener("click", async () => {
  const url = location.origin + location.pathname + encode({ ...state, revision: ready() ? shown.year.revision : null }, monthDay(state.day));
  const field = $<HTMLInputElement>("lien");
  try {
    await navigator.clipboard.writeText(url);
    $("lien-etat").textContent = t.copied;
    field.hidden = true;
  } catch {
    $("lien-etat").textContent = t.copyByHand;
    field.hidden = false;
    field.value = url;
    field.select();
  }
});

// ------------------------------------------------------------------ impression
/** Les étiquettes du relief sont posées au pixel près : la scène garde sa taille d'écran, puis tout est réduit ensemble. */
const PAPER = 680;
addEventListener("beforeprint", () => {
  const host = $("scene"), { offsetWidth: width, offsetHeight: height } = host;
  if (!width) return;
  const scale = Math.min(1, PAPER / width);
  Object.assign(host.style, { width: `${width}px`, height: `${height}px`, transform: `scale(${scale})`, transformOrigin: "0 0" });
  Object.assign($("cadre").style, { width: `${width * scale}px`, height: `${height * scale}px` });
});
addEventListener("afterprint", () => {
  for (const node of [$("scene"), $("cadre")]) Object.assign(node.style, { width: "", height: "", transform: "", transformOrigin: "" });
});

// ------------------------------------------------------------------ départ
const link = decode(location.search);
if (link && link !== "broken") {
  Object.assign(state, { station: link.station, year: link.year, day: link.day, tab: link.tab, reference: link.reference ?? state.reference });
  target = choice();
  if (link.revision) promised = { station: link.station, year: link.year, revision: link.revision };
}
async function start(): Promise<void> {
  awaited = "start";
  notice = "";
  blank("loading");
  if (link) render();
  else dateTable();
  try {
    const found = await Promise.all([get<Meta>("meta"), get<Station[]>("stations")]);
    [meta, stations] = found;
    $("constats").innerHTML = explore.findings(meta, lang);
    controls.station.innerHTML = view.stationOptions(stations, state.station);
  } catch {
    awaited = null;
    notice = t.error + button("retry", t.retry);
    retry = start;
    blank("failed");
    return render();
  }
  for (const fieldset of document.querySelectorAll("fieldset")) fieldset.disabled = false;
  await select(link && link !== "broken" && link.reference ? { reference: state.reference } : {}, false);
  if (link === "broken") {
    notice = t.broken;
    render();
  }
}
void start();
