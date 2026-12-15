import * as THREE from 'three';

const makeMaterial = (color, roughness = 0.9, extra = {}) =>
  new THREE.MeshStandardMaterial({ color, roughness, ...extra });

function box(parent, geometry, material, x, y, z, castShadow = true) {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.set(x, y, z);
  mesh.castShadow = castShadow;
  mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

function cylinderBetween(parent, start, end, radius, material, sides = 8) {
  const direction = new THREE.Vector3().subVectors(end, start);
  const mesh = new THREE.Mesh(
    new THREE.CylinderGeometry(radius * 0.82, radius, direction.length(), sides),
    material
  );
  mesh.position.copy(start).add(end).multiplyScalar(0.5);
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction.normalize());
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

function makeHorse(parent, x, y, z, materials, phase = 0) {
  const horse = new THREE.Group();
  horse.position.set(x, y, z);
  horse.rotation.y = phase;
  parent.add(horse);

  const body = box(horse, new THREE.SphereGeometry(1, 14, 10), materials.coat, 0, 1.15, 0);
  body.scale.set(0.88, 0.49, 0.34);
  const chest = box(horse, new THREE.SphereGeometry(1, 12, 9), materials.coat, 0.56, 1.25, 0);
  chest.scale.set(0.34, 0.47, 0.32);
  cylinderBetween(horse, new THREE.Vector3(0.42, 1.42, 0), new THREE.Vector3(0.76, 2.0, 0), 0.22, materials.coat);
  const head = box(horse, new THREE.SphereGeometry(1, 12, 9), materials.coat, 0.83, 2.02, 0);
  head.scale.set(0.3, 0.36, 0.25);
  for (const side of [-1, 1]) {
    cylinderBetween(horse, new THREE.Vector3(0.82, 2.25, side * 0.12), new THREE.Vector3(0.94, 2.5, side * 0.14), 0.065, materials.dark);
  }
  for (const legX of [-0.56, 0.5]) {
    for (const legZ of [-0.2, 0.2]) {
      cylinderBetween(
        horse,
        new THREE.Vector3(legX, 0.98, legZ),
        new THREE.Vector3(legX + (legX > 0 ? 0.03 : -0.02), 0.12, legZ),
        0.095,
        materials.coat
      );
      box(horse, new THREE.BoxGeometry(0.19, 0.12, 0.14), materials.dark, legX, 0.07, legZ);
    }
  }
  cylinderBetween(horse, new THREE.Vector3(-0.74, 1.43, 0), new THREE.Vector3(-1.12, 0.68, 0), 0.105, materials.dark);
  const mane = box(horse, new THREE.SphereGeometry(1, 10, 8), materials.dark, 0.5, 1.85, 0);
  mane.scale.set(0.36, 0.3, 0.29);
  box(horse, new THREE.BoxGeometry(0.64, 0.08, 0.06), materials.leather, 0.68, 1.72, 0);
  return horse;
}

function makeKnight(parent, x, y, z, materials) {
  const knight = new THREE.Group();
  knight.position.set(x, y, z);
  parent.add(knight);
  const chest = box(knight, new THREE.CapsuleGeometry(0.32, 0.56, 4, 8), materials.armor, 0, 1.15, 0);
  chest.scale.set(0.9, 1, 0.64);
  box(knight, new THREE.SphereGeometry(0.23, 12, 8), materials.armor, 0, 1.82, 0);
  box(knight, new THREE.BoxGeometry(0.3, 0.08, 0.08), materials.dark, 0, 1.81, 0.2);
  for (const side of [-1, 1]) {
    cylinderBetween(knight, new THREE.Vector3(side * 0.22, 1.45, 0), new THREE.Vector3(side * 0.42, 0.88, 0), 0.12, materials.armor);
    cylinderBetween(knight, new THREE.Vector3(side * 0.13, 0.68, 0), new THREE.Vector3(side * 0.14, 0.12, 0), 0.13, materials.armor);
  }
  const shield = box(knight, new THREE.BoxGeometry(0.48, 0.64, 0.12), materials.banner, -0.48, 1.05, 0.08);
  shield.rotation.z = -0.16;
  cylinderBetween(knight, new THREE.Vector3(0.52, 0.62, 0), new THREE.Vector3(0.58, 1.72, 0), 0.045, materials.armor, 6);
  box(knight, new THREE.BoxGeometry(0.24, 0.1, 0.1), materials.leather, 0.58, 0.93, 0);
  return knight;
}

function makePath(parent, world, points, width, material) {
  const curve = new THREE.CatmullRomCurve3(points.map(([x, z]) => new THREE.Vector3(x, 0, z)));
  const positions = [];
  const indices = [];
  const steps = 96;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const point = curve.getPoint(t);
    const tangent = curve.getTangent(t);
    const sideX = -tangent.z;
    const sideZ = tangent.x;
    for (const sign of [-1, 1]) {
      const x = point.x + sideX * width * 0.5 * sign;
      const z = point.z + sideZ * width * 0.5 * sign;
      positions.push(x, world.terrainHeightAt(x, z) + 0.09, z);
    }
    if (i < steps) {
      const a = i * 2;
      indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  const path = new THREE.Mesh(geometry, material);
  path.receiveShadow = true;
  parent.add(path);
}

export function createDemoMode(scene, world) {
  const root = new THREE.Group();
  root.name = 'optional-demo-map';
  scene.add(root);
  const colliders = [];
  const materials = {
    stone: makeMaterial(0x777a72),
    paleStone: makeMaterial(0x99978c),
    darkStone: makeMaterial(0x4b514c),
    roof: makeMaterial(0x4d3025),
    banner: makeMaterial(0x793d31, 0.78),
    gold: makeMaterial(0xc29a51, 0.45, { metalness: 0.52 }),
    armor: makeMaterial(0x87938c, 0.38, { metalness: 0.72 }),
    dark: makeMaterial(0x272b2a, 0.72, { metalness: 0.16 }),
    leather: makeMaterial(0x503626),
    coat: makeMaterial(0x6b4734),
    snow: makeMaterial(0xe4eff1, 0.82),
    ice: makeMaterial(0x7bb7c8, 0.22, { metalness: 0.08, transparent: true, opacity: 0.82 }),
    road: makeMaterial(0x6a5842),
    court: makeMaterial(0x77776c),
  };
  const unitBox = new THREE.BoxGeometry(1, 1, 1);
  const unitCylinder = new THREE.CylinderGeometry(1, 1, 1, 12);

  const addCollider = (x, z, halfX, halfZ, minY, maxY) => {
    const collider = {
      min: new THREE.Vector3(x - halfX, minY, z - halfZ),
      max: new THREE.Vector3(x + halfX, maxY, z + halfZ),
    };
    world.colliders.push(collider);
    colliders.push(collider);
  };
  const addBox = (material, width, height, depth, x, y, z, collider = false) => {
    const mesh = box(root, unitBox, material, x, y, z);
    mesh.scale.set(width, height, depth);
    if (collider) addCollider(x, z, width * 0.5, depth * 0.5, y - height * 0.5, y + height * 0.5);
    return mesh;
  };

  const castleY = world.terrainHeightAt(0, 0) + 0.12;
  const court = new THREE.Mesh(new THREE.PlaneGeometry(58, 54), materials.court);
  court.rotation.x = -Math.PI / 2;
  court.position.set(0, castleY, 0);
  court.receiveShadow = true;
  root.add(court);
  addCollider(0, 0, 29, 27, castleY - 0.5, castleY);

  for (const z of [-25, 25]) {
    for (const side of [-1, 1]) {
      addBox(materials.stone, 17, 10.6, 3.2, side * 18.5, castleY + 5.3, z, true);
    }
  }
  for (const x of [-25, 25]) {
    addBox(materials.stone, 3.2, 10.6, 50, x, castleY + 5.3, 0, true);
  }
  for (const x of [-25, 25]) {
    for (const z of [-25, 25]) {
      const tower = box(root, unitCylinder, materials.paleStone, x, castleY + 6.4, z);
      tower.scale.set(5.5, 13, 5.5);
      const roof = new THREE.Mesh(new THREE.ConeGeometry(4.4, 7, 8), materials.roof);
      roof.position.set(x, castleY + 16.4, z);
      roof.castShadow = true;
      root.add(roof);
      addCollider(x, z, 3.1, 3.1, castleY, castleY + 14);
    }
  }
  for (const gateZ of [-25, 25]) {
    for (const x of [-8.7, 8.7]) {
      addBox(materials.paleStone, 5.6, 15, 5.2, x, castleY + 7.5, gateZ, true);
      const roof = new THREE.Mesh(new THREE.ConeGeometry(4.3, 5.5, 4), materials.roof);
      roof.rotation.y = Math.PI / 4;
      roof.position.set(x, castleY + 17.5, gateZ);
      roof.castShadow = true;
      root.add(roof);
      addBox(materials.darkStone, 3.1, 6.2, 0.3, x, castleY + 4.1, gateZ + Math.sign(gateZ) * -2.75);
    }
  }
  addBox(materials.paleStone, 19, 16, 17, 0, castleY + 8, -8, true);
  const keepRoof = new THREE.Mesh(new THREE.ConeGeometry(14.5, 8, 4), materials.roof);
  keepRoof.rotation.y = Math.PI / 4;
  keepRoof.position.set(0, castleY + 20, -8);
  keepRoof.castShadow = true;
  root.add(keepRoof);
  for (const x of [-5.8, 0, 5.8]) {
    for (const z of [-16.7, 0.7]) {
      addBox(materials.darkStone, 0.9, 2.2, 0.35, x, castleY + 8, z);
    }
  }

  const merlons = new THREE.InstancedMesh(unitBox, materials.paleStone, 84);
  const dummy = new THREE.Object3D();
  let merlonIndex = 0;
  for (const side of [-1, 1]) {
    for (let i = -10; i <= 10; i++) {
      const offset = i * 2.35;
      for (const [x, z] of [[offset, side * 25], [side * 25, offset]]) {
        if (Math.abs(z) === 25 && Math.abs(x) < 11) continue;
        dummy.position.set(x, castleY + 11.1, z);
        dummy.scale.set(1.05, 1.25, 1.05);
        dummy.updateMatrix();
        merlons.setMatrixAt(merlonIndex++, dummy.matrix);
      }
    }
  }
  merlons.count = merlonIndex;
  merlons.castShadow = true;
  merlons.receiveShadow = true;
  root.add(merlons);

  const bannerPole = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.075, 7, 8), materials.gold);
  const bannerCloth = new THREE.Mesh(new THREE.PlaneGeometry(2.1, 2.8), materials.banner);
  for (const gateZ of [-25, 25]) {
    for (const x of [-8.7, 8.7]) {
      const pole = bannerPole.clone();
      pole.position.set(x, castleY + 20, gateZ);
      root.add(pole);
      const cloth = bannerCloth.clone();
      cloth.position.set(x + (x < 0 ? 1.02 : -1.02), castleY + 21, gateZ);
      cloth.rotation.y = x < 0 ? 0 : Math.PI;
      cloth.castShadow = true;
      root.add(cloth);
    }
  }

  makeKnight(root, -15, castleY, 7, materials);
  makeKnight(root, 15, castleY, 7, materials).rotation.y = Math.PI;

  const stable = new THREE.Group();
  stable.position.set(15, castleY, -10);
  root.add(stable);
  box(stable, unitBox, materials.darkStone, 0, 2.1, 0).scale.set(12, 4.2, 8);
  box(stable, unitBox, materials.roof, 0, 4.55, 0).scale.set(14, 0.55, 10);
  for (const x of [-3.6, 3.6]) {
    box(stable, unitBox, materials.leather, x, 1.1, 4.08).scale.set(0.18, 2.2, 0.22);
  }
  makeHorse(stable, -2.6, 0, 0.7, materials, 0);
  makeHorse(stable, 3.0, 0, -1.0, materials, Math.PI);

  const road = materials.road;
  makePath(root, world, [[0, -31], [-1, -48], [2, -69], [0, -98], [0, -116]], 5, road);
  makePath(root, world, [[25, 5], [48, 18], [73, 34], [101, 48], [126, 54]], 4, road);

  const snowX = 151, snowZ = 65;
  const snowY = world.terrainHeightAt(snowX, snowZ) + 0.16;
  const snowPatch = new THREE.Mesh(new THREE.CircleGeometry(37, 48), materials.snow);
  snowPatch.rotation.x = -Math.PI / 2;
  snowPatch.position.set(snowX, snowY, snowZ);
  snowPatch.receiveShadow = true;
  root.add(snowPatch);
  addCollider(snowX, snowZ, 26, 26, snowY - 0.5, snowY);
  const ice = new THREE.Mesh(new THREE.CircleGeometry(12, 40), materials.ice);
  ice.rotation.x = -Math.PI / 2;
  ice.position.set(snowX + 4, snowY + 0.08, snowZ - 2);
  root.add(ice);

  for (let i = 0; i < 13; i++) {
    const angle = i * 2.399;
    const radius = 18 + (i % 5) * 3;
    const x = snowX + Math.cos(angle) * radius;
    const z = snowZ + Math.sin(angle) * radius * 0.72;
    const mound = new THREE.Mesh(
      new THREE.IcosahedronGeometry(2.5 + (i % 3) * 0.9, 1),
      i % 4 === 0 ? materials.ice : materials.snow
    );
    mound.position.set(x, snowY + 1.1, z);
    mound.scale.set(1.4, 0.8, 1.1);
    mound.castShadow = true;
    root.add(mound);
  }
  for (let i = 0; i < 9; i++) {
    const ball = new THREE.Mesh(new THREE.SphereGeometry(0.62, 12, 8), materials.snow);
    ball.position.set(snowX + 22 + (i % 3) * 1.45, snowY + 0.62, snowZ - 12 + Math.floor(i / 3) * 1.45);
    ball.castShadow = true;
    root.add(ball);
  }

  const flakeCount = 260;
  const flakePositions = new Float32Array(flakeCount * 3);
  const flakePhases = new Float32Array(flakeCount);
  for (let i = 0; i < flakeCount; i++) {
    flakePositions[i * 3] = snowX + (Math.random() - 0.5) * 72;
    flakePositions[i * 3 + 1] = snowY + Math.random() * 22;
    flakePositions[i * 3 + 2] = snowZ + (Math.random() - 0.5) * 72;
    flakePhases[i] = Math.random() * Math.PI * 2;
  }
  const flakeGeometry = new THREE.BufferGeometry();
  flakeGeometry.setAttribute('position', new THREE.BufferAttribute(flakePositions, 3));
  const flakes = new THREE.Points(
    flakeGeometry,
    new THREE.PointsMaterial({ color: 0xe9f5ff, size: 0.14, transparent: true, opacity: 0.8, depthWrite: false })
  );
  flakes.frustumCulled = false;
  root.add(flakes);

  const ownedGeometries = new Set();
  const ownedMaterials = new Set(Object.values(materials));
  root.traverse((object) => {
    if (object.geometry) ownedGeometries.add(object.geometry);
    if (object.material) {
      for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
        ownedMaterials.add(material);
      }
    }
  });
  ownedGeometries.add(unitBox);
  ownedGeometries.add(unitCylinder);

  return {
    spawn: new THREE.Vector3(0, world.groundHeightAt(0, 14), 14),
    update(dt, elapsed, paused) {
      if (paused) return;
      const positions = flakeGeometry.attributes.position;
      for (let i = 0; i < flakeCount; i++) {
        const index = i * 3;
        positions.array[index] += Math.sin(elapsed * 0.8 + flakePhases[i]) * dt * 0.28;
        positions.array[index + 1] -= dt * (1.4 + (i % 7) * 0.08);
        positions.array[index + 2] += Math.cos(elapsed * 0.65 + flakePhases[i]) * dt * 0.2;
        if (positions.array[index + 1] < snowY) {
          positions.array[index] = snowX + (Math.random() - 0.5) * 72;
          positions.array[index + 1] = snowY + 20 + Math.random() * 4;
          positions.array[index + 2] = snowZ + (Math.random() - 0.5) * 72;
        }
      }
      positions.needsUpdate = true;
    },
    dispose() {
      scene.remove(root);
      for (const collider of colliders) {
        const index = world.colliders.indexOf(collider);
        if (index >= 0) world.colliders.splice(index, 1);
      }
      for (const geometry of ownedGeometries) geometry.dispose();
      for (const material of ownedMaterials) material.dispose();
    },
  };
}
