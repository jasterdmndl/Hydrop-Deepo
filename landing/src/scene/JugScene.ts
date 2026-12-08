import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { WATER_STYLE, type JugShape } from '../config/station';
import { computeFillState } from './scrollMath';

export interface JugSceneOptions {
  initialShape: JugShape;
  reducedMotion: boolean;
}

export interface JugSceneController {
  setScrollProgress: (progress: number) => void;
  setShape: (shape: JugShape) => void;
  dispose: () => void;
}

interface JugAssembly {
  group: THREE.Group;
  capGroup: THREE.Group;
  capRestPos: THREE.Vector3;
  capLiftOffset: THREE.Vector3;
  capLiftEuler: THREE.Euler;
  openingLocalPos: THREE.Vector3;
  waterMesh: THREE.Mesh;
  meniscusMesh: THREE.Mesh;
  meniscusBaseY: Float32Array;
  waterBottomY: number;
  waterMaxHeight: number;
  bubbleRadiusX: number;
  bubbleRadiusZ: number;
  bubbleOffsetZ: number;
}

function createRoundedRectShape(width: number, depth: number, radius: number): THREE.Shape {
  const hw = width / 2;
  const hd = depth / 2;
  const r = Math.min(radius, hw, hd);
  const shape = new THREE.Shape();
  shape.moveTo(-hw + r, -hd);
  shape.lineTo(hw - r, -hd);
  shape.quadraticCurveTo(hw, -hd, hw, -hd + r);
  shape.lineTo(hw, hd - r);
  shape.quadraticCurveTo(hw, hd, hw - r, hd);
  shape.lineTo(-hw + r, hd);
  shape.quadraticCurveTo(-hw, hd, -hw, hd - r);
  shape.lineTo(-hw, -hd + r);
  shape.quadraticCurveTo(-hw, -hd, -hw + r, -hd);
  return shape;
}

function createShadowTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const grad = ctx.createRadialGradient(128, 128, 12, 128, 128, 124);
    grad.addColorStop(0, 'rgba(15, 42, 74, 0.24)');
    grad.addColorStop(0.55, 'rgba(37, 99, 235, 0.1)');
    grad.addColorStop(1, 'rgba(15, 42, 74, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 256, 256);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.needsUpdate = true;
  return texture;
}

function createBubbleTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const grad = ctx.createRadialGradient(26, 24, 2, 32, 32, 30);
    grad.addColorStop(0, 'rgba(255, 255, 255, 0.96)');
    grad.addColorStop(0.45, 'rgba(224, 242, 254, 0.6)');
    grad.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 64, 64);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.needsUpdate = true;
  return texture;
}

function buildRoundJug(
  roundShellMat: THREE.Material,
  roundBaseTintMat: THREE.Material,
  roundSnapCapMat: THREE.Material,
  waterMat: THREE.Material,
  meniscusMat: THREE.Material,
): JugAssembly {
  const group = new THREE.Group();

  // Tall royal-blue polycarbonate 25 L Round silhouette matching reference photo
  const profile: THREE.Vector2[] = [
    new THREE.Vector2(0.0, -1.2),
    new THREE.Vector2(0.54, -1.24),
    new THREE.Vector2(0.67, -1.16),
    new THREE.Vector2(0.72, -1.06),
    new THREE.Vector2(0.71, -0.96),
    new THREE.Vector2(0.68, -0.92),
    new THREE.Vector2(0.68, -0.32),
    new THREE.Vector2(0.72, -0.22),
    new THREE.Vector2(0.72, -0.14),
    new THREE.Vector2(0.68, -0.05),
    new THREE.Vector2(0.68, 0.36),
    new THREE.Vector2(0.73, 0.46),
    new THREE.Vector2(0.73, 0.56),
    new THREE.Vector2(0.64, 0.65),
    new THREE.Vector2(0.56, 0.72),
    new THREE.Vector2(0.36, 0.77),
    new THREE.Vector2(0.21, 0.82),
    new THREE.Vector2(0.16, 0.9),
    new THREE.Vector2(0.155, 1.01),
    new THREE.Vector2(0.168, 1.03),
    new THREE.Vector2(0.155, 1.05),
    new THREE.Vector2(0.155, 1.15),
    new THREE.Vector2(0.172, 1.17),
    new THREE.Vector2(0.145, 1.18),
  ];

  const shellGeo = new THREE.LatheGeometry(profile, 64);
  const shellMesh = new THREE.Mesh(shellGeo, roundShellMat);
  shellMesh.renderOrder = 3;
  group.add(shellMesh);

  // Deeper cobalt polycarbonate pooling at the base punt & neck collar
  const baseDiscGeo = new THREE.CylinderGeometry(0.62, 0.54, 0.08, 48);
  const baseDisc = new THREE.Mesh(baseDiscGeo, roundBaseTintMat);
  baseDisc.position.y = -1.19;
  baseDisc.renderOrder = 2;
  group.add(baseDisc);

  const puntGeo = new THREE.TorusGeometry(0.12, 0.035, 14, 32);
  puntGeo.rotateX(Math.PI / 2);
  const puntMesh = new THREE.Mesh(puntGeo, roundBaseTintMat);
  puntMesh.position.y = -1.17;
  puntMesh.renderOrder = 2;
  group.add(puntMesh);

  const neckTintGeo = new THREE.CylinderGeometry(0.162, 0.162, 0.28, 36, 1, true);
  const neckTint = new THREE.Mesh(neckTintGeo, roundBaseTintMat);
  neckTint.position.y = 1.01;
  neckTint.renderOrder = 3;
  group.add(neckTint);

  // Animated snap cap group
  const capRestPos = new THREE.Vector3(0, 1.19, 0);
  const capGroup = new THREE.Group();
  capGroup.position.copy(capRestPos);

  const capMesh = new THREE.Mesh(
    new THREE.CylinderGeometry(0.182, 0.184, 0.075, 40),
    roundSnapCapMat,
  );
  capMesh.renderOrder = 4;
  capGroup.add(capMesh);

  const capTop = new THREE.Mesh(
    new THREE.CylinderGeometry(0.166, 0.182, 0.02, 40),
    roundSnapCapMat,
  );
  capTop.position.y = 0.045;
  capTop.renderOrder = 4;
  capGroup.add(capTop);
  group.add(capGroup);

  // Inner water column
  const waterBottomY = -1.15;
  const waterMaxHeight = 1.68;
  const waterGeo = new THREE.CylinderGeometry(0.648, 0.648, 1, 48, 1, false);
  waterGeo.translate(0, 0.5, 0);
  const waterMesh = new THREE.Mesh(waterGeo, waterMat);
  waterMesh.position.y = waterBottomY;
  waterMesh.renderOrder = 1;
  group.add(waterMesh);

  // Smooth subdivided radial meniscus disc
  const meniscusGeo = new THREE.RingGeometry(0.001, 0.647, 48, 8);
  meniscusGeo.rotateX(-Math.PI / 2);
  const meniscusPos = meniscusGeo.attributes.position as THREE.BufferAttribute;
  const meniscusBaseY = new Float32Array(meniscusPos.count);
  for (let i = 0; i < meniscusPos.count; i += 1) {
    meniscusBaseY[i] = meniscusPos.getY(i);
  }
  const meniscusMesh = new THREE.Mesh(meniscusGeo, meniscusMat);
  meniscusMesh.renderOrder = 2;
  group.add(meniscusMesh);

  return {
    group,
    capGroup,
    capRestPos,
    capLiftOffset: new THREE.Vector3(-0.36, 0.56, 0),
    capLiftEuler: new THREE.Euler(0, 0, 0.55),
    openingLocalPos: new THREE.Vector3(0, 1.18, 0),
    waterMesh,
    meniscusMesh,
    meniscusBaseY,
    waterBottomY,
    waterMaxHeight,
    bubbleRadiusX: 0.5,
    bubbleRadiusZ: 0.5,
    bubbleOffsetZ: 0,
  };
}

function buildSlimJug(
  slimShellMat: THREE.Material,
  slimDetailMat: THREE.Material,
  slimCapMat: THREE.Material,
  gripoGreenMat: THREE.Material,
  gripoRedMat: THREE.Material,
  gripoWhiteMat: THREE.Material,
  waterMat: THREE.Material,
  meniscusMat: THREE.Material,
): JugAssembly {
  const group = new THREE.Group();
  group.rotation.y = -1.12;

  const sideProfile = new THREE.Shape();
  sideProfile.moveTo(-0.58, -1.12);
  sideProfile.lineTo(0.26, -1.12);
  sideProfile.lineTo(0.26, -0.74);
  sideProfile.lineTo(0.58, -0.74);
  sideProfile.lineTo(0.58, 0.6);
  sideProfile.lineTo(0.08, 0.6);
  sideProfile.lineTo(0.0, 0.42);
  sideProfile.lineTo(-0.26, 0.42);
  sideProfile.lineTo(-0.34, 0.58);
  sideProfile.lineTo(-0.58, 0.34);
  sideProfile.closePath();

  const shellGeo = new THREE.ExtrudeGeometry(sideProfile, {
    depth: 0.46,
    bevelEnabled: true,
    bevelThickness: 0.08,
    bevelSize: 0.06,
    bevelSegments: 5,
    curveSegments: 12,
  });
  shellGeo.translate(0, 0, -0.23);
  shellGeo.rotateY(-Math.PI / 2);
  const shellMesh = new THREE.Mesh(shellGeo, slimShellMat);
  shellMesh.renderOrder = 3;
  group.add(shellMesh);

  // Molded top carry handle bar
  const handleBarGeo = new THREE.CapsuleGeometry(0.055, 0.34, 8, 16);
  handleBarGeo.rotateX(Math.PI / 2);
  const handleBar = new THREE.Mesh(handleBarGeo, slimDetailMat);
  handleBar.position.set(0, 0.63, -0.14);
  handleBar.renderOrder = 4;
  group.add(handleBar);

  // Large ribbed royal-blue screw cap on front-top deck (animated during Uncap/Seal)
  const capRestPos = new THREE.Vector3(0, 0.72, 0.35);
  const bigCapGroup = new THREE.Group();
  bigCapGroup.position.copy(capRestPos);

  const bigCapBody = new THREE.Mesh(
    new THREE.CylinderGeometry(0.225, 0.23, 0.14, 36),
    slimCapMat,
  );
  bigCapBody.renderOrder = 4;
  bigCapGroup.add(bigCapBody);

  const bigCapLip = new THREE.Mesh(
    new THREE.CylinderGeometry(0.236, 0.236, 0.025, 36),
    slimCapMat,
  );
  bigCapLip.position.y = -0.055;
  bigCapLip.renderOrder = 4;
  bigCapGroup.add(bigCapLip);

  const ribGeo = new THREE.BoxGeometry(0.022, 0.11, 0.025);
  for (let i = 0; i < 16; i += 1) {
    const theta = (i / 16) * Math.PI * 2;
    const rib = new THREE.Mesh(ribGeo, slimCapMat);
    rib.position.set(Math.sin(theta) * 0.226, 0.008, Math.cos(theta) * 0.226);
    rib.rotation.y = theta;
    rib.renderOrder = 4;
    bigCapGroup.add(rib);
  }
  group.add(bigCapGroup);

  // Small angled rear breather cap
  const smallCapGroup = new THREE.Group();
  smallCapGroup.position.set(0, 0.5, -0.49);
  smallCapGroup.rotation.x = -0.78;
  const smallCapBody = new THREE.Mesh(
    new THREE.CylinderGeometry(0.072, 0.076, 0.085, 24),
    slimCapMat,
  );
  smallCapBody.renderOrder = 4;
  smallCapGroup.add(smallCapBody);
  group.add(smallCapGroup);

  // Recessed iconic red + lime-green gripo faucet tucked flush inside front-bottom pocket
  const gripoGroup = new THREE.Group();
  gripoGroup.position.set(0, -0.94, 0.28);

  const gripoBarrel = new THREE.Mesh(
    new THREE.CylinderGeometry(0.068, 0.072, 0.16, 24).rotateX(Math.PI / 2),
    gripoGreenMat,
  );
  gripoBarrel.position.z = 0.07;
  gripoBarrel.renderOrder = 4;
  gripoGroup.add(gripoBarrel);

  const gripoSpout = new THREE.Mesh(
    new THREE.CylinderGeometry(0.042, 0.032, 0.12, 20),
    gripoGreenMat,
  );
  gripoSpout.position.set(0, -0.08, 0.11);
  gripoSpout.renderOrder = 4;
  gripoGroup.add(gripoSpout);

  const gripoKnob = new THREE.Mesh(
    new THREE.CylinderGeometry(0.09, 0.095, 0.07, 28).rotateX(Math.PI / 2),
    gripoRedMat,
  );
  gripoKnob.position.z = 0.175;
  gripoKnob.renderOrder = 4;
  gripoGroup.add(gripoKnob);

  const gripoBadge = new THREE.Mesh(
    new THREE.CylinderGeometry(0.046, 0.046, 0.014, 24).rotateX(Math.PI / 2),
    gripoWhiteMat,
  );
  gripoBadge.position.z = 0.21;
  gripoBadge.renderOrder = 4;
  gripoGroup.add(gripoBadge);

  group.add(gripoGroup);

  // Molded embossed X-and-dots relief pattern on both broad side walls
  const armGeo = new THREE.BoxGeometry(0.014, 0.62, 0.068);
  const dotGeo = new THREE.CylinderGeometry(0.036, 0.036, 0.014, 20);
  dotGeo.rotateZ(Math.PI / 2);

  for (const side of [-1, 1] as const) {
    const xPos = side * 0.312;
    const arm1 = new THREE.Mesh(armGeo, slimDetailMat);
    arm1.position.set(xPos, -0.22, -0.02);
    arm1.rotation.x = 0.72;
    arm1.renderOrder = 4;
    group.add(arm1);

    const arm2 = new THREE.Mesh(armGeo, slimDetailMat);
    arm2.position.set(xPos, -0.22, -0.02);
    arm2.rotation.x = -0.72;
    arm2.renderOrder = 4;
    group.add(arm2);

    const dotOffsets: [number, number][] = [
      [0, 0.2],
      [0, -0.2],
      [0.2, 0],
      [-0.2, 0],
    ];
    for (const [dz, dy] of dotOffsets) {
      const dot = new THREE.Mesh(dotGeo, slimDetailMat);
      dot.position.set(xPos, -0.22 + dy, -0.02 + dz);
      dot.renderOrder = 4;
      group.add(dot);
    }
  }

  // Inner water column
  const waterBottomY = -0.72;
  const waterMaxHeight = 1.1;
  const innerShape = createRoundedRectShape(0.46, 1.06, 0.12);
  const waterGeo = new THREE.ExtrudeGeometry(innerShape, {
    depth: 1,
    bevelEnabled: false,
    curveSegments: 12,
  });
  waterGeo.rotateX(-Math.PI / 2);
  const waterMesh = new THREE.Mesh(waterGeo, waterMat);
  waterMesh.position.set(0, waterBottomY, -0.02);
  waterMesh.renderOrder = 1;
  group.add(waterMesh);

  // Subdivided rounded-rect meniscus for smooth ripples
  const meniscusGeo = new THREE.PlaneGeometry(0.45, 1.05, 12, 20);
  meniscusGeo.rotateX(-Math.PI / 2);
  const meniscusPos = meniscusGeo.attributes.position as THREE.BufferAttribute;
  const maxHalfX = 0.225;
  const maxHalfZ = 0.525;
  const cornerR = 0.11;
  const innerHalfX = maxHalfX - cornerR;
  const innerHalfZ = maxHalfZ - cornerR;
  for (let i = 0; i < meniscusPos.count; i += 1) {
    const px = meniscusPos.getX(i);
    const pz = meniscusPos.getZ(i);
    const ax = Math.abs(px);
    const az = Math.abs(pz);
    if (ax > innerHalfX && az > innerHalfZ) {
      const dx = ax - innerHalfX;
      const dz = az - innerHalfZ;
      const dist = Math.hypot(dx, dz);
      if (dist > cornerR) {
        const scale = cornerR / dist;
        meniscusPos.setX(i, Math.sign(px) * (innerHalfX + dx * scale));
        meniscusPos.setZ(i, Math.sign(pz) * (innerHalfZ + dz * scale));
      }
    }
  }
  const meniscusBaseY = new Float32Array(meniscusPos.count);
  for (let i = 0; i < meniscusPos.count; i += 1) {
    meniscusBaseY[i] = meniscusPos.getY(i);
  }
  const meniscusMesh = new THREE.Mesh(meniscusGeo, meniscusMat);
  meniscusMesh.position.z = -0.02;
  meniscusMesh.renderOrder = 2;
  group.add(meniscusMesh);

  return {
    group,
    capGroup: bigCapGroup,
    capRestPos,
    capLiftOffset: new THREE.Vector3(-0.34, 0.54, 0.22),
    capLiftEuler: new THREE.Euler(0.42, 0, 0.45),
    openingLocalPos: new THREE.Vector3(0, 0.7, 0.35),
    waterMesh,
    meniscusMesh,
    meniscusBaseY,
    waterBottomY,
    waterMaxHeight,
    bubbleRadiusX: 0.16,
    bubbleRadiusZ: 0.42,
    bubbleOffsetZ: -0.02,
  };
}

function disposeGroupResources(root: THREE.Object3D): void {
  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh || obj instanceof THREE.Points) {
      obj.geometry.dispose();
    }
  });
}

export function createJugScene(
  container: HTMLElement,
  options: JugSceneOptions,
): JugSceneController | null {
  const width = Math.max(container.clientWidth, 300);
  const height = Math.max(container.clientHeight, 320);

  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      powerPreference: 'high-performance',
    });
  } catch {
    return null;
  }

  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(width, height);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.15;
  renderer.domElement.style.display = 'block';
  renderer.domElement.style.width = '100%';
  renderer.domElement.style.height = '100%';
  renderer.domElement.style.touchAction = 'pan-y';
  renderer.domElement.style.cursor = 'grab';
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(34, width / height, 0.1, 40);

  const pmrem = new THREE.PMREMGenerator(renderer);
  const roomEnv = new RoomEnvironment();
  const envTarget = pmrem.fromScene(roomEnv, 0.04);
  scene.environment = envTarget.texture;
  roomEnv.dispose();

  const hemiLight = new THREE.HemisphereLight(0xf8fbff, 0xcbe0f5, 1.05);
  scene.add(hemiLight);

  const keyLight = new THREE.DirectionalLight(0xffffff, 1.5);
  keyLight.position.set(3.4, 5.2, 4.2);
  scene.add(keyLight);

  const rimLight = new THREE.DirectionalLight(0x93c5fd, 1.25);
  rimLight.position.set(-4.2, 2.4, -3.5);
  scene.add(rimLight);

  const shadowTexture = createShadowTexture();
  const shadowMat = new THREE.MeshBasicMaterial({
    map: shadowTexture,
    transparent: true,
    depthWrite: false,
  });
  const shadowPlane = new THREE.Mesh(new THREE.PlaneGeometry(2.6, 2.6), shadowMat);
  shadowPlane.rotation.x = -Math.PI / 2;
  shadowPlane.position.y = -1.26;
  scene.add(shadowPlane);

  const roundShellMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#1D5AE8'),
    transparent: true,
    opacity: 0.44,
    roughness: 0.06,
    metalness: 0.02,
    ior: 1.48,
    clearcoat: 1.0,
    clearcoatRoughness: 0.04,
    envMapIntensity: 2.1,
    depthWrite: false,
  });

  const roundBaseTintMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#1E40AF'),
    transparent: true,
    opacity: 0.6,
    roughness: 0.1,
    clearcoat: 0.9,
    depthWrite: false,
  });

  const roundSnapCapMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#2B7BBA'),
    roughness: 0.34,
    metalness: 0.06,
  });

  const slimShellMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#1D5BFF'),
    transparent: true,
    opacity: 0.65,
    roughness: 0.24,
    metalness: 0.02,
    clearcoat: 0.48,
    clearcoatRoughness: 0.2,
    envMapIntensity: 1.4,
    depthWrite: false,
  });

  const slimDetailMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#1E54E8'),
    transparent: true,
    opacity: 0.78,
    roughness: 0.28,
    metalness: 0.02,
  });

  const slimCapMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#1D4ED8'),
    roughness: 0.32,
    metalness: 0.05,
  });

  const gripoGreenMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#65A30D'),
    roughness: 0.3,
    metalness: 0.05,
  });

  const gripoRedMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#DC2626'),
    roughness: 0.28,
    metalness: 0.05,
  });

  const gripoWhiteMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#F8FAFC'),
    roughness: 0.4,
    metalness: 0.0,
  });

  const waterColor = new THREE.Color(WATER_STYLE.waterHex);
  const highlightColor = new THREE.Color(WATER_STYLE.highlightHex);

  const waterMat = new THREE.MeshPhysicalMaterial({
    color: waterColor,
    emissive: waterColor,
    emissiveIntensity: 0.24,
    roughness: 0.08,
    metalness: 0.02,
    transparent: true,
    opacity: 0.85,
    clearcoat: 0.9,
    clearcoatRoughness: 0.06,
  });

  const meniscusMat = new THREE.MeshPhysicalMaterial({
    color: highlightColor,
    emissive: waterColor,
    emissiveIntensity: 0.32,
    roughness: 0.06,
    transparent: true,
    opacity: 0.94,
    side: THREE.DoubleSide,
  });

  const stageGroup = new THREE.Group();
  scene.add(stageGroup);

  const roundAssembly = buildRoundJug(
    roundShellMat,
    roundBaseTintMat,
    roundSnapCapMat,
    waterMat,
    meniscusMat,
  );
  const slimAssembly = buildSlimJug(
    slimShellMat,
    slimDetailMat,
    slimCapMat,
    gripoGreenMat,
    gripoRedMat,
    gripoWhiteMat,
    waterMat,
    meniscusMat,
  );

  stageGroup.add(roundAssembly.group);
  stageGroup.add(slimAssembly.group);

  // Sleek stainless-steel station pouring nozzle + live water stream + splash ring
  const stainlessMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#CBD5E1'),
    metalness: 0.85,
    roughness: 0.22,
  });

  const nozzleRingMat = new THREE.MeshStandardMaterial({
    color: waterColor,
    emissive: waterColor,
    emissiveIntensity: 0.65,
    roughness: 0.2,
  });

  const streamMat = new THREE.MeshPhysicalMaterial({
    color: highlightColor,
    emissive: waterColor,
    emissiveIntensity: 0.38,
    roughness: 0.05,
    transparent: true,
    opacity: 0,
    clearcoat: 1.0,
  });

  const splashRingMat = new THREE.MeshBasicMaterial({
    color: highlightColor,
    transparent: true,
    opacity: 0,
    depthWrite: false,
  });

  const pourRigGroup = new THREE.Group();
  const nozzleGroup = new THREE.Group();

  const nozzlePipe = new THREE.Mesh(
    new THREE.CylinderGeometry(0.075, 0.075, 1.8, 28),
    stainlessMat,
  );
  nozzlePipe.position.y = 1.08;
  nozzleGroup.add(nozzlePipe);

  const nozzleCollar = new THREE.Mesh(
    new THREE.CylinderGeometry(0.105, 0.062, 0.13, 28),
    stainlessMat,
  );
  nozzleCollar.position.y = 0.14;
  nozzleGroup.add(nozzleCollar);

  const nozzleLedRing = new THREE.Mesh(
    new THREE.TorusGeometry(0.088, 0.013, 12, 28).rotateX(Math.PI / 2),
    nozzleRingMat,
  );
  nozzleLedRing.position.y = 0.18;
  nozzleGroup.add(nozzleLedRing);

  const nozzleTip = new THREE.Mesh(
    new THREE.CylinderGeometry(0.044, 0.032, 0.16, 24),
    stainlessMat,
  );
  nozzleTip.position.y = 0.0;
  nozzleGroup.add(nozzleTip);

  pourRigGroup.add(nozzleGroup);

  const streamGeo = new THREE.CylinderGeometry(0.026, 0.042, 1, 20, 1, false);
  streamGeo.translate(0, -0.5, 0);
  const streamMesh = new THREE.Mesh(streamGeo, streamMat);
  streamMesh.renderOrder = 2;
  pourRigGroup.add(streamMesh);

  const splashRingGeo = new THREE.TorusGeometry(0.11, 0.015, 10, 28);
  splashRingGeo.rotateX(Math.PI / 2);
  const splashRingMesh = new THREE.Mesh(splashRingGeo, splashRingMat);
  splashRingMesh.renderOrder = 2;
  pourRigGroup.add(splashRingMesh);

  // Pour splash droplets arcing off the water surface while stream flows
  const splashDropCount = 14;
  const splashDropGeo = new THREE.SphereGeometry(0.018, 8, 8);
  const splashDropMat = new THREE.MeshBasicMaterial({
    color: highlightColor,
    transparent: true,
    opacity: 0,
    depthWrite: false,
  });
  const splashDrops: { mesh: THREE.Mesh; angle: number; phaseOffset: number; reach: number }[] = [];
  for (let i = 0; i < splashDropCount; i += 1) {
    const mesh = new THREE.Mesh(splashDropGeo, splashDropMat);
    mesh.renderOrder = 2;
    mesh.visible = false;
    pourRigGroup.add(mesh);
    splashDrops.push({
      mesh,
      angle: (i / splashDropCount) * Math.PI * 2 + (i % 3) * 0.25,
      phaseOffset: i / splashDropCount,
      reach: 0.11 + (i % 4) * 0.025,
    });
  }

  // 25 L Seal completion shimmer ring at the cap opening
  const sealPulseGeo = new THREE.TorusGeometry(0.24, 0.018, 12, 36);
  sealPulseGeo.rotateX(Math.PI / 2);
  const sealPulseMat = new THREE.MeshBasicMaterial({
    color: highlightColor,
    transparent: true,
    opacity: 0,
    depthWrite: false,
  });
  const sealPulseMesh = new THREE.Mesh(sealPulseGeo, sealPulseMat);
  sealPulseMesh.position.y = 0.04;
  sealPulseMesh.renderOrder = 5;
  sealPulseMesh.visible = false;
  pourRigGroup.add(sealPulseMesh);

  // Floating studio parallax water droplets in the background halo
  const ambientDropletsGroup = new THREE.Group();
  scene.add(ambientDropletsGroup);
  const ambientDropGeo = new THREE.SphereGeometry(1, 14, 14);
  const ambientDropMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#BAE6FD'),
    transparent: true,
    opacity: 0.48,
    roughness: 0.05,
    metalness: 0.0,
    clearcoat: 1.0,
    clearcoatRoughness: 0.05,
    depthWrite: false,
  });
  const ambientDrops: {
    mesh: THREE.Mesh;
    baseX: number;
    baseY: number;
    baseZ: number;
    speed: number;
    phase: number;
  }[] = [];
  for (let i = 0; i < 20; i += 1) {
    const mesh = new THREE.Mesh(ambientDropGeo, ambientDropMat);
    const side = i % 2 === 0 ? 1 : -1;
    const baseX = side * (1.25 + ((i * 0.37) % 1.45));
    const baseY = -1.25 + ((i * 0.53) % 2.75);
    const baseZ = -1.55 + ((i * 0.41) % 2.1);
    const scale = 0.026 + (i % 5) * 0.009;
    mesh.scale.setScalar(scale);
    mesh.position.set(baseX, baseY, baseZ);
    ambientDropletsGroup.add(mesh);
    ambientDrops.push({
      mesh,
      baseX,
      baseY,
      baseZ,
      speed: 0.45 + (i % 4) * 0.15,
      phase: i * 0.7,
    });
  }

  const attachPourRig = (assembly: JugAssembly) => {
    assembly.group.add(pourRigGroup);
    pourRigGroup.position.copy(assembly.openingLocalPos);
  };

  let activeShape: JugShape = options.initialShape;
  roundAssembly.group.visible = activeShape === 'round';
  slimAssembly.group.visible = activeShape === 'slim';
  attachPourRig(activeShape === 'round' ? roundAssembly : slimAssembly);

  // Micro-bubbles inside the active water volume
  const bubbleCount = 72;
  const bubblePositions = new Float32Array(bubbleCount * 3);
  const bubbleSeeds = new Float32Array(bubbleCount);
  const bubbleSpeeds = new Float32Array(bubbleCount);
  for (let i = 0; i < bubbleCount; i += 1) {
    bubbleSeeds[i] = Math.random() * Math.PI * 2;
    bubbleSpeeds[i] = 0.16 + Math.random() * 0.24;
    bubblePositions[i * 3] = (Math.random() - 0.5) * 2;
    bubblePositions[i * 3 + 1] = Math.random();
    bubblePositions[i * 3 + 2] = (Math.random() - 0.5) * 2;
  }

  const bubbleGeo = new THREE.BufferGeometry();
  bubbleGeo.setAttribute('position', new THREE.BufferAttribute(bubblePositions, 3));
  const bubbleTexture = createBubbleTexture();
  const bubbleMat = new THREE.PointsMaterial({
    map: bubbleTexture,
    color: 0xffffff,
    size: 0.058,
    transparent: true,
    opacity: 0.85,
    depthWrite: false,
  });
  const bubblePoints = new THREE.Points(bubbleGeo, bubbleMat);
  bubblePoints.renderOrder = 2;
  stageGroup.add(bubblePoints);

  // Scroll + interactive spin state
  let targetFillState = computeFillState(0);
  let currentFillRatio = targetFillState.fillRatio;
  let currentCapLift = targetFillState.capLift;
  let currentNozzleDrop = targetFillState.nozzleDrop;
  let currentStreamOpacity = targetFillState.streamOpacity;
  let currentJugOffsetX = targetFillState.jugOffsetX;
  let currentCamAngle = targetFillState.cameraAngle;
  let currentCamY = targetFillState.cameraY;
  let currentCamDist = targetFillState.cameraDistance;

  let dragSpinOffset = 0;
  let spinVelocity = 0;
  let isDragging = false;
  let lastPointerX = 0;
  let switchPulse = 0;
  let sealPulse = 0;
  let wasUncapped = false;
  let contextLost = false;
  let viewportWidth = width;

  const onPointerDown = (e: PointerEvent) => {
    isDragging = true;
    lastPointerX = e.clientX;
    renderer.domElement.style.cursor = 'grabbing';
  };

  const onPointerMove = (e: PointerEvent) => {
    if (!isDragging) return;
    const dx = e.clientX - lastPointerX;
    lastPointerX = e.clientX;
    const deltaAngle = dx * 0.0085;
    dragSpinOffset += deltaAngle;
    spinVelocity = deltaAngle * 0.55;
  };

  const onPointerUp = () => {
    if (!isDragging) return;
    isDragging = false;
    renderer.domElement.style.cursor = 'grab';
  };

  renderer.domElement.addEventListener('pointerdown', onPointerDown);
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp);
  window.addEventListener('pointercancel', onPointerUp);

  const onContextLost = (e: Event) => {
    e.preventDefault();
    contextLost = true;
  };
  const onContextRestored = () => {
    contextLost = false;
  };
  renderer.domElement.addEventListener('webglcontextlost', onContextLost);
  renderer.domElement.addEventListener('webglcontextrestored', onContextRestored);

  const resize = () => {
    const w = Math.max(container.clientWidth, 240);
    const h = Math.max(container.clientHeight, 260);
    viewportWidth = w;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h);
  };

  const resizeObserver = new ResizeObserver(resize);
  resizeObserver.observe(container);

  let rafId = 0;
  let lastTime = performance.now();
  let disposed = false;

  const updateAssembly = (
    assembly: JugAssembly,
    elapsedSec: number,
    fillRatio: number,
    capLift: number,
  ) => {
    // Animate cap lift & tilt cleanly off the jug neck/opening
    assembly.capGroup.position.set(
      assembly.capRestPos.x + assembly.capLiftOffset.x * capLift,
      assembly.capRestPos.y + assembly.capLiftOffset.y * capLift,
      assembly.capRestPos.z + assembly.capLiftOffset.z * capLift,
    );
    assembly.capGroup.rotation.set(
      assembly.capLiftEuler.x * capLift,
      assembly.capLiftEuler.y * capLift,
      assembly.capLiftEuler.z * capLift,
    );

    const waterHeight = Math.max(0.04, assembly.waterMaxHeight * fillRatio);
    assembly.waterMesh.scale.y = waterHeight;
    const surfaceY = assembly.waterBottomY + waterHeight;
    assembly.meniscusMesh.position.y = surfaceY;

    if (!options.reducedMotion) {
      const posAttr = assembly.meniscusMesh.geometry.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < posAttr.count; i += 1) {
        const x = posAttr.getX(i);
        const z = posAttr.getZ(i);
        const ripple =
          Math.sin(x * 5.2 + elapsedSec * 2.6) * 0.01 +
          Math.cos(z * 4.8 - elapsedSec * 2.1) * 0.008;
        posAttr.setY(i, assembly.meniscusBaseY[i] + ripple);
      }
      posAttr.needsUpdate = true;
      assembly.meniscusMesh.geometry.computeVertexNormals();
    }
    return surfaceY;
  };

  const updatePourRig = (
    assembly: JugAssembly,
    surfaceY: number,
    elapsedSec: number,
    nozzleDrop: number,
    streamOpacity: number,
  ) => {
    nozzleGroup.visible = nozzleDrop > 0.02;
    const nozzleY = 0.18 + (1 - nozzleDrop) * 2.2;
    nozzleGroup.position.y = nozzleY;

    const tipLocalY = nozzleY - 0.08;
    const surfaceLocalY = surfaceY - assembly.openingLocalPos.y;
    const streamLen = Math.max(0.05, tipLocalY - surfaceLocalY);

    streamMesh.visible = streamOpacity > 0.02;
    streamMesh.position.y = tipLocalY;
    const wobble = options.reducedMotion ? 1 : 1 + Math.sin(elapsedSec * 18) * 0.08;
    streamMesh.scale.set(wobble, streamLen, wobble);
    streamMat.opacity = streamOpacity * 0.88;

    splashRingMesh.visible = streamOpacity > 0.04;
    splashRingMesh.position.y = surfaceLocalY + 0.015;
    const ringPhase = options.reducedMotion ? 0.35 : (elapsedSec * 2.1) % 1;
    const ringScale = 0.65 + ringPhase * 1.45;
    splashRingMesh.scale.setScalar(ringScale);
    splashRingMat.opacity = streamOpacity * (1 - ringPhase) * 0.72;

    const showDrops = streamOpacity > 0.06 && !options.reducedMotion;
    splashDropMat.opacity = streamOpacity * 0.85;
    for (let i = 0; i < splashDrops.length; i += 1) {
      const drop = splashDrops[i];
      drop.mesh.visible = showDrops;
      if (!showDrops) continue;
      const p = (elapsedSec * 2.4 + drop.phaseOffset) % 1;
      const r = 0.025 + p * drop.reach;
      const arcY = 4 * p * (1 - p) * 0.13;
      drop.mesh.position.set(
        Math.cos(drop.angle) * r,
        surfaceLocalY + 0.02 + arcY,
        Math.sin(drop.angle) * r,
      );
      drop.mesh.scale.setScalar(1 - p * 0.55);
    }
  };

  const updateBubbles = (assembly: JugAssembly, dt: number, elapsedSec: number, surfaceY: number) => {
    const posAttr = bubbleGeo.attributes.position as THREE.BufferAttribute;
    const span = Math.max(0.05, surfaceY - assembly.waterBottomY - 0.06);

    for (let i = 0; i < bubbleCount; i += 1) {
      const seed = bubbleSeeds[i];
      let relY = (posAttr.getY(i) - assembly.waterBottomY) / span;
      if (!Number.isFinite(relY) || relY < 0 || relY > 1) {
        relY = (i / bubbleCount) % 1;
      }

      if (!options.reducedMotion) {
        relY += bubbleSpeeds[i] * dt * 0.65;
        if (relY > 0.98) {
          relY = 0.02;
        }
      }

      const angle = seed + elapsedSec * 0.45;
      const radialFactor = 0.25 + ((seed * 1.7) % 0.68);
      const bx = Math.cos(angle) * assembly.bubbleRadiusX * radialFactor;
      const bz = assembly.bubbleOffsetZ + Math.sin(angle) * assembly.bubbleRadiusZ * radialFactor;
      const by = assembly.waterBottomY + 0.03 + relY * span;

      posAttr.setXYZ(i, bx, by, bz);
    }
    posAttr.needsUpdate = true;
  };

  const animate = (now: number) => {
    if (disposed) return;
    rafId = requestAnimationFrame(animate);
    if (contextLost) return;

    const dt = Math.min((now - lastTime) / 1000, 0.05);
    lastTime = now;
    const elapsedSec = now * 0.001;

    const lerpFactor = options.reducedMotion ? 1 : 1 - Math.exp(-8.5 * dt);

    currentFillRatio += (targetFillState.fillRatio - currentFillRatio) * lerpFactor;
    currentCapLift += (targetFillState.capLift - currentCapLift) * lerpFactor;
    currentNozzleDrop += (targetFillState.nozzleDrop - currentNozzleDrop) * lerpFactor;
    currentStreamOpacity += (targetFillState.streamOpacity - currentStreamOpacity) * lerpFactor;
    currentJugOffsetX += (targetFillState.jugOffsetX - currentJugOffsetX) * lerpFactor;
    currentCamAngle += (targetFillState.cameraAngle - currentCamAngle) * lerpFactor;
    currentCamY += (targetFillState.cameraY - currentCamY) * lerpFactor;
    currentCamDist += (targetFillState.cameraDistance - currentCamDist) * lerpFactor;

    if (currentCapLift > 0.35) {
      wasUncapped = true;
    } else if (wasUncapped && currentCapLift < 0.08 && targetFillState.liters === 25) {
      wasUncapped = false;
      if (!options.reducedMotion) {
        sealPulse = 1;
      }
    }

    if (sealPulse > 0.005) {
      sealPulse *= Math.exp(-3.4 * dt);
      sealPulseMesh.visible = true;
      const progress = 1 - sealPulse;
      sealPulseMesh.scale.setScalar(0.85 + progress * 1.9);
      sealPulseMat.opacity = sealPulse * 0.85;
    } else {
      sealPulse = 0;
      sealPulseMesh.visible = false;
    }

    for (let i = 0; i < ambientDrops.length; i += 1) {
      const drop = ambientDrops[i];
      const bob = options.reducedMotion
        ? 0
        : Math.sin(elapsedSec * drop.speed + drop.phase) * 0.12;
      const parallaxY = -targetFillState.progress * 0.55 * (1 + (i % 3) * 0.25);
      drop.mesh.position.set(drop.baseX, drop.baseY + bob + parallaxY, drop.baseZ);
    }

    if (!isDragging) {
      dragSpinOffset += spinVelocity;
      spinVelocity *= Math.exp(-5.0 * dt);
    }

    if (switchPulse > 0.001) {
      switchPulse *= Math.exp(-8.0 * dt);
    } else {
      switchPulse = 0;
    }

    const activeAssembly = activeShape === 'round' ? roundAssembly : slimAssembly;
    const surfaceY = updateAssembly(activeAssembly, elapsedSec, currentFillRatio, currentCapLift);
    updatePourRig(activeAssembly, surfaceY, elapsedSec, currentNozzleDrop, currentStreamOpacity);
    updateBubbles(activeAssembly, dt, elapsedSec, surfaceY);

    bubblePoints.rotation.y = activeShape === 'slim' ? slimAssembly.group.rotation.y : 0;

    const isWide = viewportWidth >= 900;
    const xShift = isWide ? currentJugOffsetX * 1.15 : 0;
    const yShift = isWide ? 0 : currentJugOffsetX * 0.42;

    const ambientTurn = options.reducedMotion ? 0 : Math.sin(elapsedSec * 0.45) * 0.06;
    stageGroup.rotation.y = dragSpinOffset + ambientTurn + switchPulse * 0.35;
    stageGroup.position.x = xShift;
    stageGroup.position.y = yShift + (options.reducedMotion ? 0 : Math.sin(elapsedSec * 1.1) * 0.025);
    stageGroup.scale.setScalar(1 - switchPulse * 0.05);

    shadowPlane.position.x = xShift;
    shadowPlane.position.y = -1.26 + yShift;

    camera.position.x = Math.sin(currentCamAngle) * currentCamDist;
    camera.position.z = Math.cos(currentCamAngle) * currentCamDist;
    camera.position.y = currentCamY;
    camera.lookAt(0, 0.02 + currentNozzleDrop * 0.12, 0);

    renderer.render(scene, camera);
  };

  rafId = requestAnimationFrame(animate);

  return {
    setScrollProgress(progress: number) {
      targetFillState = computeFillState(progress);
    },
    setShape(shape: JugShape) {
      if (activeShape === shape) return;
      activeShape = shape;
      roundAssembly.group.visible = shape === 'round';
      slimAssembly.group.visible = shape === 'slim';
      attachPourRig(shape === 'round' ? roundAssembly : slimAssembly);
      if (!options.reducedMotion) {
        switchPulse = 1;
      }
    },
    dispose() {
      disposed = true;
      cancelAnimationFrame(rafId);
      resizeObserver.disconnect();
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
      renderer.domElement.removeEventListener('webglcontextlost', onContextLost);
      renderer.domElement.removeEventListener('webglcontextrestored', onContextRestored);

      disposeGroupResources(roundAssembly.group);
      disposeGroupResources(slimAssembly.group);
      disposeGroupResources(pourRigGroup);
      disposeGroupResources(ambientDropletsGroup);
      shadowPlane.geometry.dispose();
      bubbleGeo.dispose();

      roundShellMat.dispose();
      roundBaseTintMat.dispose();
      roundSnapCapMat.dispose();
      slimShellMat.dispose();
      slimDetailMat.dispose();
      slimCapMat.dispose();
      gripoGreenMat.dispose();
      gripoRedMat.dispose();
      gripoWhiteMat.dispose();
      stainlessMat.dispose();
      nozzleRingMat.dispose();
      streamMat.dispose();
      splashRingMat.dispose();
      splashDropMat.dispose();
      sealPulseMat.dispose();
      ambientDropMat.dispose();
      waterMat.dispose();
      meniscusMat.dispose();
      shadowMat.dispose();
      bubbleMat.dispose();

      shadowTexture.dispose();
      bubbleTexture.dispose();
      envTarget.dispose();
      pmrem.dispose();
      renderer.dispose();

      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    },
  };
}
