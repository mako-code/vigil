/**
 * The GLSL every shader here starts from. One vertex shader covers the surface with a single triangle. The fragment
 * header declares the surface's box, the clock and Etro's colors, and gives the few tools the shaders share: color
 * conversion, an integer hash that gives the same numbers on every GPU, Etro's ordered dither, and edge coverage.
 *
 * Nothing in here can glow. There is no blur, no kernel that reads neighbors to soften, and no light that falls off.
 * `sh_cover` smooths an edge over one pixel and nothing wider.
 */

export const VERTEX = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

export const HEADER = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

// This surface's box inside the shared canvas, in device px: x, y, width, height. Many surfaces share one canvas,
// so a shader never reads gl_FragCoord itself.
uniform vec4 u_box;
// Device px per CSS px, the surface's clock in seconds, and its theme.
uniform float u_dpr;
uniform float u_time;
uniform vec3 u_ground;
uniform vec3 u_ink;
uniform vec3 u_quiet;
uniform vec3 u_line;
uniform vec3 u_mark;
uniform vec3 u_signal;
uniform float u_dark;
uniform float u_strong;

out vec4 o;

// Device px from the surface's top left, at pixel centers.
vec2 sh_px() { return vec2(gl_FragCoord.x - u_box.x, u_box.w - (gl_FragCoord.y - u_box.y)); }
vec2 sh_size() { return u_box.zw; }
// 0 to 1 across the surface from its top left.
vec2 sh_uv() { return sh_px() / u_box.zw; }

// ---- color. Uniforms are linear RGB; a shader mixes in linear light or OKLab and encodes once on the way out.
vec3 sh_encode(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}
vec3 sh_decode(vec3 c) {
  return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c));
}
vec3 sh_oklab(vec3 c) {
  vec3 lms = pow(max(mat3(0.4122214708, 0.2119034982, 0.0883024619, 0.5363325363, 0.6806995451, 0.2817188376, 0.0514459929, 0.1073969566, 0.6299787005) * c, 0.0), vec3(1.0 / 3.0));
  return mat3(0.2104542553, 1.9779984951, 0.0259040371, 0.7936177850, -2.4285922050, 0.7827717662, -0.0040720468, 0.4505937099, -0.8086757660) * lms;
}
vec3 sh_linear(vec3 lab) {
  vec3 lms = mat3(1.0, 1.0, 1.0, 0.3963377774, -0.1055613458, -0.0894841775, 0.2158037573, -0.0638541728, -1.2914855480) * lab;
  lms = lms * lms * lms;
  return mat3(4.0767416621, -1.2684380046, -0.0041960863, -3.3077115913, 2.6097574011, -0.7034186147, 0.2309699292, -0.3413193965, 1.7076147010) * lms;
}
// Two linear colors mixed in OKLab, so a lavender and a teal meet without a gray between them.
vec3 sh_mix(vec3 a, vec3 b, float t) { return sh_linear(mix(sh_oklab(a), sh_oklab(b), t)); }
float sh_luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }

// ---- an integer hash: the same on every GPU, so seeded art is the same everywhere.
uint sh_pcg(uint v) {
  uint s = v * 747796405u + 2891336453u;
  uint w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  return (w >> 22u) ^ w;
}
float sh_hash(ivec2 p, uint seed) {
  return float(sh_pcg(uint(p.x) + sh_pcg(uint(p.y) + sh_pcg(seed)))) * (1.0 / 4294967296.0);
}
// Smooth noise on that hash, 0 to 1. With a period, it repeats every that many cells, for a tile.
float sh_noise(vec2 p, uint seed, int period) {
  ivec2 i = ivec2(floor(p));
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  ivec2 j = i + 1;
  if (period > 0) {
    i = ((i % period) + period) % period;
    j = ((j % period) + period) % period;
  }
  float a = sh_hash(i, seed);
  float b = sh_hash(ivec2(j.x, i.y), seed);
  float c = sh_hash(ivec2(i.x, j.y), seed);
  float d = sh_hash(j, seed);
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

// ---- Etro's ordered dither: the same Bayer matrices the dither item draws with, as thresholds strictly between
// 0 and 1.
int sh_b2(ivec2 p) { return ((p.y & 1) * 3) ^ ((p.x & 1) * 2); }
float sh_bayer4(ivec2 p) { return (float(4 * sh_b2(p) + sh_b2(p >> 1)) + 0.5) / 16.0; }
float sh_bayer8(ivec2 p) { return (float(16 * sh_b2(p) + 4 * sh_b2(p >> 1) + sh_b2(p >> 2)) + 0.5) / 64.0; }
// An even, unpatterned order: interleaved gradient noise.
float sh_scatter(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }

// ---- edges. d is a signed distance in device px, negative inside. One pixel of smoothing and nothing wider.
float sh_cover(float d) { return clamp(0.5 - d, 0.0, 1.0); }
// A line of half-width w px around the zero of a field f, by the field's own slope.
float sh_iso(float f, float w) { return sh_cover(abs(f) / max(fwidth(f), 1e-6) - w); }
// 1 where a field f is above zero, with the same one pixel edge.
float sh_step(float f) { return clamp(f / max(fwidth(f), 1e-6) + 0.5, 0.0, 1.0); }
`;

/** A whole fragment shader from its body. */
export const frag = (body: string) => `${HEADER}\n${body}`;
