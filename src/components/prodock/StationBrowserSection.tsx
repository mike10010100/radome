import { ChevronDown, ChevronUp, Search, X } from 'lucide-react';
import type { RadarStation, UnitPreferences } from '../../types/radar';
import { formatStationDist, getRdaStatusTone } from './proDockUtils';

export interface StationWithDist {
  station: RadarStation;
  distKm: number;
}

interface StationBrowserSectionProps {
  stationsCount: number;
  selectedStation: RadarStation | null;
  stationQuery: string;
  onChangeStationQuery: (q: string) => void;
  stationTypeFilter: 'all' | 'WSR-88D' | 'TDWR';
  onChangeStationTypeFilter: (filter: 'all' | 'WSR-88D' | 'TDWR') => void;
  stationSort: 'nearest' | 'az';
  onToggleStationSort: () => void;
  stationTypeCounts: { all: number; wsr: number; tdwr: number };
  showingStationBrowser: boolean;
  onToggleStationBrowser: () => void;
  filteredStations: StationWithDist[];
  nearestDomes: StationWithDist[];
  units: UnitPreferences;
  onPickStation: (st: RadarStation) => void;
}

function StationDirectoryRow(props: {
  station: RadarStation;
  distKm: number;
  isCurrent: boolean;
  units: UnitPreferences;
  onPick: () => void;
}) {
  const { station: st, distKm, isCurrent, units, onPick } = props;
  const tone = getRdaStatusTone(st.rdaStatus);
  const statusTitle = st.rdaStatus ? `RDA status: ${st.rdaStatus}` : 'Status live';
  const rowClasses = [
    'dome-dir-row',
    isCurrent ? 'is-current' : '',
    st.stationType === 'TDWR' ? 'is-tdwr' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <li>
      <button type="button" className={rowClasses} onClick={onPick}>
        <span className={`dome-status-dot is-${tone}`} title={statusTitle} aria-hidden="true" />
        <span className="dome-dir-code">{st.id}</span>
        <span className="dome-dir-name">
          {st.name}
          {st.state ? `, ${st.state}` : ''}
        </span>
        {st.stationType === 'TDWR' && <span className="dome-dir-type">TDWR</span>}
        <span className="dome-dir-dist">{formatStationDist(distKm, units)}</span>
      </button>
    </li>
  );
}

function NearestDomesList(props: {
  nearestDomes: StationWithDist[];
  units: UnitPreferences;
  onPickStation: (st: RadarStation) => void;
}) {
  const { nearestDomes, units, onPickStation } = props;
  return (
    <div className="dome-empty">
      <div className="dome-nearest-label">Nearest to map view</div>
      <div className="chip-row">
        {nearestDomes.map(({ station: st, distKm }) => {
          const tone = getRdaStatusTone(st.rdaStatus);
          const statePart = st.state ? `, ${st.state}` : '';
          return (
            <button
              key={st.id}
              type="button"
              className={`dome-chip ${st.stationType === 'TDWR' ? 'is-tdwr' : ''}`}
              onClick={() => onPickStation(st)}
              title={`${st.name}${statePart} (${st.stationType}) — ${formatStationDist(distKm, units)} away`}
            >
              <span className={`dome-status-dot is-${tone}`} aria-hidden="true" />
              <span>{st.id}</span>
              <span className="dome-chip-dist">{formatStationDist(distKm, units)}</span>
            </button>
          );
        })}
      </div>
      <p className="pro-hint">
        Or tap any dome on the map (cyan = WSR-88D Level II, violet = FAA TDWR).
      </p>
    </div>
  );
}

function StationDirectoryPanel(props: {
  stationQuery: string;
  stationTypeFilter: 'all' | 'WSR-88D' | 'TDWR';
  onChangeStationTypeFilter: (filter: 'all' | 'WSR-88D' | 'TDWR') => void;
  stationSort: 'nearest' | 'az';
  onToggleStationSort: () => void;
  stationTypeCounts: { all: number; wsr: number; tdwr: number };
  filteredStations: StationWithDist[];
  selectedStationId: string | undefined;
  units: UnitPreferences;
  onPickStation: (st: RadarStation) => void;
}) {
  const {
    stationQuery,
    stationTypeFilter,
    onChangeStationTypeFilter,
    stationSort,
    onToggleStationSort,
    stationTypeCounts,
    filteredStations,
    selectedStationId,
    units,
    onPickStation,
  } = props;

  return (
    <div className="dome-directory">
      <div className="dome-dir-toolbar">
        <div className="dome-type-pills" role="group" aria-label="Filter radar station type">
          <button
            type="button"
            className={`dome-filter-pill ${stationTypeFilter === 'all' ? 'is-active' : ''}`}
            aria-pressed={stationTypeFilter === 'all'}
            onClick={() => onChangeStationTypeFilter('all')}
          >
            All ({stationTypeCounts.all})
          </button>
          <button
            type="button"
            className={`dome-filter-pill ${stationTypeFilter === 'WSR-88D' ? 'is-active' : ''}`}
            aria-pressed={stationTypeFilter === 'WSR-88D'}
            onClick={() => onChangeStationTypeFilter('WSR-88D')}
          >
            WSR ({stationTypeCounts.wsr})
          </button>
          <button
            type="button"
            className={`dome-filter-pill is-tdwr ${stationTypeFilter === 'TDWR' ? 'is-active' : ''}`}
            aria-pressed={stationTypeFilter === 'TDWR'}
            onClick={() => onChangeStationTypeFilter('TDWR')}
          >
            TDWR ({stationTypeCounts.tdwr})
          </button>
        </div>
        <button
          type="button"
          className="dome-sort-btn"
          onClick={onToggleStationSort}
          title="Toggle sort order between Nearest to map center and A–Z callsign"
        >
          {stationSort === 'nearest' ? 'Nearest' : 'A–Z'}
        </button>
      </div>

      {filteredStations.length === 0 ? (
        <p className="dome-dir-empty">No US radar stations match “{stationQuery.trim()}”.</p>
      ) : (
        <ul className="dome-dir-list" aria-label="US single-site radar stations">
          {filteredStations.map(({ station: st, distKm }) => (
            <StationDirectoryRow
              key={st.id}
              station={st}
              distKm={distKm}
              isCurrent={selectedStationId === st.id}
              units={units}
              onPick={() => onPickStation(st)}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

export function StationBrowserSection(props: StationBrowserSectionProps) {
  const {
    stationsCount,
    selectedStation,
    stationQuery,
    onChangeStationQuery,
    stationTypeFilter,
    onChangeStationTypeFilter,
    stationSort,
    onToggleStationSort,
    stationTypeCounts,
    showingStationBrowser,
    onToggleStationBrowser,
    filteredStations,
    nearestDomes,
    units,
    onPickStation,
  } = props;

  if (selectedStation && !showingStationBrowser) return null;

  return (
    <div className="dome-browser-wrap">
      <div className="dome-search-row">
        <div className="dome-search-box">
          <Search size={13} className="dome-search-icon" aria-hidden="true" />
          <input
            id="nerd-station-search"
            name="radar-station-filter"
            type="search"
            className="dome-search-input"
            value={stationQuery}
            onChange={(e) => onChangeStationQuery(e.target.value)}
            placeholder={`Search ${stationsCount} radars (KMLB, Miami)…`}
            aria-label={`Search all ${stationsCount} US NEXRAD and TDWR radar domes`}
            autoComplete="off"
          />
          {stationQuery && (
            <button
              type="button"
              className="icon-mini-btn"
              onClick={() => onChangeStationQuery('')}
              aria-label="Clear radar filter"
            >
              <X size={12} aria-hidden="true" />
            </button>
          )}
        </div>
        {!selectedStation && (
          <button
            type="button"
            className={`dome-browse-toggle ${showingStationBrowser ? 'is-open' : ''}`}
            onClick={onToggleStationBrowser}
            aria-expanded={showingStationBrowser}
            title={`Browse all ${stationsCount} US WSR-88D & FAA TDWR stations`}
          >
            <span>{showingStationBrowser ? 'Hide List' : 'All'}</span>
            {showingStationBrowser ? (
              <ChevronUp size={13} aria-hidden="true" />
            ) : (
              <ChevronDown size={13} aria-hidden="true" />
            )}
          </button>
        )}
      </div>

      {showingStationBrowser ? (
        <StationDirectoryPanel
          stationQuery={stationQuery}
          stationTypeFilter={stationTypeFilter}
          onChangeStationTypeFilter={onChangeStationTypeFilter}
          stationSort={stationSort}
          onToggleStationSort={onToggleStationSort}
          stationTypeCounts={stationTypeCounts}
          filteredStations={filteredStations}
          selectedStationId={selectedStation?.id}
          units={units}
          onPickStation={onPickStation}
        />
      ) : (
        <NearestDomesList nearestDomes={nearestDomes} units={units} onPickStation={onPickStation} />
      )}
    </div>
  );
}
