/** De l'état au HTML, sans toucher à la page : le build écrit le premier écran avec les mêmes fonctions. */
import type { DateCut, Day, Lang, Reference, Station, Year } from "./data.ts";
import { cubic, flow, isRunDay, longDate, sentence, shortName, TEXT } from "./text.ts";

export const escape = (text: string): string =>
  text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export const dayOf = (year: Year, monthDay: string): Day | undefined => year.days.find((d) => d.date.endsWith(monthDay));

export const answer = (name: string, day: Day, reference: Reference, lang: Lang): string => sentence(escape(name), day, reference, lang);

const codes = (day: { status: Day["status"]; method: Day["method"]; quality: Day["quality"] }, lang: Lang): string => {
  const t = TEXT[lang];
  return [day.status && t.status[day.status], day.method && t.method[day.method], day.quality && t.quality[day.quality]].filter(Boolean).join(", ");
};

/** Valeur exacte, qualité et réserves du jour choisi. Sa date est écrite avec elle : sur téléphone, la phrase est hors de l'écran. */
export function reading(year: Year, day: Day, reference: Reference, lang: Lang): string {
  const t = TEXT[lang];
  const { summary } = year;
  const notes: string[] = [];
  if (day.m3s === 0) notes.push(t.zero);
  if (day.quality === "doubtful") notes.push(t.doubtful);
  const run = summary.flat_runs.find((r) => isRunDay(r, day.date));
  if (run) notes.push(t.flat(run.days));
  if (year.reference.status === "partial") notes.push(t.partial(year.reference.min_percent));
  if (year.reference.status === "disabled") notes.push(t.noReference(reference));
  if (summary.in_progress) notes.push(t.inProgress(summary.filled));
  else if (!summary.complete) notes.push(t.incomplete(summary.filled));
  if (summary.revisable) notes.push(t.revisable);
  else if (summary.unvalidated_days > 0) notes.push(t.notValidated(summary.unvalidated_days));
  return `<p class="dated">${longDate(day.date, lang)}</p>` + (day.m3s === null ? `<p class="exact none">${t.gap}</p>` : `<p class="exact">${cubic(day.m3s, lang, true)}</p>`)
    + (day.class ? `<p><strong>${t.classes[day.class]}</strong></p>` : "")
    + (codes(day, lang) ? `<p>${t.reading} ${codes(day, lang)}.</p>` : "")
    + (year.reference.status === "disabled" ? "" : `<p class="soft">${t.compared(reference)}.</p>`)
    + (notes.length ? `<ul class="notes">${notes.map((note) => `<li>${note}</li>`).join("")}</ul>` : "");
}

const cell = (value: number | null, lang: Lang) => (value === null ? "–" : flow(value, lang, true));

export function yearTable(year: Year, chosen: string, lang: Lang): string {
  const t = TEXT[lang];
  return `<table><thead><tr>${[t.table.date, t.table.flow, t.table.p10, t.table.median, t.table.p90, t.table.class, t.table.quality].map((h) => `<th scope="col">${h}</th>`).join("")}</tr></thead><tbody>${
    year.days.map((d) => `<tr${d.date === chosen ? ' class="here"' : ""}><th scope="row">${longDate(d.date, lang)}</th>${[d.m3s, d.p10, d.median, d.p90].map((v) => `<td>${cell(v, lang)}</td>`).join("")}<td>${d.class ? t.classes[d.class] : "–"}</td><td>${codes(d, lang) || "–"}</td></tr>`).join("")}</tbody></table>`;
}
export function dateTable(cut: DateCut, chosen: number, lang: Lang): string {
  const t = TEXT[lang];
  return `<table><thead><tr>${[t.table.year, t.table.flow, t.table.class, t.table.quality].map((h) => `<th scope="col">${h}</th>`).join("")}</tr></thead><tbody>${
    cut.years.map((y) => `<tr${y.year === chosen ? ' class="here"' : ""}><th scope="row">${y.year}</th><td>${cell(y.m3s, lang)}</td><td>${y.class ? t.classes[y.class] : "–"}</td><td>${codes(y, lang) || "–"}</td></tr>`).join("")}</tbody></table>`;
}

/** Par nom de rivière, sans l'article. */
export const sorted = <T extends { name: string }>(stations: T[]): T[] => [...stations].sort((a, b) => sortKey(a.name).localeCompare(sortKey(b.name), "fr"));
export const stationOptions = (stations: Pick<Station, "code" | "name" | "period">[], chosen: string): string =>
  sorted(stations).map((s) => `<option value="${escape(s.code)}"${s.code === chosen ? " selected" : ""}>${escape(shortName(s.name))} (${s.period.from.slice(0, 4)}-${s.period.to.slice(0, 4)})</option>`).join("");
const sortKey = (name: string) => name.replace(/^(Le |La |Les |L')/, "");
