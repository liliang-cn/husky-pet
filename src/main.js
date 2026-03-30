import * as THREE from './assets/vendor/three/three.module.js';
import { GLTFLoader } from './assets/vendor/three/GLTFLoader.js';

const tauriCore = window.__TAURI__?.core;
const invoke = tauriCore?.invoke
  ? (command, args = {}) => tauriCore.invoke(command, args)
  : async () => null;

const canvas = document.getElementById('canvas');
const bodyEl = document.body;
const statusEl = document.getElementById('status');
const hintEl = document.getElementById('hint');
const groundGlowEl = document.getElementById('ground-glow');
let statusTimeout = null;
let hintTimeout = null;
const MCP_CONTROL_URL = 'http://127.0.0.1:47831';
const pendingExternalCommands = [];

function showStatus(text, duration = 2500) {
  statusEl.textContent = text;
  statusEl.classList.add('show');
  clearTimeout(statusTimeout);
  statusTimeout = setTimeout(() => statusEl.classList.remove('show'), duration);
}

function showHint(text, duration = 4200) {
  if (!hintEl) return;
  hintEl.innerHTML = `<strong>Husky Pet</strong><span>${text}</span>`;
  hintEl.classList.add('show');
  clearTimeout(hintTimeout);
  hintTimeout = setTimeout(() => hintEl.classList.remove('show'), duration);
}

function buildPetStatePayload() {
  return {
    visible: !document.hidden,
    walking: isWalking,
    currentAction: currentAction?._clip?.name ?? null,
    availableActions: allClips.map((clip) => clip.name),
  };
}

function reportPetState() {
  if (!isLoaded) return;
  const payload = buildPetStatePayload();
  fetch(`${MCP_CONTROL_URL}/state`, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body: JSON.stringify(payload),
  }).catch((error) => {
    console.error('Failed to report pet state:', error);
  });
  invoke('report_pet_state', { payload }).catch(() => {});
}

function shouldDeferExternalCommand(command) {
  if (isLoaded) return false;
  return !['show_window', 'hide_window', 'toggle_visibility'].includes(command?.kind);
}

function flushPendingExternalCommands() {
  if (!isLoaded || pendingExternalCommands.length === 0) return;
  const queued = pendingExternalCommands.splice(0, pendingExternalCommands.length);
  for (const command of queued) {
    void handleExternalControlCommand(command);
  }
}

function setWindowHovered(hovered) {
  if (!bodyEl) return;
  bodyEl.classList.toggle('window-hovered', hovered);
}

if (hintEl) {
  hintEl.innerHTML = '<strong>Husky Pet</strong><span>JS 模块已加载，正在创建 WebGL</span>';
}

let renderer;
try {
  renderer = new THREE.WebGLRenderer({
    canvas,
    alpha: true,
    antialias: true,
    powerPreference: 'high-performance',
  });
} catch (error) {
  console.error('Failed to create WebGL renderer:', error);
  if (hintEl) {
    hintEl.innerHTML = '<strong>Husky Pet</strong><span>WebGL 初始化失败</span>';
  }
  throw error;
}

renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setClearColor(0x000000, 0);
renderer.outputColorSpace = THREE.SRGBColorSpace;

if (hintEl) {
  hintEl.innerHTML = '<strong>Husky Pet</strong><span>WebGL 已创建，正在载入模型</span>';
}

const scene = new THREE.Scene();
scene.fog = new THREE.FogExp2(0xe9eef8, 0.12);

const camera = new THREE.PerspectiveCamera(45, window.innerWidth / window.innerHeight, 0.1, 100);
camera.position.set(0, 1.2, 4.5);
camera.lookAt(0, 0.8, 0);

scene.add(new THREE.HemisphereLight(0xf4f7ff, 0x77839c, 1.85));
const keyLight = new THREE.DirectionalLight(0xfff4ea, 1.5);
keyLight.position.set(2.5, 4.6, 3.2);
scene.add(keyLight);
const rimLight = new THREE.DirectionalLight(0xbfd7ff, 0.8);
rimLight.position.set(-2.8, 2.6, -1.6);
scene.add(rimLight);

const loadingMarker = new THREE.Mesh(
  new THREE.IcosahedronGeometry(0.34, 2),
  new THREE.MeshStandardMaterial({
    color: 0xffb37a,
    emissive: 0x7a4a22,
    roughness: 0.35,
    metalness: 0.05,
  }),
);
loadingMarker.position.set(0, 0.9, 0);
scene.add(loadingMarker);

let mixer = null;
let allClips = [];
let currentAction = null;
let modelRoot = null;
let modelRig = null;
let modelYawPivot = null;
let modelPitchPivot = null;
let modelBoundsRadius = 1.1;
let isLoaded = false;
let facingRotationY = 0;
let facingTargetRotationY = 0;
let manualRotationY = 0;
let manualRotationX = 0;
let walkFramingOffsetX = 0;
let cameraDistanceScale = 1;
let gestureZoomStartScale = 1;
let pendingInteractionTimeout = null;
const shadowBox = new THREE.Box3();
const shadowProjected = new THREE.Vector3();
const shadowSize = new THREE.Vector3();
const modelBasePosition = new THREE.Vector3();
const modelFocus = new THREE.Vector3(0, 0.85, 0);
const pointerState = {
  pointerId: null,
  rotatingModel: false,
  totalMovement: 0,
  lastX: 0,
  lastY: 0,
};
const ROTATE_SENSITIVITY = 0.014;
const TILT_SENSITIVITY = 0.01;
const TILT_LIMIT = 0.48;
const CLICK_MOVE_THRESHOLD = 6;
const SINGLE_CLICK_DELAY = 220;
const CAMERA_ZOOM_MIN = 0.72;
const CAMERA_ZOOM_MAX = 1.9;
const WHEEL_ZOOM_SENSITIVITY = 0.0015;
const WALK_CAMERA_SCALE = 1.14;
const WALK_FRAMING_OFFSET_X = 0.34;
const FRONT_FACING_Y = 0;
const WALK_FACING_RIGHT_Y = Math.PI / 2;
const WALK_FACING_LEFT_Y = -Math.PI / 2;

function getDpr() {
  return window.devicePixelRatio || 1;
}

function cssToPhysical(value) {
  return value * getDpr();
}

const CLIPS = {
  idle: ['Idle', 'Idle_2', 'Idle_2_HeadLow'],
  walk: ['Gallop'],
  reactions: ['Attack', 'Eating', 'Gallop_Jump', 'Idle_HitReact1', 'Idle_HitReact2', 'Death'],
};

function randomBetween(a, b) {
  return a + Math.random() * (b - a);
}

function randomItem(items) {
  return items[Math.floor(Math.random() * items.length)];
}

function getClip(name) {
  return allClips.find((clip) => clip.name === name) ?? null;
}

function getFirstClip(names) {
  return names.map(getClip).find(Boolean) ?? null;
}

function playClip(name, loop = true, onFinish = null) {
  if (!mixer) return;
  const clip = getClip(name);
  if (!clip) return;
  const next = mixer.clipAction(clip);
  next.reset();
  next.setLoop(loop ? THREE.LoopRepeat : THREE.LoopOnce);
  next.clampWhenFinished = !loop;
  if (currentAction && currentAction !== next) {
    currentAction.crossFadeTo(next, 0.25, true);
  }
  next.play();
  currentAction = next;
  reportPetState();
  if (!loop && onFinish) {
    const handler = (e) => {
      if (e.action === next) {
        mixer.removeEventListener('finished', handler);
        onFinish();
      }
    };
    mixer.addEventListener('finished', handler);
  }
}

function playIdle() {
  stopWalking();
  const clip = getFirstClip(CLIPS.idle) ?? allClips[0];
  const alternatives = CLIPS.idle.filter((name) => getClip(name));
  const name = alternatives.length > 0 ? randomItem(alternatives) : clip?.name;
  if (!name) return;
  playClip(name, true);
  showStatus(name === 'Idle' ? '哈士奇正在发呆' : '哈士奇切到悠闲姿态');
}

showStatus('正在加载哈士奇模型...', 20000);
showHint('Three.js 已启动，正在载入模型');

const loader = new GLTFLoader();

function handleLoadedGltf(gltf) {
  modelRoot = gltf.scene;
  modelRig = new THREE.Group();
  modelYawPivot = new THREE.Group();
  modelPitchPivot = new THREE.Group();
  modelRig.add(modelYawPivot);
  modelYawPivot.add(modelPitchPivot);
  modelPitchPivot.add(modelRoot);
  modelRoot.traverse((child) => {
    if (!child.isMesh) return;
    child.frustumCulled = false;
    if (child.material) {
      child.material.side = THREE.DoubleSide;
      child.material.needsUpdate = true;
    }
  });
  const initialBox = new THREE.Box3().setFromObject(modelRoot);
  const initialSize = initialBox.getSize(new THREE.Vector3());
  const scale = 2.1 / Math.max(initialSize.x, initialSize.y, initialSize.z);
  modelRoot.scale.setScalar(scale);
  scene.add(modelRig);

  normalizeModelPlacement();
  modelBasePosition.copy(modelRig.position);

  allClips = gltf.animations;
  mixer = new THREE.AnimationMixer(modelRoot);
  applyModelRotation();
  frameModel();
  playIdle();
  isLoaded = true;
  scene.remove(loadingMarker);
  showHint('左键互动，拖动旋转，双击奔跑，右键复位');
  showStatus('哈士奇已上线');
  reportPetState();
  flushPendingExternalCommands();
}

async function loadModel() {
  const modelUrl = new URL('./assets/Husky.gltf', import.meta.url);
  const modelBaseUrl = new URL('./assets/', import.meta.url);

  try {
    showHint('正在请求 Husky.gltf 资源');
    const response = await fetch(modelUrl);
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    showHint('Husky.gltf 已读取，正在解析');
    const gltfText = await response.text();
    showHint('模型文本已读取，交给 GLTFLoader 解析');
    const gltf = await new Promise((resolve, reject) => {
      loader.parse(gltfText, modelBaseUrl.href, resolve, reject);
    });
    showHint('GLTF 解析完成，正在挂到场景里');
    handleLoadedGltf(gltf);
  } catch (err) {
    console.error('Failed to load model:', err);
    loadingMarker.material.color.set(0xff6b6b);
    showHint('模型载入失败');
    showStatus(`模型加载失败: ${err.message ?? err}`, 7000);
  }
}

loadModel().catch((err) => {
  console.error('Failed to load model:', err);
  loadingMarker.material.color.set(0xff6b6b);
  showHint('模型载入失败');
  showStatus(`模型加载失败: ${err.message ?? err}`, 7000);
});

let isWalking = false;
let walkDir = 1;
let walkTurnTimer = 0;
const desktopWalkState = {
  monitor: { x: 0, y: 0, width: 1920, height: 1080 },
  windowBounds: { width: 400, height: 500 },
  petDesktopX: 0,
  windowY: 0,
  lastWindowX: Number.NaN,
  lastWindowY: Number.NaN,
};
const DESKTOP_WALK_SPEED = 210;
const GROUND_MARGIN = 28;
const EDGE_SLOW_ZONE = 180;
const EDGE_MIN_SPEED_FACTOR = 0.28;
const TURNAROUND_PAUSE = 0.42;
const FACING_LERP_SPEED = 4;

async function startWalking() {
  if (isWalking || !modelRig) return;
  isWalking = true;
  walkTurnTimer = 0;
  manualRotationX = 0;
  manualRotationY = 0;
  applyModelRotation();

  const walkClip = getFirstClip(CLIPS.walk);
  if (walkClip) {
    playClip(walkClip.name, true);
  }
  const [position, monitorBounds, windowBounds] = await Promise.all([
    invoke('get_position').catch(() => [0, 0]),
    invoke('get_monitor_bounds').catch(() => ({ x: 0, y: 0, width: 1920, height: 1080 })),
    invoke('get_window_bounds').catch(() => ({ width: 400, height: 500 })),
  ]);

  desktopWalkState.monitor = monitorBounds ?? desktopWalkState.monitor;
  desktopWalkState.windowBounds = windowBounds ?? desktopWalkState.windowBounds;

  const footProjection = getFootProjection();
  const [windowX = 0, windowY = 0] = Array.isArray(position) ? position : [0, 0];
  desktopWalkState.petDesktopX =
    windowX + (footProjection?.physicalX ?? cssToPhysical(window.innerWidth * 0.5));
  desktopWalkState.windowY = windowY;
  walkDir =
    desktopWalkState.petDesktopX
      < desktopWalkState.monitor.x + desktopWalkState.monitor.width * 0.5
      ? 1
      : -1;
  setModelFacing(walkDir, true);
  frameModel();
  updateGroundGlow();
  syncWindowToFootProjection(
    footProjection ?? {
      screenX: window.innerWidth * 0.5,
      screenY: window.innerHeight - 64,
      physicalX: cssToPhysical(window.innerWidth * 0.5),
      physicalY: cssToPhysical(window.innerHeight - 64),
    },
  );
  showStatus(
    `桌面坐标模式: x ${Math.round(desktopWalkState.petDesktopX)}`,
    3600,
  );
  reportPetState();
}

function stopWalking() {
  isWalking = false;
  walkTurnTimer = 0;
  walkFramingOffsetX = 0;
  applyRigPlacement();
  desktopWalkState.lastWindowX = Number.NaN;
  desktopWalkState.lastWindowY = Number.NaN;
  frameModel();
  updateGroundGlow();
  reportPetState();
}

function setModelFacing(dir, immediate = false) {
  facingTargetRotationY = dir > 0 ? WALK_FACING_RIGHT_Y : WALK_FACING_LEFT_Y;
  if (immediate) {
    facingRotationY = facingTargetRotationY;
  }
  walkFramingOffsetX = isWalking ? -dir * WALK_FRAMING_OFFSET_X : 0;
  applyRigPlacement();
  applyModelRotation();
}

function applyModelRotation() {
  if (!modelYawPivot || !modelPitchPivot) return;
  modelYawPivot.rotation.y = facingRotationY + manualRotationY;
  modelYawPivot.rotation.x = 0;
  modelYawPivot.rotation.z = 0;
  modelPitchPivot.rotation.x = manualRotationX;
  modelPitchPivot.rotation.y = 0;
  modelPitchPivot.rotation.z = 0;
}

function updateWalk(delta) {
  if (!isWalking || !modelRig) return;

  const footProjection = getFootProjection();
  if (!footProjection) return;

  const minPetX = desktopWalkState.monitor.x + footProjection.physicalX;
  const maxPetX =
    desktopWalkState.monitor.x
    + desktopWalkState.monitor.width
    - (desktopWalkState.windowBounds.width - footProjection.physicalX);

  if (walkTurnTimer > 0) {
    walkTurnTimer = Math.max(0, walkTurnTimer - delta);
    syncWindowToFootProjection(footProjection);
    return;
  }

  const distanceToLeft = desktopWalkState.petDesktopX - minPetX;
  const distanceToRight = maxPetX - desktopWalkState.petDesktopX;
  const edgeDistance = Math.max(0, Math.min(distanceToLeft, distanceToRight));
  const edgeSpeedFactor = THREE.MathUtils.smoothstep(edgeDistance, 0, EDGE_SLOW_ZONE);
  const speedFactor = EDGE_MIN_SPEED_FACTOR + (1 - EDGE_MIN_SPEED_FACTOR) * edgeSpeedFactor;

  desktopWalkState.petDesktopX += walkDir * DESKTOP_WALK_SPEED * speedFactor * delta;

  if (desktopWalkState.petDesktopX < minPetX) {
    desktopWalkState.petDesktopX = minPetX;
    walkDir = 1;
    walkTurnTimer = TURNAROUND_PAUSE;
    setModelFacing(walkDir);
  } else if (desktopWalkState.petDesktopX > maxPetX) {
    desktopWalkState.petDesktopX = maxPetX;
    walkDir = -1;
    walkTurnTimer = TURNAROUND_PAUSE;
    setModelFacing(walkDir);
  }

  syncWindowToFootProjection(footProjection);
}

function updateFacingRotation(delta) {
  const angleDelta = THREE.MathUtils.euclideanModulo(
    facingTargetRotationY - facingRotationY + Math.PI,
    Math.PI * 2,
  ) - Math.PI;

  if (Math.abs(angleDelta) < 0.0001) {
    facingRotationY = facingTargetRotationY;
    return;
  }

  const step = Math.min(1, delta * FACING_LERP_SPEED);
  facingRotationY += angleDelta * step;
  applyModelRotation();
}

function normalizeActionName(name) {
  return String(name ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
}

function performNamedAction(name) {
  const normalized = normalizeActionName(name);
  const clip = allClips.find((item) => normalizeActionName(item.name) === normalized);

  if (clip) {
    if (normalizeActionName(clip.name) === 'idle') {
      playIdle();
      return;
    }
    showStatus(`外部动作: ${clip.name}`, 1800);
    playClip(clip.name, false, () => setTimeout(playIdle, 250));
    return;
  }

  if (normalized === 'random') {
    triggerModelInteraction();
  }
}

async function handleExternalControlCommand(command) {
  if (!command?.kind) return;
  showStatus(`MCP: ${command.kind}`, 2200);

  switch (command.kind) {
    case 'show_window':
      await invoke('show_window');
      break;
    case 'hide_window':
      await invoke('hide_window');
      break;
    case 'toggle_visibility':
      if (document.hidden) {
        await invoke('show_window');
      } else {
        await invoke('hide_window');
      }
      break;
    case 'start_walking':
      await invoke('show_window');
      await startWalking();
      break;
    case 'stop_walking':
      playIdle();
      break;
    case 'reset_pose':
      resetModelPoseFacingViewer();
      break;
    case 'play_action':
      performNamedAction(command.name);
      break;
    default:
      break;
  }
}

window.__HUSKY_PET_CONTROL__ = (command) => {
  if (!command?.kind) return;
  if (shouldDeferExternalCommand(command)) {
    pendingExternalCommands.push(command);
    return;
  }
  void handleExternalControlCommand(command);
};

const raycaster = new THREE.Raycaster();
const mouse = new THREE.Vector2();

function getHits(e) {
  mouse.x = (e.clientX / window.innerWidth) * 2 - 1;
  mouse.y = -(e.clientY / window.innerHeight) * 2 + 1;
  raycaster.setFromCamera(mouse, camera);
  return raycaster.intersectObjects(scene.children, true);
}

const INTERACTIONS = [
  { name: 'Attack', status: '它认真地张牙舞爪了一下', delay: 0 },
  { name: 'Eating', status: '它像是突然闻到了零食', delay: 0 },
  { name: 'Gallop_Jump', status: '它原地弹了一下', delay: 0 },
  { name: 'Idle_HitReact1', status: '它被你拍得一激灵', delay: 0 },
  { name: 'Idle_HitReact2', status: '它歪着头看了你一眼', delay: 0 },
  { name: 'Death', status: '它戏精上身，倒地装死', delay: 900 },
].filter((item) => getClip(item.name) || true);

function frameModel() {
  if (!modelRig) return;
  const baseDistance = Math.max(2.7, modelBoundsRadius * 2.2);
  const distance = baseDistance * cameraDistanceScale * (isWalking ? WALK_CAMERA_SCALE : 1);
  camera.position.set(0, modelFocus.y + modelBoundsRadius * 0.15, distance);
  camera.lookAt(modelFocus);
}

function applyRigPlacement() {
  if (!modelRig) return;
  modelRig.position.set(
    modelBasePosition.x + walkFramingOffsetX,
    modelBasePosition.y,
    modelBasePosition.z,
  );
}

function setCameraZoomScale(nextScale) {
  cameraDistanceScale = THREE.MathUtils.clamp(nextScale, CAMERA_ZOOM_MIN, CAMERA_ZOOM_MAX);
  frameModel();
  updateGroundGlow();
}

function zoomCameraByDelta(deltaY) {
  const zoomFactor = Math.exp(deltaY * WHEEL_ZOOM_SENSITIVITY);
  setCameraZoomScale(cameraDistanceScale * zoomFactor);
}

function updateGroundGlow() {
  if (!groundGlowEl) return;

  const footProjection = getFootProjection();
  if (!footProjection) {
    groundGlowEl.style.opacity = '0';
    return;
  }

  groundGlowEl.style.left = `${footProjection.screenX}px`;
  groundGlowEl.style.top = `${footProjection.screenY}px`;
  groundGlowEl.style.width = `${footProjection.width}px`;
  groundGlowEl.style.height = `${footProjection.height}px`;
  groundGlowEl.style.opacity = '0.95';
}

function getFootProjection() {
  if (!modelRig || !isLoaded) {
    return null;
  }

  shadowBox.setFromObject(modelRig);
  const { min, max } = shadowBox;
  let minScreenX = Infinity;
  let maxScreenX = -Infinity;
  let minScreenY = Infinity;
  let maxScreenY = -Infinity;
  let bottomScreenXSum = 0;
  let bottomCornerCount = 0;

  for (const x of [min.x, max.x]) {
    for (const y of [min.y, max.y]) {
      for (const z of [min.z, max.z]) {
        shadowProjected.set(x, y, z).project(camera);

        if (shadowProjected.z < -1 || shadowProjected.z > 1) {
          continue;
        }

        const screenX = (shadowProjected.x * 0.5 + 0.5) * window.innerWidth;
        const screenY = (-shadowProjected.y * 0.5 + 0.5) * window.innerHeight;
        minScreenX = Math.min(minScreenX, screenX);
        maxScreenX = Math.max(maxScreenX, screenX);
        minScreenY = Math.min(minScreenY, screenY);
        maxScreenY = Math.max(maxScreenY, screenY);

        if (y === min.y) {
          bottomScreenXSum += screenX;
          bottomCornerCount += 1;
        }
      }
    }
  }

  if (!Number.isFinite(maxScreenY)) {
    return null;
  }

  const screenX =
    bottomCornerCount > 0 ? bottomScreenXSum / bottomCornerCount : (minScreenX + maxScreenX) * 0.5;
  const screenY = maxScreenY;
  const projectedWidth = Math.max(0, maxScreenX - minScreenX);
  const width = Math.max(88, Math.min(220, projectedWidth * 0.54));
  const height = Math.max(34, Math.min(70, width * 0.28));

  return {
    screenX,
    screenY,
    width,
    height,
    physicalX: cssToPhysical(screenX),
    physicalY: cssToPhysical(screenY),
  };
}

function syncWindowToFootProjection(footProjection) {
  const unclampedWindowX = desktopWalkState.petDesktopX - footProjection.physicalX;
  const minWindowX = desktopWalkState.monitor.x;
  const maxWindowX =
    desktopWalkState.monitor.x + desktopWalkState.monitor.width - desktopWalkState.windowBounds.width;
  const minWindowY = desktopWalkState.monitor.y;
  const maxWindowY =
    desktopWalkState.monitor.y + desktopWalkState.monitor.height - desktopWalkState.windowBounds.height;
  const nextWindowX = Math.round(THREE.MathUtils.clamp(unclampedWindowX, minWindowX, maxWindowX));
  const nextWindowY = Math.round(THREE.MathUtils.clamp(desktopWalkState.windowY, minWindowY, maxWindowY));

  if (
    nextWindowX === desktopWalkState.lastWindowX
    && nextWindowY === desktopWalkState.lastWindowY
  ) {
    return;
  }

  desktopWalkState.lastWindowX = nextWindowX;
  desktopWalkState.lastWindowY = nextWindowY;
  invoke('set_position', { x: nextWindowX, y: nextWindowY }).catch((error) => {
    console.error('Failed to move window:', error);
  });
}

function normalizeModelPlacement() {
  if (!modelRoot || !modelRig) return;

  const box = new THREE.Box3().setFromObject(modelRoot);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());

  modelRoot.position.x -= center.x;
  modelRoot.position.y -= box.min.y;
  modelRoot.position.z -= center.z;
  modelRoot.position.y += 0.04;

  const alignedBox = new THREE.Box3().setFromObject(modelRoot);
  const alignedSize = alignedBox.getSize(new THREE.Vector3());
  const alignedCenter = alignedBox.getCenter(new THREE.Vector3());
  modelBoundsRadius = Math.max(alignedSize.x, alignedSize.y, alignedSize.z);
  modelBasePosition.set(0, 0, 0);
  applyRigPlacement();
  modelFocus.copy(alignedCenter);
  modelFocus.y = Math.max(alignedSize.y * 0.45, 0.65);
}

function pickInteraction() {
  const candidates = INTERACTIONS.filter((item) => getClip(item.name));
  if (candidates.length === 0) {
    return null;
  }
  return randomItem(candidates);
}

function triggerModelInteraction() {
  if (!isLoaded) return;
  if (isWalking) {
    stopWalking();
    playIdle();
    showStatus('散步暂停，回到待机');
    return;
  }
  const pick = pickInteraction();
  if (!pick) {
    playIdle();
    return;
  }
  showStatus(pick.status);
  playClip(pick.name, false, () => setTimeout(playIdle, pick.delay));
}

function clearPendingInteraction() {
  clearTimeout(pendingInteractionTimeout);
  pendingInteractionTimeout = null;
}

function scheduleModelInteraction() {
  clearPendingInteraction();
  pendingInteractionTimeout = setTimeout(() => {
    pendingInteractionTimeout = null;
    triggerModelInteraction();
  }, SINGLE_CLICK_DELAY);
}

function resetModelPoseFacingViewer() {
  clearPendingInteraction();
  stopWalking();
  facingRotationY = FRONT_FACING_Y;
  facingTargetRotationY = FRONT_FACING_Y;
  manualRotationY = 0;
  manualRotationX = 0;
  walkFramingOffsetX = 0;
  cameraDistanceScale = 1;
  applyRigPlacement();
  applyModelRotation();
  frameModel();
  updateGroundGlow();
  playIdle();
  showStatus('已经恢复到初始状态');
  reportPetState();
}

function resetPointerState() {
  if (pointerState.pointerId !== null && canvas.hasPointerCapture?.(pointerState.pointerId)) {
    canvas.releasePointerCapture(pointerState.pointerId);
  }
  pointerState.pointerId = null;
  pointerState.rotatingModel = false;
  pointerState.totalMovement = 0;
  pointerState.lastX = 0;
  pointerState.lastY = 0;
  canvas.style.cursor = '';
}

canvas.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || !isLoaded) return;

  if (getHits(e).length > 0) {
    if (isWalking) {
      stopWalking();
      playIdle();
    }
    pointerState.pointerId = e.pointerId;
    pointerState.rotatingModel = true;
    pointerState.totalMovement = 0;
    pointerState.lastX = e.clientX;
    pointerState.lastY = e.clientY;
    canvas.setPointerCapture?.(e.pointerId);
    canvas.style.cursor = 'grabbing';
    return;
  }

  invoke('start_drag');
});

canvas.addEventListener('pointermove', (e) => {
  if (pointerState.rotatingModel && e.pointerId === pointerState.pointerId) {
    const deltaX = e.clientX - pointerState.lastX;
    const deltaY = e.clientY - pointerState.lastY;
    pointerState.lastX = e.clientX;
    pointerState.lastY = e.clientY;
    pointerState.totalMovement += Math.abs(deltaX) + Math.abs(deltaY);
    manualRotationY += deltaX * ROTATE_SENSITIVITY;
    manualRotationX = THREE.MathUtils.clamp(
      manualRotationX + deltaY * TILT_SENSITIVITY,
      -TILT_LIMIT,
      TILT_LIMIT,
    );
    applyModelRotation();
    return;
  }

  if (!isLoaded) return;
  canvas.style.cursor = getHits(e).length > 0 ? 'grab' : '';
});

canvas.addEventListener('pointerup', (e) => {
  if (e.button !== 0 || e.pointerId !== pointerState.pointerId) return;

  const shouldTriggerInteraction = pointerState.rotatingModel
    && pointerState.totalMovement <= CLICK_MOVE_THRESHOLD;

  resetPointerState();

  if (shouldTriggerInteraction) {
    scheduleModelInteraction();
  }
});

canvas.addEventListener('pointercancel', resetPointerState);
canvas.addEventListener('pointerleave', () => {
  if (!pointerState.rotatingModel) {
    canvas.style.cursor = '';
  }
});

bodyEl.addEventListener('pointerenter', () => {
  setWindowHovered(true);
});

bodyEl.addEventListener('pointermove', () => {
  setWindowHovered(true);
});

bodyEl.addEventListener('pointerleave', () => {
  setWindowHovered(false);
});

window.addEventListener('blur', () => {
  setWindowHovered(false);
});

canvas.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  if (!isLoaded) return;
  resetModelPoseFacingViewer();
});

canvas.addEventListener('dblclick', (e) => {
  if (!isLoaded) return;
  if (getHits(e).length === 0) return;
  e.preventDefault();
  clearPendingInteraction();
  startWalking();
});

canvas.addEventListener('wheel', (e) => {
  if (!isLoaded) return;
  e.preventDefault();
  zoomCameraByDelta(e.deltaY);
}, { passive: false });

canvas.addEventListener('gesturestart', (e) => {
  if (!isLoaded) return;
  e.preventDefault();
  gestureZoomStartScale = cameraDistanceScale;
}, { passive: false });

canvas.addEventListener('gesturechange', (e) => {
  if (!isLoaded) return;
  e.preventDefault();
  const scale = Number.isFinite(e.scale) && e.scale > 0 ? e.scale : 1;
  setCameraZoomScale(gestureZoomStartScale / scale);
}, { passive: false });

canvas.addEventListener('gestureend', (e) => {
  if (!isLoaded) return;
  e.preventDefault();
}, { passive: false });

window.addEventListener('beforeunload', () => {
  delete window.__HUSKY_PET_CONTROL__;
});

let idleTimer = 0;
let idleInterval = randomBetween(5, 12);

function updateIdleVariety(delta) {
  if (!mixer || isWalking) return;
  const name = currentAction?._clip?.name ?? '';
  if (!CLIPS.idle.includes(name)) return;
  idleTimer += delta;
  if (idleTimer > idleInterval) {
    idleTimer = 0;
    idleInterval = randomBetween(5, 12);
    playIdle();
  }
}

document.getElementById('btn-quit').addEventListener('click', () => invoke('hide_window'));

const clock = new THREE.Clock();
function animate() {
  requestAnimationFrame(animate);
  const delta = clock.getDelta();
  if (mixer) mixer.update(delta);
  if (!isLoaded) {
    loadingMarker.rotation.y += delta * 1.2;
    loadingMarker.position.y = 0.9 + Math.sin(clock.elapsedTime * 2.4) * 0.08;
  }
  updateFacingRotation(delta);
  updateIdleVariety(delta);
  updateWalk(delta);
  updateGroundGlow();
  renderer.render(scene, camera);
}
animate();

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
  frameModel();
  updateGroundGlow();
});
