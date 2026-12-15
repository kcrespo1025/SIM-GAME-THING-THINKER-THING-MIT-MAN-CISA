// Pause screen + settings menu bindings.
import {
  settings, PLAYER_OPTIONS, COMPANION_OPTIONS, QUALITY_OPTIONS,
} from './settings.js';

function formatTime(hour) {
  const minutes = Math.round(hour * 60);
  const h24 = Math.floor(minutes / 60) % 24;
  const h12 = h24 % 12 || 12;
  return `${h12}:${String(minutes % 60).padStart(2, '0')} ${h24 < 12 ? 'AM' : 'PM'}`;
}

export class PauseUI {
  constructor({ onResume, onReset, onResetProgress, onSave, onTitle, onDemo }) {
    this.el = document.getElementById('pause');
    this.onResume = onResume;
    this.onReset = onReset;
    this.onResetProgress = onResetProgress;
    this.onSave = onSave;
    this.onTitle = onTitle;
    this.onDemo = onDemo;
    this.activeTab = 'menu';
    this._toastTimer = 0;

    this.playerSel = document.getElementById('set-player');
    this.compSel = document.getElementById('set-companion');
    this.qualitySel = document.getElementById('set-quality');
    this.scale = document.getElementById('set-scale');
    this.foliage = document.getElementById('set-foliage');
    this.fov = document.getElementById('set-fov');
    this.sens = document.getElementById('set-sens');
    this.time = document.getElementById('set-time');
    this.sunIntensity = document.getElementById('set-sun-intensity');
    this.fogDensity = document.getElementById('set-fog-density');
    this.cloudCover = document.getElementById('set-cloud-cover');
    this.exposure = document.getElementById('set-exposure');
    this.godRays = document.getElementById('set-god-rays');
    this.godRayIntensity = document.getElementById('set-god-ray-intensity');
    this.shadows = document.getElementById('set-shadows');
    this.invert = document.getElementById('set-invert');
    this.hud = document.getElementById('set-hud');
    this.help = document.getElementById('set-help');
    this.notePlayer = document.getElementById('note-player');
    this.status = document.getElementById('pause-status');
    this.playingAs = document.getElementById('pause-character');
    this.withCompanion = document.getElementById('pause-companion');
    this.toastEl = document.getElementById('toast');

    this._fill();
    this._bind();
    this.sync();
    settings.subscribe(() => this.sync());
  }

  _fill() {
    const fill = (sel, options) => {
      sel.innerHTML = '';
      for (const o of options) {
        const opt = document.createElement('option');
        opt.value = o.id;
        opt.textContent = o.label;
        sel.appendChild(opt);
      }
    };
    fill(this.playerSel, PLAYER_OPTIONS);
    fill(this.compSel, COMPANION_OPTIONS);
    fill(this.qualitySel, QUALITY_OPTIONS);
  }

  _bind() {
    document.getElementById('btn-resume').addEventListener('click', () => this.onResume?.());
    document.getElementById('btn-save-game').addEventListener('click', () => this.onSave?.());
    document.getElementById('btn-title-screen').addEventListener('click', () => this.onTitle?.());
    document.getElementById('btn-demo-mode').addEventListener('click', () => this.onDemo?.());
    document.getElementById('btn-reset').addEventListener('click', () => {
      this.onReset?.();
      this.onResume?.();
    });
    document.getElementById('btn-settings').addEventListener('click', () => this.selectTab('settings'));
    document.getElementById('btn-shop').addEventListener('click', () => {
      this.selectTab('shop');
      this.el.querySelector('.tab[data-tab="shop"]').focus();
    });
    for (const button of this.el.querySelectorAll('.shop-equip')) {
      button.addEventListener('click', () => {
        settings.set({ playerCharacter: button.dataset.character });
        this.toast('Outfit equipped');
      });
    }
    document.getElementById('btn-defaults').addEventListener('click', () => {
      settings.reset();
      this.toast('Settings reset to defaults');
    });
    document.getElementById('btn-reset-progress').addEventListener('click', () => {
      if (!window.confirm('Reset quiz progress? Juan Beel will be locked again.')) return;
      this.onResetProgress?.();
      this.toast('Quiz progress reset. You can try again.');
    });

    for (const btn of this.el.querySelectorAll('.tab')) {
      btn.addEventListener('click', () => this.selectTab(btn.dataset.tab));
    }

    this.playerSel.addEventListener('change', () => settings.set({ playerCharacter: this.playerSel.value }));
    this.compSel.addEventListener('change', () => settings.set({ companionCharacter: this.compSel.value }));
    this.qualitySel.addEventListener('change', () => settings.set({ quality: this.qualitySel.value }));
    this.scale.addEventListener('input', () => settings.set({ renderScale: Number(this.scale.value) / 100 }));
    this.foliage.addEventListener('input', () => settings.set({ foliageDensity: Number(this.foliage.value) / 100 }));
    this.fov.addEventListener('input', () => settings.set({ fov: Number(this.fov.value) }));
    this.sens.addEventListener('input', () => settings.set({ mouseSensitivity: Number(this.sens.value) / 100 }));
    this.time.addEventListener('input', () => settings.set({ timeOfDay: Number(this.time.value) / 100 }));
    this.sunIntensity.addEventListener('input', () => settings.set({ sunIntensity: Number(this.sunIntensity.value) / 100 }));
    this.fogDensity.addEventListener('input', () => settings.set({ fogDensity: Number(this.fogDensity.value) / 100000 }));
    this.cloudCover.addEventListener('input', () => settings.set({ cloudCover: Number(this.cloudCover.value) / 100 }));
    this.exposure.addEventListener('input', () => settings.set({ exposure: Number(this.exposure.value) / 100 }));
    this.godRays.addEventListener('change', () => settings.set({ godRays: this.godRays.checked }));
    this.godRayIntensity.addEventListener('input', () => settings.set({ godRayIntensity: Number(this.godRayIntensity.value) / 100 }));
    this.shadows.addEventListener('change', () => settings.set({ shadows: this.shadows.checked }));
    this.invert.addEventListener('change', () => settings.set({ invertY: this.invert.checked }));
    this.hud.addEventListener('change', () => settings.set({ showHud: this.hud.checked }));
    this.help.addEventListener('change', () => settings.set({ showHelp: this.help.checked }));

    // Clicking the backdrop resumes, but clicks inside the card do not.
    this.el.addEventListener('pointerdown', (e) => {
      if (e.target === this.el) this.onResume?.();
    });
  }

  sync() {
    const s = settings.all();
    const juanPlayer = this.playerSel.querySelector('option[value="juan"]');
    const juanCompanion = this.compSel.querySelector('option[value="juan"]');
    juanPlayer.disabled = !s.juanUnlocked;
    juanCompanion.disabled = !s.juanUnlocked;
    juanPlayer.textContent = s.juanUnlocked ? 'Juan Beel' : 'Juan Beel · win the village quiz';
    juanCompanion.textContent = s.juanUnlocked ? 'Juan Beel' : 'Juan Beel · win the village quiz';
    this.playerSel.value = s.playerCharacter;
    this.compSel.value = s.companionCharacter;
    this.qualitySel.value = s.quality;
    this.scale.value = Math.round(s.renderScale * 100);
    this.foliage.value = Math.round(s.foliageDensity * 100);
    this.fov.value = Math.round(s.fov);
    this.sens.value = Math.round(s.mouseSensitivity * 100);
    this.time.value = Math.round(s.timeOfDay * 100);
    this.sunIntensity.value = Math.round(s.sunIntensity * 100);
    this.fogDensity.value = Math.round(s.fogDensity * 100000);
    this.cloudCover.value = Math.round(s.cloudCover * 100);
    this.exposure.value = Math.round(s.exposure * 100);
    this.godRays.checked = s.godRays;
    this.godRayIntensity.value = Math.round(s.godRayIntensity * 100);
    this.shadows.checked = s.shadows;
    this.invert.checked = s.invertY;
    this.hud.checked = s.showHud;
    this.help.checked = s.showHelp;
    for (const card of this.el.querySelectorAll('.shop-card')) {
      const equipped = card.dataset.shopCharacter === s.playerCharacter;
      card.classList.toggle('equipped', equipped);
      const button = card.querySelector('.shop-equip');
      button.disabled = equipped;
      button.textContent = equipped ? 'Currently wearing' : button.dataset.character === 'ghali'
        ? 'Wear V2 outfit' : 'Wear original outfit';
    }

    document.getElementById('out-scale').textContent = `${Math.round(s.renderScale * 100)}%`;
    document.getElementById('out-foliage').textContent = `${Math.round(s.foliageDensity * 100)}%`;
    document.getElementById('out-fov').textContent = `${Math.round(s.fov)}°`;
    document.getElementById('out-sens').textContent = `${s.mouseSensitivity.toFixed(1)}×`;
    document.getElementById('out-time').textContent = formatTime(s.timeOfDay);
    document.getElementById('out-sun-intensity').textContent = `${s.sunIntensity.toFixed(2)}×`;
    document.getElementById('out-fog-density').textContent = s.fogDensity.toFixed(4);
    document.getElementById('out-cloud-cover').textContent = `${Math.round(s.cloudCover * 100)}%`;
    document.getElementById('out-exposure').textContent = s.exposure.toFixed(2);
    document.getElementById('out-god-ray-intensity').textContent = `${s.godRayIntensity.toFixed(2)}×`;

    const player = PLAYER_OPTIONS.find(o => o.id === s.playerCharacter);
    const comp = COMPANION_OPTIONS.find(o => o.id === s.companionCharacter);
    this.notePlayer.textContent = player?.note || '';
    this.status.textContent = `${player?.label || s.playerCharacter} · ${formatTime(s.timeOfDay)}`;
    this.playingAs.textContent = player?.label || s.playerCharacter;
    this.withCompanion.textContent = comp && comp.id !== 'none' ? `with ${comp.label}` : 'solo';
  }

  selectTab(name) {
    this.activeTab = name;
    for (const btn of this.el.querySelectorAll('.tab')) {
      btn.classList.toggle('active', btn.dataset.tab === name);
    }
    for (const pane of this.el.querySelectorAll('.tab-pane')) {
      pane.classList.toggle('active', pane.dataset.pane === name);
    }
  }

  open(tab = 'menu') {
    this.el.classList.remove('hidden');
    this.el.setAttribute('aria-hidden', 'false');
    this.selectTab(tab);
    this.sync();
    setTimeout(() => {
      const target = tab === 'menu' ? document.getElementById('btn-resume')
        : this.el.querySelector(`.tab[data-tab="${tab}"]`);
      target?.focus();
    }, 0);
  }

  close() {
    if (this.el.contains(document.activeElement)) document.activeElement.blur();
    this.el.classList.add('hidden');
    this.el.setAttribute('aria-hidden', 'true');
    this.toastEl?.classList.add('hidden');
  }

  get isOpen() {
    return !this.el.classList.contains('hidden');
  }

  toast(msg, ms = 2200) {
    if (!this.toastEl) return;
    this.toastEl.textContent = msg;
    this.toastEl.classList.remove('hidden');
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => this.toastEl.classList.add('hidden'), ms);
  }
}
