import type React from 'react';
import {
  AlertTriangle,
  Box,
  Columns2,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  Scissors,
} from 'lucide-react';
import { getMomentColorSpec } from '../../data/palettes';
import type { Level2ScanRef } from '../../nexrad/s3Client';
import type {
  Level2Volume,
  PaletteId,
  RadarStation,
  SingleSiteProduct,
  StormMotionVector,
  TdwrProduct,
} from '../../types/radar';
import { ALL_MOMENTS } from './proDockUtils';

interface SingleSiteControlsProps {
  selectedStation: RadarStation;
  palette: PaletteId;
  level2Volume: Level2Volume | null;
  level2Scans: Level2ScanRef[];
  level2Volumes: Record<string, Level2Volume>;
  level2ActiveIndex: number;
  level2LoadingScanKey: string | null;
  level2Status: string | null;
  level2Error: string | null;
  isPlaying: boolean;
  onTogglePlay: () => void;
  onSelectScanKey: (key: string) => void;
  selectedMoment: SingleSiteProduct;
  onSelectMoment: (m: SingleSiteProduct) => void;
  selectedElevationDeg: number;
  onSelectElevationDeg: (deg: number) => void;
  uniqueElevs: number[];
  volumeMoments: Set<SingleSiteProduct>;
  srvControlsVisible: boolean;
  splitView: boolean;
  onToggleSplitView: () => void;
  stormMotion: StormMotionVector;
  onChangeStormMotion: (patch: Partial<Pick<StormMotionVector, 'fromDeg' | 'speedKt'>>) => void;
  onResetStormMotionAuto: () => void;
  rhiMode: boolean;
  onToggleRhi: () => void;
  volumetric3D: boolean;
  onToggleVolumetric3D: () => void;
  volCutoffDbz: number;
  onChangeVolCutoffDbz: (dbz: number) => void;
  volExaggeration: number;
  onChangeVolExaggeration: (exag: number) => void;
  volDensity: number;
  onChangeVolDensity: (dens: number) => void;
  tdwrProduct: TdwrProduct;
  onSelectTdwrProduct: (p: TdwrProduct) => void;
}

function getStormMotionBadgeTitle(stormMotion: StormMotionVector): string {
  if (stormMotion.source === 'storm-cell') {
    return 'Auto-seeded from nearby live NEXRAD tracked storm cells';
  }
  if (stormMotion.source === 'bunkers-rm') {
    const shearNote =
      typeof stormMotion.shearKt === 'number' ? ` (0–6 km shear: ${stormMotion.shearKt} kt)` : '';
    return `Bunkers (2000) Right-Moving Supercell motion from 10 m & 500 hPa wind${shearNote}`;
  }
  if (stormMotion.source === 'steering-700') {
    return 'Auto-seeded from 700 hPa (~10,000 ft) steering wind';
  }
  return 'Default storm motion (waiting for nearby cells or steering wind)';
}

function getStormMotionBadgeLabel(source: StormMotionVector['source']): string {
  if (source === 'storm-cell') return 'Storm Cells';
  if (source === 'bunkers-rm') return 'Bunkers RM';
  if (source === 'steering-700') return '700 hPa';
  return 'Default';
}

function Volumetric3DControls(props: {
  uniqueElevsCount: number;
  tiltsCount: number;
  volCutoffDbz: number;
  volExaggeration: number;
  volDensity: number;
  onChangeVolCutoffDbz: (dbz: number) => void;
  onChangeVolExaggeration: (exag: number) => void;
  onChangeVolDensity: (dens: number) => void;
}) {
  const {
    uniqueElevsCount,
    tiltsCount,
    volCutoffDbz,
    volExaggeration,
    volDensity,
    onChangeVolCutoffDbz,
    onChangeVolExaggeration,
    onChangeVolDensity,
  } = props;

  const densityPct = Math.round(volDensity * 100);

  return (
    <div className="vol3d-controls-box">
      <div className="srv-motion-head">
        <span className="pro-sublabel" style={{ marginTop: 0 }}>
          3D Volume Cloud
        </span>
        <span className="micro-badge">
          {uniqueElevsCount} angles · {tiltsCount} sweeps
        </span>
      </div>
      <div className="srv-slider-grid">
        <label className="srv-slider-row" htmlFor="pro-vol3d-cutoff">
          <span>Cutoff</span>
          <input
            id="pro-vol3d-cutoff"
            name="vol3d-cutoff-dbz"
            type="range"
            className="baric-range"
            min={5}
            max={45}
            step={1}
            value={volCutoffDbz}
            style={
              {
                '--attr-min': 5,
                '--attr-max': 45,
                '--control-value': volCutoffDbz,
              } as React.CSSProperties
            }
            aria-label="Volumetric 3D reflectivity core cutoff in dBZ"
            onChange={(e) => onChangeVolCutoffDbz(Number(e.target.value))}
          />
          <span className="vol3d-val">{volCutoffDbz} dBZ</span>
        </label>
        <label className="srv-slider-row" htmlFor="pro-vol3d-height">
          <span>Height</span>
          <input
            id="pro-vol3d-height"
            name="vol3d-height-exag"
            type="range"
            className="baric-range"
            min={1}
            max={4}
            step={0.2}
            value={volExaggeration}
            style={
              {
                '--attr-min': 1,
                '--attr-max': 4,
                '--control-value': volExaggeration,
              } as React.CSSProperties
            }
            aria-label="Volumetric 3D vertical altitude exaggeration"
            onChange={(e) => onChangeVolExaggeration(Number(e.target.value))}
          />
          <span className="vol3d-val">{volExaggeration.toFixed(1)}×</span>
        </label>
        <label className="srv-slider-row" htmlFor="pro-vol3d-density">
          <span>Density</span>
          <input
            id="pro-vol3d-density"
            name="vol3d-density"
            type="range"
            className="baric-range"
            min={40}
            max={160}
            step={5}
            value={densityPct}
            style={
              {
                '--attr-min': 40,
                '--attr-max': 160,
                '--control-value': densityPct,
              } as React.CSSProperties
            }
            aria-label="Volumetric 3D cloud optical density"
            onChange={(e) => onChangeVolDensity(Number(e.target.value) / 100)}
          />
          <span className="vol3d-val">{densityPct}%</span>
        </label>
      </div>
    </div>
  );
}

function SrvMotionSection(props: {
  stormMotion: StormMotionVector;
  onChangeStormMotion: (patch: Partial<Pick<StormMotionVector, 'fromDeg' | 'speedKt'>>) => void;
  onResetStormMotionAuto: () => void;
}) {
  const { stormMotion, onChangeStormMotion, onResetStormMotionAuto } = props;
  const snappedDir = (((Math.round(stormMotion.fromDeg / 5) * 5) % 360) + 360) % 360;
  const speedRounded = Math.round(stormMotion.speedKt);
  const isSteering = stormMotion.source === 'bunkers-rm' || stormMotion.source === 'storm-cell';

  return (
    <div className="srv-motion-box">
      <div className="srv-motion-head">
        <span className="pro-sublabel" style={{ marginTop: 0 }}>
          Storm Motion
        </span>
        <div className="srv-motion-meta">
          <span className="mono-val">
            {String(Math.round(stormMotion.fromDeg)).padStart(3, '0')}° @ {speedRounded} kt
          </span>
          {stormMotion.source === 'manual' ? (
            <button
              type="button"
              className="srv-reset-btn"
              onClick={onResetStormMotionAuto}
              title="Manual override active — click to restore auto storm motion (Storm Cells / Bunkers RM / 700 hPa)"
            >
              <RotateCcw size={10} aria-hidden="true" /> Manual · Auto
            </button>
          ) : (
            <span
              className={`micro-badge ${isSteering ? 'is-steering' : ''}`}
              title={getStormMotionBadgeTitle(stormMotion)}
            >
              {getStormMotionBadgeLabel(stormMotion.source)}
            </span>
          )}
        </div>
      </div>
      {typeof stormMotion.shearKt === 'number' && (
        <div className="srv-shear-note">
          0–6 km shear: {stormMotion.shearKt} kt ·{' '}
          {stormMotion.source === 'manual' ? 'Manual Override' : 'Right-Mover'}
        </div>
      )}
      <div className="srv-slider-grid">
        <label className="srv-slider-row" htmlFor="pro-srv-from">
          <span>From</span>
          <input
            id="pro-srv-from"
            name="srv-motion-from-deg"
            type="range"
            className="baric-range"
            min={0}
            max={355}
            step={5}
            value={snappedDir}
            style={
              {
                '--attr-min': 0,
                '--attr-max': 355,
                '--control-value': snappedDir,
              } as React.CSSProperties
            }
            aria-label="Storm motion direction from degrees"
            onChange={(e) => onChangeStormMotion({ fromDeg: Number(e.target.value) })}
          />
        </label>
        <label className="srv-slider-row" htmlFor="pro-srv-speed">
          <span>Speed</span>
          <input
            id="pro-srv-speed"
            name="srv-motion-speed-kt"
            type="range"
            className="baric-range"
            min={0}
            max={80}
            step={2}
            value={speedRounded}
            style={
              {
                '--attr-min': 0,
                '--attr-max': 80,
                '--control-value': speedRounded,
              } as React.CSSProperties
            }
            aria-label="Storm motion speed in knots"
            onChange={(e) => onChangeStormMotion({ speedKt: Number(e.target.value) })}
          />
        </label>
      </div>
    </div>
  );
}

function Level2LoopSection(props: {
  level2Scans: Level2ScanRef[];
  level2Volumes: Record<string, Level2Volume>;
  level2ActiveIndex: number;
  level2LoadingScanKey: string | null;
  level2Volume: Level2Volume | null;
  isPlaying: boolean;
  onTogglePlay: () => void;
  onSelectScanKey: (key: string) => void;
}) {
  const {
    level2Scans,
    level2Volumes,
    level2ActiveIndex,
    level2LoadingScanKey,
    level2Volume,
    isPlaying,
    onTogglePlay,
    onSelectScanKey,
  } = props;

  if (level2Scans.length <= 1) return null;

  const readyCount = level2Scans.filter((sc) => Boolean(level2Volumes[sc.key])).length;
  const activeKey =
    level2Scans[level2ActiveIndex]?.key ??
    level2Volume?.scanKey ??
    level2Scans[level2Scans.length - 1]?.key;

  const playTitle =
    readyCount < 2
      ? 'Waiting for at least 2 decoded Level II scans…'
      : isPlaying
        ? 'Pause 60 FPS polar loop (Space)'
        : 'Play 60 FPS polar loop (Space)';

  return (
    <>
      <div className="l2-loop-head">
        <div className="pro-sublabel" style={{ marginTop: 0 }}>
          Level II Loop ({readyCount}/{level2Scans.length})
        </div>
        <button
          type="button"
          className={`l2-loop-btn ${isPlaying ? 'is-playing' : ''}`}
          onClick={onTogglePlay}
          disabled={readyCount < 2}
          title={playTitle}
        >
          {isPlaying ? (
            <Pause size={11} aria-hidden="true" />
          ) : (
            <Play size={11} aria-hidden="true" />
          )}
          <span>{isPlaying ? 'Pause' : 'Play'}</span>
        </button>
      </div>
      <div
        className="l2-buffer-dots"
        role="status"
        aria-label={`${readyCount} of ${level2Scans.length} NEXRAD Level II scans buffered`}
      >
        {level2Scans.map((sc, idx) => {
          const isReady = Boolean(level2Volumes[sc.key]);
          const isLoading = level2LoadingScanKey === sc.key;
          const statusClass = isReady ? 'is-ready' : isLoading ? 'is-loading' : 'is-pending';
          const statusWord = isReady ? 'Buffered' : isLoading ? 'Streaming…' : 'Queued';
          return (
            <button
              key={sc.key}
              type="button"
              className={`l2-buf-seg ${statusClass} ${idx === level2ActiveIndex ? 'is-active' : ''}`}
              onClick={() => onSelectScanKey(sc.key)}
              title={`${sc.label} · ${statusWord}`}
              aria-label={`Jump to ${sc.label} scan (${isReady ? 'buffered' : 'queued'})`}
            />
          );
        })}
      </div>
      <select
        id="pro-l2-scan-select"
        name="l2-scan-time"
        className="scan-select"
        aria-label="Select NEXRAD Level II scan time"
        value={activeKey}
        onChange={(e) => onSelectScanKey(e.target.value)}
      >
        {level2Scans.toReversed().map((sc, i) => {
          const cached = Boolean(level2Volumes[sc.key]);
          return (
            <option key={sc.key} value={sc.key}>
              {cached ? '● ' : '○ '}
              {sc.label} {i === 0 ? '(Latest)' : ''} · {(sc.size / 1048576).toFixed(1)} MB
            </option>
          );
        })}
      </select>
    </>
  );
}

function TdwrProductControls(props: {
  tdwrProduct: TdwrProduct;
  onSelectTdwrProduct: (p: TdwrProduct) => void;
}) {
  const { tdwrProduct, onSelectTdwrProduct } = props;
  return (
    <>
      <div className="pro-sublabel">FAA Airport C-Band Product</div>
      <div className="segmented-2">
        <button
          type="button"
          className={`seg-btn ${tdwrProduct === 'bref1' ? 'is-active' : ''}`}
          aria-pressed={tdwrProduct === 'bref1'}
          onClick={() => onSelectTdwrProduct('bref1')}
        >
          Reflectivity
        </button>
        <button
          type="button"
          className={`seg-btn ${tdwrProduct === 'bvel' ? 'is-active' : ''}`}
          aria-pressed={tdwrProduct === 'bvel'}
          onClick={() => onSelectTdwrProduct('bvel')}
        >
          Base Velocity
        </button>
      </div>
    </>
  );
}

function WsrStationControls(
  props: Omit<SingleSiteControlsProps, 'selectedStation' | 'tdwrProduct' | 'onSelectTdwrProduct'>,
) {
  const {
    palette,
    level2Volume,
    level2Scans,
    level2Volumes,
    level2ActiveIndex,
    level2LoadingScanKey,
    level2Status,
    level2Error,
    isPlaying,
    onTogglePlay,
    onSelectScanKey,
    selectedMoment,
    onSelectMoment,
    selectedElevationDeg,
    onSelectElevationDeg,
    uniqueElevs,
    volumeMoments,
    srvControlsVisible,
    splitView,
    onToggleSplitView,
    stormMotion,
    onChangeStormMotion,
    onResetStormMotionAuto,
    rhiMode,
    onToggleRhi,
    volumetric3D,
    onToggleVolumetric3D,
    volCutoffDbz,
    onChangeVolCutoffDbz,
    volExaggeration,
    onChangeVolExaggeration,
    volDensity,
    onChangeVolDensity,
  } = props;

  return (
    <>
      {level2Status && (
        <div className="decode-status">
          <Loader2 size={14} className="spin" aria-hidden="true" />
          <span>{level2Status}</span>
        </div>
      )}

      {level2Error && (
        <div className="decode-error" role="alert">
          <AlertTriangle size={14} aria-hidden="true" />
          <span>{level2Error}</span>
        </div>
      )}

      <div className="workstation-actions is-3col">
        <button
          type="button"
          className={`workstation-btn ${volumetric3D ? 'is-active' : ''}`}
          onClick={onToggleVolumetric3D}
          aria-pressed={volumetric3D}
          disabled={!level2Volume}
          title="Raymarch all 15–18 Level II tilts as true volumetric 3D storm clouds in WebGL2 (V)"
        >
          <Box size={13} aria-hidden="true" />
          <span>Vol 3D</span>
        </button>
        <button
          type="button"
          className={`workstation-btn ${splitView ? 'is-active' : ''}`}
          onClick={onToggleSplitView}
          aria-pressed={splitView}
          title="Compare two synchronized Level II moments side-by-side (S)"
        >
          <Columns2 size={13} aria-hidden="true" />
          <span>Split</span>
        </button>
        <button
          type="button"
          className={`workstation-btn ${rhiMode ? 'is-active' : ''}`}
          onClick={onToggleRhi}
          aria-pressed={rhiMode}
          disabled={!level2Volume}
          title="Slice vertically through all elevation tilts with terrain profile (X)"
        >
          <Scissors size={13} aria-hidden="true" />
          <span>3D Slice</span>
        </button>
      </div>

      {volumetric3D && level2Volume && (
        <Volumetric3DControls
          uniqueElevsCount={uniqueElevs.length}
          tiltsCount={level2Volume.tilts.length}
          volCutoffDbz={volCutoffDbz}
          volExaggeration={volExaggeration}
          volDensity={volDensity}
          onChangeVolCutoffDbz={onChangeVolCutoffDbz}
          onChangeVolExaggeration={onChangeVolExaggeration}
          onChangeVolDensity={onChangeVolDensity}
        />
      )}

      <div className="pro-sublabel">Radar Moment (Browser-Decoded L2)</div>
      <div className="moment-grid">
        {ALL_MOMENTS.map((m) => {
          const spec = getMomentColorSpec(m, palette);
          const available = !level2Volume || volumeMoments.has(m);
          return (
            <button
              key={m}
              type="button"
              disabled={!available}
              className={`moment-btn ${selectedMoment === m ? 'is-active' : ''}`}
              aria-pressed={selectedMoment === m}
              onClick={() => onSelectMoment(m)}
              title={spec.description}
            >
              <span className="moment-code">{spec.shortLabel}</span>
              <span className="moment-unit">{spec.unit}</span>
            </button>
          );
        })}
      </div>

      {srvControlsVisible && (
        <SrvMotionSection
          stormMotion={stormMotion}
          onChangeStormMotion={onChangeStormMotion}
          onResetStormMotionAuto={onResetStormMotionAuto}
        />
      )}

      {uniqueElevs.length > 0 && (
        <>
          <div className="pro-sublabel">Elevation Tilt Angle</div>
          <div className="chip-row">
            {uniqueElevs.map((deg) => (
              <button
                key={deg}
                type="button"
                className={`tilt-chip ${Math.abs(selectedElevationDeg - deg) < 0.18 ? 'is-active' : ''}`}
                aria-pressed={Math.abs(selectedElevationDeg - deg) < 0.18}
                onClick={() => onSelectElevationDeg(deg)}
              >
                {deg.toFixed(1)}°
              </button>
            ))}
          </div>
        </>
      )}

      <Level2LoopSection
        level2Scans={level2Scans}
        level2Volumes={level2Volumes}
        level2ActiveIndex={level2ActiveIndex}
        level2LoadingScanKey={level2LoadingScanKey}
        level2Volume={level2Volume}
        isPlaying={isPlaying}
        onTogglePlay={onTogglePlay}
        onSelectScanKey={onSelectScanKey}
      />
    </>
  );
}

export function SingleSiteControls(props: SingleSiteControlsProps) {
  const { selectedStation, tdwrProduct, onSelectTdwrProduct, ...wsrProps } = props;

  return (
    <div className="station-active-box">
      <div className="station-title-row">
        <div>
          <div className="station-code-line">
            <strong>{selectedStation.id}</strong>
            <span
              className={`micro-badge ${selectedStation.stationType === 'TDWR' ? 'is-purple' : ''}`}
            >
              {selectedStation.stationType}
            </span>
            {wsrProps.level2Volume?.vcp && (
              <span className="micro-badge">VCP {wsrProps.level2Volume.vcp}</span>
            )}
          </div>
          <div className="station-sub">
            {selectedStation.name}
            {selectedStation.state ? `, ${selectedStation.state}` : ''} ·{' '}
            {selectedStation.elevationM}m
          </div>
        </div>
      </div>

      {selectedStation.stationType === 'WSR-88D' ? (
        <WsrStationControls {...wsrProps} />
      ) : (
        <TdwrProductControls tdwrProduct={tdwrProduct} onSelectTdwrProduct={onSelectTdwrProduct} />
      )}
    </div>
  );
}
