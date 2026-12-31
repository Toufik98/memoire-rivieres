import { dateCut, NARROW, profile, type ScaleKind, snapDay, windowStart } from "./chart.ts";
import { type DateCut, exists, type Grid, type Lang, LEAP_DAY, type Meta, monthDay, neighbour, rankOf, type Reference, type Station, type Year } from "./data.ts";
import type { Landscape, Mount, Selection, Viewpoint } from "./landscape.ts";
import { decode, encode, type Tab } from "./link.ts";
import { cubic, longDate, periodYears, TEXT } from "./text.ts";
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
/** Ce qui est affiché : toujours une réponse entière, jamais le mélange de deux sélections. */
let shown: { year: Year; cut: DateCut | null } = { year: embedded.year, cut: null };
let stations: Station[] = [];
let meta: Meta | null = null;
let grid: Grid | null = null;
let promised: string | null = null;
let notice = "";
/** Ce qui est demandé et pas encore arrivé. */
let awaited: Partial<typeof state> | "start" | null = null;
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
const name = () => station()?.name ?? embedded.name;

// ------------------------------------------------------------------ affichage
let announcement = 0;
function render(announce = false): void {
  const { year, cut } = shown;
  const date = monthDay(state.day);
  const day = view.dayOf(year, date)!;
  $("phrase").innerHTML = view.answer(name(), day, state.reference, lang);
  $("lecture").innerHTML = view.reading(year, day, state.reference, lang);
  $("profil-dessin").innerHTML = profile(year, state.day, state.scale, lang);
  if (cut && cut.date === date) $("date-dessin").innerHTML = dateCut(cut, state.year, state.scale, lang, periodYears(cut.period));
  tables();

  controls.year.value = String(state.year);
  controls.date.value = day.date;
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
  $("etat").innerHTML = [meta?.stale ? t.stale(longDate(meta.checked_at, lang)) : "", meta?.sample ? t.sample : "", notice].filter(Boolean).join(" ");
  const known = station();
  if (known) $("fiche").innerHTML = explore.card(known, lang);
  if (meta) $("extrait").textContent = longDate(meta.checked_at, lang);
  $<HTMLAnchorElement>("csv").href = new URL(`stations/${state.station}/export.csv`, API).href;
  const query = encode({ ...state, revision: null }, date);
  history.replaceState(null, "", location.pathname + query);
  $<HTMLAnchorElement>("langue").search = query;
  if (announce) {
    clearTimeout(announcement);
    announcement = window.setTimeout(() => { $("annonce").textContent = $("phrase").textContent; }, 500);
  }
}
function tables(): void {
  if (panels.has("tableau-annee")) $("table-annee").innerHTML = view.yearTable(shown.year, `${state.year}-${monthDay(state.day)}`, lang);
  dateTable();
}
/** Sans données, le volet dit qu'il charge, ou pourquoi il n'a rien. */
function dateTable(): void {
  if (!panels.has("tableau-date")) return;
  $("table-date").innerHTML = shown.cut ? view.dateTable(shown.cut, state.year, lang) : `<p>${awaited ? t.loading : notice}</p>`;
}

// ------------------------------------------------------------------ sélection
let turn = 0;
const button = (action: string, label: string) => ` <button type="button" class="link" data-action="${action}">${label}</button>`;
/** Tout change ensemble, une fois les réponses arrivées ; sinon rien ne change et la raison est écrite. */
async function select(change: Partial<typeof state>, announce = true): Promise<void> {
  const mine = ++turn;
  const next = { ...state, ...change };
  if (change.station && change.station !== state.station) {
    const other = stations.find((s) => s.code === change.station);
    const [first, last] = other ? periodYears(other.period) : [0, 9999];
    next.year = change.year ?? Math.min(Math.max(state.year, first), last);
    if (!change.reference && other?.references[next.reference].status === "disabled")
      next.reference = other.default_reference;
  }
  notice = "";
  awaited = null;
  if (!exists(next.year, next.day)) {
    notice = t.noLeapDay(next.year) + button("february28", t.seeFebruary28);
    wantedYear = { ...change, day: LEAP_DAY - 1 };
    return render();
  }
  const ref = `ref=${next.reference}`;
  document.body.setAttribute("aria-busy", "true");
  awaited = change;
  if (!shown.cut) dateTable();
  try {
    const needsYear = next.station !== shown.year.station || next.year !== shown.year.year || next.reference !== state.reference;
    const cutNeeded = wide.matches || next.tab === "date" || panels.has("tableau-date");
    const [year, cut] = await Promise.all([
      needsYear ? get<Year>(`stations/${next.station}/years/${next.year}?${ref}`) : shown.year,
      cutNeeded ? get<DateCut>(`stations/${next.station}/dates/${monthDay(next.day)}?${ref}`) : null,
    ]);
    if (mine !== turn) return;
    awaited = null;
    if (promised && promised !== year.revision) notice = t.revised;
    promised = null;
    shown = { year, cut };
    Object.assign(state, next);
    if (grid?.station !== state.station) grid = null;
    render(announce);
    void landscape();
  } catch (error) {
    if (mine !== turn) return;
    awaited = null;
    const detail = error instanceof Refused ? error.detail : {};
    if (detail.code === "no_data_in_year") {
      const [first, last] = periodYears({ from: detail.from!, to: detail.to! });
      // Un lien vers une autre station s'ouvre sur son année la plus proche : le message ne parle jamais d'une rivière absente de l'écran.
      if (next.station !== state.station) await select({ ...change, year: Math.min(Math.max(next.year, first), last) }, announce);
      notice = t.noYear(next.year, longDate(detail.from!, lang), longDate(detail.to!, lang));
    } else notice = detail.code === "unknown_station" || detail.code === "site_code" ? t.broken : t.error + button("retry", t.retry);
    retry = () => select(change, announce);
    render();
  } finally {
    if (mine === turn) document.body.removeAttribute("aria-busy");
  }
}
let retry: () => Promise<void> = () => start();
let wantedYear: Partial<typeof state> = {};

// ------------------------------------------------------------------ paysage
let scene: Landscape | null = null;
let solid = false;
let failed = false;
let opening = false;
const selection = (): Selection => ({ year: state.year, day: state.day, reference: state.reference });
const still = matchMedia("(prefers-reduced-motion: reduce)");

/** Ouvre ou met à jour le paysage. Le module 3D n'est demandé que si l'onglet est visible, une fois le profil affiché. */
async function landscape(): Promise<void> {
  if (!wide.matches && state.tab !== "landscape") return;
  try {
    grid ??= await get<Grid>(`stations/${state.station}/landscape`);
  } catch {
    $("paysage-etat").textContent = t.error;
    return;
  }
  if (grid.station !== state.station) { grid = null; return landscape(); }
  $("paysage-etat").textContent = failed ? t.no3d : "";
  const value = grid.m3s[state.year - grid.first_year]?.[state.day] ?? null;
  $("paysage-valeur").textContent = `${longDate(`${state.year}-${monthDay(state.day)}`, lang)}${lang === "fr" ? "\u00a0" : ""}: ${value === null ? t.gap : cubic(value, lang, true)}`;
  if (scene) return scene.update({ grid, selection: selection(), viewpoint: state.viewpoint });
  if (opening) return;
  opening = true;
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
  opening = false;
  $("points-de-vue").hidden = !solid;
  $("paysage").dataset.kind = solid ? "3d" : "2d";
  $("paysage-etat").textContent = failed ? t.no3d : "";
  scene?.update({ grid, selection: selection(), viewpoint: state.viewpoint });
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
const stepDay = (step: 1 | -1) => {
  const next = neighbour(state.year, state.day, step);
  void select(next === null ? { year: state.year + step, day: step > 0 ? 0 : 365 } : { day: next });
};
const stepYear = (step: 1 | -1) => void select({ year: state.year + step });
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
  if (id === "tableau-date" && !shown.cut && awaited !== "start") void select(awaited ?? {});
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
  if (action === "february28") void select(wantedYear);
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
  const url = location.origin + location.pathname + encode({ ...state, revision: shown.year.revision }, monthDay(state.day));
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

// ------------------------------------------------------------------ départ
async function start(): Promise<void> {
  awaited = "start";
  dateTable();
  const link = decode(location.search);
  const change: Partial<typeof state> = {};
  if (link && link !== "broken") {
    Object.assign(change, { station: link.station, year: link.year, day: link.day, tab: link.tab }, link.reference && { reference: link.reference });
    promised = link.revision;
    if (link.station !== state.station || link.year !== state.year || link.day !== state.day) $("phrase").textContent = t.loading;
  }
  try {
    [meta, stations] = await Promise.all([get<Meta>("meta"), get<Station[]>("stations")]);
    $("constats").innerHTML = explore.findings(meta, lang);
    controls.station.innerHTML = view.stationOptions(stations, state.station);
  } catch {
    awaited = null;
    notice = t.error + button("retry", t.retry);
    retry = start;
    return render();
  }
  for (const fieldset of document.querySelectorAll("fieldset")) fieldset.disabled = false;
  await select(change, false);
  if (link === "broken") {
    notice = t.broken;
    render();
  }
}
void start();
