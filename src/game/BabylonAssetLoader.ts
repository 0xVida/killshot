import {
  AnimationGroup,
  AssetContainer,
  Matrix,
  Scene,
  SceneLoader,
  TransformNode,
  Vector3,
} from '@babylonjs/core';
import '@babylonjs/loaders/glTF';
import type { WeaponId } from '../shared/types';

export interface BabylonAssets {
  soldierContainer: AssetContainer;
  agentContainer: AssetContainer;
  skinContainers: AssetContainer[];
  fpArContainer: AssetContainer;
  weaponContainers: Record<WeaponId, AssetContainer>;
  animContainers: Record<string, AssetContainer>;
}

const GAME_MIXAMO_ANIMS = [
  'Rifle_Aiming_Idle',
  'Idle_Aiming',
  'Idle_Crouching',
  'Idle_Crouching_Aiming',
  'Crouch_Walking',
  'Firing_Rifle',
  'Run_Forward',
  'Backwards_Rifle_Run',
  'Strafe_Left',
  'Strafe_Right',
  'Rifle_Jump',
  'Reload',
  'Reloading',
  'Hit_Reaction',
  'Hit_Reaction_1',
  'Reaction',
  'Standing_Death_Forward_01',
  'Death_From_Front_Headshot',
  'Death',
  'Crouch_Death',
] as const;

let cachedPromise: Promise<BabylonAssets> | null = null;

async function loadContainer(
  rootUrl: string,
  file: string,
  scene: Scene,
): Promise<AssetContainer> {
  try {
    return await SceneLoader.LoadAssetContainerAsync(rootUrl, file, scene);
  } catch (err) {
    console.error(`[BabylonAssetLoader] Failed to load "${rootUrl}${file}":`, err);
    throw err;
  }
}

export function loadBabylonAssets(scene: Scene): Promise<BabylonAssets> {
  if (cachedPromise) return cachedPromise;

  cachedPromise = (async () => {
    const [
      skin2Container,
      skin3Container,
      skin4Container,
      skin5Container,
      fpArContainer,
      arContainer,
      sniperContainer,
      ...animEntries
    ] = await Promise.all([
      loadContainer('/assets/models/mixamo/', 'mixamo_2.glb', scene),
      loadContainer('/assets/models/mixamo/', 'mixamo_3.glb', scene),
      loadContainer('/assets/models/mixamo/', 'mixamo_4.glb', scene),
      loadContainer('/assets/models/mixamo/', 'mixamo_5.glb', scene),
      loadContainer('/assets/models/weapons/', 'tactical_ar.glb', scene),
      loadContainer('/assets/models/weapons/', 'assault_rifle.glb', scene),
      loadContainer('/assets/models/weapons/', 'sniper_rifle.glb', scene),
      ...GAME_MIXAMO_ANIMS.map(async (name) => ({
        name,
        container: await loadContainer('/assets/models/mixamo/anims/', `${name}.glb`, scene),
      })),
    ]);

    const animContainers: Record<string, AssetContainer> = {};
    for (const entry of animEntries) {
      if (entry.container.animationGroups.length === 0) {
        console.warn(`[BabylonAssetLoader] Animation "${entry.name}.glb" has no animationGroups`);
      }
      animContainers[entry.name] = entry.container;
    }

    return {
      soldierContainer: skin2Container,
      agentContainer: skin4Container,
      skinContainers: [skin2Container, skin3Container, skin4Container, skin5Container],
      fpArContainer,
      weaponContainers: {
        ar: arContainer,
        sniper: sniperContainer,
      },
      animContainers,
    };
  })().catch((err) => {
    cachedPromise = null;
    console.error('[BabylonAssetLoader] loadBabylonAssets failed:', err);
    throw err;
  });

  return cachedPromise;
}

export function resetAssetCache() {
  cachedPromise = null;
}

export function instantiateOperator(
  assets: BabylonAssets,
  isBot: boolean,
  prefix: string,
  skinIndex?: number,
): {
  root: TransformNode;
  handRight: TransformNode | null;
  invScale: number;
  animations: Record<string, AnimationGroup>;
} {
  const container =
    skinIndex !== undefined && assets.skinContainers.length > 0
      ? assets.skinContainers[Math.abs(skinIndex) % assets.skinContainers.length]
      : isBot
        ? assets.soldierContainer
        : assets.agentContainer;
  const scene = container.scene;

  const instance = container.instantiateModelsToScene((name) => `${prefix}_${name}`, false);
  const root = new TransformNode(`${prefix}_root`, scene);
  const nodeMap = new Map<string, TransformNode>();

  let minY = Infinity;
  let maxY = -Infinity;
  for (const r of instance.rootNodes) {
    r.parent = root;
  }

  for (const m of root.getChildMeshes()) {
    m.computeWorldMatrix(true);
    const b = m.getBoundingInfo().boundingBox;
    minY = Math.min(minY, b.minimumWorld.y);
    maxY = Math.max(maxY, b.maximumWorld.y);
  }
  const height = maxY - minY;
  const scaleFactor = height > 10 ? 1.8 / height : 1;
  root.scaling.setAll(scaleFactor);

  for (const n of root.getChildTransformNodes(false)) {
    const cleanName = n.name.startsWith(`${prefix}_`) ? n.name.slice(prefix.length + 1) : n.name;
    nodeMap.set(cleanName, n);
  }
  for (const skel of instance.skeletons) {
    for (const bone of skel.bones) {
      const tn = bone.getTransformNode();
      if (tn) {
        const cleanName = bone.name.startsWith(`${prefix}_`)
          ? bone.name.slice(prefix.length + 1)
          : bone.name;
        nodeMap.set(cleanName, tn);
      }
    }
  }

  const animations: Record<string, AnimationGroup> = {};
  for (const [animName, animContainer] of Object.entries(assets.animContainers)) {
    const src = animContainer.animationGroups[0];
    if (!src) continue;
    const cloned = src.clone(`${prefix}_${animName}`, (oldTarget) => {
      if (!oldTarget || typeof oldTarget.name !== 'string') return oldTarget;
      return nodeMap.get(oldTarget.name) ?? oldTarget;
    });

    // Convert root-motion clips to In-Place by locking horizontal X/Z on Hips position keys
    for (const ta of cloned.targetedAnimations) {
      const targetName = (ta.target as TransformNode | undefined)?.name ?? '';
      if (targetName.endsWith('mixamorig:Hips') && ta.animation.targetProperty === 'position') {
        const keys = ta.animation.getKeys();
        if (keys.length > 0) {
          const baseV = keys[0].value as Vector3;
          ta.animation.setKeys(
            keys.map((k) => ({
              frame: k.frame,
              value: new Vector3(baseV.x, (k.value as Vector3).y, baseV.z),
            })),
          );
        }
      }
    }

    animations[animName] = cloned;
  }

  const handRight = nodeMap.get('mixamorig:RightHand') ?? null;
  return { root, handRight, invScale: 1 / scaleFactor, animations };
}

export function instantiateWeaponFromContainer(
  container: AssetContainer,
  targetLen: number,
  prefix: string,
  scene: Scene,
): TransformNode {
  const instance = container.instantiateModelsToScene((name) => `${prefix}_${name}`, false);

  const wrapper = new TransformNode(`${prefix}_wrapper`, scene);
  const inner = new TransformNode(`${prefix}_inner`, scene);
  inner.parent = wrapper;

  for (const r of instance.rootNodes) {
    r.parent = inner;
  }

  inner.computeWorldMatrix(true);
  let min = new Vector3(Infinity, Infinity, Infinity);
  let max = new Vector3(-Infinity, -Infinity, -Infinity);
  let hasBounds = false;

  for (const m of inner.getChildMeshes()) {
    if (m.getTotalVertices() === 0) continue;
    m.computeWorldMatrix(true);
    const bounds = m.getBoundingInfo().boundingBox;
    min = Vector3.Minimize(min, bounds.minimumWorld);
    max = Vector3.Maximize(max, bounds.maximumWorld);
    hasBounds = true;
  }

  if (hasBounds) {
    const size = max.subtract(min);
    const maxDim = Math.max(size.x, size.y, size.z) || 1;
    const safeLen = Number.isFinite(targetLen) && targetLen > 0 ? targetLen : 1;
    const scale = safeLen / maxDim;
    const center = min.add(max).scale(0.5);

    inner.scaling.setAll(scale);
    inner.position.copyFrom(center.scale(-scale));
  }
  wrapper.rotation.y = -Math.PI / 2;

  const finalNode = new TransformNode(`${prefix}_weapon`, scene);
  wrapper.parent = finalNode;
  finalNode.setPivotMatrix(Matrix.Identity());
  return finalNode;
}

export function instantiateWeapon(
  assets: BabylonAssets,
  weaponId: WeaponId,
  prefix: string,
  scene: Scene,
  targetLenOverride?: number,
): TransformNode {
  const targetLen = targetLenOverride ?? (weaponId === 'sniper' ? 0.96 : 0.68);
  return instantiateWeaponFromContainer(assets.weaponContainers[weaponId], targetLen, `${prefix}_${weaponId}`, scene);
}
