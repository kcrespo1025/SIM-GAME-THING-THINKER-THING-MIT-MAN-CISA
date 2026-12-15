// Loads the character sources once and hands out independent posed avatars.
import * as THREE from 'three';
import { GLTFLoader } from '../vendor/loaders/GLTFLoader.js';
import { MeshoptDecoder } from '../vendor/libs/meshopt_decoder.module.js';
import { retargetClips } from './retarget.js';
import { CharacterAvatar } from './avatar.js';

const ANIMS_GLB = './models/Soldier.glb';

const SOURCES = {
  ghali:          { file: './Ghali Yassir Elkouhen V2.glb', height: 1.82, palette: null },
  'ghali-classic': { file: './models/character.glb',        height: 1.82, palette: null },
  jeremiah:       { file: './Temp/Jeremiah Salazar.glb',    height: 1.58, palette: null },
  juan:           { file: './Temp/JuanBeel.glb',            height: 1.86, palette: null },
};

function makeGLTFLoader() {
  const l = new GLTFLoader();
  l.setMeshoptDecoder(MeshoptDecoder);
  return l;
}

function normalizeMixamoBoneNames(root) {
  root.traverse((o) => {
    if (o.isBone) o.name = o.name.replace(/^mixamorig:/, 'mixamorig');
  });
}

export class CharacterLibrary {
  constructor() {
    this.sources = new Map();
    this.clipCache = new Map();
    this.soldierScene = null;
    this.soldierClips = [];
    this.loaded = false;
  }

  async load(onProgress = () => {}) {
    onProgress('compiling decoder…', 0.06);
    await MeshoptDecoder.ready;

    onProgress('loading animation rig…', 0.12);
    const gltfLoader = makeGLTFLoader();
    const [soldier, ghaliGlb] = await Promise.all([
      gltfLoader.loadAsync(ANIMS_GLB, (e) => {
        if (e?.total) onProgress('loading animation rig…', 0.12 + 0.12 * (e.loaded / e.total));
      }),
      gltfLoader.loadAsync(SOURCES.ghali.file, (e) => {
        if (e?.total) onProgress('loading Ghali…', 0.24 + 0.18 * (e.loaded / e.total));
      }),
    ]);

    this.soldierScene = soldier.scene;
    this.soldierClips = soldier.animations || [];

    normalizeMixamoBoneNames(ghaliGlb.scene);
    this.sources.set('ghali', {
      scene: ghaliGlb.scene,
      textured: true,
      palette: SOURCES.ghali.palette,
      height: SOURCES.ghali.height,
    });

    const keys = ['ghali-classic', 'jeremiah', 'juan'];
    let done = 0;
    await Promise.all(keys.map(async (key) => {
      const cfg = SOURCES[key];
      onProgress(`loading ${key}…`, 0.45 + 0.35 * (done / keys.length));
      const gltf = await gltfLoader.loadAsync(cfg.file);
      normalizeMixamoBoneNames(gltf.scene);
      this.sources.set(key, {
        scene: gltf.scene,
        textured: true,
        palette: cfg.palette,
        height: cfg.height,
      });
      done++;
    }));

    onProgress('preparing characters…', 0.86);
    // Retarget the Soldier clips to each rig once. Clones share the same rest pose,
    // so the resulting clips are safe to reuse for every instance.
    for (const [key, src] of this.sources) {
      this.clipCache.set(key, retargetClips(src.scene, this.soldierScene, this.soldierClips));
    }

    this.loaded = true;
    onProgress('ready', 1);
  }

  has(key) {
    return this.sources.has(key) || key === 'ranger';
  }

  create(key, opts = {}) {
    if (key === 'ranger' || !this.sources.has(key)) return null;
    const src = this.sources.get(key);
    const clips = this.clipCache.get(key) || [];
    return new CharacterAvatar(src.scene, clips, {
      height: opts.height || src.height,
      palette: src.palette,
      textured: src.textured,
      name: key,
    });
  }
}

export { THREE };
