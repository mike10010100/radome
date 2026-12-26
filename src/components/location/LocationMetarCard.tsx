import { Plane } from 'lucide-react';
import { findNearestMetar, flightCategoryColor } from '../../providers/frontsAndMetars';
import { compassFromDeg } from '../../providers/weather';
import { formatPressure } from '../../providers/wind';
import type { MetarObservation, PointWeather, UnitPreferences } from '../../types/radar';
import { fmtDist, fmtTemp, fmtWind } from './locationFormatters';

interface LocationMetarCardProps {
  weather: PointWeather;
  selectedMetar: MetarObservation | null;
  metarsEnabled: boolean;
  units: UnitPreferences;
  nowMs: number;
}

function formatAgeLabel(iso: string, nowMs: number): string | null {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  const mins = Math.max(0, Math.round((nowMs - ms) / 60_000));
  if (mins < 2) return 'Just now';
  if (mins < 60) return `${mins}m ago`;
  return `${Math.round(mins / 60)}h ago`;
}

function formatMetarWind(m: MetarObservation, units: UnitPreferences): string {
  if (m.windSpeedKt == null) return '—';
  if (m.windSpeedKt === 0) return 'Calm';
  const kmh = m.windSpeedKt * 1.852;
  const dir = m.windDirDeg != null ? `${compassFromDeg(m.windDirDeg)} ` : '';
  const gust =
    m.windGustKt != null && m.windGustKt > m.windSpeedKt
      ? ` (G ${fmtWind(m.windGustKt * 1.852, units)})`
      : '';
  return `${dir}${fmtWind(kmh, units)}${gust}`;
}

function formatMetarVisibility(visMi: string | null, units: UnitPreferences): string {
  if (!visMi) return '—';
  const cleaned = visMi.trim();
  const isPlus = cleaned.endsWith('+');
  const num = Number(isPlus ? cleaned.slice(0, -1) : cleaned);
  if (!Number.isFinite(num)) return cleaned;
  if (units.distance === 'km') {
    const km = num * 1.60934;
    return `${km >= 10 ? Math.round(km) : km.toFixed(1)}${isPlus ? '+' : ''} km`;
  }
  return `${cleaned} mi`;
}

function formatSkyCeiling(m: MetarObservation, units: UnitPreferences): string {
  const sky = m.skyCover ?? '—';
  if (m.ceilingFt == null) return sky;
  if (units.distance === 'km') {
    const meters = Math.round((m.ceilingFt * 0.3048) / 10) * 10;
    return `${sky} · ${meters.toLocaleString()} m`;
  }
  return `${sky} · ${m.ceilingFt.toLocaleString()} ft`;
}

function formatMetarPressure(m: MetarObservation, units: UnitPreferences): string {
  if (m.seaLevelPressureMb != null) return formatPressure(m.seaLevelPressureMb, units);
  if (m.altimInHg != null) return formatPressure(m.altimInHg * 33.8639, units);
  return '—';
}

export function LocationMetarCard(props: LocationMetarCardProps) {
  const { weather, selectedMetar, metarsEnabled, units, nowMs } = props;

  const resolved = selectedMetar
    ? { metar: selectedMetar, distanceKm: 0 }
    : metarsEnabled
      ? findNearestMetar(weather.lat, weather.lon, 35)
      : null;

  if (!resolved) return null;

  const { metar, distanceKm } = resolved;
  const ageLabel = formatAgeLabel(metar.timeIso, nowMs);
  const catColor = flightCategoryColor(metar.flightCategory);

  return (
    <div className="metar-card" aria-label={`Surface METAR observation for ${metar.id}`}>
      <div className="metar-card-head">
        <span className="metar-card-title">
          <Plane size={13} aria-hidden="true" />
          <strong>METAR {metar.id}</strong>
          {distanceKm > 1 && (
            <span className="metar-card-dist">· {fmtDist(distanceKm, units)}</span>
          )}
        </span>
        <span className="metar-card-badges">
          {metar.flightCategory !== 'UNKNOWN' && (
            <span
              className="metar-cat-pill"
              style={{
                borderColor: catColor,
                color: catColor,
              }}
            >
              {metar.flightCategory}
            </span>
          )}
          {ageLabel && <span className="metar-card-age">{ageLabel}</span>}
        </span>
      </div>

      <div className="metar-stats-grid">
        <div className="metar-stat">
          <span className="metar-stat-lbl">Temp / Dew</span>
          <span className="metar-stat-val">
            {metar.tempC != null ? fmtTemp(metar.tempC, units) : '—'}
            {metar.dewpointC != null ? ` / ${fmtTemp(metar.dewpointC, units)}` : ''}
          </span>
        </div>
        <div className="metar-stat">
          <span className="metar-stat-lbl">Wind</span>
          <span className="metar-stat-val">{formatMetarWind(metar, units)}</span>
        </div>
        <div className="metar-stat">
          <span className="metar-stat-lbl">Sky &amp; Ceiling</span>
          <span className="metar-stat-val">{formatSkyCeiling(metar, units)}</span>
        </div>
        <div className="metar-stat">
          <span className="metar-stat-lbl">Vis / Press</span>
          <span className="metar-stat-val">
            {formatMetarVisibility(metar.visibilityMi, units)} · {formatMetarPressure(metar, units)}
          </span>
        </div>
      </div>

      {metar.wxString && (
        <div className="metar-wx-chip">
          Present Wx: <strong>{metar.wxString}</strong>
        </div>
      )}

      <details className="metar-raw-details">
        <summary className="metar-raw-summary">Raw METAR</summary>
        <code className="metar-raw-code">{metar.rawText}</code>
      </details>
    </div>
  );
}
