import { AlertTriangle, CloudRain, Moon, ShieldAlert, Snowflake, Wind, Zap } from 'lucide-react';
import { formatHourLabel } from '../../providers/alertWatchdog';
import { handleRadioGroupKeyDown } from '../../utils/a11y';
import type { AlertWatchdogRules, UnitPreferences } from '../../types/radar';
import {
  HOURS_24,
  PRECIP_INTENSITY_OPTIONS,
  WARNING_TIER_OPTIONS,
  getLightningOptions,
  getWindOptions,
} from './alertFormatters';

interface TriggerRulesSectionProps {
  rules: AlertWatchdogRules;
  watchedCount: number;
  units: UnitPreferences;
  onUpdateRules: (patch: Partial<AlertWatchdogRules>) => void;
}

function QuietHoursRule(props: {
  rules: AlertWatchdogRules;
  onUpdateRules: (patch: Partial<AlertWatchdogRules>) => void;
}) {
  const { rules, onUpdateRules } = props;
  const quietRange = `${formatHourLabel(rules.quietStartHour)}–${formatHourLabel(rules.quietEndHour)}`;

  return (
    <div className="alert-rule-stack">
      <div className="alert-rule-row">
        <span className="alert-rule-label">
          <Moon size={14} aria-hidden="true" />
          Quiet Hours
        </span>
        <button
          type="button"
          className={`chip-toggle ${rules.quietHoursEnabled ? 'is-on' : ''}`}
          onClick={() => onUpdateRules({ quietHoursEnabled: !rules.quietHoursEnabled })}
          aria-pressed={rules.quietHoursEnabled}
          aria-label={
            rules.quietHoursEnabled ? `${quietRange} — Quiet Hours enabled` : 'Off — Quiet Hours'
          }
        >
          {rules.quietHoursEnabled ? quietRange : 'Off'}
        </button>
      </div>

      {rules.quietHoursEnabled && (
        <div className="alert-sub-rule">
          <div className="quiet-hours-controls">
            <label className="quiet-hour-field" htmlFor="baric-quiet-start">
              <span>From</span>
              <select
                id="baric-quiet-start"
                name="quiet-start-hour"
                className="quiet-hour-select"
                value={rules.quietStartHour}
                onChange={(e) => onUpdateRules({ quietStartHour: Number(e.target.value) })}
                aria-label="Quiet hours start time"
              >
                {HOURS_24.map((h) => (
                  <option key={h} value={h}>
                    {formatHourLabel(h)}
                  </option>
                ))}
              </select>
            </label>
            <span className="quiet-hour-dash" aria-hidden="true">
              to
            </span>
            <label className="quiet-hour-field" htmlFor="baric-quiet-end">
              <span className="sr-only">Until</span>
              <select
                id="baric-quiet-end"
                name="quiet-end-hour"
                className="quiet-hour-select"
                value={rules.quietEndHour}
                onChange={(e) => onUpdateRules({ quietEndHour: Number(e.target.value) })}
                aria-label="Quiet hours end time"
              >
                {HOURS_24.map((h) => (
                  <option key={h} value={h}>
                    {formatHourLabel(h)}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="alert-rule-row quiet-bypass-row">
            <span className="alert-sub-label">
              <ShieldAlert size={12} aria-hidden="true" />
              Tornadoes &amp; Extreme bypass quiet hours
            </span>
            <button
              type="button"
              className={`chip-toggle ${rules.quietBypassExtreme ? 'is-on' : ''}`}
              onClick={() => onUpdateRules({ quietBypassExtreme: !rules.quietBypassExtreme })}
              aria-pressed={rules.quietBypassExtreme}
              aria-label={
                rules.quietBypassExtreme
                  ? 'Bypass — Extreme alerts bypass quiet hours'
                  : 'Silence All — Silence extreme alerts during quiet hours'
              }
            >
              {rules.quietBypassExtreme ? 'Bypass' : 'Silence All'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

interface ToggleRadioRuleProps<T extends string | number> {
  icon: React.ReactNode;
  label: string;
  enabled: boolean;
  onToggle: () => void;
  toggleAriaLabel: string;
  groupClass: string;
  groupAriaLabel: string;
  options: Array<{ val: T; label: string }>;
  selectedVal: T;
  onSelect: (val: T) => void;
}

function ToggleRadioRule<T extends string | number>(props: ToggleRadioRuleProps<T>) {
  const {
    icon,
    label,
    enabled,
    onToggle,
    toggleAriaLabel,
    groupClass,
    groupAriaLabel,
    options,
    selectedVal,
    onSelect,
  } = props;

  return (
    <div className="alert-rule-stack">
      <div className="alert-rule-row">
        <span className="alert-rule-label">
          {icon}
          {label}
        </span>
        <button
          type="button"
          className={`chip-toggle ${enabled ? 'is-on' : ''}`}
          onClick={onToggle}
          aria-pressed={enabled}
          aria-label={toggleAriaLabel}
        >
          {enabled ? 'On' : 'Off'}
        </button>
      </div>
      {enabled && (
        <div
          className={groupClass}
          role="radiogroup"
          tabIndex={-1}
          aria-label={groupAriaLabel}
          onKeyDown={handleRadioGroupKeyDown}
        >
          {options.map((opt) => (
            <button
              key={String(opt.val)}
              type="button"
              role="radio"
              aria-checked={selectedVal === opt.val}
              className={`seg-btn ${selectedVal === opt.val ? 'is-active' : ''}`}
              onClick={() => onSelect(opt.val)}
            >
              {opt.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function TriggerRulesSection(props: TriggerRulesSectionProps) {
  const { rules, watchedCount, units, onUpdateRules } = props;

  const windOptions = getWindOptions(units);
  const lightningOptions = getLightningOptions(units);

  return (
    <section className="alert-section" aria-label="Alert trigger rules">
      <div className="alert-section-head">
        <span className="alert-section-title">Fine-Tune Triggers</span>
        <button
          type="button"
          className={`chip-toggle ${rules.enabled && watchedCount > 0 ? 'is-on' : ''}`}
          onClick={() => onUpdateRules({ enabled: !rules.enabled })}
          aria-pressed={rules.enabled}
          aria-label={rules.enabled ? 'Active — All alert triggers' : 'Paused — All alert triggers'}
        >
          {rules.enabled ? 'Active' : 'Paused'}
        </button>
      </div>

      <div className={`alert-rules-box ${!rules.enabled ? 'is-paused' : ''}`}>
        <ToggleRadioRule
          icon={<CloudRain size={14} aria-hidden="true" />}
          label="Rain & Snow Onset (Dark Sky)"
          enabled={rules.rainOnset}
          onToggle={() => onUpdateRules({ rainOnset: !rules.rainOnset })}
          toggleAriaLabel={`${rules.rainOnset ? 'On' : 'Off'} — Rain and Snow Onset alerts`}
          groupClass="segmented-2"
          groupAriaLabel="Minimum precipitation intensity"
          options={PRECIP_INTENSITY_OPTIONS}
          selectedVal={rules.precipMinIntensity}
          onSelect={(val) => onUpdateRules({ precipMinIntensity: val })}
        />

        <ToggleRadioRule
          icon={<AlertTriangle size={14} aria-hidden="true" />}
          label="Official Weather Alerts"
          enabled={rules.severeWarnings}
          onToggle={() => onUpdateRules({ severeWarnings: !rules.severeWarnings })}
          toggleAriaLabel={`${rules.severeWarnings ? 'On' : 'Off'} — Official Weather Alerts`}
          groupClass="segmented-3"
          groupAriaLabel="Official alert severity filter"
          options={WARNING_TIER_OPTIONS}
          selectedVal={rules.warningTier}
          onSelect={(val) => onUpdateRules({ warningTier: val })}
        />

        <ToggleRadioRule
          icon={<Zap size={14} aria-hidden="true" />}
          label="Lightning Proximity (GLM)"
          enabled={rules.lightningProximity}
          onToggle={() => onUpdateRules({ lightningProximity: !rules.lightningProximity })}
          toggleAriaLabel={`${rules.lightningProximity ? 'On' : 'Off'} — Lightning Proximity alerts`}
          groupClass="segmented-3"
          groupAriaLabel="Lightning alert radius"
          options={lightningOptions}
          selectedVal={rules.lightningRadiusKm}
          onSelect={(val) => onUpdateRules({ lightningRadiusKm: val })}
        />

        {/* High Wind Gust Threshold */}
        <div className="alert-rule-stack">
          <span className="alert-rule-label">
            <Wind size={14} aria-hidden="true" />
            High Wind Gust Threshold
          </span>
          <div
            className="segmented-4"
            role="radiogroup"
            tabIndex={-1}
            aria-label="High wind gust alert threshold"
            onKeyDown={handleRadioGroupKeyDown}
          >
            {windOptions.map((opt) => (
              <button
                key={String(opt.val)}
                type="button"
                role="radio"
                aria-checked={rules.highWindThresholdKmh === opt.val}
                className={`seg-btn ${rules.highWindThresholdKmh === opt.val ? 'is-active' : ''}`}
                onClick={() => onUpdateRules({ highWindThresholdKmh: opt.val })}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {/* Freeze / Black Ice */}
        <div className="alert-rule-row">
          <span className="alert-rule-label">
            <Snowflake size={14} aria-hidden="true" />
            Freeze / Black Ice ({units.temp === 'F' ? '≤ 32°F' : '≤ 0°C'})
          </span>
          <button
            type="button"
            className={`chip-toggle ${rules.freezeAlert ? 'is-on' : ''}`}
            onClick={() => onUpdateRules({ freezeAlert: !rules.freezeAlert })}
            aria-pressed={rules.freezeAlert}
            aria-label={`${rules.freezeAlert ? 'On' : 'Off'} — Freeze and Black Ice alerts`}
          >
            {rules.freezeAlert ? 'On' : 'Off'}
          </button>
        </div>

        <QuietHoursRule rules={rules} onUpdateRules={onUpdateRules} />
      </div>
    </section>
  );
}
