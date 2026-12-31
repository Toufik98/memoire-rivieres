/** Contrat du paysage 3D.
 *
 * Le module s'écrit dans landscape3d.ts, qui exporte « mount ». La page ne le télécharge qu'à l'ouverture de
 * l'onglet Paysage ou, sur ordinateur, après l'affichage du profil. Tant que « mount » vaut null, et chaque
 * fois que la 3D est impossible, la page montre la vue de dessus en 2D (topview.ts) avec la même sélection.
 *
 * Déjà faits par la page, donc absents du module : clavier (flèches, un jour ou une année), boutons des trois
 * points de vue, valeur écrite, messages, chargement de la grille. */
import type { Grid, Lang, Reference } from "./data.ts";

export interface Selection {
  year: number;
  /** Rang 0 à 365 dans un calendrier bissextile. Jamais 59 (29 février) une année ordinaire. */
  day: number;
  /** La grille n'a pas de seuils : la référence est là pour une éventuelle légende. */
  reference: Reference;
}

export type Viewpoint = "front" | "side" | "top";

export interface Scene {
  /** Réponse de /stations/{code}/landscape. null = absence, 0 = débit nul. À ne pas modifier. */
  grid: Grid;
  selection: Selection;
  viewpoint: Viewpoint;
}

export interface Options extends Scene {
  lang: Lang;
  /** Vrai : changer de point de vue et de sélection sans animation. */
  reducedMotion: boolean;
  /** Le visiteur a désigné une autre année ou une autre date dans le paysage. La page répond par update(). */
  onSelect(selection: Selection): void;
  /** Contexte WebGL perdu : la page appelle destroy(), affiche le message et la vue 2D. */
  onLost(): void;
}

export interface Landscape {
  /** Seulement ce qui change. Une nouvelle grille arrive toujours avec sa sélection. */
  update(change: Partial<Scene>): void;
  /** Rend toute la mémoire et retire ce que le module a ajouté dans l'élément. */
  destroy(): void;
}

/** L'élément est vide, dimensionné par la page, et change de taille : l'observer. null : WebGL absent. */
export type Mount = (host: HTMLElement, options: Options) => Promise<Landscape | null>;
