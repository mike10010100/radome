import type * as maplibregl from 'maplibre-gl';
import { AQI_MAX_SCALE, UV_MAX_SCALE } from '../providers/airQuality';
import type { AirQualityGrid, AirQualityMode, ResolvedTheme } from '../types/radar';
import {
  buildProjectionVertexSource,
  buildUnitGridMesh,
  getProjectionUniformLocations,
  resetCustomLayerGlState,
  safeLinkProgram,
  uploadProjectionUniforms,
  withSavedSetupGlState,
  type ProjectionUniformLocations,
} from './projectionUniforms';

const GRID_MESH_DIVS = 24;
const EARTH_MAX_LAT = 85.05112878;

function latToMercatorY(latDeg: number): number {
  const clamped = Math.max(-EARTH_MAX_LAT, Math.min(EARTH_MAX_LAT, latDeg));
  const rad = (clamped * Math.PI) / 180;
  return (1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) * 0.5;
}

const PROJECTION_VERTEX_BODY = `
in vec2 a_uv;
uniform vec4 u_mercRect;
out vec2 v_merc;

void main() {
  vec2 merc = u_mercRect.xy + a_uv * u_mercRect.zw;
  v_merc = merc;
  gl_Position = projectTile(merc);
}
`;

const TERRAIN_TILE_VERTEX_SOURCE = `#version 300 es
precision highp float;
in vec2 a_uv;
uniform vec4 u_mercRect;
uniform vec4 u_terrainRect;
out vec2 v_merc;

void main() {
  vec2 merc = u_mercRect.xy + a_uv * u_mercRect.zw;
  v_merc = merc;
  vec2 rel = (merc - u_terrainRect.xy) / u_terrainRect.zw;
  gl_Position = vec4(rel.x * 2.0 - 1.0, 1.0 - rel.y * 2.0, 0.0, 1.0);
}
`;

const FRAGMENT_SHADER_300 = `#version 300 es
precision highp float;

in vec2 v_merc;
out vec4 fragColor;

uniform sampler2D u_aqTex;
uniform vec4 u_gridBounds;
uniform vec2 u_gridDims;
uniform float u_isDark;
uniform float u_mode; // 0.0 = US AQI, 1.0 = UV Index

const float PI = 3.141592653589793;

vec3 aqiRamp(float aqi) {
  float t = clamp(aqi / ${AQI_MAX_SCALE.toFixed(1)}, 0.0, 1.0);
  vec3 c0 = vec3(0.133, 0.773, 0.369); // #22c55e Good (0)
  vec3 c1 = vec3(0.518, 0.800, 0.086); // #84cc16 (50)
  vec3 c2 = vec3(0.918, 0.702, 0.031); // #eab308 Moderate (100)
  vec3 c3 = vec3(0.976, 0.451, 0.086); // #f97316 USG (150)
  vec3 c4 = vec3(0.937, 0.267, 0.267); // #ef4444 Unhealthy (200)
  vec3 c5 = vec3(0.659, 0.333, 0.969); // #a855f7 Very Unhealthy (260)
  vec3 c6 = vec3(0.745, 0.071, 0.235); // #be123c Hazardous (300+)
  if (t < 0.167) return mix(c0, c1, t / 0.167);
  if (t < 0.333) return mix(c1, c2, (t - 0.167) / 0.166);
  if (t < 0.500) return mix(c2, c3, (t - 0.333) / 0.167);
  if (t < 0.667) return mix(c3, c4, (t - 0.500) / 0.167);
  if (t < 0.867) return mix(c4, c5, (t - 0.667) / 0.200);
  return mix(c5, c6, (t - 0.867) / 0.133);
}

vec3 uvRamp(float uv) {
  float t = clamp(uv / ${UV_MAX_SCALE.toFixed(1)}, 0.0, 1.0);
  vec3 c0 = vec3(0.133, 0.773, 0.369); // Low
  vec3 c1 = vec3(0.918, 0.702, 0.031); // Moderate (3-5)
  vec3 c2 = vec3(0.976, 0.451, 0.086); // High (6-7)
  vec3 c3 = vec3(0.937, 0.267, 0.267); // Very High (8-10)
  vec3 c4 = vec3(0.659, 0.333, 0.969); // Extreme (11+)
  if (t < 0.30) return mix(c0, c1, t / 0.30);
  if (t < 0.55) return mix(c1, c2, (t - 0.30) / 0.25);
  if (t < 0.80) return mix(c2, c3, (t - 0.55) / 0.25);
  return mix(c3, c4, (t - 0.80) / 0.20);
}

void main() {
  float lon = v_merc.x * 360.0 - 180.0;
  float gridMid = 0.5 * (u_gridBounds.x + u_gridBounds.z);
  lon += round((gridMid - lon) / 360.0) * 360.0;

  float my = clamp(v_merc.y, 0.001, 0.999);
  float lat = degrees(atan(sinh(PI * (1.0 - 2.0 * my))));

  float lonSpan = max(0.001, u_gridBounds.z - u_gridBounds.x);
  float latSpan = max(0.001, u_gridBounds.w - u_gridBounds.y);
  float fx = (lon - u_gridBounds.x) / lonSpan;
  float fy = (lat - u_gridBounds.y) / latSpan;
  if (fx < 0.0 || fx > 1.0 || fy < 0.0 || fy > 1.0) discard;

  vec2 uv = (vec2(fx, fy) * (u_gridDims - 1.0) + 0.5) / u_gridDims;
  vec4 raw = texture(u_aqTex, uv);
  if (raw.a <= 0.1) discard;

  float norm = clamp(
    (raw.r * 255.0 * 256.0 + raw.g * 255.0) / (65535.0 * max(raw.a, 0.001)),
    0.0,
    1.0
  );

  vec3 col;
  float baseAlpha;
  if (u_mode > 0.5) {
    float uvVal = norm * ${UV_MAX_SCALE.toFixed(1)};
    col = uvRamp(uvVal);
    float dayMask = smoothstep(0.15, 1.2, uvVal);
    baseAlpha = (u_isDark > 0.5 ? 0.42 : 0.34) * dayMask;
  } else {
    float aqiVal = norm * ${AQI_MAX_SCALE.toFixed(1)};
    col = aqiRamp(aqiVal);
    // Clean air stays soft & unobtrusive; elevated pollution becomes progressively bolder
    float severityBoost = smoothstep(35.0, 160.0, aqiVal) * 0.24;
    baseAlpha = (u_isDark > 0.5 ? 0.30 : 0.24) + severityBoost;
  }

  float edgeFeather = smoothstep(0.0, 0.03, fy) * smoothstep(1.0, 0.97, fy);
  if (lonSpan < 350.0) {
    edgeFeather *= smoothstep(0.0, 0.03, fx) * smoothstep(1.0, 0.97, fx);
  }

  float alpha = baseAlpha * edgeFeather;
  if (alpha <= 0.008) discard;
  fragColor = vec4(col * alpha, alpha);
}
`;

interface AqProgramBundle {
  program: WebGLProgram;
  vao: WebGLVertexArrayObject | null;
  aUv: number;
  projLocs: ProjectionUniformLocations;
  uMercRect: WebGLUniformLocation | null;
  uTerrainRect: WebGLUniformLocation | null;
  uAqTex: WebGLUniformLocation | null;
  uGridBounds: WebGLUniformLocation | null;
  uGridDims: WebGLUniformLocation | null;
  uIsDark: WebGLUniformLocation | null;
  uMode: WebGLUniformLocation | null;
}

function buildAqProgramBundle(
  gl: WebGL2RenderingContext,
  vertexSource: string,
  label: string,
  meshBuf: WebGLBuffer,
): AqProgramBundle | null {
  const program = safeLinkProgram(gl, vertexSource, FRAGMENT_SHADER_300, label);
  if (!program) return null;
  const aUv = gl.getAttribLocation(program, 'a_uv');
  const vao = gl.createVertexArray();
  if (vao) {
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, meshBuf);
    if (aUv >= 0) {
      gl.enableVertexAttribArray(aUv);
      gl.vertexAttribPointer(aUv, 2, gl.FLOAT, false, 0, 0);
    }
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
  }
  return {
    program,
    vao,
    aUv,
    projLocs: getProjectionUniformLocations(gl, program),
    uMercRect: gl.getUniformLocation(program, 'u_mercRect'),
    uTerrainRect: gl.getUniformLocation(program, 'u_terrainRect'),
    uAqTex: gl.getUniformLocation(program, 'u_aqTex'),
    uGridBounds: gl.getUniformLocation(program, 'u_gridBounds'),
    uGridDims: gl.getUniformLocation(program, 'u_gridDims'),
    uIsDark: gl.getUniformLocation(program, 'u_isDark'),
    uMode: gl.getUniformLocation(program, 'u_mode'),
  };
}

function findTerrainTileMercX(
  mx0: number,
  spanX: number,
  tMx0: number,
  tMx1: number,
): number | null {
  for (const shift of [-1, 0, 1]) {
    const cx0 = mx0 + shift;
    if (cx0 + spanX >= tMx0 && cx0 <= tMx1) return cx0;
  }
  return null;
}

function bindVertexAttr(gl: WebGL2RenderingContext, bundle: AqProgramBundle, buf: WebGLBuffer) {
  if (bundle.vao) {
    gl.bindVertexArray(bundle.vao);
  } else if (bundle.aUv >= 0) {
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.enableVertexAttribArray(bundle.aUv);
    gl.vertexAttribPointer(bundle.aUv, 2, gl.FLOAT, false, 0, 0);
  }
}

export interface AirQualityLayerConfig {
  mode: AirQualityMode;
  theme: ResolvedTheme;
  grid: AirQualityGrid | null;
  hourFloat: number;
}

export class AirQualityLayer implements maplibregl.CustomLayerInterface {
  readonly id = 'baric-aq-gpu';
  readonly type = 'custom' as const;
  readonly renderingMode = '2d' as const;

  terrainTileRevision = 0;

  private map: maplibregl.Map | null = null;
  private programs = new Map<string, AqProgramBundle>();
  private terrainProgram: AqProgramBundle | null = null;
  private unitGridBuf: WebGLBuffer | null = null;
  private unitGridVertCount = 0;
  private terrainQuadBuf: WebGLBuffer | null = null;
  private aqTex: WebGLTexture | null = null;
  private uploadedSig = '';

  private config: AirQualityLayerConfig = {
    mode: 'off',
    theme: 'dark',
    grid: null,
    hourFloat: 0,
  };

  setConfig(next: AirQualityLayerConfig): void {
    const prev = this.config;
    const changed =
      prev.mode !== next.mode ||
      prev.theme !== next.theme ||
      prev.grid !== next.grid ||
      Math.abs(prev.hourFloat - next.hourFloat) > 0.05;
    this.config = next;
    if (changed) {
      this.terrainTileRevision++;
      this.map?.triggerRepaint();
    }
  }

  onAdd(map: maplibregl.Map, gl: WebGL2RenderingContext): void {
    this.map = map;
    this.uploadedSig = '';
    withSavedSetupGlState(gl, () => {
      const gridVerts = buildUnitGridMesh(GRID_MESH_DIVS, GRID_MESH_DIVS);
      this.unitGridVertCount = gridVerts.length / 2;
      this.unitGridBuf = gl.createBuffer();
      if (this.unitGridBuf) {
        gl.bindBuffer(gl.ARRAY_BUFFER, this.unitGridBuf);
        gl.bufferData(gl.ARRAY_BUFFER, gridVerts, gl.STATIC_DRAW);
      }

      const quadVerts = new Float32Array([0, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1, 1]);
      this.terrainQuadBuf = gl.createBuffer();
      if (this.terrainQuadBuf) {
        gl.bindBuffer(gl.ARRAY_BUFFER, this.terrainQuadBuf);
        gl.bufferData(gl.ARRAY_BUFFER, quadVerts, gl.STATIC_DRAW);
      }

      this.aqTex = gl.createTexture();
      if (this.aqTex) {
        gl.bindTexture(gl.TEXTURE_2D, this.aqTex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      }
    });
  }

  private deleteProgramBundle(gl: WebGL2RenderingContext, bundle: AqProgramBundle): void {
    if (bundle.vao) gl.deleteVertexArray(bundle.vao);
    gl.deleteProgram(bundle.program);
  }

  onRemove(_map: maplibregl.Map, gl: WebGL2RenderingContext): void {
    if (!gl.isContextLost()) {
      for (const b of this.programs.values()) this.deleteProgramBundle(gl, b);
      if (this.terrainProgram) this.deleteProgramBundle(gl, this.terrainProgram);
      if (this.unitGridBuf) gl.deleteBuffer(this.unitGridBuf);
      if (this.terrainQuadBuf) gl.deleteBuffer(this.terrainQuadBuf);
      if (this.aqTex) gl.deleteTexture(this.aqTex);
    }
    this.programs.clear();
    this.terrainProgram = null;
    this.unitGridBuf = null;
    this.terrainQuadBuf = null;
    this.aqTex = null;
    this.uploadedSig = '';
    this.map = null;
  }

  private getOrCompileProjectionProgram(
    gl: WebGL2RenderingContext,
    shaderData: maplibregl.CustomRenderMethodInput['shaderData'],
  ): AqProgramBundle | null {
    if (!this.unitGridBuf) return null;
    const key = `${shaderData.variantName}|${shaderData.define}`;
    const existing = this.programs.get(key);
    if (existing) return existing;
    const vs = buildProjectionVertexSource(shaderData, PROJECTION_VERTEX_BODY);
    const bundle = buildAqProgramBundle(gl, vs, `AirQualityLayer:${key}`, this.unitGridBuf);
    if (bundle) this.programs.set(key, bundle);
    return bundle;
  }

  private getOrCompileTerrainProgram(gl: WebGL2RenderingContext): AqProgramBundle | null {
    if (!this.terrainQuadBuf) return null;
    if (this.terrainProgram) return this.terrainProgram;
    const bundle = buildAqProgramBundle(
      gl,
      TERRAIN_TILE_VERTEX_SOURCE,
      'AirQualityLayer:terrain',
      this.terrainQuadBuf,
    );
    if (bundle) this.terrainProgram = bundle;
    return bundle;
  }

  private ensureAqTexture(gl: WebGL2RenderingContext): boolean {
    const grid = this.config.grid;
    if (!grid || !grid.hasData || !this.aqTex || this.config.mode === 'off') return false;

    const hourIdx = Math.max(0, Math.min(grid.hours - 1, Math.round(this.config.hourFloat)));
    const sig = `${grid.fetchedAtMs}|${this.config.mode}|${hourIdx}`;
    if (sig === this.uploadedSig) return true;

    const field = this.config.mode === 'uv' ? grid.uvIndex : grid.usAqi;
    const maxVal = this.config.mode === 'uv' ? UV_MAX_SCALE : AQI_MAX_SCALE;
    const count = grid.rows * grid.cols;
    const rgba = new Uint8Array(count * 4);

    for (let i = 0; i < count; i++) {
      const val = field[hourIdx * count + i];
      if (!Number.isFinite(val)) continue;
      const u16 = Math.round(Math.max(0, Math.min(1, val / maxVal)) * 65535);
      const o = i * 4;
      rgba[o] = (u16 >> 8) & 0xff;
      rgba[o + 1] = u16 & 0xff;
      rgba[o + 3] = 255;
    }

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.aqTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      grid.cols,
      grid.rows,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      rgba,
    );
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    this.uploadedSig = sig;
    return true;
  }

  private bindSharedUniforms(
    gl: WebGL2RenderingContext,
    bundle: AqProgramBundle,
    grid: AirQualityGrid,
  ): void {
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.aqTex);
    if (bundle.uAqTex) gl.uniform1i(bundle.uAqTex, 0);
    if (bundle.uGridBounds) {
      gl.uniform4f(bundle.uGridBounds, grid.west, grid.south, grid.east, grid.north);
    }
    if (bundle.uGridDims) gl.uniform2f(bundle.uGridDims, grid.cols, grid.rows);
    if (bundle.uIsDark) gl.uniform1f(bundle.uIsDark, this.config.theme === 'dark' ? 1.0 : 0.0);
    if (bundle.uMode) gl.uniform1f(bundle.uMode, this.config.mode === 'uv' ? 1.0 : 0.0);
  }

  render(gl: WebGL2RenderingContext, args: maplibregl.CustomRenderMethodInput): void {
    const grid = this.config.grid;
    if (
      this.config.mode === 'off' ||
      !grid ||
      !grid.hasData ||
      !this.unitGridBuf ||
      !this.aqTex ||
      gl.isContextLost()
    ) {
      return;
    }
    const proj = args.defaultProjectionData;
    if (!proj) return;
    const bundle = this.getOrCompileProjectionProgram(gl, args.shaderData);
    if (!bundle) return;

    try {
      if (!this.ensureAqTexture(gl)) return;
      gl.useProgram(bundle.program);
      gl.disable(gl.DEPTH_TEST);
      gl.disable(gl.STENCIL_TEST);
      gl.disable(gl.CULL_FACE);
      gl.colorMask(true, true, true, true);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

      uploadProjectionUniforms(gl, bundle.projLocs, proj);
      this.bindSharedUniforms(gl, bundle, grid);
      bindVertexAttr(gl, bundle, this.unitGridBuf);

      const mx0 = (grid.west + 180) / 360;
      const spanX = Math.max(1e-5, (grid.east - grid.west) / 360);
      const my0 = latToMercatorY(grid.north);
      const spanY = Math.max(1e-5, latToMercatorY(grid.south) - my0);
      const shifts = args.shaderData.define.includes('GLOBE') ? [0] : [-1, 0, 1];
      for (const shift of shifts) {
        if (bundle.uMercRect) gl.uniform4f(bundle.uMercRect, mx0 + shift, my0, spanX, spanY);
        gl.drawArrays(gl.TRIANGLES, 0, this.unitGridVertCount);
      }
      if (!bundle.vao && bundle.aUv >= 0) gl.disableVertexAttribArray(bundle.aUv);
    } finally {
      resetCustomLayerGlState(gl);
    }
  }

  renderToTerrainTile(
    gl: WebGL2RenderingContext,
    options: maplibregl.CustomTerrainRenderInput,
  ): void {
    const grid = this.config.grid;
    if (
      this.config.mode === 'off' ||
      !grid ||
      !grid.hasData ||
      !this.terrainQuadBuf ||
      !this.aqTex ||
      gl.isContextLost()
    ) {
      return;
    }
    const { z: tz, x: tx, y: ty } = options.tileID.canonical;
    const tSpan = 1 / 2 ** tz;
    const tMx0 = tx * tSpan;
    const tMy0 = ty * tSpan;
    const my0 = latToMercatorY(grid.north);
    const my1 = latToMercatorY(grid.south);
    if (my1 < tMy0 || my0 > tMy0 + tSpan) return;

    const spanX = Math.max(1e-5, (grid.east - grid.west) / 360);
    const matchedMx0 = findTerrainTileMercX((grid.west + 180) / 360, spanX, tMx0, tMx0 + tSpan);
    if (matchedMx0 === null) return;

    const bundle = this.getOrCompileTerrainProgram(gl);
    if (!bundle) return;

    try {
      if (!this.ensureAqTexture(gl)) return;
      gl.useProgram(bundle.program);
      gl.disable(gl.DEPTH_TEST);
      gl.disable(gl.STENCIL_TEST);
      gl.disable(gl.CULL_FACE);
      gl.colorMask(true, true, true, true);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

      if (bundle.uTerrainRect) gl.uniform4f(bundle.uTerrainRect, tMx0, tMy0, tSpan, tSpan);
      if (bundle.uMercRect) {
        gl.uniform4f(bundle.uMercRect, matchedMx0, my0, spanX, Math.max(1e-5, my1 - my0));
      }
      this.bindSharedUniforms(gl, bundle, grid);
      bindVertexAttr(gl, bundle, this.terrainQuadBuf);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
      if (!bundle.vao && bundle.aUv >= 0) gl.disableVertexAttribArray(bundle.aUv);
    } finally {
      resetCustomLayerGlState(gl);
    }
  }
}
