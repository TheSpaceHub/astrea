/**
 * GLSL for the Moon-centred scene. Everything is procedural: no textures, no data.
 * Moon: multi-scale crater field (analytic slopes + rim shadows), maria biased to the near side,
 * lunar photometry (Lommel-Seeliger / Lambert blend, no limb darkening), earthshine and the
 * Earth's umbra/penumbra. Earth: noise continents, oceans with glint, clouds, night lights, the
 * Moon's shadow. When the NASA SVS textures arrive they replace `moonAlbedo` / the crater normals.
 */

const COMMON = /* glsl */ `
const float M_PI = 3.14159265359;

vec3 mod289(vec3 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec4 mod289(vec4 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec4 permute(vec4 x) { return mod289(((x * 34.0) + 10.0) * x); }
vec4 taylorInvSqrt(vec4 r) { return 1.79284291400159 - 0.85373472095314 * r; }

// 3D simplex noise (Ashima Arts / Stefan Gustavson, MIT)
float snoise(vec3 v) {
  const vec2 C = vec2(1.0 / 6.0, 1.0 / 3.0);
  const vec4 D = vec4(0.0, 0.5, 1.0, 2.0);
  vec3 i = floor(v + dot(v, C.yyy));
  vec3 x0 = v - i + dot(i, C.xxx);
  vec3 g = step(x0.yzx, x0.xyz);
  vec3 l = 1.0 - g;
  vec3 i1 = min(g.xyz, l.zxy);
  vec3 i2 = max(g.xyz, l.zxy);
  vec3 x1 = x0 - i1 + C.xxx;
  vec3 x2 = x0 - i2 + C.yyy;
  vec3 x3 = x0 - D.yyy;
  i = mod289(i);
  vec4 p = permute(permute(permute(
            i.z + vec4(0.0, i1.z, i2.z, 1.0))
          + i.y + vec4(0.0, i1.y, i2.y, 1.0))
          + i.x + vec4(0.0, i1.x, i2.x, 1.0));
  float n_ = 0.142857142857;
  vec3 ns = n_ * D.wyz - D.xzx;
  vec4 j = p - 49.0 * floor(p * ns.z * ns.z);
  vec4 x_ = floor(j * ns.z);
  vec4 y_ = floor(j - 7.0 * x_);
  vec4 x = x_ * ns.x + ns.yyyy;
  vec4 y = y_ * ns.x + ns.yyyy;
  vec4 h = 1.0 - abs(x) - abs(y);
  vec4 b0 = vec4(x.xy, y.xy);
  vec4 b1 = vec4(x.zw, y.zw);
  vec4 s0 = floor(b0) * 2.0 + 1.0;
  vec4 s1 = floor(b1) * 2.0 + 1.0;
  vec4 sh = -step(h, vec4(0.0));
  vec4 a0 = b0.xzyw + s0.xzyw * sh.xxyy;
  vec4 a1 = b1.xzyw + s1.xzyw * sh.zzww;
  vec3 p0 = vec3(a0.xy, h.x);
  vec3 p1 = vec3(a0.zw, h.y);
  vec3 p2 = vec3(a1.xy, h.z);
  vec3 p3 = vec3(a1.zw, h.w);
  vec4 norm = taylorInvSqrt(vec4(dot(p0, p0), dot(p1, p1), dot(p2, p2), dot(p3, p3)));
  p0 *= norm.x; p1 *= norm.y; p2 *= norm.z; p3 *= norm.w;
  vec4 m = max(0.6 - vec4(dot(x0, x0), dot(x1, x1), dot(x2, x2), dot(x3, x3)), 0.0);
  m = m * m;
  return 42.0 * dot(m * m, vec4(dot(p0, x0), dot(p1, x1), dot(p2, x2), dot(p3, x3)));
}

float fbm(vec3 p, int oct) {
  float a = 0.5, s = 0.0;
  for (int i = 0; i < 8; i++) {
    if (i >= oct) break;
    s += a * snoise(p);
    p = p * 2.03 + vec3(17.1, 3.7, 9.2);
    a *= 0.5;
  }
  return s;
}

// hash without sine (Dave Hoskins), stable for large integer cells
vec3 hash33(vec3 p) {
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.xxy + p.yxx) * p.zyx);
}

float discOverlap(float d, float r1, float r2) {
  if (d >= r1 + r2) return 0.0;
  if (d <= abs(r1 - r2)) return M_PI * min(r1, r2) * min(r1, r2);
  float a = r1 * r1 * acos(clamp((d * d + r1 * r1 - r2 * r2) / (2.0 * d * r1), -1.0, 1.0));
  float b = r2 * r2 * acos(clamp((d * d + r2 * r2 - r1 * r1) / (2.0 * d * r2), -1.0, 1.0));
  float c = 0.5 * sqrt(max(0.0, (-d + r1 + r2) * (d + r1 - r2) * (d - r1 + r2) * (d + r1 + r2)));
  return a + b - c;
}

// Fraction of the solar disc visible from P when an occulting sphere sits at occ.
float sunVisible(vec3 P, vec3 sunPos, float sunR, vec3 occ, float occR) {
  vec3 ds = sunPos - P;
  vec3 dO = occ - P;
  if (dot(ds, dO) <= 0.0) return 1.0;
  float Ls = length(ds), Lo = length(dO);
  float aS = asin(clamp(sunR / Ls, 0.0, 1.0));
  float aO = asin(clamp(occR / Lo, 0.0, 1.0));
  float th = 2.0 * asin(clamp(length(ds / Ls - dO / Lo) * 0.5, 0.0, 1.0));
  return 1.0 - discOverlap(th, aS, aO) / (M_PI * aS * aS);
}
`;

const OBJ_VERTEX = /* glsl */ `
varying vec3 vObj;
#include <common>
#include <logdepthbuf_pars_vertex>
void main() {
  vObj = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  #include <logdepthbuf_vertex>
}
`;

export const moonVertex = OBJ_VERTEX;

export const moonFragment = /* glsl */ `
uniform vec3 uSunObj;       // unit vector to the Sun, Moon object space
uniform float uSunDist;     // scene units
uniform float uSunRadius;
uniform vec3 uEarthObj;     // Earth centre, Moon object space
uniform float uEarthShadowRadius;
uniform vec3 uCamObj;
uniform float uEarthIllum;  // Earth phase seen from the Moon, 0..1
uniform float uEarthshine;
uniform float uEclipses;
uniform float uGrid;
uniform float uExposure;
// Real data (NASA SVS CGI Moon Kit, see pipeline/steps/09_moon_textures.py), simple cylindrical
uniform sampler2D uColorMap;
uniform float uHasColor;
uniform sampler2D uSlopeMap;
uniform float uHasSlope;
uniform float uSlopeScale;   // slope that maps to the edge of the byte range
uniform float uRelief;       // relief exaggeration for the slope map
uniform float uTexel;        // size of one colour texel on the unit sphere (2*pi/width)
varying vec3 vObj;
#include <logdepthbuf_pars_fragment>
${COMMON}

// Equirectangular UV (u = 0 at 180W, v = 1 at 90N) with seam-free derivatives for mipmapping.
vec2 equirectUV(vec3 n, out vec2 ddx, out vec2 ddy) {
  float lon = atan(-n.z, n.x);
  float lat = asin(clamp(n.y, -1.0, 1.0));
  vec2 uv = vec2(lon / (2.0 * M_PI) + 0.5, lat / M_PI + 0.5);
  float ua = fract(uv.x + 0.5);
  ddx = dFdx(uv); ddy = dFdy(uv);
  float ax = dFdx(ua), ay = dFdy(ua);
  if (abs(ax) < abs(ddx.x)) ddx.x = ax;
  if (abs(ay) < abs(ddy.x)) ddy.x = ay;
  return uv;
}

// One octave of craters. p is on the unit sphere. Accumulates the height gradient (slope),
// rim shadows and the bright halo of young craters.
void craterLayer(vec3 p, float freq, float amp, float density, float young, float fade, float seed,
                 vec3 sunT, float tanE, inout vec3 grad, inout float shadow, inout float bright, inout float alb) {
  vec3 q = p * freq;
  // Craters live on a 2D grid per cube face (angle-uniform warp): 9 cells instead of 27 in 3D.
  vec3 ap = abs(p);
  vec2 fuv; float face;
  if (ap.x >= ap.y && ap.x >= ap.z) { face = p.x > 0.0 ? 0.0 : 1.0; fuv = p.yz / ap.x; }
  else if (ap.y >= ap.z)            { face = p.y > 0.0 ? 2.0 : 3.0; fuv = p.xz / ap.y; }
  else                              { face = p.z > 0.0 ? 4.0 : 5.0; fuv = p.xy / ap.z; }
  float qs = freq * 0.7853982;                     // cells per radian
  vec2 q2 = atan(fuv) * (4.0 / M_PI) * qs;
  vec2 cell2 = floor(q2);
  for (int y = -1; y <= 1; y++)
  for (int x = -1; x <= 1; x++) {
    vec2 c2 = cell2 + vec2(float(x), float(y));
    vec3 r = hash33(vec3(c2, face * 17.0 + seed));
    if (r.x > density * 0.6) continue;
    vec2 j = c2 + 0.15 + 0.7 * hash33(vec3(c2 * 1.37, face * 17.0 + seed + 11.0)).xy;
    vec2 cu = tan(j / qs * (M_PI / 4.0));
    vec3 cdir = face < 0.5 ? vec3(1.0, cu) : face < 1.5 ? vec3(-1.0, cu)
              : face < 2.5 ? vec3(cu.x, 1.0, cu.y) : face < 3.5 ? vec3(cu.x, -1.0, cu.y)
              : face < 4.5 ? vec3(cu, 1.0) : vec3(cu, -1.0);
    vec3 centre = normalize(cdir) * freq;
    float rad = mix(0.1, 0.3, r.y * r.y);         // cell units
    vec3 d = q - centre;
    float dl = length(d);
    float s = dl / rad;
    if (s >= 1.5) continue;
    // simple-crater profile: parabolic bowl with flat floor, sharp rim, exponential ejecta
    float f, fp;
    if (s < 1.0) {
      f = -1.0 + 1.35 * s * s; fp = 2.7 * s;
      if (f < -0.85) { f = -0.85; fp = 0.0; }
    } else {
      float e = exp(-(s - 1.0) * 6.0);
      f = 0.35 * e; fp = -2.1 * e;
    }
    float isYoung = step(1.0 - young, r.z);
    float a = amp * mix(0.3, 1.0, max(r.z, isYoung)) * fade; // old craters are shallower
    vec3 dir = d / max(dl, 1e-6);
    grad += a * fp * dir;
    // rim shadow: does the sunward rim stand higher than the Sun as seen from here?
    if (s < 1.0 && tanE > 0.0) {
      vec3 dd = d / rad;
      float b = dot(dd, sunT);
      float k = -b + sqrt(max(b * b - (dot(dd, dd) - 1.0), 0.0));
      float block = a * (0.35 - f) / max(k, 1e-3);
      shadow = min(shadow, mix(1.0, smoothstep(block * 0.8, block * 1.2 + 1e-4, tanE), fade));
    }
    bright += isYoung * 0.22 * exp(-max(s - 0.9, 0.0) * 3.5) * fade;
    // albedo texture per crater: own floor tone, brighter rim, light ejecta blanket on fresh ones
    float fresh = smoothstep(0.55, 1.0, r.z);
    alb += fade * ((s < 1.0 ? (r.z - 0.55) * 0.14 : 0.0)
         + 0.09 * exp(-pow((s - 1.0) / 0.12, 2.0))
         + 0.07 * fresh * exp(-max(s - 1.0, 0.0) * 4.0) * step(1.0, s));
  }
}

void main() {
  #include <logdepthbuf_fragment>
  vec3 n = normalize(vObj);
  vec3 p = n;
  vec3 L = normalize(uSunObj);
  vec3 V = normalize(uCamObj - vObj);
  float pix = max(length(fwidth(p)), 1e-7);      // unit-sphere size of one pixel, for LOD

  float sinE = dot(L, n);
  vec3 Lt = L - n * sinE;
  float lt = length(Lt);
  vec3 sunT = lt > 1e-5 ? Lt / lt : vec3(0.0);
  float tanE = sinE / max(lt, 1e-4);

  // Maria: dark basalt that flooded big round impact basins, mostly on the near side (+X faces
  // the Earth), plus one large irregular "ocean". Ragged shorelines from noise.
  bool tex = uHasColor > 0.5;
  // With the real colour map, procedural features only add what is smaller than its texels.
  float texCut = tex ? 0.35 / uTexel : 0.0;   // crater frequency below which the data wins
  float maria = 0.0;
  float edgeN = tex ? 0.0 : 0.05 * fbm(p * 7.0 + 2.0, 4);
  for (int i = 0; i < 14; i++) {
    if (tex) break;
    vec3 h = hash33(vec3(float(i) * 3.17, 1.3, 7.7));
    vec3 c = normalize(vec3(0.55 + 1.2 * h.x, (h.y - 0.5) * 1.6, (h.z - 0.5) * 2.2)); // near-side bias
    if (i > 11) c.x = -c.x;                                                         // a couple on the far side
    float r = mix(0.12, 0.34, fract(h.x * 7.13 + h.z));
    float ang = acos(clamp(dot(p, c), -1.0, 1.0));
    maria = max(maria, smoothstep(r + 0.02, r - 0.03, ang + edgeN));
  }
  if (!tex) {
    float ocean = fbm(p * 1.3 + vec3(5.0, 2.0, 1.0), 5) + 0.45 * dot(p, normalize(vec3(0.7, 0.15, 0.7))) - 0.42;
    maria = max(maria, smoothstep(0.0, 0.06, ocean + edgeN));
    maria *= 0.85 + 0.15 * snoise(p * 11.0);
  }

  vec3 grad = vec3(0.0);
  float shadow = 1.0;
  float bright = 0.0;
  float alb = 0.0;
  const int NL = 9;
  const float FREQ[9]  = float[9](4.0, 9.0, 20.0, 45.0, 100.0, 220.0, 480.0, 1050.0, 2300.0);
  const float DENS[9]  = float[9](0.5, 0.62, 0.7, 0.75, 0.8, 0.8, 0.8, 0.8, 0.8);
  const float YOUNG[9] = float[9](0.0, 0.05, 0.03, 0.02, 0.015, 0.01, 0.0, 0.0, 0.0);
  for (int i = 0; i < NL; i++) {
    float fade = 1.0 - smoothstep(0.2, 0.8, pix * FREQ[i]);
    if (fade <= 0.0) break;
    if (tex) { fade *= smoothstep(texCut * 0.5, texCut, FREQ[i]); if (fade <= 0.0) continue; }
    float mariaDamp = FREQ[i] < 50.0 ? 1.0 - 0.85 * maria : 1.0 - 0.35 * maria;
    float amp = (i == 0 ? 0.12 : 0.24) * mariaDamp;
    craterLayer(p, FREQ[i], amp, DENS[i], YOUNG[i], fade, float(i) * 7.31, sunT, tanE, grad, shadow, bright, alb);
  }

  // Young rayed craters (Copernicus/Tycho-like): crater + bright halo + radial streaks
  float rays = 0.0;
  float rayPatch = 0.7 + 0.6 * snoise(p * 60.0);
  for (int i = 0; i < 10; i++) {
    if (tex) break;
    vec3 h = hash33(vec3(float(i) * 5.31, 9.1, 2.3));
    vec3 c = normalize(h * 2.0 - 1.0 + vec3(0.35, 0.0, 0.0));
    float r = mix(0.012, 0.04, h.y);
    float ang = acos(clamp(dot(p, c), -1.0, 1.0));
    float s = ang / r;
    if (s > 16.0) continue;
    vec3 u = normalize(cross(c, abs(c.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0)));
    vec3 v = cross(c, u);
    float th = atan(dot(p, v), dot(p, u));
    // periodic angular value noise (no seam at ±180°): 31 random ray strengths around the crater
    float ax = (th / (2.0 * M_PI) + 0.5) * 31.0;
    float i0 = floor(ax);
    float fa = smoothstep(0.0, 1.0, fract(ax));
    float r0 = hash33(vec3(i0, h.x * 97.0, 1.0)).x, r1 = hash33(vec3(mod(i0 + 1.0, 31.0), h.x * 97.0, 1.0)).x;
    float streak = pow(mix(r0, r1, fa), 4.0) + 0.5 * pow(0.5 + 0.5 * sin(th * 23.0 + 10.0 * h.x), 18.0);
    streak *= rayPatch;                                                        // broken, patchy rays
    float halo = exp(-max(s - 1.0, 0.0) * 1.1) * (s < 1.0 ? 0.75 : 1.0);
    float fall = exp(-max(s - 1.0, 0.0) * 0.25) * smoothstep(0.9, 1.6, s);
    rays = max(rays, 0.5 * halo + 0.5 * streak * fall);
    if (s < 1.6) {
      float f, fp;
      if (s < 1.0) { f = -1.0 + 1.35 * s * s; fp = 2.7 * s; if (f < -0.8) { f = -0.8; fp = 0.0; } }
      else { float e = exp(-(s - 1.0) * 6.0); f = 0.35 * e; fp = -2.1 * e; }
      vec3 dir = p - c * dot(p, c);
      grad += 0.26 * fp * dir / max(length(dir), 1e-6);
      if (s < 1.0 && tanE > 0.0) { // rim shadow, same test as craterLayer
        vec3 dd = dir / r;
        float b = dot(dd, sunT);
        float k = -b + sqrt(max(b * b - (dot(dd, dd) - 1.0), 0.0));
        shadow = min(shadow, smoothstep(0.26 * (0.35 - f) / max(k, 1e-3) * 0.8, 0.26 * (0.35 - f) / max(k, 1e-3) * 1.2 + 1e-4, tanE));
      }
    }
  }

  // Fine regolith roughness from noise (finite differences on the tangent plane)
  vec3 t1 = normalize(cross(n, abs(n.y) < 0.99 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0)));
  vec3 t2 = cross(n, t1);
  float fTop = 60.0;
  float h0 = 0.0, h1 = 0.0, h2 = 0.0;
  for (int i = 0; i < 6; i++) {
    float f = 60.0 * pow(2.2, float(i));
    float fade = 1.0 - smoothstep(0.2, 0.7, pix * f);
    if (fade <= 0.0) break;
    fTop = f;
  }
  float eps = 0.2 / fTop;
  for (int i = 0; i < 6; i++) {
    float f = 60.0 * pow(2.2, float(i));
    float fade = 1.0 - smoothstep(0.2, 0.7, pix * f);
    if (fade <= 0.0) break;
    float a = 0.035 / f * fade * (tex ? smoothstep(texCut * 0.5, texCut * 1.5, f) : 1.0);
    if (a <= 0.0) continue;                      // octave covered by the real data: skip the noise
    vec3 o = vec3(float(i) * 13.7);
    h0 += a * snoise(p * f + o);
    h1 += a * snoise((p + t1 * eps) * f + o);
    h2 += a * snoise((p + t2 * eps) * f + o);
  }
  grad += t1 * (h1 - h0) / eps + t2 * (h2 - h0) / eps;

  vec2 uvDx, uvDy;
  vec2 uv = equirectUV(n, uvDx, uvDy);
  if (uHasSlope > 0.5) {
    vec2 sl = (textureGrad(uSlopeMap, uv, uvDx, uvDy).rg * 255.0 - 128.0) / 127.0 * uSlopeScale * uRelief;
    float lon = atan(-n.z, n.x);
    float lat = asin(clamp(n.y, -1.0, 1.0));
    vec3 east = vec3(-sin(lon), 0.0, -cos(lon));
    vec3 north = vec3(-sin(lat) * cos(lon), cos(lat), sin(lat) * sin(lon));
    grad += east * sl.x + north * sl.y;
  }

  vec3 gT = grad - n * dot(grad, n);
  vec3 N = normalize(n - gT);

  // Albedo: bright anorthosite highlands, dark slightly bluish maria, bright young ejecta
  vec3 highland = vec3(0.46, 0.44, 0.42);
  // maria vary between bluish titanium-rich and browner basalts
  vec3 mare = mix(vec3(0.14, 0.145, 0.16), vec3(0.22, 0.205, 0.19), 0.5 + 0.35 * snoise(p * 3.0 + 9.0) + 0.15 * snoise(p * 8.0));
  vec3 albedo = mix(highland, mare, maria);
  // multi-scale speckle, filtered by pixel size so it never aliases
  float speck = 0.0;
  for (int i = 0; i < 7; i++) {
    float f = 25.0 * pow(2.3, float(i));
    float fd = 1.0 - smoothstep(0.25, 0.8, pix * f);
    if (fd <= 0.0 || tex) break;
    speck += fd * 0.045 * snoise(p * f + float(i) * 3.1);
  }
  if (tex) {
    // LROC mosaic (sRGB texture -> linear) scaled to the brightness of the procedural Moon
    vec3 data = textureGrad(uColorMap, uv, uvDx, uvDy).rgb * 2.3;
    float fine = 0.0;
    for (int i = 0; i < 7; i++) {
      float f = 25.0 * pow(2.3, float(i));
      if (pix * f >= 0.8) break;
      float fd = (1.0 - smoothstep(0.25, 0.8, pix * f)) * smoothstep(texCut * 0.5, texCut * 1.5, f);
      if (fd <= 0.0) continue;
      fine += fd * 0.045 * snoise(p * f + float(i) * 3.1);
    }
    albedo = data * (1.0 + fine + alb);
  } else {
    albedo *= 0.84 + 0.22 * (0.5 + 0.5 * fbm(p * 6.0 + 4.0, 4)) + speck + alb;
    albedo = mix(albedo, vec3(0.74, 0.73, 0.71), clamp(bright + rays, 0.0, 0.85));
  }

  // Lunar photometry (McEwen lunar-Lambert): Lommel-Seeliger dominates at low phase -> flat full Moon
  float cosI = max(dot(N, L), 0.0);
  float cosE = max(dot(N, V), 0.0);
  float alpha = acos(clamp(dot(L, V), -1.0, 1.0));
  float w = exp(-alpha / radians(60.0));
  float lommel = min(2.0 * cosI / (cosI + cosE + 1e-3), 2.0);
  float refl = mix(cosI, lommel, w);
  refl *= smoothstep(-0.03, 0.0, sinE);          // relief may catch light just past the terminator
  refl *= 1.0 + 0.35 * exp(-alpha / radians(4.0)); // opposition surge

  // Earth's shadow (lunar eclipses) with the reddish light refracted by Earth's atmosphere
  float vis = 1.0;
  if (uEclipses > 0.5) vis = sunVisible(vObj, L * uSunDist, uSunRadius, uEarthObj, uEarthShadowRadius);
  vec3 sunCol = vec3(1.0, 0.98, 0.95) * vis + vec3(0.6, 0.17, 0.05) * 0.14 * (1.0 - vis) * step(0.0, sinE);

  // Earthshine: sunlight reflected by the Earth, proportional to the Earth's phase
  vec3 toEarth = normalize(uEarthObj - vObj);
  vec3 eshine = vec3(0.55, 0.7, 1.0) * uEarthshine * uEarthIllum * max(dot(N, toEarth), 0.0);

  vec3 col = albedo * (sunCol * refl * shadow + eshine);

  // Selenographic grid, 15° spacing; equator and prime meridian highlighted
  if (uGrid > 0.5) {
    float latD = degrees(asin(clamp(n.y, -1.0, 1.0)));
    float lonD = degrees(atan(-n.z, n.x));
    float lonD2 = mod(lonD + 360.0, 360.0);
    float fwLat = max(fwidth(latD), 1e-4);
    float fwLon = max(min(fwidth(lonD), fwidth(lonD2)), 1e-4);
    float gLat = abs(fract(latD / 15.0 + 0.5) - 0.5) * 15.0;
    float gLon = abs(fract(lonD / 15.0 + 0.5) - 0.5) * 15.0;
    float lLat = 1.0 - smoothstep(0.0, fwLat * 1.3, gLat);
    float lLon = (1.0 - smoothstep(0.0, fwLon * 1.3, gLon)) * (1.0 - smoothstep(76.0, 86.0, abs(latD)));
    float major = max(1.0 - smoothstep(0.0, fwLat * 2.0, abs(latD)), (1.0 - smoothstep(0.0, fwLon * 2.0, abs(lonD))));
    col = mix(col, vec3(0.25, 0.6, 1.0) * 0.5, max(lLat, lLon) * 0.55);
    col = mix(col, vec3(1.0, 0.55, 0.2) * 0.6, major * 0.7);
  }

  gl_FragColor = vec4(col * uExposure, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

export const earthVertex = OBJ_VERTEX;

export const earthFragment = /* glsl */ `
uniform vec3 uSunObj;     // unit, Earth object space
uniform float uSunDist;
uniform float uSunRadius;
uniform vec3 uMoonObj;    // Moon centre, Earth object space
uniform float uMoonRadius;
uniform vec3 uCamObj;
uniform float uTime;      // days
uniform float uEclipses;
uniform float uExposure;
varying vec3 vObj;
#include <logdepthbuf_pars_fragment>
${COMMON}

void main() {
  #include <logdepthbuf_fragment>
  vec3 n = normalize(vObj);
  vec3 L = normalize(uSunObj);
  vec3 V = normalize(uCamObj - vObj);

  float c = fbm(n * 1.25 + vec3(7.0, 2.0, 4.0), 7) + 0.12 * snoise(n * 5.0);
  float land = smoothstep(0.03, 0.06, c);
  float lat = abs(n.y);
  float band = exp(-pow((lat - 0.42) / 0.13, 2.0));               // subtropical deserts ~25°
  float dry = smoothstep(0.25, 0.75, band + 0.45 * snoise(n * 3.0 + 11.0));
  vec3 landCol = mix(vec3(0.045, 0.11, 0.035), vec3(0.42, 0.32, 0.18), dry);
  landCol = mix(landCol, vec3(0.22, 0.2, 0.18), smoothstep(0.22, 0.4, c));
  float ice = smoothstep(0.86, 0.91, lat + 0.04 * snoise(n * 6.0));
  vec3 ocean = mix(vec3(0.003, 0.016, 0.06), vec3(0.01, 0.06, 0.11), smoothstep(-0.08, 0.04, c));
  vec3 surf = mix(mix(ocean, landCol, land), vec3(0.8, 0.84, 0.9), ice);

  // Clouds drift slowly relative to the ground
  float ang = uTime * 0.3;
  vec3 cn = vec3(cos(ang) * n.x - sin(ang) * n.z, n.y, sin(ang) * n.x + cos(ang) * n.z);
  vec3 cw = cn + 0.12 * vec3(snoise(cn * 3.0 + uTime * 0.02), snoise(cn * 3.0 + 7.0), snoise(cn * 3.0 + 13.0));
  float cl = fbm(cw * 3.6 + vec3(1.0, uTime * 0.05, 3.0), 7) + 0.16 * cos(n.y * 12.0) - 0.06;
  float clouds = smoothstep(0.04, 0.5, cl) * 0.95;

  float NdL = dot(n, L);
  float diff = max(NdL, 0.0);
  float day = smoothstep(-0.05, 0.1, NdL);
  vec3 H = normalize(L + V);
  float spec = pow(max(dot(n, H), 0.0), 260.0) * (1.0 - land) * (1.0 - clouds) * (1.0 - ice) * 0.45 * day;

  vec3 dayCol = surf * diff + spec * vec3(1.0, 0.92, 0.8);
  dayCol = mix(dayCol, vec3(0.92) * diff, clouds * 0.92);
  dayCol += vec3(0.3, 0.1, 0.03) * exp(-pow(NdL / 0.07, 2.0)) * 0.12;  // twilight

  float vis = 1.0;
  if (uEclipses > 0.5) vis = sunVisible(vObj, L * uSunDist, uSunRadius, uMoonObj, uMoonRadius);

  float lights = smoothstep(0.62, 0.9, 0.5 + 0.5 * snoise(n * 90.0)) * smoothstep(0.3, 0.7, 0.5 + 0.5 * snoise(n * 9.0));
  lights *= land * (1.0 - ice) * (1.0 - dry * 0.7) * (1.0 - clouds * 0.85) * (1.0 - day);

  vec3 col = dayCol * vis + vec3(1.0, 0.72, 0.4) * lights * 0.05;
  gl_FragColor = vec4(col * uExposure, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

export const atmosphereFragment = /* glsl */ `
uniform vec3 uSunObj;
uniform vec3 uCamObj;
uniform float uExposure;
varying vec3 vObj;
#include <logdepthbuf_pars_fragment>
void main() {
  #include <logdepthbuf_fragment>
  vec3 n = normalize(vObj);
  vec3 V = normalize(uCamObj - vObj);
  float d = max(dot(n, V), 0.0);
  float rim = pow(1.0 - d, 3.0) * smoothstep(0.0, 0.25, d);
  float day = smoothstep(-0.3, 0.35, dot(n, normalize(uSunObj)));
  gl_FragColor = vec4(vec3(0.3, 0.55, 1.0) * rim * day * 1.6 * uExposure, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

export const starsVertex = /* glsl */ `
attribute float aSize;
attribute vec3 aColor;
uniform float uPixelRatio;
varying vec3 vColor;
#include <common>
#include <logdepthbuf_pars_vertex>
void main() {
  vColor = aColor;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = aSize * uPixelRatio;
  #include <logdepthbuf_vertex>
}
`;

export const starsFragment = /* glsl */ `
varying vec3 vColor;
#include <logdepthbuf_pars_fragment>
void main() {
  #include <logdepthbuf_fragment>
  float d = length(gl_PointCoord - 0.5);
  float a = smoothstep(0.5, 0.0, d);
  gl_FragColor = vec4(vColor * a * a, 1.0);
}
`;
