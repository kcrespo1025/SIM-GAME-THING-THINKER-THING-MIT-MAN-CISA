// Persistent player settings. Everything the pause menu changes lives here.
const KEY = 'sim.settings.v3';

export const PLAYER_OPTIONS = [
  { id: 'ghali',          label: 'Ghali Yassir Elkouhen',            note: 'Detailed V2 outfit' },
  { id: 'ghali-classic',  label: 'Ghali Yassir Elkouhen · Original', note: 'Original outfit' },
  { id: 'jeremiah',       label: 'Jeremiah Salazar',                 note: 'Optional playable character' },
  { id: 'juan',           label: 'Juan Beel',                        note: 'Optional playable character' },
  { id: 'ranger',         label: 'SIM Ranger',                       note: 'Classic low-poly ranger' },
];

export const COMPANION_OPTIONS = [
  { id: 'jeremiah', label: 'Jeremiah Salazar' },
  { id: 'ghali',    label: 'Ghali Yassir Elkouhen' },
  { id: 'juan',     label: 'Juan Beel' },
  { id: 'none',     label: 'No companion' },
];

export const QUALITY_OPTIONS = [
  { id: 'low',    label: 'Low · performance' },
  { id: 'medium', label: 'Medium' },
  { id: 'high',   label: 'High · recommended' },
  { id: 'ultra',  label: 'Ultra · cinematic' },
];

const LEGACY_TIME_HOURS = { dawn: 6.5, morning: 9, noon: 12, golden: 17 };

export const DEFAULTS = {
  playerCharacter: 'ghali',
  companionCharacter: 'jeremiah',
  quality: 'high',
  shadows: true,
  renderScale: 1,
  foliageDensity: 1,
  fov: 62,
  mouseSensitivity: 1,
  invertY: false,
  showHud: true,
  showHelp: true,
  timeOfDay: 9,
  sunIntensity: 1,
  fogDensity: 0.003,
  cloudCover: 0.72,
  exposure: 1.06,
  godRays: true,
  godRayIntensity: 0.65,
  juanUnlocked: false,
};

function read() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { ...DEFAULTS };
    const parsed = JSON.parse(raw);
    return { ...DEFAULTS, ...(parsed && typeof parsed === 'object' ? parsed : {}) };
  } catch {
    return { ...DEFAULTS };
  }
}

class Settings {
  constructor() {
    this.data = read();
    this._subs = new Set();
    this._validate();
  }

  _validate() {
    const d = this.data;
    const ids = (list) => new Set(list.map(o => o.id));
    if (!ids(PLAYER_OPTIONS).has(d.playerCharacter)) d.playerCharacter = DEFAULTS.playerCharacter;
    if (!ids(COMPANION_OPTIONS).has(d.companionCharacter)) d.companionCharacter = DEFAULTS.companionCharacter;
    d.juanUnlocked = !!d.juanUnlocked;
    if (!d.juanUnlocked && d.playerCharacter === 'juan') d.playerCharacter = DEFAULTS.playerCharacter;
    if (!d.juanUnlocked && d.companionCharacter === 'juan') d.companionCharacter = DEFAULTS.companionCharacter;
    if (!ids(QUALITY_OPTIONS).has(d.quality)) d.quality = DEFAULTS.quality;
    if (typeof d.timeOfDay === 'string') {
      d.timeOfDay = LEGACY_TIME_HOURS[d.timeOfDay] ?? DEFAULTS.timeOfDay;
    }
    d.shadows = !!d.shadows;
    d.invertY = !!d.invertY;
    d.showHud = !!d.showHud;
    d.showHelp = !!d.showHelp;
    d.godRays = !!d.godRays;
    const clampNumber = (value, min, max, fallback) => {
      const number = Number(value);
      return Number.isFinite(number) ? Math.max(min, Math.min(max, number)) : fallback;
    };
    d.timeOfDay = clampNumber(d.timeOfDay, 5, 20, DEFAULTS.timeOfDay);
    d.sunIntensity = clampNumber(d.sunIntensity, 0.2, 1.8, DEFAULTS.sunIntensity);
    d.fogDensity = clampNumber(d.fogDensity, 0.0005, 0.008, DEFAULTS.fogDensity);
    d.cloudCover = clampNumber(d.cloudCover, 0, 1.5, DEFAULTS.cloudCover);
    d.exposure = clampNumber(d.exposure, 0.65, 1.5, DEFAULTS.exposure);
    d.godRayIntensity = clampNumber(d.godRayIntensity, 0, 1.6, DEFAULTS.godRayIntensity);
    d.renderScale = clampNumber(d.renderScale, 0.5, 1, DEFAULTS.renderScale);
    d.foliageDensity = clampNumber(d.foliageDensity, 0.2, 1.6, DEFAULTS.foliageDensity);
    d.fov = clampNumber(d.fov, 50, 85, DEFAULTS.fov);
    d.mouseSensitivity = clampNumber(d.mouseSensitivity, 0.35, 2.2, DEFAULTS.mouseSensitivity);
  }

  get(key) {
    return this.data[key];
  }

  all() {
    return { ...this.data };
  }

  set(patch, { silent = false } = {}) {
    let changed = false;
    for (const [k, v] of Object.entries(patch)) {
      if (this.data[k] !== v) { this.data[k] = v; changed = true; }
    }
    if (!changed) return;
    this._validate();
    this._save();
    if (!silent) for (const fn of this._subs) fn(this.all());
  }

  reset() {
    this.data = { ...DEFAULTS, juanUnlocked: this.data.juanUnlocked };
    this._save();
    for (const fn of this._subs) fn(this.all());
  }

  subscribe(fn) {
    this._subs.add(fn);
    return () => this._subs.delete(fn);
  }

  _save() {
    try { localStorage.setItem(KEY, JSON.stringify(this.data)); } catch { /* private mode */ }
  }
}

export const settings = new Settings();
