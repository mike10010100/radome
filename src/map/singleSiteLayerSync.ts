import type * as maplibregl from 'maplibre-gl';
import type { PolarRadarLayer, PolarSweepRef } from '../nexrad/PolarRadarLayer';
import type { VolumetricRadarLayer } from '../nexrad/VolumetricRadarLayer';
import { resolveRawMoment, selectSweepForMoment } from '../nexrad/level2Parser';
import { buildRangeRingsGeoJson } from '../nexrad/polarMath';
import type { Level2ScanRef } from '../nexrad/s3Client';
import type {
  Level2Volume,
  OverlayState,
  PaletteId,
  RadarStation,
  SingleSiteProduct,
  StormMotionVector,
  TdwrProduct,
} from '../types/radar';
import {
  computeContiguousLoopRange,
  RINGS_LINE,
  RINGS_SOURCE,
  TDWR_LAYER,
  TDWR_SOURCE,
  type LoopRange,
} from './radarMapConstants';

export interface SingleSiteSyncInput {
  proMode: boolean;
  selectedStation: RadarStation | null;
  level2Volume: Level2Volume | null;
  level2Scans: Level2ScanRef[];
  level2Volumes: Record<string, Level2Volume>;
  level2ActiveIndex: number;
  selectedMoment: SingleSiteProduct;
  selectedElevationDeg: number;
  stormMotion: StormMotionVector;
  volumetric3D: boolean;
  volCutoffDbz: number;
  volExaggeration: number;
  volDensity: number;
  tdwrProduct: TdwrProduct;
  palette: PaletteId;
  radarOpacity: number;
  smoothRadar: boolean;
  liquidFlow: boolean;
  isPlaying: boolean;
  overlays: Pick<OverlayState, 'rangeRings'>;
}

export function computeLevel2ReadyRange(
  level2Scans: Level2ScanRef[],
  level2Volumes: Record<string, Level2Volume>,
): LoopRange {
  const ready = new Set<number>();
  for (let i = 0; i < level2Scans.length; i++) {
    if (level2Volumes[level2Scans[i].key]) ready.add(i);
  }
  return computeContiguousLoopRange(ready, level2Scans.length, Math.max(0, level2Scans.length - 1));
}

function resolvePolarSweep(
  volume: Level2Volume | null | undefined,
  elevationDeg: number,
  moment: SingleSiteProduct,
): PolarSweepRef | null {
  if (!volume) return null;
  const rawMoment = resolveRawMoment(moment);
  const tilt = selectSweepForMoment(volume, elevationDeg, moment);
  const slice = tilt?.moments[rawMoment];
  if (!tilt || !slice) return null;
  return { scanKey: volume.scanKey, tilt, slice };
}

export function renderPolarLoopAtPlayhead(
  polar: PolarRadarLayer | null,
  volumetric: VolumetricRadarLayer | null,
  props: SingleSiteSyncInput,
  playhead: number,
): void {
  const {
    proMode,
    selectedStation,
    level2Volume,
    level2Scans,
    level2Volumes,
    selectedMoment,
    selectedElevationDeg,
    stormMotion,
    volumetric3D,
    volCutoffDbz,
    volExaggeration,
    volDensity,
    palette,
    radarOpacity,
    smoothRadar,
    liquidFlow,
    isPlaying,
  } = props;

  if (!proMode || !selectedStation || selectedStation.stationType !== 'WSR-88D') {
    polar?.setLoopFrame(null);
    volumetric?.setVolumeInput(null);
    return;
  }

  const idxA = Math.max(0, Math.min(level2Scans.length - 1, Math.floor(playhead)));
  const frac = Math.max(0, Math.min(1, playhead - idxA));
  const scanA = level2Scans[idxA];
  const volA = (scanA ? level2Volumes[scanA.key] : null) ?? level2Volume;
  const sweepA = resolvePolarSweep(volA, selectedElevationDeg, selectedMoment);
  if (!sweepA || !volA) {
    polar?.setLoopFrame(null);
    volumetric?.setVolumeInput(null);
    return;
  }

  let sweepB: PolarSweepRef | null = null;
  let volB: Level2Volume | null = null;
  let mix = 0;
  if (isPlaying && liquidFlow && frac > 0.001 && idxA + 1 < level2Scans.length) {
    const scanB = level2Scans[idxA + 1];
    const candidateVolB = scanB ? level2Volumes[scanB.key] : null;
    sweepB = resolvePolarSweep(candidateVolB, selectedElevationDeg, selectedMoment);
    if (sweepB && candidateVolB) {
      volB = candidateVolB;
      mix = frac;
    }
  }

  if (volumetric3D) {
    volumetric?.setVolumeInput({
      stationId: selectedStation.id,
      stationLat: selectedStation.lat,
      stationLon: selectedStation.lon,
      stationElevationM: selectedStation.elevationM,
      moment: selectedMoment,
      stormMotion,
      volumeA: volA,
      volumeB: volB,
      mix,
      palette,
      opacity: Math.min(1, radarOpacity * 1.15),
      cutoffDbz: volCutoffDbz,
      verticalExaggeration: volExaggeration,
      density: volDensity,
    });
  } else {
    volumetric?.setVolumeInput(null);
  }

  polar?.setLoopFrame({
    stationId: selectedStation.id,
    stationLat: selectedStation.lat,
    stationLon: selectedStation.lon,
    moment: selectedMoment,
    stormMotion,
    sweepA,
    sweepB,
    mix,
    palette,
    opacity: volumetric3D ? radarOpacity * 0.45 : radarOpacity,
    smooth: smoothRadar,
  });
}

function syncTdwrRasterLayer(
  map: maplibregl.Map,
  anchor: string | undefined,
  station: RadarStation,
  tdwrProduct: TdwrProduct,
  radarOpacity: number,
  smoothRadar: boolean,
): void {
  const code = station.id.toLowerCase();
  const wmsUrl =
    `https://opengeo.ncep.noaa.gov/geoserver/${code}/${code}_${tdwrProduct}/ows` +
    `?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=${code}_${tdwrProduct}` +
    `&STYLES=&FORMAT=image/png&TRANSPARENT=true&WIDTH=256&HEIGHT=256&CRS=EPSG:3857&BBOX={bbox-epsg-3857}`;

  const existingSrc = map.getSource<maplibregl.RasterTileSource>(TDWR_SOURCE);
  const prevUrl = existingSrc?.tiles?.[0];
  const resampling = smoothRadar ? 'linear' : 'nearest';

  if (prevUrl !== wmsUrl) {
    if (map.getLayer(TDWR_LAYER)) map.removeLayer(TDWR_LAYER);
    if (map.getSource(TDWR_SOURCE)) map.removeSource(TDWR_SOURCE);
    map.addSource(TDWR_SOURCE, {
      type: 'raster',
      tiles: [wmsUrl],
      tileSize: 256,
      maxzoom: 12,
    });
    map.addLayer(
      {
        id: TDWR_LAYER,
        type: 'raster',
        source: TDWR_SOURCE,
        paint: {
          'raster-opacity': radarOpacity,
          'raster-resampling': resampling,
        },
      },
      anchor,
    );
  } else if (map.getLayer(TDWR_LAYER)) {
    map.setPaintProperty(TDWR_LAYER, 'raster-opacity', radarOpacity);
    map.setPaintProperty(TDWR_LAYER, 'raster-resampling', resampling);
  }
}

export function syncSingleSiteLayers(
  map: maplibregl.Map,
  anchor: string | undefined,
  props: SingleSiteSyncInput,
  polar: PolarRadarLayer | null,
  volumetric: VolumetricRadarLayer | null,
  playheadOverride?: number,
): void {
  const { proMode, selectedStation, tdwrProduct, radarOpacity, smoothRadar, overlays } = props;
  const wantTdwr = proMode && selectedStation !== null && selectedStation.stationType === 'TDWR';

  if (wantTdwr && selectedStation) {
    polar?.setLoopFrame(null);
    volumetric?.setVolumeInput(null);
    syncTdwrRasterLayer(map, anchor, selectedStation, tdwrProduct, radarOpacity, smoothRadar);
  } else {
    if (map.getLayer(TDWR_LAYER)) map.removeLayer(TDWR_LAYER);
    if (map.getSource(TDWR_SOURCE)) map.removeSource(TDWR_SOURCE);
    renderPolarLoopAtPlayhead(
      polar,
      volumetric,
      props,
      playheadOverride ?? props.level2ActiveIndex,
    );
  }

  const ringsSrc = map.getSource<maplibregl.GeoJSONSource>(RINGS_SOURCE);
  if (ringsSrc && map.getLayer(RINGS_LINE)) {
    if (proMode && selectedStation && overlays.rangeRings) {
      const radii = selectedStation.stationType === 'TDWR' ? [25, 50, 89] : [50, 100, 150, 230];
      void ringsSrc.setData(
        buildRangeRingsGeoJson(selectedStation.lat, selectedStation.lon, radii),
      );
      map.setLayoutProperty(RINGS_LINE, 'visibility', 'visible');
    } else {
      map.setLayoutProperty(RINGS_LINE, 'visibility', 'none');
    }
  }
}
