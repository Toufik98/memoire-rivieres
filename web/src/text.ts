/** Textes et formats de l'interface, en français et en anglais. */
import { type Day, type Lang, type Meta, MONTHS, type Period, type Reference, type Run } from "./data.ts";

const LOCALE = { fr: "fr-FR", en: "en-GB" } as const;
const NBSP = "\u00a0";

/** exact : trois décimales, comme la source. Sinon, assez de chiffres pour lire une phrase. short : graduation. */
export function flow(value: number, lang: Lang, exact = false, short = false): string {
  const digits = exact ? 3 : value >= 1000 ? 0 : value >= 100 ? 1 : value >= 1 || value === 0 ? 2 : 3;
  return value.toLocaleString(LOCALE[lang], { minimumFractionDigits: short ? 0 : digits, maximumFractionDigits: short ? 3 : digits });
}
export const cubic = (value: number, lang: Lang, exact = false): string => `${flow(value, lang, exact)}${NBSP}m³/s`;

export const monthName = (month: number, lang: Lang, short = false): string =>
  new Date(Date.UTC(2024, month, 1)).toLocaleDateString(LOCALE[lang], { month: short ? "short" : "long", timeZone: "UTC" });
/** « 15 août », « 1er mars ». */
export function dayName(day: number, lang: Lang): string {
  const month = MONTHS.findLastIndex((first) => first <= day);
  const n = day - MONTHS[month]! + 1;
  return `${n}${n === 1 && lang === "fr" ? "er" : ""} ${monthName(month, lang)}`;
}
export function longDate(iso: string, lang: Lang): string {
  return new Date(iso).toLocaleDateString(LOCALE[lang], { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).replace(/^1 /, lang === "fr" ? "1er " : "1 ");
}

/** « Le Doubs à Besançon - Moulin Saint-Paul » : nom court, sans la précision du producteur. */
export const shortName = (name: string): string => name.replace(/ \[[^\]]*\]/g, "").replace(/ - .*$/, "");
/** Le même, dans une phrase. */
export function inSentence(name: string, lang: Lang): string {
  const short = shortName(name);
  if (lang === "fr") return short[0]!.toLowerCase() + short.slice(1);
  return short.replace(/^(Le |La |Les |L')/, "the ").replace(/ au /, " at Le ").replace(/ à /, " at ");
}

const FR = {
  title: "Mémoire des rivières",
  subtitle: "Ce débit est-il bas pour la saison ?",
  marks: { p10: "10 %", median: "médiane", p90: "90 %" },
  scaleName: (kind: "log" | "linear"): string => (kind === "log" ? "Débit en m³/s, échelle logarithmique." : "Débit en m³/s, échelle linéaire."),
  baseMark: (ref: string) => `Barre : années ${ref}, la référence.`,
  topScale: "Une ligne par année, la plus récente en bas. Plus c'est foncé, plus le débit est fort (racine carrée). Hachures : pas de mesure.",
  ridgeScale: "Une crête par année, la plus récente devant. Hauteur et couleur : racine carrée du débit. Trait fin : partie cachée par d'autres années. Hachures : pas de mesure.",
  below: "sous le 10e centile",
  usual: "dans la plage habituelle",
  above: "au-dessus du 90e centile",
  classes: { below_p10: "Sous le 10e centile", usual: "Dans la plage habituelle", above_p90: "Au-dessus du 90e centile" },
  status: { raw: "brute", corrected: "corrigée", prevalidated: "prévalidée", validated: "validée", unknown: "statut inconnu" },
  method: { reconstituted: "reconstituée", computed: "calculée", expert: "expertisée", unknown: "méthode inconnue" },
  quality: { doubtful: "douteuse", unqualified: "non qualifiée", good: "bonne", unknown: "qualité inconnue" },
  reading: "Mesure",
  gap: "Pas de mesure publiée. Ce n'est pas un débit nul.",
  zero: "Débit nul publié",
  incomplete: (n: number) => `Année incomplète : ${n} ${n > 1 ? "jours renseignés" : "jour renseigné"}`,
  inProgress: (n: number) => `Année en cours : ${n} ${n > 1 ? "jours renseignés" : "jour renseigné"}`,
  revisable: "Données encore révisables",
  notValidated: (n: number) => (n > 1 ? `${n} jours non encore validés par le producteur` : "1 jour non encore validé par le producteur"),
  doubtful: "Mesure qualifiée de douteuse par le producteur",
  flat: (n: number) => `Valeur identique pendant ${n} jours`,
  compared: (ref: string) => `Comparé à ${ref}, 15 jours autour de cette date`,
  partial: (x: number) => `Référence partielle : au moins ${x} % des valeurs`,
  noReference: (ref: string) => `Pas assez de données sur ${ref} pour cette station`,
  noLeapDay: (year: number) => `Le 29 février n'existe pas en ${year}.`,
  seeFebruary28: "Voir le 28 février",
  noYear: (year: number, from: string, to: string) => `Pas de données en ${year}. Cette station : ${from} à ${to}.`,
  no3d: "Le paysage ne peut pas s'afficher ici. Toutes les valeurs restent dans les graphiques.",
  error: "Cette rivière n'a pas pu être chargée.",
  errorDay: (date: string) => `Le débit du ${date} n'a pas pu être chargé.`,
  errorDate: (date: string) => `La vue «\u00a0Cette date\u00a0» du ${date} n'a pas pu être chargée.`,
  retry: "Réessayer",
  loading: "Chargement…",
  landscapeLoading: "Chargement du paysage…",
  landscapeError: "Le paysage de cette rivière n'a pas pu être chargé.",
  loadingDay: (station: string, date: string) => `${station}, ${date}\u00a0: chargement…`,
  unreadDate: (station: string, date: string) => `${station}, ${date}\u00a0: graphique non chargé.`,
  unread: (station: string, date: string) => `${station}, ${date}\u00a0: débit non chargé.`,
  noDate: (station: string, date: string) => `${station}, ${date}\u00a0: cette date n'existe pas.`,
  stale: (date: string) => `Dernière vérification réussie le ${date}.`,
  behind: (date: string) => `Données extraites le ${date}. Depuis, le producteur a publié une série incomplète pour cette station.`,
  sample: "Extrait de test : six stations.",
  revised: "Données révisées depuis la création de ce lien.",
  broken: "Ce lien est incomplet : voici le cas de départ.",
  unknownStation: (code: string) => `La station ${code} n'est pas sur ce site : voici le cas de départ.`,
  siteCode: (code: string) => `${code} est un code de site, pas de station : voici le cas de départ.`,
  copied: "Lien copié.",
  copyByHand: "Copie refusée par le navigateur. Voici le lien :",
  table: { date: "Date", year: "Année", flow: "Débit (m³/s)", p10: "10e centile", median: "Médiane", p90: "90e centile", class: "Classe", quality: "Mesure" },
};
const EN: typeof FR = {
  title: "River memory",
  subtitle: "Is this flow low for the time of year?",
  marks: { p10: "10%", median: "median", p90: "90%" },
  scaleName: (kind) => (kind === "log" ? "Flow in m³/s, logarithmic scale." : "Flow in m³/s, linear scale."),
  baseMark: (ref) => `Bar: years ${ref}, the reference.`,
  topScale: "One row per year, the latest at the bottom. The darker, the stronger the flow (square root). Hatching: no reading.",
  ridgeScale: "One ridge per year, the latest in front. Height and colour: square root of the flow. Thin line: part hidden by other years. Hatching: no reading.",
  below: "below the 10th percentile",
  usual: "within the usual range",
  above: "above the 90th percentile",
  classes: { below_p10: "Below the 10th percentile", usual: "Within the usual range", above_p90: "Above the 90th percentile" },
  status: { raw: "raw", corrected: "corrected", prevalidated: "pre-validated", validated: "validated", unknown: "unknown status" },
  method: { reconstituted: "reconstituted", computed: "computed", expert: "expert estimate", unknown: "unknown method" },
  quality: { doubtful: "doubtful", unqualified: "not rated", good: "good", unknown: "unknown quality" },
  reading: "Reading",
  gap: "No published reading. This is not zero flow.",
  zero: "Published zero flow",
  incomplete: (n) => `Incomplete year: ${n} days with data`,
  inProgress: (n) => `Year in progress: ${n} days with data`,
  revisable: "Data may still be revised",
  notValidated: (n) => (n > 1 ? `${n} days not yet validated by the producer` : "1 day not yet validated by the producer"),
  doubtful: "Reading marked doubtful by the producer",
  flat: (n) => `Same value for ${n} days`,
  compared: (ref) => `Compared with ${ref}, 15 days around this date`,
  partial: (x) => `Partial reference: at least ${x}% of values`,
  noReference: (ref) => `Not enough ${ref} data for this station`,
  noLeapDay: (year) => `There is no 29 February in ${year}.`,
  seeFebruary28: "See 28 February",
  noYear: (year, from, to) => `No data in ${year}. This station: ${from} to ${to}.`,
  no3d: "The landscape cannot be shown here. Every value is still in the charts.",
  error: "This river could not be loaded.",
  errorDay: (date) => `The flow for ${date} could not be loaded.`,
  errorDate: (date) => `The “This date” view for ${date} could not be loaded.`,
  retry: "Retry",
  loading: "Loading…",
  landscapeLoading: "Loading the landscape…",
  landscapeError: "This river's landscape could not be loaded.",
  loadingDay: (station, date) => `${station}, ${date}: loading…`,
  unreadDate: (station, date) => `${station}, ${date}: chart not loaded.`,
  unread: (station, date) => `${station}, ${date}: flow not loaded.`,
  noDate: (station, date) => `${station}, ${date}: this date does not exist.`,
  stale: (date) => `Last successful check on ${date}.`,
  behind: (date) => `Data extracted on ${date}. Since then, the producer has published an incomplete series for this station.`,
  sample: "Test extract: six stations.",
  revised: "Data revised since this link was created.",
  broken: "This link is incomplete, so here is the starting case.",
  unknownStation: (code) => `Station ${code} is not on this site, so here is the starting case.`,
  siteCode: (code) => `${code} is a site code, not a station code, so here is the starting case.`,
  copied: "Link copied.",
  copyByHand: "The browser refused to copy. Here is the link:",
  table: { date: "Date", year: "Year", flow: "Flow (m³/s)", p10: "10th percentile", median: "Median", p90: "90th percentile", class: "Class", quality: "Reading" },
};
export const TEXT = { fr: FR, en: EN };

/** Date d'extraction de la station affichée, et ce qu'il faut en dire sous la phrase. */
export function freshness(meta: Meta, code: string, lang: Lang): { date: string; note: string } {
  const t = TEXT[lang];
  const last = longDate(meta.checked_at, lang);
  const refused = meta.refused_stations?.find((s) => s.code === code);
  const date = refused ? longDate(refused.checked_at, lang) : last;
  return { date, note: [meta.stale && t.stale(last), refused && t.behind(date), meta.sample && t.sample].filter(Boolean).join(" ") };
}

/** La réponse, en une phrase. « bas » veut dire bas pour la date, jamais plus. */
export function sentence(name: string, day: Day, reference: Reference, lang: Lang): string {
  const t = TEXT[lang];
  const river = inSentence(name, lang);
  const date = longDate(day.date, lang);
  if (day.m3s === null) return lang === "fr" ? `Le ${date}, pour ${river} : pas de mesure publiée. Ce n'est pas un débit nul.` : `On ${date}, for ${river}: no published reading. This is not zero flow.`;
  const value = `<b>${cubic(day.m3s, lang)}</b>`;
  const start = lang === "fr" ? `Le ${date}, ${river} débitait ${value}` : `On ${date}, ${river} carried ${value}`;
  if (day.class === null || day.p10 === null || day.p90 === null || day.median === null) return `${start}.`;
  const [low, high] = [flow(day.p10, lang), flow(day.p90, lang)];
  const ending = lang === "fr"
    ? { below_p10: `<em>${t.below}</em> de ${reference} pour cette date (${low})`, usual: `<em>${t.usual}</em> de ${reference} pour cette date (${low} à ${high})`, above_p90: `<em>${t.above}</em> de ${reference} pour cette date (${high})` }[day.class]
    : { below_p10: `<em>${t.below}</em> of ${reference} for this date (${low})`, usual: `<em>${t.usual}</em> of ${reference} for this date (${low} to ${high})`, above_p90: `<em>${t.above}</em> of ${reference} for this date (${high})` }[day.class];
  return lang === "fr" ? `${start}${NBSP}: ${ending}. Médiane${NBSP}: ${flow(day.median, lang)}.` : `${start}: ${ending}. Median: ${flow(day.median, lang)}.`;
}
export const periodYears = (period: Period): [number, number] => [Number(period.from.slice(0, 4)), Number(period.to.slice(0, 4))];
export const isRunDay = (run: Run, date: string): boolean => run.from <= date && date <= run.to;
