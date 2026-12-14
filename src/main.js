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

const clock = new THREE.Clock();
let elapsed = 0;
let fpsAccum = 0, fpsFrames = 0, fps = 0;
let hudTimer = 0;
let ready = false;
let paused = false;
let hudHidden = false;
let hadPointerLock = false;
let touchInteractRequested = false;

const labelForPlayer = (id) =>
  PLAYER_OPTIONS.find((o) => o.id === id)?.label || id;

// ---- pause ------------------------------------------------------------------
const ui = new PauseUI({
  onResume: () => setPaused(false),
  onReset: () => resetPlayer(),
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

function resetPlayer() {
  player.reset();
  player.pos.set(0, world.terrainHeightAt(0, 0), 0);
  player.root.position.copy(player.pos);
  if (companion) {
    companion.pos.set(-1.8, world.terrainHeightAt(-1.8, -1.6), -1.6);
    companion.vel.set(0, 0, 0);
    companion.vy = 0;
    companion.root.position.copy(companion.pos);
  }
  updateCamera(0, true);
}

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
  hud.classList.toggle('hidden', !settings.get('showHud') || hudHidden);
  help.classList.toggle('hidden', !settings.get('showHelp') || hudHidden);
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
    if (ready) setPaused(!paused, e.code === 'KeyP' ? 'settings' : 'menu');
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
  const dt = Math.min(clock.getDelta(), 0.05);

  if (!paused) {
    elapsed += dt;
    updateCamera(dt);
    if (ready) {
      player.update(dt, input, cam.yaw);
      if (companion) companion.update(dt, player);
      if (input.pressed('KeyE') || touchInteractRequested) interactNearby();
    }
  }

  touchInteractRequested = false;
  world.update(dt, player, elapsed, paused);
  world.updateWater(renderer, dt, player);
  world.renderWaterReflection(renderer, camera, elapsed);
  updateInteractionPrompt();

  if (settings.get('godRays')) {
    godRayPass.render(
      scene,
      camera,
      world.sun,
      settings.get('godRayIntensity'),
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
  world.enableWaterSimulation(renderer);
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
      swapPlayer: (id) => { settings.set({ playerCharacter: id }); },
      swapCompanion: (id) => { settings.set({ companionCharacter: id }); },
      pause: () => setPaused(true),
      resume: () => setPaused(false),
      get companion() { return companion; },
    };
  } catch (err) {
    console.error(err);
    bootSub.textContent = 'characters failed — exploring on foot';
    showError(`Could not load characters.\n${err.message}`);
    currentPlayerId = 'ranger';
    player.setAvatar(null);
    document.getElementById('hud-bones').textContent = 'proxy';
  }

  ready = true;
  bootEl.classList.add('gone');
  setTimeout(() => {
    bootEl.style.display = 'none';
    applyHud();
  }, 550);
})();
