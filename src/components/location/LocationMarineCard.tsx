import { Waves } from 'lucide-react';
import {
  describeSeaState,
  findNearestBuoy,
  formatWaveHeight,
  getCachedLiveBuoys,
} from '../../providers/marine';
import { compassFromDeg } from '../../providers/weather';
import { formatPressure } from '../../providers/wind';
import type {
  BuoyObservation,
  PointMarineSummary,
  PointWeather,
  UnitPreferences,
} from '../../types/radar';
import { fmtDist, fmtTemp, fmtWind } from './locationFormatters';

interface LocationMarineCardProps {
  weather: PointWeather;
  selectedBuoy: BuoyObservation | null;
  wavesEnabled: boolean;
  units: UnitPreferences;
  nowMs: number;
}

function formatSwellText(m: PointMarineSummary | undefined, units: UnitPreferences): string {
  if (!m) return '—';
  const swellParts: string[] = [];
  if (m.swellHeightM != null) swellParts.push(formatWaveHeight(m.swellHeightM, units));
  const swellMeta: string[] = [];
  if (m.swellPeriodS != null && m.swellPeriodS > 0) swellMeta.push(`${m.swellPeriodS.toFixed(0)}s`);
  if (m.swellDirDeg != null) swellMeta.push(compassFromDeg(m.swellDirDeg));
  if (swellMeta.length > 0) swellParts.push(swellMeta.join(' '));
  return swellParts.length > 0 ? swellParts.join(' · ') : '—';
}

function formatBuoyAgeLabel(timeIso: string | undefined, nowMs: number): string | null {
  if (!timeIso) return null;
  const ageMin = Math.max(0, Math.round((nowMs - Date.parse(timeIso)) / 60_000));
  if (!Number.isFinite(ageMin)) return null;
  return ageMin < 60 ? `${ageMin}m ago` : `${Math.round(ageMin / 60)}h ago`;
}

function MarineSeaHero(props: {
  primaryWaveM: number | null;
  primaryPeriodS: number | null;
  dirStr: string | null;
  hasBuoyWave: boolean;
  waterTempC: number | null;
  units: UnitPreferences;
}) {
  const { primaryWaveM, primaryPeriodS, dirStr, hasBuoyWave, waterTempC, units } = props;
  if (primaryWaveM != null) {
    const periodPart =
      primaryPeriodS != null && primaryPeriodS > 0 ? ` · ${primaryPeriodS.toFixed(1)}s` : '';
    return (
      <div className="marine-sea-hero">
        <strong className="marine-sea-height">{formatWaveHeight(primaryWaveM, units)}</strong>
        <span className="marine-sea-sub">
          {hasBuoyWave ? 'Buoy waves' : 'Sig. waves'}
          {periodPart}
          {dirStr ? ` · from ${dirStr}` : ''}
        </span>
      </div>
    );
  }
  if (waterTempC != null) {
    return (
      <div className="marine-sea-hero">
        <strong className="marine-sea-height">{fmtTemp(waterTempC, units)}</strong>
        <span className="marine-sea-sub">Measured water temperature</span>
      </div>
    );
  }
  return null;
}

function MarineBuoyStrip(props: {
  buoy: BuoyObservation;
  distanceKm: number;
  buoyAgeLabel: string | null;
  units: UnitPreferences;
}) {
  const { buoy, distanceKm, buoyAgeLabel, units } = props;
  const hasGust =
    buoy.windSpeedMs != null && buoy.windGustMs != null && buoy.windGustMs > buoy.windSpeedMs + 1.5;

  return (
    <div className="marine-buoy-strip" aria-label={`NOAA Buoy ${buoy.id} live observation`}>
      <div className="marine-buoy-head">
        <span className="marine-buoy-id">
          NOAA Buoy {buoy.id}
          {distanceKm >= 2 ? ` · ${fmtDist(distanceKm, units)} away` : ''}
        </span>
        {buoyAgeLabel && <span className="marine-buoy-age">{buoyAgeLabel}</span>}
      </div>
      <div className="marine-buoy-metrics">
        {buoy.waveHeightM != null && (
          <span>
            Waves{' '}
            <strong>
              {formatWaveHeight(buoy.waveHeightM, units)}
              {buoy.dominantPeriodS != null ? ` @ ${buoy.dominantPeriodS.toFixed(0)}s` : ''}
            </strong>
          </span>
        )}
        {buoy.waterTempC != null && (
          <span>
            Water <strong>{fmtTemp(buoy.waterTempC, units)}</strong>
          </span>
        )}
        {buoy.windSpeedMs != null && (
          <span>
            Wind{' '}
            <strong>
              {fmtWind(buoy.windSpeedMs * 3.6, units)}
              {buoy.windDirDeg != null ? ` ${compassFromDeg(buoy.windDirDeg)}` : ''}
            </strong>
            {hasGust && buoy.windGustMs != null
              ? ` (G ${fmtWind(buoy.windGustMs * 3.6, units)})`
              : ''}
          </span>
        )}
        {buoy.pressureHpa != null && (
          <span>
            Press <strong>{formatPressure(buoy.pressureHpa, units)}</strong>
          </span>
        )}
      </div>
    </div>
  );
}

function MarineSeaStatsGrid(props: {
  m: PointMarineSummary | undefined;
  waterTempC: number | null;
  waterTempSource: string;
  swellText: string;
  units: UnitPreferences;
}) {
  const { m, waterTempC, waterTempSource, swellText, units } = props;
  if (!m && waterTempC == null) return null;

  return (
    <div className={`marine-sea-stats ${waterTempC != null ? 'has-sst' : ''}`}>
      {waterTempC != null && (
        <div className="marine-stat" title={`Water surface temperature (${waterTempSource})`}>
          <span className="marine-stat-lbl">Water Temp</span>
          <span className="marine-stat-val is-sst">{fmtTemp(waterTempC, units)}</span>
        </div>
      )}
      <div className="marine-stat">
        <span className="marine-stat-lbl">Swell</span>
        <span className="marine-stat-val">{swellText}</span>
      </div>
      <div className="marine-stat">
        <span className="marine-stat-lbl">Wind Chop</span>
        <span className="marine-stat-val">
          {m?.windWaveHeightM != null ? formatWaveHeight(m.windWaveHeightM, units) : '—'}
        </span>
      </div>
      <div className="marine-stat">
        <span className="marine-stat-lbl">24h Peak</span>
        <span className="marine-stat-val">
          {m?.peak24hWaveM != null ? formatWaveHeight(m.peak24hWaveM, units) : '—'}
        </span>
      </div>
    </div>
  );
}

function resolveNearestBuoy(
  weather: PointWeather,
  selectedBuoy: BuoyObservation | null,
  wavesEnabled: boolean,
  cachedBuoys: BuoyObservation[],
) {
  if (selectedBuoy) return { buoy: selectedBuoy, distanceKm: 0 };
  if (wavesEnabled) return findNearestBuoy(weather.lat, weather.lon, cachedBuoys, 55);
  return null;
}

export function LocationMarineCard(props: LocationMarineCardProps) {
  const { weather, selectedBuoy, wavesEnabled, units, nowMs } = props;
  const cachedBuoys = wavesEnabled ? getCachedLiveBuoys() : [];
  if (!weather.marine && !selectedBuoy && cachedBuoys.length === 0) return null;

  const m = weather.marine;
  const nearest = resolveNearestBuoy(weather, selectedBuoy, wavesEnabled, cachedBuoys);
  const buoy = nearest?.buoy ?? null;
  if (!m && !buoy) return null;

  const primaryWaveM = buoy?.waveHeightM ?? m?.waveHeightM ?? null;
  const primaryPeriodS = buoy?.dominantPeriodS ?? m?.wavePeriodS ?? null;
  const primaryDirDeg = buoy?.meanWaveDirDeg ?? m?.waveDirDeg ?? null;
  const sea = primaryWaveM != null ? describeSeaState(primaryWaveM) : null;
  const dirStr = primaryDirDeg != null ? compassFromDeg(primaryDirDeg) : null;
  const waterTempC = buoy?.waterTempC ?? m?.seaSurfaceTempC ?? null;
  const waterTempSource = buoy?.waterTempC != null ? 'measured buoy' : 'SST model';
  const swellText = formatSwellText(m, units);
  const buoyAgeLabel = formatBuoyAgeLabel(buoy?.timeIso, nowMs);

  return (
    <section className="marine-sea-card" aria-label="Marine sea state">
      <div className="marine-sea-head">
        <span className="marine-sea-title">
          <Waves size={14} className="marine-sea-icon" aria-hidden="true" />
          <span>Sea State</span>
        </span>
        {sea ? (
          <span className={`marine-sea-badge is-${sea.tier}`}>{sea.label}</span>
        ) : (
          <span className="marine-sea-badge is-calm">Live Buoy</span>
        )}
      </div>

      <MarineSeaHero
        primaryWaveM={primaryWaveM}
        primaryPeriodS={primaryPeriodS}
        dirStr={dirStr}
        hasBuoyWave={buoy?.waveHeightM != null}
        waterTempC={waterTempC}
        units={units}
      />

      <MarineSeaStatsGrid
        m={m}
        waterTempC={waterTempC}
        waterTempSource={waterTempSource}
        swellText={swellText}
        units={units}
      />

      {buoy && nearest && (
        <MarineBuoyStrip
          buoy={buoy}
          distanceKm={nearest.distanceKm}
          buoyAgeLabel={buoyAgeLabel}
          units={units}
        />
      )}
    </section>
  );
}
