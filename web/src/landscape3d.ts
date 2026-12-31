/** Paysage 3D en WebGL2, sans dépendance. Une image n'est calculée que si quelque chose a changé. */
import { exists, type Lang, MONTHS } from "./data.ts";
import type { Landscape, Mount, Scene } from "./landscape.ts";
import { blend, camera, type Camera, outline, type View, VIEWS } from "./landscape3d-camera.ts";
import { crest, graduations, heightAt, mesh, type Point, relief, section, share } from "./landscape3d-geometry.ts";
import { dayName, flow, monthName } from "./text.ts";

const FONT = "600 12px Inter, sans-serif";
const COLOURS = `
const vec3 mist = vec3(220, 232, 232) / 255., pale = vec3(226, 237, 236) / 255., ink = vec3(18, 50, 74) / 255., madder = vec3(163, 21, 79) / 255.;`;
const VERTEX = `#version 300 es
layout(location = 0) in uvec4 data;
uniform mat4 matrix;
out float crest;
out float drop;
out vec2 ground;
flat out int face;
flat out int row;
void main() {
  face = int(data.w >> 2u);
  row = int(data.z);
  crest = float(data.y) / 65535.;
  float h = (data.w & 1u) == 1u ? 0. : crest;
  drop = crest - h;
  ground = vec2(float(data.x) / 2., float(data.z) + (face == 0 ? 1. : (data.w & 2u) == 2u ? 0. : 1.));
  gl_Position = matrix * vec4(ground.x, h, ground.y, 1);
}`;
/** Chaque crête est foncée à son sommet et se perd dans la brume vers son pied ; les plus lointaines pâlissent. */
const FRAGMENT = `#version 300 es
precision highp float;
in float crest;
in float drop;
in vec2 ground;
flat in int face;
flat in int row;
uniform float rows, flatness, ratio;
uniform int chosen, hovered;
out vec4 color;${COLOURS}
void main() {
  if (face == 3) {
    float stripe = mod(gl_FragCoord.x + gl_FragCoord.y, 8. * ratio);
    color = vec4(stripe < 3. * ratio ? (row == chosen ? madder : vec3(1)) : mist, 1);
    return;
  }
  float far = (1. - (float(row) + 1.) / rows) * (1. - flatness);
  vec3 tone = mix(pale, ink, pow(crest, .8));
  float edge = drop / max(length(vec2(dFdx(drop), dFdy(drop))), 1e-6);
  if (face != 1) tone = mix(tone, mist, .85 * smoothstep(0., .2, drop));
  bool own = row == chosen;
  if (own) tone = face == 1 ? mix(tone, madder, .55) : mix(madder, mist, .55 * smoothstep(0., .35, drop));
  if (face == 0 && !own) tone = mix(tone, ink, (row == hovered ? 1. : .6) * (1. - smoothstep(.5 * ratio, 1.5 * ratio, edge)));
  if (row == hovered && !own) tone = mix(tone, ink, .35);
  color = vec4(own ? tone : mix(tone, mist, .62 * far), 1);
}`;
const LINE_VERTEX = `#version 300 es
layout(location = 0) in vec3 from;
layout(location = 1) in vec3 to;
uniform mat4 matrix;
uniform vec2 size;
uniform float width, bias;
void main() {
  vec4 a = matrix * vec4(from, 1), b = matrix * vec4(to, 1);
  vec2 along = (b.xy / b.w - a.xy / a.w) * size;
  along = length(along) < 1e-4 ? vec2(1, 0) : normalize(along);
  bool end = gl_VertexID > 1;
  vec4 here = end ? b : a;
  float side = (gl_VertexID & 1) == 0 ? -1. : 1.;
  vec2 shift = vec2(-along.y, along.x) * side + along * (end ? 1. : -1.) * .7;
  gl_Position = here + vec4(shift * width / size, -bias, 0) * here.w;
}`;
const LINE_FRAGMENT = `#version 300 es
precision highp float;
uniform vec4 tint;
out vec4 color;
void main() { color = tint; }`;
/** Hauteur du plan de la date. */
const PLANE = 0.6;
const INK = [18, 50, 74], MADDER = [163, 21, 79], MIST = [220, 232, 232];

/** « 7 sept. », « 1er juil. ». */
const shortDay = (day: number, lang: Lang): string => {
  const month = MONTHS.findLastIndex((first) => first <= day);
  return dayName(day, lang).replace(monthName(month, lang), monthName(month, lang, true));
};

function program(gl: WebGL2RenderingContext, vertex: string, fragment: string) {
  const built = gl.createProgram();
  for (const [kind, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
    const shader = gl.createShader(kind)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(built, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(built);
  if (!gl.getProgramParameter(built, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(built) ?? "WebGL");
  return { built, at: (name: string) => gl.getUniformLocation(built, name) };
}

export const mount: Mount = async (host, options) => {
  const canvas = document.createElement("canvas");
  // Sans carte graphique, le navigateur calcule tout lui-même : lisser les bords y triple la durée d'une image.
  const open = (hardware: boolean) => canvas.getContext("webgl2", { alpha: false, antialias: hardware, failIfMajorPerformanceCaveat: hardware, powerPreference: "low-power" });
  const fast = open(true);
  const gl = fast ?? open(false);
  if (!gl) return null;
  const { lang } = options;
  const scene: Scene = { grid: options.grid, selection: options.selection, viewpoint: options.viewpoint };
  const land = program(gl, VERTEX, FRAGMENT), line = program(gl, LINE_VERTEX, LINE_FRAGMENT);
  const landBuffer = gl.createBuffer(), lineBuffer = gl.createBuffer();
  const landArray = gl.createVertexArray(), lineArray = gl.createVertexArray();
  gl.bindVertexArray(landArray);
  gl.bindBuffer(gl.ARRAY_BUFFER, landBuffer);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribIPointer(0, 4, gl.UNSIGNED_SHORT, 0, 0);
  gl.bindVertexArray(lineArray);
  for (const slot of [0, 1]) {
    gl.enableVertexAttribArray(slot);
    gl.vertexAttribDivisor(slot, 1);
  }
  gl.enable(gl.DEPTH_TEST);
  gl.clearColor(MIST[0]! / 255, MIST[1]! / 255, MIST[2]! / 255, 1);

  Object.assign(canvas.style, { position: "absolute", inset: "0", width: "100%", height: "100%", touchAction: "pan-y" });
  const ruler = document.createElement("canvas").getContext("2d")!;
  const marks = document.createElement("div");
  marks.setAttribute("aria-hidden", "true");
  Object.assign(marks.style, { position: "absolute", inset: "0", pointerEvents: "none", font: FONT, lineHeight: "16px", fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" });
  host.append(canvas, marks);

  let shape = relief(scene.grid), edges = outline(shape), vertices = 0;
  let view: View = { ...VIEWS[scene.viewpoint] };
  let journey: { from: View; to: View; start: number } | null = null;
  let eye: Camera | null = null;
  let hover: { year: number; day: number; x: number; y: number } | null = null;
  let frame = 0, width = 0, height = 0, ended = false;

  const load = () => {
    const data = mesh(shape);
    vertices = data.length / 4;
    gl.bindBuffer(gl.ARRAY_BUFFER, landBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
  };
  const ask = () => { frame ||= requestAnimationFrame(draw); };

  /** Lignes d'épaisseur constante à l'écran. hidden : épaisseur de la partie masquée par d'autres années. */
  const stroke = (segments: number[], colour: number[], thickness: number, ratio: number, hidden = 0): void => {
    if (!segments.length) return;
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(segments), gl.STREAM_DRAW);
    gl.uniform4f(line.at("tint"), colour[0]! / 255, colour[1]! / 255, colour[2]! / 255, 1);
    if (hidden) {
      gl.depthFunc(gl.GREATER);
      gl.depthMask(false);
      gl.uniform1f(line.at("width"), hidden * ratio);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, segments.length / 6);
      gl.depthMask(true);
    }
    gl.depthFunc(gl.LEQUAL);
    gl.uniform1f(line.at("width"), thickness * ratio);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, segments.length / 6);
  };

  const draw = (now: number): void => {
    frame = 0;
    if (ended || !width || !height || gl.isContextLost()) return;
    if (journey) {
      const t = Math.min((now - journey.start) / 600, 1);
      view = blend(journey.from, journey.to, t * t * (3 - 2 * t));
      if (t === 1) journey = null;
      else ask();
    }
    // Deux pixels par pixel CSS au plus, et 2,5 millions en tout.
    const ratio = Math.min(devicePixelRatio || 1, 2, Math.sqrt(2.5e6 / (width * height)));
    const [w, h] = [Math.round(width * ratio), Math.round(height * ratio)];
    if (canvas.width !== w || canvas.height !== h) [canvas.width, canvas.height] = [w, h];
    eye = camera(view, shape, edges, width, height);
    const { year, day } = scene.selection;
    const rows = shape.rows.length, row = year - shape.firstYear;
    gl.viewport(0, 0, w, h);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.depthFunc(gl.LEQUAL);
    gl.useProgram(land.built);
    gl.uniformMatrix4fv(land.at("matrix"), false, eye.matrix);
    gl.uniform1f(land.at("rows"), rows);
    gl.uniform1f(land.at("flatness"), view.flat);
    gl.uniform1f(land.at("ratio"), ratio);
    gl.uniform1i(land.at("chosen"), row);
    gl.uniform1i(land.at("hovered"), hover ? hover.year - shape.firstYear : -1);
    gl.bindVertexArray(landArray);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, vertices);

    gl.useProgram(line.built);
    gl.bindVertexArray(lineArray);
    gl.bindBuffer(gl.ARRAY_BUFFER, lineBuffer);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);
    gl.uniformMatrix4fv(line.at("matrix"), false, eye.matrix);
    gl.uniform2f(line.at("size"), w, h);
    gl.uniform1f(line.at("bias"), 0.002);
    const x = day + 0.5;
    const plane: Point[] = [[x, 0, rows], [x, PLANE, rows], [x, PLANE, 0], [x, 0, 0]];
    // Sans trait au sol : au-dessus d'un trou, il passerait pour un débit nul.
    stroke([0, 1, 2].flatMap((k) => [...plane[k]!, ...plane[k + 1]!]), INK, 1.25, ratio);
    // La coupe se lit de côté ; de face et de dessus, elle se confond avec le plan.
    if (view.yaw > 0.3) stroke(section(shape, day), INK, 1.75, ratio, 1);
    // De dessus, le trait ne déborde pas de sa rangée : aucune année voisine n'est recouverte.
    const band = (height - view.top - view.bottom) / rows;
    stroke(crest(shape, row, 1 - view.flat / 2), MADDER, view.flat === 1 ? Math.min(band, 3) : 2.5, ratio, view.flat === 1 ? 0 : 1.25);
    label(eye, rows, row);
  };

  const label = (eye: Camera, rows: number, row: number): void => {
    const { year, day } = scene.selection;
    ruler.font = FONT;
    const taken: [number, number, number, number][] = [];
    const nodes: HTMLElement[] = [];
    /** ax, ay : part de l'étiquette à gauche et au-dessus du point. */
    const put = (text: string, [x, y]: [number, number], ax: number, ay: number, style: Partial<CSSStyleDeclaration> = {}, always = false) => {
      const wide = Math.ceil(ruler.measureText(text).width) + 8;
      const left = Math.min(Math.max(x - wide * ax, 0), width - wide), top = Math.min(Math.max(y - 16 * ay, 0), height - 16);
      if (!always && taken.some(([a, b, c, d]) => left < c && left + wide > a && top < d && top + 16 > b)) return;
      taken.push([left, top, left + wide, top + 16]);
      const node = document.createElement("span");
      node.textContent = text;
      Object.assign(node.style, { position: "absolute", left: `${left}px`, top: `${top}px`, width: `${wide}px`, textAlign: ax === 1 ? "right" : ax ? "center" : "left", color: "#3d5a6d", ...style });
      nodes.push(node);
    };
    const bar = (left: number, top: number, wide: number, high: number) => {
      const node = document.createElement("i");
      Object.assign(node.style, { position: "absolute", left: `${left}px`, top: `${top}px`, width: `${wide}px`, height: `${high}px`, background: "#3d5a6d" });
      nodes.push(node);
    };
    const aside = scene.viewpoint === "side";
    const strong = { color: "#fff", background: "#a3154f", textAlign: "center" };
    const middle = Math.min(Math.max(row + 0.5, 0), rows);
    const yearAt = (at: number): [number, number] => { const [x, y] = eye.project([0, 0, at]); return aside ? [x - 4, y + 4] : [view.left - 4, y]; };
    put(String(year), yearAt(middle), 1, aside ? 0 : 0.5, strong, true);
    const dateAt = eye.project([day + 0.5, 0, rows]);
    put(shortDay(day, lang), [dateAt[0], dateAt[1] + 5], aside ? 0 : 0.5, 0, { color: "#dce8e8", background: "#12324a", textAlign: "center" }, true);
    for (let y = Math.ceil(shape.firstYear / 20) * 20; y < shape.firstYear + rows; y += 20) put(String(y), yearAt(y - shape.firstYear + 0.5), 1, aside ? 0 : 0.5);
    MONTHS.forEach((first, month) => {
      const [x, y] = eye.project([first + 15, 0, rows]);
      put(monthName(month, lang, true), [x, y + 5], aside ? 0 : 0.5, 0);
    });
    if (!view.flat && !journey) {
      // Règle des hauteurs, sur la crête la plus proche de face, la plus ancienne de côté.
      const at = (value: number) => eye.project(aside ? [0, share(value, scene.grid.max_m3s), 0] : [366, share(value, scene.grid.max_m3s), rows]);
      const [x, y] = at(0), [high, low] = graduations(scene.grid.max_m3s);
      const top = at(high!)[1];
      bar(aside ? x - 4 : x + 3, top, 1.5, y - top);
      for (const value of [high, 0, low]) {
        if (value === undefined) continue;
        const [, level] = at(value);
        bar(aside ? x - 8 : x + 3, level, 5, 1.5);
        put(flow(value, lang, false, true), [aside ? x - 6 : x + 11, level], aside ? 1 : 0, 0.5, { fontWeight: "500" });
      }
      put("m³/s", [aside ? x - 6 : x + 11, top - 17], aside ? 1 : 0, 0.5, { fontWeight: "500" });
    }
    if (hover && hover.year !== year) put(`${hover.year}, ${shortDay(hover.day, lang)}`, [hover.x, hover.y - 10], 0.5, 1, { background: "#dce8e8", color: "#12324a", textAlign: "center" }, true);
    const h = shape.rows[row] && heightAt(shape.rows[row]!, day + 0.5);
    if (h !== null && h !== undefined && exists(year, day)) {
      const [x, y] = eye.project([day + 0.5, h, row + 1 - view.flat / 2]);
      const dot = document.createElement("i");
      Object.assign(dot.style, { position: "absolute", left: `${x - 6}px`, top: `${y - 6}px`, width: "12px", height: "12px", borderRadius: "50%", background: "#a3154f", border: "2px solid #dce8e8" });
      nodes.push(dot);
    } else {
      // Le sol vide de l'année choisie peut être caché : l'absence s'écrit là où serait le point.
      const [x, y] = eye.project([day + 0.5, 0, middle]);
      put(lang === "fr" ? "pas de mesure" : "no reading", [x, y], 0.5, 0.5, { color: "#a3154f", background: "#fff", outline: "1.5px solid #a3154f", textAlign: "center" }, true);
    }
    marks.replaceChildren(...nodes);
  };

  const find = (event: MouseEvent) => {
    const box = canvas.getBoundingClientRect();
    // Un clic arrive en pixels entiers : on vise le milieu du pixel, pas son bord, qui touche l'année voisine.
    const x = Math.floor(event.clientX) + 0.5 - box.left, y = Math.floor(event.clientY) + 0.5 - box.top;
    return { x, y, hit: eye?.pick(x, y) ?? null };
  };
  const click = (event: MouseEvent) => {
    const { hit } = find(event);
    if (hit) options.onSelect({ ...scene.selection, ...hit });
  };
  const move = (event: PointerEvent) => {
    if (event.pointerType !== "mouse") return;
    const { x, y, hit } = find(event);
    canvas.style.cursor = hit ? "crosshair" : "";
    // Une image calculée sans carte graphique est trop lente pour suivre la souris.
    if (!fast || (hit?.year === hover?.year && hit?.day === hover?.day)) return;
    hover = hit && { ...hit, x, y };
    ask();
  };
  const leave = () => { if (hover) { hover = null; ask(); } };
  const lost = () => options.onLost();
  canvas.addEventListener("click", click);
  canvas.addEventListener("pointermove", move);
  canvas.addEventListener("pointerleave", leave);
  canvas.addEventListener("webglcontextlost", lost);
  const size = new ResizeObserver(([entry]) => {
    ({ width, height } = entry!.contentRect);
    ask();
  });
  size.observe(host);
  load();
  // Le navigateur vide le dessin WebGL après chaque image : à l'impression, il sortirait noir. Une copie 2D le remplace.
  const paper = document.createElement("canvas");
  Object.assign(paper.style, { position: "absolute", inset: "0", width: "100%", height: "100%" });
  const print = () => {
    if (journey) journey.start = -Infinity;
    cancelAnimationFrame(frame);
    draw(performance.now());
    [paper.width, paper.height] = [canvas.width, canvas.height];
    paper.getContext("2d")!.drawImage(canvas, 0, 0);
    canvas.after(paper);
  };
  const printed = () => paper.remove();
  addEventListener("beforeprint", print);
  addEventListener("afterprint", printed);

  const landscape: Landscape = {
    update(change) {
      const [grid, viewpoint] = [scene.grid, scene.viewpoint];
      Object.assign(scene, change);
      if (scene.grid !== grid) {
        shape = relief(scene.grid);
        edges = outline(shape);
        hover = null;
        load();
      }
      if (scene.viewpoint !== viewpoint) {
        const to = VIEWS[scene.viewpoint];
        hover = null;
        if (options.reducedMotion) view = { ...to };
        else journey = { from: view, to, start: performance.now() };
      }
      ask();
    },
    destroy() {
      if (ended) return;
      ended = true;
      cancelAnimationFrame(frame);
      size.disconnect();
      removeEventListener("beforeprint", print);
      removeEventListener("afterprint", printed);
      paper.remove();
      canvas.removeEventListener("webglcontextlost", lost);
      gl.deleteBuffer(landBuffer);
      gl.deleteBuffer(lineBuffer);
      gl.deleteVertexArray(landArray);
      gl.deleteVertexArray(lineArray);
      gl.deleteProgram(land.built);
      gl.deleteProgram(line.built);
      // Sans cela, le navigateur garde le contexte jusqu'au ramasse-miettes.
      gl.getExtension("WEBGL_lose_context")?.loseContext();
      canvas.remove();
      marks.remove();
    },
  };
  return landscape;
};
