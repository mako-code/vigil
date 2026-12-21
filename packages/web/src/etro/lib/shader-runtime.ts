/**
 * The shared stage. Every shader on a page draws through one WebGL2 context, on one canvas that is never in the
 * document. A browser gives a page about sixteen contexts and takes the oldest away after that, so a list of fifty
 * shader avatars cannot each have one.
 *
 * How a frame goes: every surface that needs paint is given a box on the shared canvas, drawn there, and then
 * copied into its own small 2D canvas with `drawImage`. The copy stays in the element, so it scrolls, clips and
 * stacks like any other content, costs nothing while it rests, and survives the loss of the context. Surfaces that
 * need paint in the same frame are packed side by side and copied out together.
 *
 * Nothing draws while a surface is off screen, while the tab is hidden, or once it is at rest.
 */
import { readTheme, watchTheme, type Ground, type Theme } from "@/etro/lib/shader-runtime-color";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license
import { VERTEX, frag } from "@/etro/lib/shader-runtime-glsl";

export * from "@/etro/lib/shader-runtime-color";
export * from "@/etro/lib/shader-runtime-glsl";
export * from "@/etro/lib/shader-runtime-seed";

export type UniformValue = number | readonly number[] | Float32Array;
export type Uniforms = Record<string, UniformValue>;
export type Textures = Record<string, WebGLTexture | null>;

type Slot = { loc: WebGLUniformLocation; type: number; size: number };
/**
 * `fence` follows the program's first draw, its warm-up on one pixel: undefined until it is drawn, a sync while the GPU
 * is still building it, null once it has.
 */
type Program = { program: WebGLProgram; slots: Map<string, Slot>; ready: boolean; shaders: WebGLShader[]; fence?: WebGLSync | null };
export type Target = { fbo: WebGLFramebuffer; texture: WebGLTexture; w: number; h: number; format: number };

/** Device pixels per CSS pixel, at most. */
export const MAX_DPR = 2;
/** Script time a frame may spend on surfaces at rest that only need painting once, in ms. Live surfaces always draw. */
const BUDGET = 5;
/**
 * Work that is not ready yet (a program compiling, the GPU building it, a picture not yet there for a prime) is looked
 * at again on a timer that backs off, from 50 ms to 400 ms, never on every frame: nothing changes on screen while it
 * waits, so asking for frames would only spend battery. A frame is asked for once there is something to draw.
 */
const WAIT_MIN = 50;
const WAIT_MAX = 400;
/** An off-screen surface tries its one-pixel prime this many times at most, then waits to be seen. */
const PRIME_TRIES = 8;
const START = 1024;

export type Frame = {
  gl: WebGL2RenderingContext;
  stage: Stage;
  /** The surface's size in device px. */
  w: number;
  h: number;
  /** Device px per CSS px in use, after the cap and the surface's own scale. */
  dpr: number;
  /** The surface's clock in seconds. It stands still while the surface rests, is paused or is off screen. */
  t: number;
  /** Seconds since the frame before. 0 on a still frame. */
  dt: number;
  theme: Theme;
  /** Reduced motion: this is the one composed frame. */
  still: boolean;
  /** Covers the surface (or the target in use) with a fragment shader. `body` is GLSL after the shared header. */
  paint: (body: string, uniforms?: Uniforms, textures?: Textures) => void;
  /** Runs `fn` drawing into an offscreen target, then returns to the surface. */
  into: (target: Target, fn: () => void) => void;
};

export type DrawFn = (frame: Frame) => boolean | void;
export type SurfaceState = "pending" | "ready" | "fallback";

/** One element's share of the stage. */
export class Surface {
  ctx: CanvasRenderingContext2D | null;
  /** Moves unprompted while on screen: an ambient backdrop or live data. */
  ambient = false;
  paused = false;
  still = false;
  stillAt = 0;
  /** The paradigm's ambient speed. 0 stops an ambient surface. */
  speed = 1;
  /** Resolution against the device's. 0.5 draws a backdrop at half size and lets the browser scale it. */
  scale = 1;
  /** Most frames a second for an ambient surface. 0 is every frame. */
  fps = 0;
  ground: Ground = "card";
  visible = false;
  dirty = true;
  more = false;
  painted = false;
  /** Draws once on a single pixel while still off screen, so its targets and pipelines exist before it is seen. */
  prime = false;
  primed = false;
  primeTries = 0;
  /** When a prime that drew nothing may be tried again, in performance.now() ms. */
  primeAt = 0;
  failed = false;
  /** The box in CSS px, and in device px where the browser reports it. */
  cssW = 0;
  cssH = 0;
  devW = 0;
  devH = 0;
  time = 0;
  last = 0;
  lastDraw = 0;

  readonly stage: Stage;
  readonly el: HTMLElement;
  readonly canvas: HTMLCanvasElement;
  public draw: DrawFn;

  constructor(
    stage: Stage,
    el: HTMLElement,
    canvas: HTMLCanvasElement,
    draw: DrawFn,
  ) {
    this.stage = stage;
    this.el = el;
    this.canvas = canvas;
    this.draw = draw;
    this.ctx = canvas.getContext("2d");
  }

  runs() {
    return this.ambient && !this.paused && !this.still && this.speed > 0;
  }

  /** Asks for one more frame. Call it when anything the drawing reads has changed. */
  invalidate() {
    this.dirty = true;
    // Without a context there is nothing to repaint with, so what would be stale gives way to the static version.
    if (this.stage.lost) this.setState("fallback");
    this.stage.schedule();
  }

  setState(state: SurfaceState) {
    if (this.el.dataset.gl !== state) this.el.dataset.gl = state;
  }
}

export class Stage {
  readonly canvas: HTMLCanvasElement | null = null;
  gl: WebGL2RenderingContext | null = null;
  /** False where there is no WebGL2. Surfaces then keep their static fallback. */
  readonly ok: boolean = false;
  lost = false;
  /** Counts context restores. Anything made with the old context is made again. */
  generation = 0;
  readonly surfaces = new Set<Surface>();
  /** Frames drawn so far. It stops counting while every surface rests. */
  frames = 0;
  /** Whether float color targets can be drawn to: the density plot counts in one. */
  floatTargets = false;
  maxSize = 4096;

  private programs = new Map<string, Program>();
  private textures = new WeakMap<object, Map<string, { gen: number; texture: WebGLTexture; version: unknown }>>();
  private resources = new WeakMap<object, Map<string, { gen: number; value: unknown }>>();
  private targets = new Map<string, Target>();
  private raf = 0;
  private W = START;
  private H = START;
  private penX = 0;
  private penY = 0;
  private rowH = 0;
  private batch: { s: Surface; x: number; y: number; w: number; h: number }[] = [];
  private box: [number, number, number, number] = [0, 0, 1, 1];
  private current: Surface | null = null;
  private frameInfo: Frame;
  private io: IntersectionObserver | null = null;
  private ro: ResizeObserver | null = null;
  private byEl = new WeakMap<Element, Surface>();
  private parallel: { COMPLETION_STATUS_KHR: number } | null = null;
  /** Set while a frame's program is still compiling, so the surface is tried again next frame. */
  private waiting = false;
  /** Counts passes drawn, so a surface that was set up can be told from one that had nothing to draw yet. */
  private passes = 0;
  private warmed = new Set<string>();
  private toWarm: Program[] = [];
  private warmRaf = 0;
  /** Programs a surface asked for that are still building, looked at by `poll`. */
  private pending = new Set<Program>();
  private waitTimer = 0;
  private waitDelay = WAIT_MIN;

  constructor() {
    this.frameInfo = {
      gl: null as unknown as WebGL2RenderingContext,
      stage: this,
      w: 1,
      h: 1,
      dpr: 1,
      t: 0,
      dt: 0,
      theme: null as unknown as Theme,
      still: false,
      paint: (body, uniforms, textures) => this.paint(body, uniforms, textures),
      into: (target, fn) => this.into(target, fn),
    };
    if (typeof document === "undefined") return;
    const canvas = document.createElement("canvas");
    canvas.width = this.W;
    canvas.height = this.H;
    const gl = canvas.getContext("webgl2", { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: false });
    if (!gl) return;
    this.canvas = canvas;
    this.gl = gl;
    this.ok = true;
    this.frameInfo.gl = gl;
    this.setup();
    canvas.addEventListener("webglcontextlost", (e) => {
      // Asking to keep the canvas is what lets the browser hand the context back.
      e.preventDefault();
      this.lost = true;
      cancelAnimationFrame(this.raf);
      this.raf = 0;
      clearTimeout(this.waitTimer);
      this.waitTimer = 0;
      this.pending.clear();
      this.programs.clear();
      this.targets.clear();
      // A surface at rest keeps the frame it already holds: its pixels are its own. One that was moving, or still
      // waiting for paint, shows its static version until the context is back.
      for (const s of this.surfaces) if (s.runs() || s.more || s.dirty || !s.painted) s.setState("fallback");
    });
    canvas.addEventListener("webglcontextrestored", () => {
      this.lost = false;
      this.generation++;
      this.setup();
      const again = [...this.warmed];
      this.warmed.clear();
      this.toWarm = [];
      this.warm(again);
      for (const s of this.surfaces) s.dirty = true;
      this.schedule();
    });
    watchTheme(() => {
      for (const s of this.surfaces) s.invalidate();
    });
    document.addEventListener("visibilitychange", () => {
      for (const s of this.surfaces) s.last = 0;
      this.schedule();
    });
    this.io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const s = this.byEl.get(entry.target);
          if (!s) continue;
          s.visible = entry.isIntersecting;
          if (!s.visible) s.last = 0;
        }
        this.schedule();
      },
      // A surface is painted half a screen before it scrolls in, so a fling never shows one still waiting. The
      // scroll margin asks the same of a list that scrolls in its own box, where the browser has it.
      { rootMargin: "50% 0px 50% 0px", scrollMargin: "50% 0px 50% 0px" } as IntersectionObserverInit,
    );
    this.ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const s = this.byEl.get(entry.target);
        if (!s) continue;
        const css = entry.contentBoxSize?.[0];
        const dev = entry.devicePixelContentBoxSize?.[0];
        s.cssW = css ? css.inlineSize : entry.contentRect.width;
        s.cssH = css ? css.blockSize : entry.contentRect.height;
        s.devW = dev ? dev.inlineSize : 0;
        s.devH = dev ? dev.blockSize : 0;
        // A report that leaves the surface at the size it was painted at needs no new frame.
        const [w, h] = this.sizeOf(s);
        if (!s.painted || w !== s.canvas.width || h !== s.canvas.height) s.invalidate();
      }
    });
  }

  private setup() {
    const gl = this.gl!;
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.enable(gl.SCISSOR_TEST);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    this.floatTargets = Boolean(gl.getExtension("EXT_color_buffer_float"));
    this.maxSize = Math.min(4096, gl.getParameter(gl.MAX_TEXTURE_SIZE) as number);
    this.parallel = gl.getExtension("KHR_parallel_shader_compile") as { COMPLETION_STATUS_KHR: number } | null;
  }

  // ---------------------------------------------------------------- surfaces

  add(el: HTMLElement, canvas: HTMLCanvasElement, draw: DrawFn): Surface {
    const s = new Surface(this, el, canvas, draw);
    this.surfaces.add(s);
    this.byEl.set(el, s);
    // Until the observers report, the box is read once here.
    s.cssW = el.clientWidth;
    s.cssH = el.clientHeight;
    this.io?.observe(el);
    try {
      this.ro?.observe(el, { box: "device-pixel-content-box" });
    } catch {
      this.ro?.observe(el);
    }
    if (!s.ctx || this.lost) s.setState("fallback");
    this.schedule();
    return s;
  }

  remove(s: Surface) {
    this.surfaces.delete(s);
    this.byEl.delete(s.el);
    this.io?.unobserve(s.el);
    this.ro?.unobserve(s.el);
  }

  /**
   * Makes the shared canvas at least `w` by `h` device px, for a drawing outside the frame loop that copies its
   * picture out from the top left, as a Phase does. Call it between frames only. False when it cannot be that large.
   */
  room(w: number, h: number): boolean {
    if (!this.canvas || w > this.maxSize || h > this.maxSize) return false;
    if (w <= this.W && h <= this.H) return true;
    this.flush();
    this.W = Math.min(this.maxSize, Math.max(this.W, Math.ceil(w / 256) * 256));
    this.H = Math.min(this.maxSize, Math.max(this.H, Math.ceil(h / 256) * 256));
    this.canvas.width = this.W;
    this.canvas.height = this.H;
    return true;
  }

  schedule() {
    if (!this.raf && this.gl && !this.lost && document.visibilityState !== "hidden") this.raf = requestAnimationFrame(this.frame);
  }

  private frame = (now: number) => {
    this.raf = 0;
    const gl = this.gl;
    if (!gl || this.lost || gl.isContextLost() || document.visibilityState === "hidden") return;
    const t0 = performance.now();
    let again = false;
    // Something is waiting on work that is not ready: the timer looks again, and no frame is asked for meanwhile.
    let waits = false;
    let drawn = 0;
    this.penX = this.penY = this.rowH = 0;
    for (const s of this.surfaces) {
      if (s.prime && !s.primed && !s.visible && !s.failed && s.ctx) {
        if (t0 >= s.primeAt && performance.now() - t0 < BUDGET) this.primeOne(s);
        if (!s.primed) waits = true;
        continue;
      }
      if (!s.visible || s.failed || !s.ctx) continue;
      const runs = s.runs();
      if (!s.dirty && !runs && !s.more) continue;
      // A capped surface skips the display frames it does not need.
      if (!s.dirty && runs && !s.more && s.fps && s.lastDraw && now - s.lastDraw < 1000 / s.fps - 3) {
        again = true;
        continue;
      }
      // Surfaces at rest share what is left of the frame. The rest are painted on the frames after.
      if (!runs && !s.more && drawn > 0 && performance.now() - t0 > BUDGET) {
        again = true;
        continue;
      }
      drawn++;
      if (this.render(s, now)) {
        waits = true;
        continue;
      }
      if (s.runs() || s.more || s.dirty) again = true;
      else s.last = 0;
    }
    this.flush();
    if (drawn) this.frames++;
    if (again) this.schedule();
    else if (waits) this.wake();
  };

  /** Looks again, on a timer that backs off, at work that was not ready. */
  private wake() {
    if (this.waitTimer || typeof window === "undefined") return;
    const delay = this.waitDelay;
    this.waitDelay = Math.min(WAIT_MAX, delay * 2);
    this.waitTimer = window.setTimeout(this.poll, delay);
  }

  /** Asks for a frame only once a program has finished building, or a prime is due; otherwise waits longer. */
  private poll = () => {
    this.waitTimer = 0;
    if (!this.gl || this.lost) return;
    let go = false;
    for (const p of this.pending) {
      let done = true;
      try {
        done = this.ready(p);
      } catch {
        // A program that will not compile is for its surface's next draw to report.
      }
      if (done) {
        this.pending.delete(p);
        go = true;
      }
    }
    const now = performance.now();
    let primes = false;
    for (const s of this.surfaces) {
      if (!s.prime || s.primed || s.visible || s.failed || !s.ctx) continue;
      if (now >= s.primeAt) go = true;
      else primes = true;
    }
    if (this.toWarm.length) this.warmSoon();
    if (go) {
      this.waitDelay = WAIT_MIN;
      this.schedule();
    } else if (this.pending.size || primes || this.toWarm.length) this.wake();
  };

  /** A surface's size in device px: the browser's own count where it gives one, capped at twice the CSS size. */
  private sizeOf(s: Surface): [number, number] {
    const cap = Math.min(window.devicePixelRatio || 1, MAX_DPR);
    const exact = s.scale === 1 && s.devW > 0 && (window.devicePixelRatio || 1) <= MAX_DPR;
    let w = Math.max(1, exact ? s.devW : Math.round(s.cssW * cap * s.scale));
    let h = Math.max(1, exact ? s.devH : Math.round(s.cssH * cap * s.scale));
    const shrink = Math.min(1, this.maxSize / w, this.maxSize / h);
    if (shrink < 1) {
      w = Math.max(1, Math.floor(w * shrink));
      h = Math.max(1, Math.floor(h * shrink));
    }
    return [w, h];
  }

  /** Draws a surface into the shared canvas. True when its program is not ready yet, so it waits. */
  private render(s: Surface, now: number): boolean {
    const gl = this.gl!;
    s.dirty = false;
    if (s.cssW < 1 || s.cssH < 1) return false;
    const [w, h] = this.sizeOf(s);
    if (w > this.W || h > this.H) {
      this.flush();
      this.W = Math.min(this.maxSize, Math.max(this.W, Math.ceil(w / 256) * 256));
      this.H = Math.min(this.maxSize, Math.max(this.H, Math.ceil(h / 256) * 256));
      this.canvas!.width = this.W;
      this.canvas!.height = this.H;
      this.penX = this.penY = this.rowH = 0;
    }
    if (this.penX + w > this.W) {
      this.penX = 0;
      this.penY += this.rowH;
      this.rowH = 0;
    }
    if (this.penY + h > this.H) {
      this.flush();
      this.penX = this.penY = this.rowH = 0;
    }
    const x = this.penX;
    const y = this.penY;
    this.penX += w;
    this.rowH = Math.max(this.rowH, h);

    if (s.canvas.width !== w) s.canvas.width = w;
    if (s.canvas.height !== h) s.canvas.height = h;

    const dt = s.last ? Math.min(100, now - s.last) : 0;
    s.last = now;
    s.lastDraw = now;
    if (s.runs()) s.time += dt * s.speed;

    const f = this.frameInfo;
    f.w = w;
    f.h = h;
    f.dpr = w / s.cssW;
    f.t = s.still ? s.stillAt : s.time / 1000;
    f.dt = s.still ? 0 : dt / 1000;
    f.theme = readTheme(s.el);
    f.still = s.still;
    this.current = s;
    this.box = [x, y, w, h];
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(x, y, w, h);
    gl.scissor(x, y, w, h);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    let more = false;
    this.waiting = false;
    try {
      more = s.draw(f) === true;
    } catch (error) {
      // A shader that will not compile leaves its surface on the fallback. Nothing else stops.
      s.failed = true;
      s.setState("fallback");
      console.error("[etro shader-runtime]", error);
      return false;
    }
    if (this.waiting) {
      // Its program is still compiling. The surface keeps what it shows and is drawn once the program is ready.
      s.dirty = true;
      return true;
    }
    s.more = more && !s.still;
    s.primed = true;
    this.batch.push({ s, x, y, w, h });
    return false;
  }

  /** Runs a surface's drawing once on one pixel and keeps nothing of it. */
  private primeOne(s: Surface) {
    const gl = this.gl!;
    const f = this.frameInfo;
    f.w = f.h = 1;
    f.dpr = 1;
    f.t = 0;
    f.dt = 0;
    f.theme = readTheme(s.el);
    f.still = true;
    this.current = s;
    this.box = [0, 0, 1, 1];
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, 1, 1);
    gl.scissor(0, 0, 1, 1);
    this.waiting = false;
    const before = this.passes;
    try {
      s.draw(f);
    } catch {
      s.primed = true;
      return;
    }
    // A surface whose picture has not arrived draws nothing. It is tried again on the timer, backing off, a few times
    // at most; after that it is painted when it is seen.
    if ((!this.waiting && this.passes > before) || ++s.primeTries >= PRIME_TRIES) s.primed = true;
    else s.primeAt = performance.now() + Math.min(WAIT_MAX * 2, WAIT_MIN * 2 ** (s.primeTries - 1));
  }

  /** Copies every surface drawn so far out of the shared canvas into its own. */
  private flush() {
    const batch = this.batch;
    for (let i = 0; i < batch.length; i++) {
      const { s, x, y, w, h } = batch[i]!;
      const ctx = s.ctx!;
      ctx.globalCompositeOperation = "copy";
      ctx.drawImage(this.canvas!, x, this.H - y - h, w, h, 0, 0, w, h);
      if (!s.painted || s.el.dataset.gl !== "ready") {
        s.painted = true;
        s.setState("ready");
      }
    }
    batch.length = 0;
  }

  // ---------------------------------------------------------------- drawing

  program(body: string): Program {
    return this.programs.get(body) ?? this.build(body, VERTEX, frag(body));
  }

  /** A program from full vertex and fragment sources, for the few draws that are not one triangle. */
  programFrom(key: string, vertex: string, fragment: string): Program {
    return this.programs.get(key) ?? this.build(key, vertex, fragment);
  }

  /**
   * Starts a program compiling and returns at once. Compiling a shader can take 50 to 100 ms, far more than a
   * frame, so where the browser can do it off the main thread nothing here waits for it: a surface keeps its static
   * version until `ready` says its program is in.
   */
  private build(key: string, vertex: string, fragment: string): Program {
    const gl = this.gl!;
    const program = gl.createProgram()!;
    const shaders = [
      [gl.VERTEX_SHADER, vertex],
      [gl.FRAGMENT_SHADER, fragment],
    ].map(([type, source]) => {
      const shader = gl.createShader(type as number)!;
      gl.shaderSource(shader, source as string);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
      return shader;
    });
    gl.linkProgram(program);
    const made: Program = { program, slots: new Map(), ready: false, shaders, fence: undefined };
    this.programs.set(key, made);
    return made;
  }

  /** True once a program has compiled and linked. Throws, once, if it could not. */
  private linked(p: Program): boolean {
    const gl = this.gl!;
    if (this.parallel && !gl.getProgramParameter(p.program, this.parallel.COMPLETION_STATUS_KHR)) return false;
    if (!gl.getProgramParameter(p.program, gl.LINK_STATUS) && !gl.isContextLost()) {
      const log = p.shaders.map((sh) => gl.getShaderInfoLog(sh)).join("\n") + (gl.getProgramInfoLog(p.program) ?? "");
      throw new Error(log || "shader failed to compile");
    }
    return true;
  }

  /**
   * True once a program has compiled, linked and been built for drawing. Throws, once, if it could not compile.
   *
   * A browser builds a program for the GPU at its first draw, and where it has no parallel compile it does that only
   * when something reads the result: the first copy into a surface then waited for all of it, 100 to 670 ms on a phone
   * at 4x. So a program is first drawn on one pixel by the warm-up, outside any surface's frame, with a fence after it.
   * The fence lets the GPU build it while the page keeps drawing; until it passes, a surface keeps what it shows.
   */
  ready(p: Program): boolean {
    if (p.ready) return true;
    if (!this.linked(p)) return false;
    if (p.fence === undefined) {
      this.queueWarm(p);
      return false;
    }
    if (p.fence) {
      const gl = this.gl!;
      if (gl.getSyncParameter(p.fence, gl.SYNC_STATUS) !== gl.SIGNALED && !gl.isContextLost()) return false;
      gl.deleteSync(p.fence);
      p.fence = null;
    }
    p.slots = this.slotsOf(p.program);
    p.ready = true;
    return true;
  }

  /**
   * Gets programs ready before they are needed. Compiling is one wait; the GPU's own pipeline for a program is
   * another, and it is built at the program's first draw, where it can hold frames back for a quarter of a second.
   * So each program is drawn once, on one pixel, as soon as it has compiled, while the page is still starting.
   */
  warm(bodies: string[]) {
    if (!this.gl || this.lost) return;
    for (const body of bodies) {
      if (this.warmed.has(body)) continue;
      this.warmed.add(body);
      this.queueWarm(this.program(body));
    }
  }

  /** Puts a program in line for its one-pixel first draw. */
  private queueWarm(p: Program) {
    if (p.fence !== undefined || this.toWarm.includes(p)) return;
    this.toWarm.push(p);
    this.warmSoon();
  }

  /** A frame for the warm-up once a program in line has compiled; until then the wait timer looks again. */
  private warmSoon() {
    if (this.warmRaf || !this.gl || this.lost) return;
    const compiled = this.toWarm.some((p) => {
      try {
        return this.linked(p);
      } catch {
        return true;
      }
    });
    if (compiled) this.warmRaf = requestAnimationFrame(this.warmStep);
    else this.wake();
  }

  /**
   * Draws one compiled program a frame on one pixel, then fences it. It runs in a frame callback of its own, never
   * between a frame's surface draws and their copies, so the pixel it draws is cleared before any surface uses it.
   */
  private warmStep = () => {
    this.warmRaf = 0;
    const gl = this.gl;
    if (!gl || this.lost) return;
    // One a frame, so the waits never stack up in a single frame.
    const failed = new Set<Program>();
    const at = this.toWarm.findIndex((p) => {
      try {
        return this.linked(p);
      } catch {
        failed.add(p);
        return true;
      }
    });
    if (at >= 0) {
      const [p] = this.toWarm.splice(at, 1);
      // A program that did not compile is left for ready() to report to its surface.
      if (failed.has(p!)) p!.fence = null;
      else if (p!.fence === undefined) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(0, 0, 1, 1);
        gl.scissor(0, 0, 1, 1);
        gl.useProgram(p!.program);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        p!.fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
        gl.flush();
        // Surfaces waiting on it look again on the frames that follow.
        this.schedule();
      }
    }
    if (this.toWarm.length) this.warmSoon();
  };

  private slotsOf(program: WebGLProgram) {
    const gl = this.gl!;
    const slots = new Map<string, Slot>();
    const n = (gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS) as number) || 0;
    for (let i = 0; i < n; i++) {
      const info = gl.getActiveUniform(program, i);
      if (!info) continue;
      const loc = gl.getUniformLocation(program, info.name);
      if (loc) slots.set(info.name.replace(/\[0\]$/, ""), { loc, type: info.type, size: info.size });
    }
    return slots;
  }

  set(p: Program, name: string, value: UniformValue) {
    const slot = p.slots.get(name);
    if (!slot) return;
    const gl = this.gl!;
    const v = typeof value === "number" ? [value] : (value as number[]);
    switch (slot.type) {
      case gl.FLOAT:
        gl.uniform1fv(slot.loc, v);
        break;
      case gl.FLOAT_VEC2:
        gl.uniform2fv(slot.loc, v);
        break;
      case gl.FLOAT_VEC3:
        gl.uniform3fv(slot.loc, v);
        break;
      case gl.FLOAT_VEC4:
        gl.uniform4fv(slot.loc, v);
        break;
      case gl.INT:
      case gl.BOOL:
        gl.uniform1iv(slot.loc, v);
        break;
      case gl.UNSIGNED_INT:
        gl.uniform1uiv(slot.loc, v);
        break;
      case gl.FLOAT_MAT3:
        gl.uniformMatrix3fv(slot.loc, false, v);
        break;
    }
  }

  /** Binds a program and sets the shared uniforms and its own. Returns it for a draw that is not one triangle. */
  use(p: Program, uniforms?: Uniforms, textures?: Textures): Program | null {
    const gl = this.gl!;
    if (!this.ready(p)) {
      this.waiting = true;
      this.pending.add(p);
      return null;
    }
    const f = this.frameInfo;
    const s = this.current;
    const th = f.theme;
    gl.useProgram(p.program);
    this.set(p, "u_box", this.box);
    this.set(p, "u_dpr", f.dpr);
    this.set(p, "u_time", f.t);
    if (th) {
      this.set(p, "u_ground", s?.ground === "page" ? th.page : s?.ground === "muted" ? th.muted : th.card);
      this.set(p, "u_ink", th.ink);
      this.set(p, "u_quiet", th.quiet);
      this.set(p, "u_line", th.line);
      this.set(p, "u_mark", th.mark);
      this.set(p, "u_signal", th.signal);
      this.set(p, "u_dark", th.dark ? 1 : 0);
      this.set(p, "u_strong", th.strong ? 1 : 0);
    }
    if (uniforms) for (const name in uniforms) this.set(p, name, uniforms[name]!);
    let unit = 0;
    this.passes++;
    if (textures)
      for (const name in textures) {
        const slot = p.slots.get(name);
        if (!slot) continue;
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, textures[name] ?? null);
        gl.uniform1i(slot.loc, unit++);
      }
    return p;
  }

  private paint(body: string, uniforms?: Uniforms, textures?: Textures) {
    if (this.use(this.program(body), uniforms, textures)) this.gl!.drawArrays(this.gl!.TRIANGLES, 0, 3);
  }

  private into(target: Target, fn: () => void) {
    const gl = this.gl!;
    const keep = this.box;
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
    gl.viewport(0, 0, target.w, target.h);
    gl.disable(gl.SCISSOR_TEST);
    this.box = [0, 0, target.w, target.h];
    try {
      fn();
    } finally {
      this.box = keep;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.enable(gl.SCISSOR_TEST);
      gl.viewport(keep[0], keep[1], keep[2], keep[3]);
      gl.scissor(keep[0], keep[1], keep[2], keep[3]);
      gl.disable(gl.BLEND);
    }
  }

  // ---------------------------------------------------------------- textures and targets

  /**
   * A picture as a texture, uploaded once and kept for as long as the picture object lives. Row 0 is the top of the
   * picture and values stay as stored (encoded sRGB), so a shader samples it with `sh_uv()` and does its tone
   * arithmetic on the same numbers a canvas would. Pass a new `version` to upload again. A picture asked for with
   * mipmaps and without is kept as two textures, so one component's filtering never reaches another's.
   */
  texture(source: TexImageSource & object, options: { mips?: boolean; smooth?: boolean; version?: unknown } = {}): WebGLTexture {
    const gl = this.gl!;
    const smooth = options.smooth !== false;
    let kinds = this.textures.get(source);
    if (!kinds) this.textures.set(source, (kinds = new Map()));
    const kind = `${options.mips ? "m" : ""}${smooth ? "s" : ""}`;
    const hit = kinds.get(kind);
    if (hit && hit.gen === this.generation && hit.version === options.version) return hit.texture;
    const texture = hit && hit.gen === this.generation ? hit.texture : gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, source);
    if (options.mips) gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, options.mips ? gl.LINEAR_MIPMAP_LINEAR : smooth ? gl.LINEAR : gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, smooth ? gl.LINEAR : gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    kinds.set(kind, { gen: this.generation, texture, version: options.version });
    return texture;
  }

  /** An offscreen target, kept by name and remade when its size changes. */
  target(key: string, w: number, h: number, format: "rgba8" | "r16f" | "r32f" = "rgba8", smooth = false): Target {
    const gl = this.gl!;
    const internal = format === "r16f" ? gl.R16F : format === "r32f" ? gl.R32F : gl.RGBA8;
    const hit = this.targets.get(key);
    if (hit && hit.w === w && hit.h === h && hit.format === internal) return hit;
    if (hit) {
      gl.deleteFramebuffer(hit.fbo);
      gl.deleteTexture(hit.texture);
    }
    const texture = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texStorage2D(gl.TEXTURE_2D, 1, internal, w, h);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, smooth ? gl.LINEAR : gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, smooth ? gl.LINEAR : gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const fbo = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    const made = { fbo, texture, w, h, format: internal };
    this.targets.set(key, made);
    return made;
  }

  /**
   * Reads a target back without waiting for the GPU. The pixels are copied into a buffer on the GPU's side now and
   * handed to `done` on a later frame, once the GPU says they are there. A plain readPixels would stop the main
   * thread until the GPU caught up.
   */
  readLater(target: Target, done: (pixels: Uint8Array) => void) {
    const gl = this.gl!;
    const buffer = gl.createBuffer()!;
    const bytes = target.w * target.h * 4;
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer);
    gl.bufferData(gl.PIXEL_PACK_BUFFER, bytes, gl.STREAM_READ);
    gl.readPixels(0, 0, target.w, target.h, gl.RGBA, gl.UNSIGNED_BYTE, 0);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)!;
    gl.flush();
    const generation = this.generation;
    const poll = () => {
      if (this.lost || generation !== this.generation) return;
      const state = gl.clientWaitSync(sync, 0, 0);
      // Waiting on the GPU changes nothing on screen, so it is looked at on a timer, not every frame.
      if (state === gl.TIMEOUT_EXPIRED) return void setTimeout(poll, 16);
      gl.deleteSync(sync);
      if (state !== gl.WAIT_FAILED) {
        const out = new Uint8Array(bytes);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer);
        gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, out);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
        done(out);
      }
      gl.deleteBuffer(buffer);
    };
    setTimeout(poll, 16);
  }

  /** Something a component makes with the context (a buffer, a data texture), made again after a restore. */
  resource<T>(owner: object, key: string, create: (gl: WebGL2RenderingContext) => T): T {
    let map = this.resources.get(owner);
    if (!map) this.resources.set(owner, (map = new Map()));
    const hit = map.get(key);
    if (hit && hit.gen === this.generation) return hit.value as T;
    const value = create(this.gl!);
    map.set(key, { gen: this.generation, value });
    return value;
  }

  // ---------------------------------------------------------------- one-off draws

  /**
   * Draws once at a given size, outside the frame loop, and hands the pixels to `take` before anything else is
   * drawn. For a texture tile made once, or a measurement.
   */
  once(w: number, h: number, el: HTMLElement, draw: (frame: Frame) => void, take: (canvas: HTMLCanvasElement, sx: number, sy: number) => void): boolean {
    const gl = this.gl;
    if (!gl || this.lost || w > this.W || h > this.H) return false;
    const f = this.frameInfo;
    f.w = w;
    f.h = h;
    f.dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
    f.t = 0;
    f.dt = 0;
    f.theme = readTheme(el);
    f.still = true;
    this.current = null;
    this.box = [0, 0, w, h];
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, w, h);
    gl.scissor(0, 0, w, h);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    this.waiting = false;
    draw(f);
    if (this.waiting) return false;
    take(this.canvas!, 0, this.H - h);
    return true;
  }
}

let stage: Stage | null = null;

/** The page's one stage. Made on first use, in the browser only. */
export function getStage(): Stage {
  return (stage ??= new Stage());
}
