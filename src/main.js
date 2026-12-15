import * as THREE from 'three';
import { World } from './world.js';
import { Player } from './player.js';
import { Input } from './input.js';
import { Companion } from './companion.js';
import { CharacterLibrary } from './characterLibrary.js';
import { settings, PLAYER_OPTIONS } from './settings.js';
import { PauseUI } from './ui.js';
import { GodRayPass } from './godRays.js';
import { VillageShow } from './villageShow.js';

const canvas  = document.getElementById('view');
const bootEl  = document.getElementById('boot');
const bootSub = document.getElementById('boot-sub');
const bootFill= document.getElementById('boot-fill');
const hud     = document.getElementById('hud');
const help    = document.getElementById('help');
const errEl   = document.getElementById('err');
const interactionPrompt = document.getElementById('interaction-prompt');
const interactionLabel = document.getElementById('interaction-label');
const interactButton = document.getElementById('interact-btn');
const titleScreen = document.getElementById('title-screen');
const demoBanner = document.getElementById('demo-banner');
const titlePreviewVideo = document.getElementById('title-gameplay-clip');
const titlePreviewFrame = titlePreviewVideo?.closest('.clip-frame');
const titlePreviewNote = document.querySelector('.clip-note');
const titlePreviewLabel = document.getElementById('title-clip-label');
const saveSlotsEl = document.getElementById('save-slots');
const saveStatusEl = document.getElementById('save-status');
const SAVE_KEY = 'fallen-honor.saves.v1';

// ---- renderer ---------------------------------------------------------------
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2) * settings.get('renderScale'));
renderer.setSize(innerWidth, innerHeight, false);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type    = THREE.PCFSoftShadowMap;
renderer.toneMapping       = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.06;
renderer.outputColorSpace  = THREE.SRGBColorSpace;
const godRayPass = new GodRayPass(renderer);

const scene  = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(settings.get('fov'), innerWidth / innerHeight, 0.1, 1400);

// ---- world / actors ---------------------------------------------------------
const world  = new World(scene);
const input  = new Input(canvas);
const player = new Player(scene, world);
const library = new CharacterLibrary();

const cam = {
  yaw:    Math.PI,
  pitch: -0.16,
  dist:   5.2,
  target: new THREE.Vector3(),
  pos:    new THREE.Vector3(0, 2, 6),
};

let companion = null;
let libraryReady = false;
let currentPlayerId = null;
let currentCompanionId = null;
const clones = [];

const clock = new THREE.Clock();
let elapsed = 0;
let fpsAccum = 0, fpsFrames = 0, fps = 0;
let hudTimer = 0;
let ready = false;
let paused = true;
let hudHidden = false;
let hadPointerLock = false;
let touchInteractRequested = false;
let inTitleMenu = true;
let activeSaveId = null;
let titlePreviewStream = null;
let titlePreviewElapsed = 0;
let lastTitleShot = -1;
let demoMode = null;
let demoModeActive = false;
let demoOriginalCamera = null;
let demoReturnSaveId;

const labelForPlayer = (id) =>
  PLAYER_OPTIONS.find((o) => o.id === id)?.label || id;

// ---- pause ------------------------------------------------------------------
const ui = new PauseUI({
  onResume: () => {
    if (inTitleMenu) {
      ui.close();
      titleScreen.classList.remove('hidden');
      titleScreen.setAttribute('aria-hidden', 'false');
      startTitlePreview();
      return;
    }
    setPaused(false);
  },
  onReset: () => resetPlayer(),
  onSave: () => saveActiveGame(),
  onTitle: () => returnToTitle(),
  onDemo: () => startDemoMode(),
  onResetProgress: () => {
    settings.set({ juanUnlocked: false });
    world.resetJuanPrize();
  },
});

function setPaused(value, tab = 'menu', requestPointerLock = true) {
  if (!ready) return;
  if (value === paused) {
    if (value) ui.open(tab);
    return;
  }
  paused = value;
  if (paused) {
    hadPointerLock = false;
    input.clear();
    ui.open(tab);
    if (document.pointerLockElement) document.exitPointerLock?.();
  } else {
    input.clear();
    ui.close();
    clock.getDelta();
    if (requestPointerLock) input.requestLock();
  }
}

function updateDevUI() {
  const flyBtn = document.getElementById('btn-dev-fly');
  const status = document.getElementById('dev-status');
  if (flyBtn) flyBtn.textContent = `Fly mode: ${player.fly ? 'On' : 'Off'}`;
  if (status) status.textContent = `Fly: ${player.fly ? 'on' : 'off'} ? Clones: ${clones.length}`;
}

function teleportTo(x, z, label) {
  const y = world.terrainHeightAt(x, z) + 1.0;
  player.pos.set(x, y, z);
  player.vel.set(0, 0, 0);
  player.grounded = !player.fly;
  player.root.position.copy(player.pos);
  updateCamera(0, true);
  ui.toast(label, 1800);
  updateDevUI();
}

function spawnClone() {
  if (!libraryReady) { ui.toast('Characters not loaded yet', 1800); return; }
  const id = (currentPlayerId && currentPlayerId !== 'ranger') ? currentPlayerId : (library.has('ghali') ? 'ghali' : null);
  if (!id) { ui.toast('No character model available to clone', 1800); return; }
  const avatar = library.create(id);
  if (!avatar) { ui.toast('Could not create clone', 1800); return; }
  const root = new THREE.Group();
  root.add(avatar.root);
  const angle = Math.random() * Math.PI * 2;
  const r = 1.2 + Math.random() * 1.4;
  const x = player.pos.x + Math.cos(angle) * r;
  const z = player.pos.z + Math.sin(angle) * r;
  const y = world.terrainHeightAt(x, z);
  root.position.set(x, y, z);
  root.rotation.y = Math.random() * Math.PI * 2;
  scene.add(root);
  clones.push({ avatar, root, t: Math.random() * 10 });
  ui.toast('Clone spawned', 1200);
  updateDevUI();
}

function clearClones() {
  for (const c of clones) scene.remove(c.root);
  clones.length = 0;
  ui.toast('Clones cleared', 1200);
  updateDevUI();
}

function resetPlayer() {
  player.fly = false;
  player.vel.set(0, 0, 0);
  player.reset();
  if (demoModeActive && demoMode) player.pos.copy(demoMode.spawn);
  else player.pos.set(0, world.terrainHeightAt(0, 0), 0);
  player.root.position.copy(player.pos);
  if (companion) {
    companion.pos.set(-1.8, world.terrainHeightAt(-1.8, -1.6), -1.6);
    companion.vel.set(0, 0, 0);
    companion.vy = 0;
    companion.root.position.copy(companion.pos);
  }
  updateCamera(0, true);
  updateDevUI();
}

function readSaveSlots() {
  const raw = localStorage.getItem(SAVE_KEY);
  if (!raw) return [];
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed)) throw new Error('Save data has an invalid format.');
  return parsed.filter((slot) => {
    const state = slot?.state;
    return slot && typeof slot.id === 'string' &&
      Number.isFinite(slot.updatedAt) &&
      state?.player && state?.camera &&
      ['x', 'y', 'z', 'facing'].every(key => Number.isFinite(state.player[key])) &&
      ['yaw', 'pitch', 'dist'].every(key => Number.isFinite(state.camera[key]));
  }).slice(0, 3);
}

function captureGameState() {
  return {
    player: {
      x: player.pos.x,
      y: player.pos.y,
      z: player.pos.z,
      facing: player.facing,
    },
    camera: { yaw: cam.yaw, pitch: cam.pitch, dist: cam.dist },
  };
}

function showSaveError(error) {
  const message = error instanceof Error ? error.message : String(error);
  saveStatusEl.textContent = `Save error: ${message}`;
  console.error('[saves]', error);
}

function refreshSaveSlots() {
  saveSlotsEl.replaceChildren();
  try {
    const saves = readSaveSlots();
    for (let index = 0; index < 3; index++) {
      const slot = saves[index];
      const row = document.createElement('div');
      row.className = `save-slot${slot ? '' : ' empty'}`;
      if (!slot) {
        const label = document.createElement('span');
        label.textContent = `Slot ${index + 1} · Empty`;
        const action = document.createElement('button');
        action.type = 'button';
        action.textContent = 'Begin';
        action.addEventListener('click', () => createNewCampaign(index));
        row.append(label, action);
      } else {
        const details = document.createElement('div');
        const title = document.createElement('div');
        title.className = 'save-slot-title';
        title.textContent = slot.name || `Campaign ${index + 1}`;
        const meta = document.createElement('div');
        meta.className = 'save-slot-meta';
        meta.textContent = `Saved ${new Date(slot.updatedAt).toLocaleString()}`;
        details.append(title, meta);

        const actions = document.createElement('div');
        actions.className = 'save-slot-actions';
        const load = document.createElement('button');
        load.type = 'button';
        load.textContent = 'Load';
        load.addEventListener('click', () => startCampaign(slot));
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.textContent = 'Delete';
        remove.addEventListener('click', () => deleteSave(slot.id));
        actions.append(load, remove);
        row.append(details, actions);
      }
      saveSlotsEl.appendChild(row);
    }
    saveStatusEl.textContent = '';
  } catch (error) {
    showSaveError(error);
  }
}

function createNewCampaign(preferredIndex) {
  try {
    const saves = readSaveSlots();
    const index = preferredIndex ?? [0, 1, 2].find(i => !saves[i]);
    if (index === undefined || index > 2 || saves[index]) {
      saveStatusEl.textContent = 'All save slots are in use. Delete a campaign to make room.';
      return;
    }

    resetPlayer();
    const id = `campaign-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const slot = {
      id,
      name: `Campaign ${index + 1}`,
      updatedAt: Date.now(),
      state: captureGameState(),
    };
    saves[index] = slot;
    localStorage.setItem(SAVE_KEY, JSON.stringify(saves));
    startCampaign(slot);
  } catch (error) {
    showSaveError(error);
  }
}

async function startDemoMode() {
  const wasInTitle = inTitleMenu;
  if (!demoModeActive) {
    demoReturnSaveId = activeSaveId;
    if (activeSaveId) saveActiveGame(false);
  }
  stopTitlePreview();
  document.activeElement?.blur();
  titleScreen.classList.add('hidden');
  titleScreen.setAttribute('aria-hidden', 'true');
  ui.close();
  if (!wasInTitle) setPaused(true, 'menu', false);

  if (demoBanner) {
    demoBanner.classList.remove('hidden');
    demoBanner.querySelector('span').textContent = 'Loading showcase map…';
  }
  try {
    if (!demoMode) {
      const { createDemoMode } = await import('./demoMode.js');
      demoMode = createDemoMode(scene, world);
    }
    if (!demoModeActive) activeSaveId = null;
    demoModeActive = true;
    if (demoOriginalCamera === null) {
      demoOriginalCamera = { yaw: cam.yaw, pitch: cam.pitch, dist: cam.dist };
    }
    cam.yaw = 0;
    cam.pitch = -0.16;
    cam.dist = 11;
    inTitleMenu = false;
    player.reset();
    player.pos.copy(demoMode.spawn);
    player.grounded = true;
    player.root.position.copy(player.pos);
    if (companion) {
      companion.pos.set(-2, world.groundHeightAt(-2, 2), 2);
      companion.vel.set(0, 0, 0);
      companion.root.position.copy(companion.pos);
    }
    applyHud();
    updateCamera(0, true);
    if (demoBanner) demoBanner.querySelector('span').textContent = 'Valley · Fortress · Stable · Snowfields';
    setPaused(false, 'menu', false);
  } catch (error) {
    console.error('[demo] could not load showcase map:', error);
    demoReturnSaveId = undefined;
    demoBanner?.classList.add('hidden');
    showError(`Could not load the demo map.\n${error.message}`);
    if (wasInTitle) {
      titleScreen.classList.remove('hidden');
      titleScreen.setAttribute('aria-hidden', 'false');
    } else {
      ui.open('menu');
    }
  }
}

function disposeDemoMode() {
  if (demoMode) {
    demoMode.dispose();
    demoMode = null;
  }
  demoModeActive = false;
  if (demoReturnSaveId !== undefined) {
    activeSaveId = demoReturnSaveId;
    demoReturnSaveId = undefined;
  }
  if (demoOriginalCamera !== null) {
    cam.yaw = demoOriginalCamera.yaw;
    cam.pitch = demoOriginalCamera.pitch;
    cam.dist = demoOriginalCamera.dist;
    demoOriginalCamera = null;
  }
  demoBanner?.classList.add('hidden');
}

function startCampaign(slot) {
  stopTitlePreview();
  disposeDemoMode();
  activeSaveId = slot.id;
  const state = slot.state;
  if (state) {
    player.fly = false;
    player.vel.set(0, 0, 0);
    player.reset();
    player.pos.set(state.player.x, state.player.y, state.player.z);
    player.facing = state.player.facing;
    player.root.position.copy(player.pos);
    player.mesh.rotation.y = player.facing;
    cam.yaw = state.camera.yaw;
    cam.pitch = Math.max(-0.9, Math.min(0.42, state.camera.pitch));
    cam.dist = Math.max(2.4, Math.min(11, state.camera.dist));
    if (companion) {
      const x = player.pos.x - 1.8;
      const z = player.pos.z - 1.6;
      companion.pos.set(x, world.terrainHeightAt(x, z), z);
      companion.vel.set(0, 0, 0);
      companion.vy = 0;
      companion.root.position.copy(companion.pos);
    }
  } else {
    resetPlayer();
  }
  inTitleMenu = false;
  applyHud();
  titleScreen.classList.add('hidden');
  titleScreen.setAttribute('aria-hidden', 'true');
  ui.close();
  updateCamera(0, true);
  setPaused(false, 'menu', true);
}

function saveActiveGame(notify = true) {
  if (!activeSaveId) return false;
  try {
    const saves = readSaveSlots();
    const slot = saves.find(item => item.id === activeSaveId);
    if (!slot) throw new Error('The active save slot no longer exists.');
    slot.state = captureGameState();
    slot.updatedAt = Date.now();
    localStorage.setItem(SAVE_KEY, JSON.stringify(saves));
    if (notify) ui.toast('Campaign saved');
    refreshSaveSlots();
    return true;
  } catch (error) {
    showSaveError(error);
    if (notify) ui.toast('Could not save campaign');
    return false;
  }
}

function deleteSave(id) {
  if (!window.confirm('Delete this campaign save? This cannot be undone.')) return;
  try {
    const saves = readSaveSlots().filter(slot => slot.id !== id);
    localStorage.setItem(SAVE_KEY, JSON.stringify(saves));
    if (activeSaveId === id) activeSaveId = null;
    refreshSaveSlots();
  } catch (error) {
    showSaveError(error);
  }
}

function returnToTitle() {
  const saved = activeSaveId ? saveActiveGame(false) : true;
  disposeDemoMode();
  paused = true;
  inTitleMenu = true;
  applyHud();
  input.clear();
  if (document.pointerLockElement) document.exitPointerLock?.();
  ui.close();
  refreshSaveSlots();
  if (!saved) saveStatusEl.textContent = 'Could not save your latest progress.';
  titleScreen.classList.remove('hidden');
  titleScreen.setAttribute('aria-hidden', 'false');
  startTitlePreview();
}

function startTitlePreview() {
  if (!titlePreviewVideo || titlePreviewStream) return;
  if (typeof canvas.captureStream !== 'function') {
    titlePreviewFrame?.classList.add('preview-unavailable');
    if (titlePreviewNote) titlePreviewNote.textContent = 'Live preview is unavailable in this browser.';
    return;
  }

  try {
    const stream = canvas.captureStream(24);
    titlePreviewStream = stream;
    titlePreviewVideo.srcObject = stream;
    if (titlePreviewNote) titlePreviewNote.textContent = 'A glimpse of the valley, riverside, and village.';
    titlePreviewVideo.play().then(() => {
      if (titlePreviewStream !== stream) return;
      titlePreviewFrame?.classList.remove('preview-unavailable');
    }).catch((error) => {
      if (titlePreviewStream !== stream) return;
      console.warn('[title] gameplay preview playback failed:', error);
      titlePreviewFrame?.classList.add('preview-unavailable');
      if (titlePreviewNote) titlePreviewNote.textContent = 'Live preview is unavailable in this browser.';
    });
  } catch (error) {
    console.warn('[title] gameplay preview capture failed:', error);
    titlePreviewFrame?.classList.add('preview-unavailable');
    if (titlePreviewNote) titlePreviewNote.textContent = 'Live preview is unavailable in this browser.';
  }
}

function stopTitlePreview() {
  if (titlePreviewStream) {
    for (const track of titlePreviewStream.getTracks()) track.stop();
    titlePreviewStream = null;
  }
  if (titlePreviewVideo) titlePreviewVideo.srcObject = null;
  titlePreviewFrame?.classList.remove('preview-unavailable');
}

document.getElementById('title-new-game').addEventListener('click', () => createNewCampaign());
document.getElementById('title-demo-mode').addEventListener('click', () => startDemoMode());
document.getElementById('title-shop').addEventListener('click', () => {
  stopTitlePreview();
  document.activeElement?.blur();
  titleScreen.classList.add('hidden');
  titleScreen.setAttribute('aria-hidden', 'true');
  ui.open('shop');
});
document.getElementById('title-settings').addEventListener('click', () => {
  stopTitlePreview();
  document.activeElement?.blur();
  titleScreen.classList.add('hidden');
  titleScreen.setAttribute('aria-hidden', 'true');
  ui.open('settings');
});

const villageShow = new VillageShow({
  onWin: () => {
    world.setQuizHostAsking(false);
    settings.set({ juanUnlocked: true });
    world.revealJuanPrize(() => setPaused(false, 'menu', false));
  },
  onClose: () => {
    world.setQuizHostAsking(false);
    setPaused(false, 'menu', false);
  },
});

function interactNearby() {
  const interaction = world.getNearbyInteraction(player.pos);
  if (!interaction) return;
  if (interaction.type === 'quiz') {
    paused = true;
    hadPointerLock = false;
    input.clear();
    if (document.pointerLockElement) document.exitPointerLock?.();
    ui.close();
    world.setQuizHostAsking(true);
    villageShow.open();
  } else {
    ui.toast(interaction.message || interaction.label, 3600);
  }
}

function updateInteractionPrompt() {
  const interaction = ready && !paused ? world.getNearbyInteraction(player.pos) : null;
  interactionPrompt.classList.toggle('hidden', !interaction);
  interactionLabel.textContent = interaction?.label || '';
  interactButton.classList.toggle('hidden', !interaction);
}

interactButton.addEventListener('click', () => {
  touchInteractRequested = true;
});

// ---- developer menu ---------------------------------------------------------
document.getElementById('btn-dev-fly')?.addEventListener('click', () => {
  player.fly = !player.fly;
  player.vel.set(0, 0, 0);
  if (!player.fly) {
    const gy = world.surfaceAt(player.pos.x, player.pos.z, player.pos.y, player.radius);
    if (player.pos.y < gy) player.pos.y = gy;
    player.grounded = true;
  }
  updateDevUI();
  ui.toast(player.fly ? 'Fly mode ON (Space up, C/Ctrl down, Shift fast)' : 'Fly mode OFF', 2000);
});
document.getElementById('btn-dev-river')?.addEventListener('click', () => {
  teleportTo(-58, 20, 'Fast traveled to the river');
  setPaused(false, 'menu', false);
});
document.getElementById('btn-dev-spawn')?.addEventListener('click', () => {
  teleportTo(0, 0, 'Teleported to spawn');
  setPaused(false, 'menu', false);
});
document.getElementById('btn-dev-village')?.addEventListener('click', () => {
  teleportTo(0, -60, 'Teleported to the village');
  setPaused(false, 'menu', false);
});
document.getElementById('btn-dev-clone')?.addEventListener('click', () => {
  spawnClone();
});
document.getElementById('btn-dev-clear-clones')?.addEventListener('click', () => {
  clearClones();
});

// ---- graphics / settings ----------------------------------------------------
let lastShadows = renderer.shadowMap.enabled;

function applyShell() {
  const s = settings.all();

  const dpr = Math.min(devicePixelRatio || 1, 2);
  renderer.setPixelRatio(dpr * s.renderScale);
  renderer.setSize(innerWidth, innerHeight, false);
  godRayPass.resize();

  camera.fov = s.fov;
  camera.updateProjectionMatrix();

  if (renderer.shadowMap.enabled !== s.shadows) {
    renderer.shadowMap.enabled = s.shadows;
    scene.traverse((o) => {
      if (!o.material) return;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) if (m) m.needsUpdate = true;
    });
  }
  lastShadows = s.shadows;

  applyHud();
}

function applyWorldQuality() {
  const s = settings.all();
  const shadowMap = s.quality === 'low' ? 512
    : s.quality === 'medium' ? 1024
    : s.quality === 'ultra' ? 4096 : 2048;
  world.setQuality({
    quality: s.quality,
    density: s.foliageDensity,
    shadows: s.shadows,
    shadowMap,
  });
  world.setTimeOfDay(s.timeOfDay);
  world.setSunIntensity(s.sunIntensity);
  world.setFogDensity(s.fogDensity);
  world.setCloudCover(s.cloudCover);
  renderer.toneMappingExposure = s.exposure;
}

function applyHud() {
  hud.classList.toggle('hidden', inTitleMenu || !settings.get('showHud') || hudHidden);
  help.classList.toggle('hidden', inTitleMenu || !settings.get('showHelp') || hudHidden);
}

function equipPlayer(id) {
  if (!libraryReady) return;
  if (id === currentPlayerId) return;
  currentPlayerId = id;

  if (id === 'ranger') {
    player.setAvatar(null);
  } else {
    const avatar = library.create(id);
    player.setAvatar(avatar || null);
  }
  document.getElementById('hud-bones').textContent = player.avatar
    ? String(player.avatar.boneCount)
    : 'proxy';
  document.getElementById('hud-character').textContent = labelForPlayer(id);
}

function equipCompanion(id) {
  if (!libraryReady) return;
  if (id === currentCompanionId) return;
  currentCompanionId = id;

  if (id === 'none') {
    if (companion) {
      companion.dispose();
      companion = null;
    }
    document.getElementById('hud-buddy').textContent = '—';
    return;
  }

  const avatar = library.create(id);
  if (!avatar) {
    if (companion) { companion.dispose(); companion = null; }
    return;
  }

  if (companion) {
    companion.setAvatar(avatar);
  } else {
    companion = new Companion(scene, world, avatar);
    const px = player.pos.x - 1.9;
    const pz = player.pos.z - 1.3;
    companion.pos.set(px, world.terrainHeightAt(px, pz), pz);
    companion.root.position.copy(companion.pos);
  }
  document.getElementById('hud-buddy').textContent = companion.state;
}

settings.subscribe(() => {
  applyShell();
  if (libraryReady) {
    equipPlayer(settings.get('playerCharacter'));
    equipCompanion(settings.get('companionCharacter'));
    applyWorldQuality();
  }
});

// ---- camera -----------------------------------------------------------------
function updateCamera(dt, snap = false) {
  const sens = 0.0026 * settings.get('mouseSensitivity');
  const invert = settings.get('invertY') ? -1 : 1;

  cam.yaw   -= input.look.dx * sens;
  cam.pitch -= input.look.dy * sens * invert;
  cam.pitch  = Math.max(-0.9, Math.min(0.42, cam.pitch));
  if (input.wheel) cam.dist = Math.max(2.4, Math.min(11, cam.dist + input.wheel * 0.55));

  cam.target.set(player.pos.x, player.pos.y + 1.32, player.pos.z);
  const cp  = Math.cos(cam.pitch);
  const dir = new THREE.Vector3(
    Math.sin(cam.yaw) * cp,
    Math.sin(cam.pitch),
    Math.cos(cam.yaw) * cp
  );
  const want = cam.target.clone().addScaledVector(dir, -cam.dist);
  // keep the camera above the terrain (not tree tops)
  want.y = Math.max(world.terrainHeightAt(want.x, want.z) + 0.5, want.y);

  if (snap) cam.pos.copy(want);
  else      cam.pos.lerp(want, Math.min(1, 14 * dt));

  camera.position.copy(cam.pos);
  camera.lookAt(cam.target);
}

const titlePreviewShots = [
  {
    name: 'THE VALLEY',
    position: new THREE.Vector3(14, world.terrainHeightAt(14, 20) + 10, 20),
    target: new THREE.Vector3(0, world.terrainHeightAt(0, 0) + 1, 0),
  },
  {
    name: 'RIVERSIDE',
    position: new THREE.Vector3(-39, world.terrainHeightAt(-39, -15) + 9, -15),
    target: new THREE.Vector3(-59, world.terrainHeightAt(-59, -38) + 1, -38),
  },
  {
    name: 'THE VILLAGE',
    position: new THREE.Vector3(20, world.terrainHeightAt(20, -40) + 9, -40),
    target: new THREE.Vector3(0, world.terrainHeightAt(0, -60) + 2, -60),
  },
];

function updateTitleCamera(dt) {
  if (!inTitleMenu || titleScreen.classList.contains('hidden') || ui.isOpen) return;

  const duration = 9;
  titlePreviewElapsed += Math.min(dt, 0.05);
  const shotIndex = Math.floor(titlePreviewElapsed / duration) % titlePreviewShots.length;
  const nextIndex = (shotIndex + 1) % titlePreviewShots.length;
  const progress = (titlePreviewElapsed % duration) / duration;
  const eased = progress * progress * (3 - 2 * progress);
  const shot = titlePreviewShots[shotIndex];
  const next = titlePreviewShots[nextIndex];

  camera.position.lerpVectors(shot.position, next.position, eased);
  camera.lookAt(new THREE.Vector3().lerpVectors(shot.target, next.target, eased));
  if (shotIndex !== lastTitleShot) {
    lastTitleShot = shotIndex;
    if (titlePreviewLabel) titlePreviewLabel.textContent = shot.name;
  }
}

// ---- HUD --------------------------------------------------------------------
function updateHud(dt) {
  hudTimer += dt;
  if (hudTimer < 0.1) return;
  hudTimer = 0;
  document.getElementById('hud-state').textContent  = player.state;
  document.getElementById('hud-speed').textContent  = `${player.speed.toFixed(2)} m/s`;
  document.getElementById('hud-ground').textContent = player.grounded ? 'yes' : 'no';
  document.getElementById('hud-fps').textContent    = fps.toFixed(0);
  document.getElementById('hud-buddy').textContent  = companion ? companion.state : '—';
}

// ---- pause on pointer-lock loss / Esc / P -----------------------------------
addEventListener('keydown', (e) => {
  if (e.repeat) return;
  if (villageShow.isOpen) return;
  const tag = e.target?.tagName;
  if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;

  if (e.code === 'Escape' || e.code === 'KeyP') {
    e.preventDefault();
    if (inTitleMenu) {
      if (ui.isOpen) {
        ui.close();
        titleScreen.classList.remove('hidden');
        titleScreen.setAttribute('aria-hidden', 'false');
        startTitlePreview();
      }
    } else if (ready) {
      setPaused(!paused, e.code === 'KeyP' ? 'settings' : 'menu');
    }
  } else if (e.code === 'KeyH' && ready) {
    hudHidden = !hudHidden;
    applyHud();
  }
});

document.addEventListener('pointerlockchange', () => {
  if (document.pointerLockElement === canvas) {
    hadPointerLock = true;
  } else if (hadPointerLock && !paused && ready) {
    hadPointerLock = false;
    setPaused(true, 'menu');
  }
});

// touch jump button
const jumpBtn = document.getElementById('jump-btn');
jumpBtn.addEventListener('touchstart', (e) => {
  e.preventDefault();
  input.keys.add('Space');
  if (!input._onPress.includes('Space')) input._onPress.push('Space');
}, { passive: false });
jumpBtn.addEventListener('touchend', (e) => {
  e.preventDefault();
  input.keys.delete('Space');
}, { passive: false });

function showError(msg) {
  errEl.textContent = msg;
  errEl.classList.remove('hidden');
}

// ---- loop -------------------------------------------------------------------
function loop() {
  requestAnimationFrame(loop);
  const dt = Math.min(clock.getDelta(), 0.25);
  updateTitleCamera(dt);

  if (!paused) {
    elapsed += dt;
    updateCamera(dt);
    if (ready) {
      player.update(dt, input, cam.yaw);
      if (companion) companion.update(dt, player);
      for (const c of clones) {
        c.t += dt;
        c.avatar.update(dt, { speed: 0, grounded: true, vy: 0 });
      }
      if (input.pressed('KeyE') || touchInteractRequested) interactNearby();
    }
  }

  touchInteractRequested = false;
  world.update(dt, player, elapsed, paused);
  if (demoModeActive) demoMode?.update(dt, elapsed, paused);
  updateInteractionPrompt();

  const rayIntensity = settings.get('godRayIntensity');
  if (settings.get('godRays') && rayIntensity > 0) {
    godRayPass.render(
      scene,
      camera,
      world.sun,
      rayIntensity,
      world.skyUniforms.uCloudCover.value
    );
  } else {
    renderer.render(scene, camera);
  }

  if (!paused) {
    fpsAccum += dt; fpsFrames++;
    if (fpsAccum > 0.4) { fps = fpsFrames / fpsAccum; fpsAccum = 0; fpsFrames = 0; }
    updateHud(dt);
    if (input.pressed('KeyR')) resetPlayer();
  }

  input.endFrame();
}

addEventListener('resize', () => {
  const s = settings.all();
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2) * s.renderScale);
  renderer.setSize(innerWidth, innerHeight, false);
  godRayPass.resize();
});

// ---- boot -------------------------------------------------------------------
(async () => {
  bootSub.textContent  = 'building the wilds…';
  bootFill.style.width = '6%';
  applyShell();
  applyWorldQuality();
  applyHud();
  updateCamera(0, true);
  loop();

  await new Promise(r => setTimeout(r, 0));

  try {
    bootSub.textContent = 'loading town models…';
    await world.loadTown((pct) => {
      bootFill.style.width = `${Math.round(8 + pct * 6)}%`;
    });
  } catch (err) {
    console.error(err);
    showError(`Could not load town models.\n${err.message}`);
  }

  try {
    await library.load((label, pct) => {
      bootSub.textContent = label;
      bootFill.style.width = `${Math.round(14 + pct * 78)}%`;
    });

    libraryReady = true;
    world.setJuanPrizeAvatar(
      library.create('juan'),
      settings.get('juanUnlocked')
    );
    bootSub.textContent = 'dressing characters…';
    bootFill.style.width = '94%';

    equipPlayer(settings.get('playerCharacter'));
    equipCompanion(settings.get('companionCharacter'));

    applyWorldQuality();
    applyShell();
    applyHud();
    updateCamera(0, true);

    window.__sim = {
      scene, camera, renderer, world, player, companion, godRayPass,
      cam, library, settings, ui, villageShow,
      THREE,
      clones,
      swapPlayer: (id) => { settings.set({ playerCharacter: id }); },
      swapCompanion: (id) => { settings.set({ companionCharacter: id }); },
      pause: () => setPaused(true),
      resume: () => setPaused(false),
      teleportTo,
      spawnClone,
      clearClones,
      saveGame: () => saveActiveGame(),
      startCampaign,
      setFly: (on) => { player.fly = !!on; player.vel.set(0,0,0); updateDevUI(); },
      get companion() { return companion; },
    };
    updateDevUI();
  } catch (err) {
    console.error(err);
    bootSub.textContent = 'characters failed — exploring on foot';
    showError(`Could not load characters.\n${err.message}`);
    currentPlayerId = 'ranger';
    player.setAvatar(null);
    document.getElementById('hud-bones').textContent = 'proxy';
  }

  ready = true;
  refreshSaveSlots();
  titleScreen.classList.remove('hidden');
  titleScreen.setAttribute('aria-hidden', 'false');
  startTitlePreview();
  bootEl.classList.add('gone');
  setTimeout(() => {
    bootEl.style.display = 'none';
    applyHud();
  }, 550);

  // ---- river (isolated: a failure here cannot break the game) ---------------
  try {
    const { RiverSystem } = await import('./river.js');
    const river = new RiverSystem(
      scene,
      renderer,
      (x, z) => world.terrainHeightAt(x, z),
      {
        surfaceFn:  (x, z) => world.riverSurfaceHeightAt(x, z),
        distanceFn: (x, z) => world.riverDistanceAt(x, z),
        sunDir:     world.sunDir.clone(),
        sunColor:   world.sun.color.clone(),
        skyZenith:  world.skyUniforms.uZenith.value.clone(),
        skyHorizon: world.skyUniforms.uHorizon.value.clone(),
        daylight:   world._daylight ?? 1.0,
      }
    );

    // Patch the game loop to tick the river every frame. Every river call is
    // guarded: a shader/GPU failure disables the river instead of killing the
    // frame loop (which would blank the page after boot).
    let riverFailures = 0;
    const disableRiver = () => {
      try { river.dispose?.(); } catch (_) {}
      console.warn('[river] disabled after repeated runtime errors');
    };
    const _origUpdate = world.update.bind(world);
    world.update = function(dt, playerArg, elapsed, paused) {
      _origUpdate(dt, playerArg, elapsed, paused);
      if (riverFailures >= 3) return;
      try {
        river.update(dt, camera, playerArg, paused);
        river.setSunLight(
          world.sunDir,
          world.sun.color,
          world.skyUniforms.uZenith.value,
          world.skyUniforms.uHorizon.value,
          world._daylight ?? 1.0
        );
      } catch (err) {
        riverFailures++;
        console.warn('[river] runtime error:', err);
        if (riverFailures >= 3) disableRiver();
      }
    };

    if (window.__sim) window.__sim.river = river;
    console.log('[river] initialised');
  } catch (err) {
    console.warn('[river] failed to initialise — game continues without it:', err);
  }
})();
