import {
  RADAR_PALETTES,
  buildGradientCss,
  getMomentColorSpec,
  sampleStops,
} from '../../data/palettes';
import type { CompositeMode, PaletteId, SingleSiteProduct } from '../../types/radar';

interface TimelineLegendProps {
  isSingleWsr: boolean;
  selectedMoment: SingleSiteProduct;
  palette: PaletteId;
  compositeMode: CompositeMode;
  showWinterLegend: boolean;
  showWindShearLegend: boolean;
}

function toRgbCss(rgba: [number, number, number, number]): string {
  return `rgb(${rgba[0]}, ${rgba[1]}, ${rgba[2]})`;
}

export function TimelineLegend(props: TimelineLegendProps) {
  const {
    isSingleWsr,
    selectedMoment,
    palette,
    compositeMode,
    showWinterLegend,
    showWindShearLegend,
  } = props;

  const momentSpec = isSingleWsr ? getMomentColorSpec(selectedMoment, palette) : null;
  const paletteMeta = RADAR_PALETTES[palette];
  const rainSwatch = toRgbCss(sampleStops(paletteMeta.rainStops, 26));
  const snowSwatch = toRgbCss(sampleStops(paletteMeta.snowStops, 0.4));
  const mixSwatch = toRgbCss(sampleStops(paletteMeta.mixStops, 0.52));
  const iceSwatch = toRgbCss(sampleStops(paletteMeta.iceStops, 0.52));

  return (
    <>
      <div
        className={`legend-row ${showWinterLegend ? 'has-winter' : ''}`}
        aria-label="Radar color scale"
      >
        {momentSpec ? (
          <>
            <span className="legend-title">
              {momentSpec.shortLabel} ({momentSpec.unit})
            </span>
            <div className="legend-bar-wrap">
              <div
                className="legend-gradient"
                style={{
                  background: buildGradientCss(
                    momentSpec.stops,
                    momentSpec.minVal,
                    momentSpec.maxVal,
                  ),
                }}
              />
              <div className="legend-ticks">
                {momentSpec.ticks.map((t) => (
                  <span key={t.label} style={{ left: `${t.pct}%` }}>
                    {t.label}
                  </span>
                ))}
              </div>
            </div>
          </>
        ) : compositeMode === 'us-ptype' ? (
          <div className="ptype-legend">
            <span className="ptype-item">
              <i style={{ background: '#0450a4' }} /> Stratiform Rain
            </span>
            <span className="ptype-item">
              <i style={{ background: '#6effff' }} /> Cool Rain
            </span>
            <span className="ptype-item">
              <i style={{ background: '#c8c8c8' }} /> Snow
            </span>
            <span className="ptype-item">
              <i style={{ background: '#ff3232' }} /> Convective
            </span>
            <span className="ptype-item">
              <i style={{ background: '#960096' }} /> Hail
            </span>
          </div>
        ) : (
          <>
            {showWinterLegend ? (
              <div className="winter-legend-keys" aria-label="Precipitation type key">
                <span className="winter-key">
                  <i style={{ background: rainSwatch }} />
                  Rain
                </span>
                <span className="winter-key">
                  <i style={{ background: snowSwatch }} />
                  Snow
                </span>
                <span className="winter-key">
                  <i style={{ background: mixSwatch }} />
                  Mix
                </span>
                <span className="winter-key">
                  <i style={{ background: iceSwatch }} />
                  Ice
                </span>
              </div>
            ) : (
              <span className="legend-title">Intensity</span>
            )}
            <div className="legend-bar-wrap">
              <div
                className="legend-gradient"
                style={{
                  background: buildGradientCss(paletteMeta.rainStops, 0, 75),
                }}
              />
              <div className="legend-ticks">
                <span style={{ left: '8%' }}>Light</span>
                <span style={{ left: '38%' }}>Mod</span>
                <span style={{ left: '66%' }}>Heavy</span>
                <span style={{ left: '92%' }}>Extreme</span>
              </div>
            </div>
          </>
        )}
      </div>
      {showWindShearLegend && (
        <div className="wind-shear-legend" aria-label="3D wind shear altitude key">
          <span className="shear-key-title">3D Shear</span>
          <span className="shear-key-item">
            <i style={{ background: '#38bdf8' }} /> 10m Surface
          </span>
          <span className="shear-key-item">
            <i style={{ background: 'linear-gradient(90deg, #facc15, #f43f5e)' }} /> 250 hPa Jet
          </span>
        </div>
      )}
    </>
  );
}
