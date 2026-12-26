import { useEffect, useRef, useState } from 'react';
import {
  Box,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Loader2,
  Radio,
  Scissors,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { getMomentColorSpec } from '../../data/palettes';
import type {
  Level2Volume,
  PaletteId,
  RadarStation,
  SingleSiteProduct,
  TdwrProduct,
} from '../../types/radar';
import { COMPACT_MOMENTS } from './proDockUtils';

interface ProCollapsedBarProps {
  measureMode: boolean;
  selectedStation: RadarStation | null;
  level2Status: string | null;
  selectedElevationDeg: number;
  selectedMoment: SingleSiteProduct;
  palette: PaletteId;
  level2Volume: Level2Volume | null;
  volumeMoments: Set<SingleSiteProduct>;
  tdwrProduct: TdwrProduct;
  volumetric3D: boolean;
  splitView: boolean;
  rhiMode: boolean;
  onToggleOpen: () => void;
  onExitPro: () => void;
  onSelectStation: (station: RadarStation | null) => void;
  onSelectMoment: (m: SingleSiteProduct) => void;
  onSelectTdwrProduct: (p: TdwrProduct) => void;
  onToggleVolumetric3D: () => void;
  onToggleSplitView: () => void;
  onToggleRhi: () => void;
}

function CollapsedQuickMoments(props: {
  stationType: 'WSR-88D' | 'TDWR';
  selectedMoment: SingleSiteProduct;
  palette: PaletteId;
  level2Volume: Level2Volume | null;
  volumeMoments: Set<SingleSiteProduct>;
  tdwrProduct: TdwrProduct;
  onSelectMoment: (m: SingleSiteProduct) => void;
  onSelectTdwrProduct: (p: TdwrProduct) => void;
}) {
  const {
    stationType,
    selectedMoment,
    palette,
    level2Volume,
    volumeMoments,
    tdwrProduct,
    onSelectMoment,
    onSelectTdwrProduct,
  } = props;

  if (stationType === 'WSR-88D') {
    return (
      <div className="pro-pill-moments" role="group" aria-label="Quick radar moment">
        {COMPACT_MOMENTS.map((m) => {
          const spec = getMomentColorSpec(m, palette);
          const available = !level2Volume || volumeMoments.has(m);
          return (
            <button
              key={m}
              type="button"
              disabled={!available}
              className={`pro-pill-moment ${selectedMoment === m ? 'is-active' : ''}`}
              onClick={() => onSelectMoment(m)}
              aria-pressed={selectedMoment === m}
              title={spec.description}
            >
              {spec.shortLabel}
            </button>
          );
        })}
      </div>
    );
  }

  return (
    <div className="pro-pill-moments" role="group" aria-label="Quick TDWR product">
      <button
        type="button"
        className={`pro-pill-moment ${tdwrProduct === 'bref1' ? 'is-active' : ''}`}
        onClick={() => onSelectTdwrProduct('bref1')}
        aria-pressed={tdwrProduct === 'bref1'}
      >
        REF
      </button>
      <button
        type="button"
        className={`pro-pill-moment ${tdwrProduct === 'bvel' ? 'is-active' : ''}`}
        onClick={() => onSelectTdwrProduct('bvel')}
        aria-pressed={tdwrProduct === 'bvel'}
      >
        VEL
      </button>
    </div>
  );
}

function CollapsedWsrTools(props: {
  volumetric3D: boolean;
  splitView: boolean;
  rhiMode: boolean;
  hasVolume: boolean;
  onToggleVolumetric3D: () => void;
  onToggleSplitView: () => void;
  onToggleRhi: () => void;
}) {
  const {
    volumetric3D,
    splitView,
    rhiMode,
    hasVolume,
    onToggleVolumetric3D,
    onToggleSplitView,
    onToggleRhi,
  } = props;

  return (
    <>
      <button
        type="button"
        className={`pro-pill-tool ${volumetric3D ? 'is-active' : ''}`}
        onClick={onToggleVolumetric3D}
        disabled={!hasVolume}
        aria-pressed={volumetric3D}
        aria-label="Toggle Volumetric 3D Storm Clouds"
        title="Volumetric 3D Storm Raymarcher (V)"
      >
        <Box size={13} aria-hidden="true" />
        <span className="show-mobile-lbl">Vol 3D</span>
      </button>
      <button
        type="button"
        className={`pro-pill-tool ${splitView ? 'is-active' : ''}`}
        onClick={onToggleSplitView}
        aria-pressed={splitView}
        aria-label="Toggle Dual-Pane Split View"
        title="Dual-Pane Split View (S)"
      >
        <Columns2 size={13} aria-hidden="true" />
        <span className="show-mobile-lbl">Split</span>
      </button>
      <button
        type="button"
        className={`pro-pill-tool ${rhiMode ? 'is-active' : ''}`}
        onClick={onToggleRhi}
        aria-pressed={rhiMode}
        aria-label="Toggle 3D Vertical Cross-Section"
        title="3D Vertical Cross-Section RHI (X)"
      >
        <Scissors size={13} aria-hidden="true" />
        <span className="show-mobile-lbl">Slice</span>
      </button>
    </>
  );
}

function scrollRailBy(el: HTMLDivElement | null, dir: -1 | 1): void {
  if (!el) return;
  const step = Math.max(140, Math.round(el.clientWidth * 0.8));
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  el.scrollTo({
    left: dir < 0 ? Math.max(0, el.scrollLeft - step) : el.scrollLeft + step,
    behavior: reduced ? 'auto' : 'smooth',
  });
}

function CollapsedStationControls(
  props: Omit<ProCollapsedBarProps, 'measureMode' | 'onExitPro'> & {
    selectedStation: RadarStation;
  },
) {
  const {
    selectedStation,
    level2Status,
    selectedElevationDeg,
    selectedMoment,
    palette,
    level2Volume,
    volumeMoments,
    tdwrProduct,
    volumetric3D,
    splitView,
    rhiMode,
    onToggleOpen,
    onSelectStation,
    onSelectMoment,
    onSelectTdwrProduct,
    onToggleVolumetric3D,
    onToggleSplitView,
    onToggleRhi,
  } = props;

  const collapsedRailRef = useRef<HTMLDivElement | null>(null);
  const [proRailOverflow, setProRailOverflow] = useState<{ left: boolean; right: boolean }>({
    left: false,
    right: false,
  });

  useEffect(() => {
    const el = collapsedRailRef.current;
    if (!el) return undefined;
    const update = () => {
      const left = el.scrollLeft > 4;
      const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 4;
      setProRailOverflow((prev) =>
        prev.left === left && prev.right === right ? prev : { left, right },
      );
    };
    update();
    el.addEventListener('scroll', update, { passive: true });
    const ro = new ResizeObserver(update);
    ro.observe(el);
    const mo = new MutationObserver(update);
    mo.observe(el, { childList: true, subtree: true });
    window.addEventListener('resize', update);
    return () => {
      el.removeEventListener('scroll', update);
      ro.disconnect();
      mo.disconnect();
      window.removeEventListener('resize', update);
    };
  }, []);

  const isWsr = selectedStation.stationType === 'WSR-88D';

  return (
    <>
      <div className="pro-collapsed-rail-wrap">
        {proRailOverflow.left && (
          <button
            type="button"
            className="rail-scroll-cue is-left"
            onClick={() => scrollRailBy(collapsedRailRef.current, -1)}
            aria-label="Scroll Nerd controls left"
          >
            <ChevronLeft size={15} aria-hidden="true" />
          </button>
        )}
        <div
          ref={collapsedRailRef}
          className={`pro-collapsed-rail ${proRailOverflow.left ? 'has-more-left' : ''} ${
            proRailOverflow.right ? 'has-more-right' : ''
          }`}
        >
          <button
            type="button"
            className="pro-pill-station"
            onClick={onToggleOpen}
            title="Open Nerd controls panel (tilts, scans, overlays)"
            aria-label={`Open Nerd controls for ${selectedStation.id}`}
          >
            {level2Status ? (
              <Loader2 size={13} className="spin accent" aria-hidden="true" />
            ) : (
              <Radio size={13} className="accent" aria-hidden="true" />
            )}
            <strong>{selectedStation.id}</strong>
            {isWsr && !level2Status && (
              <span className="pro-pill-tilt">{selectedElevationDeg.toFixed(1)}°</span>
            )}
            <ChevronDown size={12} className="pro-pill-chevron" aria-hidden="true" />
          </button>

          <span className="pro-pill-divider" aria-hidden="true" />

          <CollapsedQuickMoments
            stationType={selectedStation.stationType}
            selectedMoment={selectedMoment}
            palette={palette}
            level2Volume={level2Volume}
            volumeMoments={volumeMoments}
            tdwrProduct={tdwrProduct}
            onSelectMoment={onSelectMoment}
            onSelectTdwrProduct={onSelectTdwrProduct}
          />

          {isWsr && (
            <CollapsedWsrTools
              volumetric3D={volumetric3D}
              splitView={splitView}
              rhiMode={rhiMode}
              hasVolume={Boolean(level2Volume)}
              onToggleVolumetric3D={onToggleVolumetric3D}
              onToggleSplitView={onToggleSplitView}
              onToggleRhi={onToggleRhi}
            />
          )}
        </div>
        {proRailOverflow.right && (
          <button
            type="button"
            className="rail-scroll-cue is-right"
            onClick={() => scrollRailBy(collapsedRailRef.current, 1)}
            aria-label="More Nerd tools — scroll right"
          >
            <ChevronRight size={15} aria-hidden="true" />
          </button>
        )}
      </div>

      <div className="pro-collapsed-pinned">
        <button
          type="button"
          className="pro-pill-expand"
          onClick={onToggleOpen}
          aria-label="Open full Nerd controls panel"
          title="Open Nerd controls (tilts, scans, overlays)"
        >
          <SlidersHorizontal size={13} aria-hidden="true" />
          <span className="pro-pill-expand-lbl">Controls</span>
        </button>

        <button
          type="button"
          className="pro-pill-close"
          onClick={() => onSelectStation(null)}
          aria-label={`Exit ${selectedStation.id} single-site view`}
          title="Exit single-site dome"
        >
          <X size={13} aria-hidden="true" />
        </button>
      </div>
    </>
  );
}

export function ProCollapsedBar(props: ProCollapsedBarProps) {
  const { measureMode, selectedStation, onToggleOpen, onExitPro, ...rest } = props;

  return (
    <div
      className={`pro-collapsed-bar glass-pill ${measureMode ? 'has-measure-bar' : ''}`}
      role="region"
      aria-label="Nerd radar quick controls"
    >
      {selectedStation ? (
        <CollapsedStationControls
          selectedStation={selectedStation}
          onToggleOpen={onToggleOpen}
          {...rest}
        />
      ) : (
        <>
          <button
            type="button"
            className="pro-pill-expand is-standalone"
            onClick={onToggleOpen}
            aria-label="Open Nerd controls panel"
          >
            <SlidersHorizontal size={13} aria-hidden="true" />
            <span>Nerd Controls</span>
          </button>
          <button
            type="button"
            className="pro-pill-close"
            onClick={onExitPro}
            aria-label="Exit Nerd Mode"
            title="Exit Nerd Mode"
          >
            <X size={13} aria-hidden="true" />
            <span className="show-mobile-lbl">Exit</span>
          </button>
        </>
      )}
    </div>
  );
}
