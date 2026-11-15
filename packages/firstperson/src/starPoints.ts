/**
 * Star point sprites for the galaxy skybox: size and brightness follow apparent magnitude
 * (bright stars get a slightly larger, softly haloed disc), drawn at the screen's real pixel
 * density, with a Gaussian profile instead of a flat square/disc.
 */
import { AdditiveBlending, ShaderMaterial } from "three";

/** Point diameter in CSS pixels for an apparent magnitude. */
export function magnitudeToSize(magnitude: number): number {
  return Math.min(7.5, 1.35 + 4.2 * 10 ** (-0.2 * (magnitude + 0.5)));
}

/** Linear brightness 0..1. Square-root of flux so faint (mag 6–9) stars stay visible. */
export function magnitudeToBrightness(magnitude: number): number {
  return Math.min(1, Math.max(0.05, Math.sqrt(10 ** (-0.4 * (magnitude - 1)))));
}

export function makeStarMaterial(opacity = 0.94): ShaderMaterial {
  return new ShaderMaterial({
    uniforms: { uOpacity: { value: opacity }, uPixelRatio: { value: 1 } },
    vertexColors: true,
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
    toneMapped: false,
    vertexShader: /* glsl */ `
      attribute float size;
      uniform float uPixelRatio;
      varying vec3 vColor;
      varying float vSize;
      void main() {
        vColor = color;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = max(1.0, size * uPixelRatio);
        vSize = gl_PointSize;
      }`,
    fragmentShader: /* glsl */ `
      uniform float uOpacity;
      varying vec3 vColor;
      varying float vSize;
      void main() {
        vec2 c = gl_PointCoord - 0.5;
        float r2 = dot(c, c) * 4.0;
        if (r2 > 1.0) discard;
        float core = exp(-r2 * 9.0);
        float halo = exp(-r2 * 2.6) * 0.22 * smoothstep(3.0, 9.0, vSize);
        float a = (core + halo) * (1.0 - smoothstep(0.8, 1.0, r2)) * uOpacity;
        gl_FragColor = vec4(vColor, a);
        #include <colorspace_fragment>
      }`,
  });
}
