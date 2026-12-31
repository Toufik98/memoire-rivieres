/** Vue de dessus en 2D : une ligne par année, une colonne par date. Même contrat que le paysage 3D, sans WebGL. */
import { snapDay } from "./chart.ts";
import { exists, type Grid, LEAP_DAY } from "./data.ts";
import type { Landscape, Mount, Scene } from "./landscape.ts";

/** De la brume à l'encre. */
const MIST = [226, 237, 236], INK = [18, 50, 74];

function paint(canvas: HTMLCanvasElement, grid: Grid): void {
  canvas.width = 366;
  canvas.height = grid.m3s.length;
  const context = canvas.getContext("2d")!;
  const image = context.createImageData(366, grid.m3s.length);
  const top = Math.sqrt(grid.max_m3s) || 1;
  grid.m3s.forEach((row, i) => row.forEach((value, day) => {
    // Le 29 février d'une année ordinaire n'est pas un trou : la case reprend la veille pour ne pas dessiner une fausse absence.
    const shown = exists(grid.first_year + i, day) ? value : row[LEAP_DAY - 1]!;
    if (shown === null) return;
    const share = Math.min(1, Math.sqrt(shown) / top) ** 0.8;
    const at = (i * 366 + day) * 4;
    MIST.forEach((from, c) => { image.data[at + c] = from + (INK[c]! - from) * share; });
    image.data[at + 3] = 255;
  }));
  context.putImageData(image, 0, 0);
}

export const mount: Mount = async (host, options) => {
  const scene: Scene = { grid: options.grid, selection: options.selection, viewpoint: "top" };
  const canvas = document.createElement("canvas");
  canvas.className = "cells";
  const lines = document.createElement("div");
  lines.className = "crossing";
  lines.innerHTML = "<i></i><i></i>";
  const years = document.createElement("div");
  years.className = "years";
  host.append(canvas, lines, years);
  const [column, line] = lines.children as unknown as [HTMLElement, HTMLElement];

  const place = () => {
    const rows = scene.grid.m3s.length;
    const { year, day } = scene.selection;
    column.style.left = `${((day + 0.5) / 366) * 100}%`;
    line.style.top = `${((year - scene.grid.first_year + 0.5) / rows) * 100}%`;
    line.hidden = year < scene.grid.first_year || year > scene.grid.last_year;
  };
  const label = () => {
    const rows = scene.grid.m3s.length;
    years.replaceChildren(...Array.from({ length: rows }, (_, i) => scene.grid.first_year + i).filter((y) => y % 20 === 0).map((y) => {
      const node = document.createElement("span");
      node.textContent = String(y);
      node.style.top = `${((y - scene.grid.first_year + 0.5) / rows) * 100}%`;
      return node;
    }));
  };
  const pick = (event: PointerEvent) => {
    const box = canvas.getBoundingClientRect();
    const row = Math.floor(((event.clientY - box.top) / box.height) * scene.grid.m3s.length);
    const year = scene.grid.first_year + Math.min(Math.max(row, 0), scene.grid.m3s.length - 1);
    const day = snapDay(year, ((event.clientX - box.left) / box.width) * 366 - 0.5);
    options.onSelect({ ...scene.selection, year, day });
  };
  const move = (event: PointerEvent) => { if (event.buttons & 1) pick(event); };
  const down = (event: PointerEvent) => { if (event.pointerType === "mouse" && event.button === 0) pick(event); };
  const click = (event: MouseEvent) => { if ((event as PointerEvent).pointerType !== "mouse") pick(event as PointerEvent); };
  canvas.addEventListener("pointerdown", down);
  canvas.addEventListener("pointermove", move);
  canvas.addEventListener("click", click);

  paint(canvas, scene.grid);
  label();
  place();
  const view: Landscape = {
    update(change) {
      Object.assign(scene, change);
      if (change.grid) {
        paint(canvas, scene.grid);
        label();
      }
      place();
    },
    destroy: () => host.replaceChildren(),
  };
  return view;
};
