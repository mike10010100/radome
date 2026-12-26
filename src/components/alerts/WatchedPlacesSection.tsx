import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  BellOff,
  Crosshair,
  MapPin,
  Navigation,
  Plus,
  Search,
  Trash2,
  Wind,
  Zap,
} from 'lucide-react';
import type { WatchedPlaceStatus } from '../../providers/alertWatchdog';
import { searchLocations } from '../../providers/weather';
import type {
  AlertWatchdogRules,
  SearchResult,
  UnitPreferences,
  WeatherAlertFeature,
} from '../../types/radar';
import { fmtDist, fmtSpeed, fmtTemp } from './alertFormatters';

interface WatchedPlacesSectionProps {
  statuses: WatchedPlaceStatus[];
  rules: AlertWatchdogRules;
  units: UnitPreferences;
  hasUserLocation: boolean;
  locating: boolean;
  onLocateMe: () => void;
  canPinSelectedSpot: boolean;
  selectedSpotName: string | null;
  onPinSelectedSpot: () => void;
  onToggleMutePlace: (placeId: string) => void;
  onFlyToPlace: (lat: number, lon: number, name: string) => void;
  onAddWatchedPlace?: (place: { name: string; lat: number; lon: number }) => void;
  onRemoveSavedLocation: (id: string) => void;
  onOpenOfficialAlert: (alert: WeatherAlertFeature) => void;
}

function WatchedEtaBlock(props: { eta: WatchedPlaceStatus['precipEta'] }) {
  const { eta } = props;
  if (!eta) return null;
  const bars = eta.bars ?? [];
  return (
    <div className={`watched-eta-block is-${eta.status}`}>
      <div className="watched-eta-head">
        <span className="watched-eta-headline">{eta.headline}</span>
        <span className="watched-eta-sub">{eta.subline}</span>
      </div>
      {bars.length > 0 && eta.status !== 'dry' && (
        <div className="watched-spark-row" aria-hidden="true">
          {bars.map((b) => (
            <div key={b.offsetMin} className="watched-spark-col">
              <div className="watched-spark-track">
                <div
                  className={`watched-spark-fill is-${b.precipType}`}
                  style={{
                    height: `${Math.max(8, Math.round(b.level01 * 100))}%`,
                    opacity: b.level01 > 0 ? 0.95 : 0.16,
                  }}
                />
              </div>
              <span className="watched-spark-lbl">{b.label}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function WatchedMetricsStrip(props: {
  nearestLightningKm: number | null;
  gustKmh: number | null;
  units: UnitPreferences;
}) {
  const { nearestLightningKm, gustKmh, units } = props;
  const hasHighGust = gustKmh !== null && gustKmh >= 30;
  if (nearestLightningKm === null && !hasHighGust) return null;

  return (
    <div className="watched-metrics-strip">
      {nearestLightningKm !== null && (
        <span className="watched-metric is-lightning">
          <Zap size={11} aria-hidden="true" />
          Lightning {fmtDist(nearestLightningKm, units)} away
        </span>
      )}
      {hasHighGust && gustKmh !== null && (
        <span className="watched-metric">
          <Wind size={11} aria-hidden="true" />
          Gusts {fmtSpeed(gustKmh, units)}
        </span>
      )}
    </div>
  );
}

function WatchedPlaceCard(props: {
  st: WatchedPlaceStatus;
  isMuted: boolean;
  units: UnitPreferences;
  onToggleMutePlace: (placeId: string) => void;
  onFlyToPlace: (lat: number, lon: number, name: string) => void;
  onRemoveSavedLocation: (id: string) => void;
  onOpenOfficialAlert: (alert: WeatherAlertFeature) => void;
}) {
  const {
    st,
    isMuted,
    units,
    onToggleMutePlace,
    onFlyToPlace,
    onRemoveSavedLocation,
    onOpenOfficialAlert,
  } = props;

  const cardAlertsClass = !isMuted && st.activeAlerts.length > 0 ? 'has-alerts' : '';

  return (
    <div className={`watched-place-card ${cardAlertsClass} ${isMuted ? 'is-muted' : ''}`}>
      <div className="watched-place-top">
        <button
          type="button"
          className="watched-place-name-btn"
          onClick={() => onFlyToPlace(st.lat, st.lon, st.name)}
          title={`Jump to ${st.name}`}
        >
          {st.isCurrentLocation ? (
            <Navigation size={13} className="watched-place-pin is-gps" aria-hidden="true" />
          ) : (
            <MapPin size={13} className="watched-place-pin" aria-hidden="true" />
          )}
          <span className="watched-place-name">{st.name}</span>
          {st.tempC !== null && (
            <span className="watched-place-temp">{fmtTemp(st.tempC, units)}</span>
          )}
          {isMuted && <span className="watched-muted-pill">Muted</span>}
        </button>
        <div className="watched-place-actions">
          <button
            type="button"
            className={`icon-mini-btn ${isMuted ? 'is-muted-btn' : ''}`}
            onClick={() => onToggleMutePlace(st.id)}
            aria-pressed={isMuted}
            aria-label={isMuted ? `Unmute alerts for ${st.name}` : `Mute alerts for ${st.name}`}
            title={isMuted ? `Unmute alerts for ${st.name}` : `Mute alerts for ${st.name}`}
          >
            {isMuted ? (
              <BellOff size={13} aria-hidden="true" />
            ) : (
              <Bell size={13} aria-hidden="true" />
            )}
          </button>
          {!st.isCurrentLocation && (
            <button
              type="button"
              className="icon-mini-btn"
              onClick={() => onRemoveSavedLocation(st.id)}
              aria-label={`Stop watching ${st.name}`}
              title={`Stop watching ${st.name}`}
            >
              <Trash2 size={13} aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      {st.officialAlerts.length > 0 && (
        <div className="watched-official-row">
          {st.officialAlerts.slice(0, 2).map((oa) => (
            <button
              key={oa.id}
              type="button"
              className="watched-official-pill"
              style={{ borderColor: oa.categoryColor, color: oa.categoryColor }}
              onClick={() => onOpenOfficialAlert(oa)}
            >
              <AlertTriangle size={11} aria-hidden="true" />
              <span>{oa.event}</span>
            </button>
          ))}
        </div>
      )}

      <WatchedEtaBlock eta={st.precipEta} />

      <WatchedMetricsStrip
        nearestLightningKm={st.nearestLightningKm}
        gustKmh={st.gustKmh}
        units={units}
      />
    </div>
  );
}

export function WatchedPlacesSection(props: WatchedPlacesSectionProps) {
  const {
    statuses,
    rules,
    units,
    hasUserLocation,
    locating,
    onLocateMe,
    canPinSelectedSpot,
    selectedSpotName,
    onPinSelectedSpot,
    onToggleMutePlace,
    onFlyToPlace,
    onAddWatchedPlace,
    onRemoveSavedLocation,
    onOpenOfficialAlert,
  } = props;

  const [addCityOpen, setAddCityOpen] = useState(false);
  const [addCityQuery, setAddCityQuery] = useState('');
  const [addCityResults, setAddCityResults] = useState<SearchResult[]>([]);

  useEffect(() => {
    if (!addCityOpen || !addCityQuery.trim()) return undefined;
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => {
      searchLocations(addCityQuery, [], ctrl.signal)
        .then((items) => {
          if (!ctrl.signal.aborted) {
            setAddCityResults(items.filter((i) => i.kind === 'place').slice(0, 5));
          }
        })
        .catch(() => {});
    }, 200);
    return () => {
      window.clearTimeout(timer);
      ctrl.abort();
    };
  }, [addCityOpen, addCityQuery]);

  const visibleAddResults = addCityOpen && addCityQuery.trim() ? addCityResults : [];

  return (
    <section className="alert-section" aria-label="Watched locations">
      <div className="alert-section-head">
        <span className="alert-section-title">Watched Places ({statuses.length})</span>
        <div className="alert-section-actions">
          {onAddWatchedPlace && (
            <button
              type="button"
              className={`alert-inline-btn ${addCityOpen ? 'is-accent' : ''}`}
              onClick={() => {
                setAddCityOpen((v) => {
                  if (v) {
                    setAddCityQuery('');
                    setAddCityResults([]);
                  }
                  return !v;
                });
              }}
              aria-expanded={addCityOpen}
            >
              <Plus size={12} aria-hidden="true" />
              <span>Add City</span>
            </button>
          )}
          {!hasUserLocation && (
            <button
              type="button"
              className="alert-inline-btn"
              onClick={onLocateMe}
              disabled={locating}
            >
              <Crosshair size={12} aria-hidden="true" />
              {locating ? 'Locating…' : 'Use My Location'}
            </button>
          )}
          {canPinSelectedSpot && selectedSpotName && (
            <button
              type="button"
              className="alert-inline-btn is-accent"
              onClick={onPinSelectedSpot}
            >
              <MapPin size={12} aria-hidden="true" />
              Watch {selectedSpotName}
            </button>
          )}
        </div>
      </div>

      {addCityOpen && onAddWatchedPlace && (
        <div className="alert-add-city-box">
          <div className="alert-add-city-input-wrap">
            <Search size={13} className="search-icon" aria-hidden="true" />
            <input
              id="baric-alert-add-city"
              name="watch-city-search"
              type="search"
              className="search-input"
              value={addCityQuery}
              onChange={(e) => {
                const next = e.target.value;
                setAddCityQuery(next);
                if (!next.trim()) setAddCityResults([]);
              }}
              placeholder="Type a city to watch…"
              aria-label="Search city to watch in My Weather Alerts"
              autoComplete="off"
            />
          </div>
          {visibleAddResults.length > 0 && (
            <ul className="alert-add-city-results" aria-label="Matching cities">
              {visibleAddResults.map((item) => {
                const label = item.subtitle ? `${item.title}, ${item.subtitle}` : item.title;
                return (
                  <li key={item.id}>
                    <button
                      type="button"
                      className="menu-row"
                      onClick={() => {
                        onAddWatchedPlace({ name: label, lat: item.lat, lon: item.lon });
                        setAddCityQuery('');
                        setAddCityResults([]);
                        setAddCityOpen(false);
                      }}
                    >
                      <MapPin size={13} className="row-icon" aria-hidden="true" />
                      <span className="row-text">
                        <span className="row-title">{item.title}</span>
                        <span className="row-sub">{item.subtitle}</span>
                      </span>
                      <span className="micro-badge">Watch</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}

      {statuses.length === 0 ? (
        <div className="alert-empty-box">
          <p>
            No places watched yet. Click <strong>Use My Location</strong> or tap any city on the map
            and hit <strong>Watch</strong> to track minute-by-minute rain, lightning &amp; severe
            warnings here.
          </p>
        </div>
      ) : (
        <div className="watched-places-list">
          {statuses.map((st) => (
            <WatchedPlaceCard
              key={st.id}
              st={st}
              isMuted={rules.mutedPlaceIds.includes(st.id)}
              units={units}
              onToggleMutePlace={onToggleMutePlace}
              onFlyToPlace={onFlyToPlace}
              onRemoveSavedLocation={onRemoveSavedLocation}
              onOpenOfficialAlert={onOpenOfficialAlert}
            />
          ))}
        </div>
      )}
    </section>
  );
}
