import { useEffect, useState } from 'react';
import { Sun, Wind } from 'lucide-react';
import { classifyUsAqi, classifyUvIndex, fetchPointAirQuality } from '../../providers/airQuality';
import type { PointAirQuality, PointWeather } from '../../types/radar';

interface LocationAirQualityCardProps {
  weather: PointWeather;
}

export function LocationAirQualityCard({ weather }: LocationAirQualityCardProps) {
  const locKey = `${weather.lat.toFixed(2)},${weather.lon.toFixed(2)}`;
  const [state, setState] = useState<{ key: string; data: PointAirQuality | null }>({
    key: '',
    data: null,
  });

  useEffect(() => {
    const ctrl = new AbortController();
    void fetchPointAirQuality(weather.lat, weather.lon, ctrl.signal).then((data) => {
      if (!ctrl.signal.aborted) {
        setState({ key: locKey, data });
      }
    });
    return () => ctrl.abort();
  }, [weather.lat, weather.lon, locKey]);

  const aq = state.key === locKey ? state.data : null;
  if (!aq || (aq.usAqi === null && aq.uvIndex === null)) return null;

  const aqiCat = aq.usAqi !== null ? classifyUsAqi(aq.usAqi) : null;
  const uvTarget = aq.uvMaxToday ?? aq.uvIndex;
  const uvCat = uvTarget !== null ? classifyUvIndex(uvTarget) : null;

  return (
    <div className="aq-strip" aria-label="Air quality and UV index">
      {aq.usAqi !== null && aqiCat && (
        <div className="aq-pill-box">
          <span className="aq-lbl">
            <Wind size={11} aria-hidden="true" /> US AQI
          </span>
          <span className="aq-val-row">
            <span className="aq-dot" style={{ background: aqiCat.color }} aria-hidden="true" />
            <strong>{Math.round(aq.usAqi)}</strong>
            <span className="aq-cat">{aqiCat.shortLabel}</span>
          </span>
          {aq.pm25 !== null && <span className="aq-sub">PM2.5 {aq.pm25.toFixed(1)} µg/m³</span>}
        </div>
      )}

      {(aq.uvIndex !== null || aq.uvMaxToday !== null) && uvCat && (
        <div className="aq-pill-box">
          <span className="aq-lbl">
            <Sun size={11} aria-hidden="true" /> UV Index
          </span>
          <span className="aq-val-row">
            <span className="aq-dot" style={{ background: uvCat.color }} aria-hidden="true" />
            <strong>{aq.uvIndex !== null ? aq.uvIndex.toFixed(1) : '—'}</strong>
            <span className="aq-cat">{uvCat.shortLabel}</span>
          </span>
          {aq.uvMaxToday !== null && (
            <span className="aq-sub">Peak today {aq.uvMaxToday.toFixed(1)}</span>
          )}
        </div>
      )}

      {aq.dust !== null && aq.dust >= 40 && (
        <div className="aq-pill-box">
          <span className="aq-lbl">Dust</span>
          <span className="aq-val-row">
            <strong>{Math.round(aq.dust)}</strong>
            <span className="aq-cat">µg/m³</span>
          </span>
        </div>
      )}
    </div>
  );
}
