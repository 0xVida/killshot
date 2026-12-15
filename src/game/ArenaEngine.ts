import {
  AbstractMesh,
  AnimationGroup,
  Axis,
  Color3,
  Color4,
  DefaultRenderingPipeline,
  DirectionalLight,
  DynamicTexture,
  Engine,
  GlowLayer,
  HemisphericLight,
  ImageProcessingConfiguration,
  Mesh,
  MeshBuilder,
  PBRMaterial,
  PointLight,
  Quaternion,
  Ray,
  Scene,
  SceneLoader,
  ShadowGenerator,
  Space,
  StandardMaterial,
  Texture,
  TransformNode,
  UniversalCamera,
  Vector2,
  Vector3,
} from '@babylonjs/core';
import '@babylonjs/loaders/OBJ';
import {
  ACTIVE_MAP,
  ARENA_BOXES,
  ARENA_HALF_SIZE,
  getFloorElevation,
  PLAYER_EYE_HEIGHT,
  PLAYER_HEIGHT,
  PLAYER_RADIUS,
} from '../shared/map';
import { WEAPONS } from '../shared/weapons';
import type { PlayerState, Vec3, WeaponId } from '../shared/types';
import {
  instantiateOperator,
  instantiateWeapon,
  instantiateWeaponFromContainer,
  loadBabylonAssets,
  resetAssetCache,
  type BabylonAssets,
} from './BabylonAssetLoader';
import { soundFX, type FootstepSurface } from './sound';

export interface EngineCallbacks {
  onStateSync: (pos: Vec3, yaw: number, pitch: number, weapon: WeaponId) => void;
  onShoot: (origin: Vec3, direction: Vec3, weapon: WeaponId) => void;
  onAmmoChange: (ammo: number, maxAmmo: number, reloading: boolean, weapon: WeaponId) => void;
  onPointerLockChange: (locked: boolean) => void;
  onAdsChange: (ads: boolean) => void;
  onCrouchChange?: (crouched: boolean) => void;
  onLoadingChange?: (loading: boolean) => void;
}

interface RemoteAvatar {
  root: TransformNode;
  hpBar: Mesh;
  targetPos: Vector3;
  animations: Record<string, AnimationGroup>;
  currentAnim?: string;
  oneShotUntil: number;
  lastMovedAt: number;
  wasAlive: boolean;
  isBot: boolean;
  skinIndex?: number;
  weapon?: WeaponId;
  stance?: 'stand' | 'crouch' | 'sprint' | 'reload';
  prevHp: number;
  stepDistAcc: number;
}

interface Spark {
  mesh: Mesh;
  vel: Vector3;
  expiresAt: number;
}

export class ArenaEngine {
  private container: HTMLElement;
  private callbacks: EngineCallbacks;
  private canvas: HTMLCanvasElement;
  private engine: Engine;
  private scene: Scene;
  private camera: UniversalCamera;
  private shadowGen!: ShadowGenerator;
  private boxMeshes = new Map<string, Mesh>();

  private weaponRoot: TransformNode;
  private arModel: TransformNode;
  private sniperModel: TransformNode;
  private fpArms: TransformNode;
  private fpMixamoRoot: TransformNode | null = null;
  private fpMixamoAnims: Record<string, AnimationGroup> = {};
  private fpMixamoGun: TransformNode | null = null;
  private muzzleFlash: Mesh;
  private muzzleLight: PointLight;
  private visualY = 0;
  private landingDip = 0;
  private wallTuck = 0;
  private assetsReady = false;
  private readyPhases = 0;
  private touchMove = new Vector2(0, 0);
  private touchJumpUntil = 0;
  private readonly isMobile: boolean;
  private sharedSparkMat: StandardMaterial | null = null;
  private crosshairEl: HTMLElement | null = null;
  private lastCrosshairKickPx = 0;
  private frameCounter = 0;
  private lastWallDist = 1.15;
  private fpMeshSet = new Set<Mesh>();
  private readonly _fwd = new Vector3();
  private readonly _right = new Vector3();
  private readonly _wishDir = new Vector3();
  private introMode: 'lobby' | 'briefing' | null = 'lobby';
  private matchEnded = false;
  private introModeInitialized = false;
  private introStartedAt = performance.now();
  private lobbyGroup: TransformNode | null = null;
  private lobbyAnimations: AnimationGroup[] = [];
  private lobbySkinIndex = 0;
  private lobbyWeapon: WeaponId = 'ar';
  private lobbyRimLight: PointLight | null = null;
  private lobbyPatrolRunner: TransformNode | null = null;
  private lobbyHiddenMeshes: AbstractMesh[] = [];
  private dynScale = 1.0;
  private readonly frameRing = new Float32Array(30);
  private frameRingIdx = 0;
  private frameRingCount = 0;
  private frameRingSum = 0;
  private goodFrameStreak = 0;
  private lastDynChangeAt = 0;
  private dynWarmup = 45;
  private bulletHoles: Array<{ mesh: Mesh; expiresAt: number }> = [];
  private ladderZones: Array<{
    minX: number;
    maxX: number;
    minZ: number;
    maxZ: number;
    baseX: number;
    topX: number;
    topY: number;
  }> = [];

  private assets: BabylonAssets | null = null;
  private remoteAvatars = new Map<string, RemoteAvatar>();
  private tracers: Array<{ mesh: Mesh; expiresAt: number }> = [];
  private sparks: Spark[] = [];
  private movableProps: Array<{
    node: TransformNode;
    vel: Vector3;
    angVel: Vector3;
    floorY: number;
    halfH: number;
  }> = [];
  private solidPropBounds: Array<{
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
    minZ: number;
    maxZ: number;
  }> = [];
  private disabledBoxIds = new Set<string>();
  private reactProps: Array<{
    root: TransformNode;
    hp: number;
    maxHp: number;
    kind: 'car' | 'furniture';
    basePos: Vector3;
    baseRot: Vector3;
    shakeVel: Vector2;
    boxId?: string;
    boundIdx?: number;
    floorY: number;
    halfExtents: Vector3;
    destroyed: boolean;
    smokeAt: number;
  }> = [];
  private fireballs: Array<{
    mesh: Mesh;
    mat: StandardMaterial;
    expiresAt: number;
    maxLife: number;
    startScale: number;
    endScale: number;
  }> = [];
  private bulletHoleMat: PBRMaterial | null = null;
  private woodBulletHoleMat: PBRMaterial | null = null;
  private softBulletHoleMat: PBRMaterial | null = null;
  private woodChipMats: PBRMaterial[] = [];
  private sawdustPuffs: Array<{ mesh: Mesh; vel: Vector3; rotVel: Vector3; mat: PBRMaterial; expiresAt: number; maxLife: number }> = [];
  private streetRat: {
    root: TransformNode;
    state: 'wait' | 'run' | 'dead';
    vel: Vector3;
    targetX: number;
    targetZ: number;
    nextRunAt: number;
  } | null = null;
  private waterTex: DynamicTexture | null = null;
  private swimmingFish: Array<{
    node: TransformNode;
    baseX: number;
    baseZ: number;
    speed: number;
    range: number;
    phase: number;
  }> = [];

  private keys = new Set<string>();
  private mouseDown = false;
  private ads = false;
  private locked = false;

  private position = new Vector3(0, 0, 27);
  private velocityXZ = new Vector2(0, 0);
  private velocityY = 0;
  private grounded = true;
  private crouched = false;
  private slideUntil = 0;
  private eyeHeight = PLAYER_EYE_HEIGHT;
  private yaw = 0;
  private pitch = 0;
  private targetYaw = 0;
  private targetPitch = 0;
  private swayX = 0;
  private swayY = 0;
  private cameraRoll = 0;
  private alive = true;
  private hasInitialServerSpawn = false;

  private weapon: WeaponId = 'ar';
  private ammo: Record<WeaponId, number> = {
    ar: WEAPONS.ar.maxAmmo,
    sniper: WEAPONS.sniper.maxAmmo,
  };
  private reloading = false;
  private lastShotAt = 0;
  private lastSyncAt = 0;
  private recoilOffset = 0;
  private glowLayer: GlowLayer | null = null;
  private sprintBlend = 0;
  private shotRollKick = 0;
  private bobPhase = 0;
  private stepDistAcc = 0;
  private reloadStartAt = 0;
  private reloadDurationMs = 1850;
  private reloadMagDropped = false;
  private reloadTimerId: number | null = null;
  private magMat: PBRMaterial | null = null;
  private adsBlend = 0;
  private muzzleOffAt = 0;
  private lastFrameAt = performance.now();
  private disposed = false;

  constructor(container: HTMLElement, callbacks: EngineCallbacks) {
    this.container = container;
    this.callbacks = callbacks;

    this.canvas = document.createElement('canvas');
    this.canvas.style.width = '100%';
    this.canvas.style.height = '100%';
    this.canvas.style.display = 'block';
    container.appendChild(this.canvas);

    this.isMobile =
      typeof window !== 'undefined' &&
      (/Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) ||
        window.matchMedia?.('(pointer: coarse)').matches);

    this.engine = new Engine(this.canvas, !this.isMobile, { preserveDrawingBuffer: false, stencil: false });
    if (this.isMobile) {
      this.dynScale = 0.8;
      this.applyRenderScale();
    }
    this.scene = new Scene(this.engine);
    this.scene.skipPointerMovePicking = true;
    this.scene.useRightHandedSystem = true;
    this.scene.clearColor = new Color4(0.74, 0.78, 0.82, 1);
    this.scene.fogMode = Scene.FOGMODE_LINEAR;
    this.scene.fogColor = new Color3(0.74, 0.78, 0.82);
    this.scene.fogStart = 42;
    this.scene.fogEnd = 120;

    this.camera = new UniversalCamera('fpsCam', new Vector3(0, PLAYER_EYE_HEIGHT, 27), this.scene);
    this.camera.minZ = 0.08;
    this.camera.maxZ = 400;
    this.camera.fov = (75 * Math.PI) / 180;

    this.setupEnvironmentAndPostProcess();
    this.buildArena();

    this.weaponRoot = new TransformNode('weaponRoot', this.scene);
    this.weaponRoot.setEnabled(false);
    this.weaponRoot.parent = this.camera;

    this.arModel = this.buildFallbackGun(false);
    this.arModel.parent = this.weaponRoot;
    this.sniperModel = this.buildFallbackGun(true);
    this.sniperModel.parent = this.weaponRoot;
    this.sniperModel.setEnabled(false);

    this.fpArms = this.buildFirstPersonArms();
    this.fpArms.parent = this.weaponRoot;

    this.muzzleFlash = MeshBuilder.CreateSphere('muzzleFlash', { diameter: 0.12 }, this.scene);
    const flashMat = new StandardMaterial('flashMat', this.scene);
    flashMat.emissiveColor = new Color3(1, 0.82, 0.25);
    flashMat.disableLighting = true;
    this.muzzleFlash.material = flashMat;
    this.muzzleFlash.parent = this.weaponRoot;
    this.muzzleFlash.position.set(0, 0.03, -0.52);
    this.muzzleFlash.setEnabled(false);

    this.muzzleLight = new PointLight('muzzleLight', new Vector3(0, 0.05, -0.6), this.scene);
    this.muzzleLight.parent = this.weaponRoot;
    this.muzzleLight.diffuse = new Color3(1, 0.78, 0.3);
    this.muzzleLight.intensity = 0;
    this.muzzleLight.range = 8;

    this.initAssets();
    if (typeof window !== 'undefined' && window.location.search.includes('autodeploy')) {
      this.locked = true;
    }
    this.bindEvents();
    this.emitAmmo();

    this.engine.runRenderLoop(this.loop);
  }

  private setupEnvironmentAndPostProcess() {
    this.scene.createDefaultEnvironment({
      createSkybox: false,
      createGround: false,
    });

    const useSunflowers = typeof window !== 'undefined' && window.location.search.includes('sky=sunflowers');
    const skyFile = useSunflowers ? 'sunflowers_puresky.jpg' : 'kloppenheim_puresky.jpg';
    const skyDome = MeshBuilder.CreateSphere(
      'skyDome',
      { diameter: 260, segments: 32, sideOrientation: Mesh.BACKSIDE },
      this.scene,
    );
    skyDome.isPickable = false;
    skyDome.infiniteDistance = true;
    const skyMat = new StandardMaterial('skyDomeMat', this.scene);
    skyMat.disableLighting = true;
    skyMat.fogEnabled = false;
    skyMat.backFaceCulling = false;
    const skyTex = new Texture(`/assets/sky/${skyFile}`, this.scene, true, false);
    skyTex.vScale = -1;
    skyMat.emissiveTexture = skyTex;
    skyDome.material = skyMat;

    const hemi = new HemisphericLight('hemi', new Vector3(0, 1, 0), this.scene);
    hemi.intensity = this.isMobile ? 1.08 : 0.85;
    hemi.diffuse = new Color3(0.96, 0.95, 0.92);
    hemi.groundColor = this.isMobile ? new Color3(0.56, 0.48, 0.38) : new Color3(0.48, 0.40, 0.30);

    const sun = new DirectionalLight('sun', new Vector3(-0.45, -1, -0.35).normalize(), this.scene);
    sun.position = new Vector3(26, 42, 22);
    sun.intensity = 1.28;
    sun.diffuse = new Color3(1, 0.95, 0.86);

    this.shadowGen = new ShadowGenerator(this.isMobile ? 1024 : 2048, sun);
    this.shadowGen.usePercentageCloserFiltering = !this.isMobile;
    if (this.isMobile) {
      const sm = this.shadowGen.getShadowMap();
      if (sm) sm.refreshRate = 3;
    }

    if (this.isMobile) {
      const ip = this.scene.imageProcessingConfiguration;
      ip.toneMappingEnabled = true;
      ip.toneMappingType = ImageProcessingConfiguration.TONEMAPPING_ACES;
      ip.contrast = 1.08;
      ip.exposure = 1.04;
    } else {
      const glow = new GlowLayer('glow', this.scene, { blurKernelSize: 24 });
      glow.intensity = 0.45;
      this.glowLayer = glow;

      const pipeline = new DefaultRenderingPipeline('defaultPipeline', true, this.scene, [this.camera]);
      pipeline.fxaaEnabled = true;
      pipeline.bloomEnabled = true;
      pipeline.bloomThreshold = 0.94;
      pipeline.bloomWeight = 0.14;
      pipeline.bloomKernel = 32;
      pipeline.imageProcessingEnabled = true;
      pipeline.imageProcessing.toneMappingEnabled = true;
      pipeline.imageProcessing.toneMappingType = ImageProcessingConfiguration.TONEMAPPING_ACES;
      pipeline.imageProcessing.contrast = 1.08;
      pipeline.imageProcessing.exposure = 1.0;
    }
  }

  private markPhaseReady() {
    this.readyPhases += 1;
    if (
      this.readyPhases >= 2 &&
      !this.assetsReady &&
      this.assets !== null &&
      this.fpMixamoRoot !== null &&
      this.fpMixamoGun !== null
    ) {
      this.assetsReady = true;
      // Freeze static world matrices so Babylon skips per-frame matrix & bounding checks on static geometry
      for (const m of this.scene.meshes) {
        if (
          m.parent === this.camera ||
          m.parent === this.weaponRoot ||
          m.parent === this.fpMixamoRoot ||
          m.metadata?.movableIndex !== undefined ||
          m.metadata?.isRat ||
          m.metadata?.reactId !== undefined
        ) {
          continue;
        }
        const n = m.name;
        if (
          n.startsWith('op_') || n.startsWith('fp_') || n === 'muzzleFlash' ||
          n === 'tracer' || n === 'spark' || n.startsWith('dt_fish_') ||
          n.startsWith('rat_') || n.startsWith('bullet_hole_') || n.startsWith('wood_chip_')
        ) {
          continue;
        }
        m.freezeWorldMatrix();
      }
      this.callbacks.onLoadingChange?.(false);
    }
  }

  private initAssets() {
    this.callbacks.onLoadingChange?.(true);
    void loadBabylonAssets(this.scene)
      .then((loaded) => {
        if (this.disposed) return;
        this.assets = loaded;

        // Upgrade 1st-person viewmodel to real Mixamo soldier arms + gloved hands holding the GLB weapon
        this.arModel.setEnabled(false);
        this.sniperModel.setEnabled(false);
        this.fpArms.setEnabled(false);

        const fpOp = instantiateOperator(loaded, true, 'fp_local');
        fpOp.root.parent = this.camera;
        fpOp.root.position.set(0.010, -1.635, 0.32);
        fpOp.root.rotation.y = Math.PI; // Face forward (-Z) in RH camera

        const vmLight = new PointLight('fp_vm_light', new Vector3(0.24, 0.34, -0.12), this.scene);
        vmLight.parent = this.camera;
        vmLight.intensity = 0.28;
        vmLight.range = 2.0;
        vmLight.diffuse = new Color3(1.0, 0.96, 0.90);
        vmLight.includedOnlyMeshes = fpOp.root.getChildMeshes();

        let vmRim: PointLight | null = null;
        if (!this.isMobile) {
          vmRim = new PointLight('fp_vm_rim', new Vector3(-0.26, 0.18, -0.25), this.scene);
          vmRim.parent = this.camera;
          vmRim.intensity = 0.25;
          vmRim.range = 2.0;
          vmRim.diffuse = new Color3(0.80, 0.88, 1.0);
          vmRim.includedOnlyMeshes = fpOp.root.getChildMeshes();
        }

        const fpFingerNodes: TransformNode[] = [];
        let fpLeftArm: TransformNode | null = null;
        let fpLeftForeArm: TransformNode | null = null;
        for (const tn of fpOp.root.getChildTransformNodes(false)) {
          if (
            tn.name.endsWith('mixamorig:Head') ||
            tn.name.endsWith('mixamorig:Neck') ||
            /mixamorig:RightHand(Thumb|Index|Middle|Ring|Pinky)1$/.test(tn.name) ||
            /mixamorig:LeftHand(Index|Middle|Ring|Pinky)2$/.test(tn.name)
          ) {
            tn.scaling.setAll(0.0001);
          } else if (tn.name.endsWith('mixamorig:LeftArm')) {
            fpLeftArm = tn;
          } else if (tn.name.endsWith('mixamorig:LeftForeArm')) {
            fpLeftForeArm = tn;
          } else if (/mixamorig:LeftHand(Index|Middle|Ring|Pinky)1$/.test(tn.name)) {
            fpFingerNodes.push(tn);
          }
        }
        if (fpFingerNodes.length > 0 || fpLeftArm || fpLeftForeArm) {
          const curlQ = Quaternion.RotationAxis(Axis.X, 0.65);
          const armPullBackQ = Quaternion.RotationYawPitchRoll(-0.13, 0.19, -0.04);
          const foreArmBendQ = Quaternion.RotationAxis(Axis.Z, -0.16);
          this.scene.onAfterAnimationsObservable.add(() => {
            if (fpLeftArm?.rotationQuaternion) {
              fpLeftArm.rotationQuaternion.multiplyInPlace(armPullBackQ);
            }
            if (fpLeftForeArm?.rotationQuaternion) {
              fpLeftForeArm.rotationQuaternion.multiplyInPlace(foreArmBendQ);
            }
            for (const fn of fpFingerNodes) {
              if (fn.rotationQuaternion) {
                fn.rotationQuaternion.multiplyInPlace(curlQ);
              }
            }
          });
        }

        this.fpMixamoRoot = fpOp.root;
        this.fpMixamoAnims = fpOp.animations;
        const fpPose = this.getFpGunPose(this.weapon);
        this.fpMixamoGun =
          this.weapon === 'ar'
            ? instantiateWeaponFromContainer(loaded.fpArContainer, fpPose.scale, 'fp_mix_ar', this.scene)
            : instantiateWeapon(loaded, this.weapon, 'fp_mix', this.scene, fpPose.scale);
        this.tintRifleNeutral(this.fpMixamoGun);
        this.fpMixamoGun.parent = this.camera;
        this.fpMixamoGun.rotation.set(fpPose.rotX, fpPose.baseRotY, 0);
        this.fpMixamoGun.position.set(fpPose.posX, fpPose.posY, fpPose.posZ);
        if (this.introMode !== null) {
          this.fpMixamoRoot?.setEnabled(false);
          this.fpMixamoGun.setEnabled(false);
        }
        const vmMeshes = [...fpOp.root.getChildMeshes(), ...this.fpMixamoGun.getChildMeshes()];
        vmLight.includedOnlyMeshes = vmMeshes;
        if (vmRim) vmRim.includedOnlyMeshes = vmMeshes;
        this.fpMeshSet.clear();
        for (const m of vmMeshes) this.fpMeshSet.add(m as Mesh);
        for (const m of this.weaponRoot.getChildMeshes()) this.fpMeshSet.add(m as Mesh);
        const idleAnim = this.fpMixamoAnims['Rifle_Aiming_Idle'];
        if (idleAnim) {
          idleAnim.start(true);
          idleAnim.speedRatio = 0; // Hold steady idle pose so left arm never bobs into the handguard
        }

        for (const [id, avatar] of this.remoteAvatars.entries()) {
          const pos = avatar.root.position.clone();
          const rotY = avatar.root.rotation.y;
          const wasAlive = avatar.wasAlive;
          const isBot = avatar.isBot;
          const skinIndex = avatar.skinIndex;
          const weapon = avatar.weapon;
          avatar.root.dispose();

          const upgraded = this.createOperatorAvatar(isBot, id, skinIndex, weapon);
          upgraded.targetPos.copyFrom(avatar.targetPos);
          upgraded.root.position.copyFrom(pos);
          upgraded.root.rotation.y = rotY;
          upgraded.wasAlive = wasAlive;
          this.remoteAvatars.set(id, upgraded);
        }
        this.buildLobbyStage();
        if (this.introMode === 'lobby') {
          this.setLobbySceneCulling(true);
        }
        // Pre-tick animations and render 1 frame while loading overlay is still up so zero T-pose ever shows
        this.scene.render();
        this.markPhaseReady();
      })
      .catch((err) => {
        console.error('Failed to load Babylon assets:', err);
      });
  }

  public dispose() {
    this.disposed = true;
    this.engine.stopRenderLoop(this.loop);
    window.removeEventListener('resize', this.onResize);
    window.removeEventListener('orientationchange', this.onOrientationResize);
    window.visualViewport?.removeEventListener('resize', this.onResize);
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    document.removeEventListener('pointerlockchange', this.onPointerLockChange);
    document.removeEventListener('mousemove', this.onMouseMove);
    window.removeEventListener('mousedown', this.onMouseDown);
    window.removeEventListener('mouseup', this.onMouseUp);
    window.removeEventListener('contextmenu', this.onContextMenu);
    resetAssetCache();
    this.disposeLobbyAnimations();
    this.scene.dispose();
    this.engine.dispose();
    if (this.canvas.parentNode === this.container) {
      this.container.removeChild(this.canvas);
    }
  }

  public setLobbyLoadout(skinIndex: number, weapon: WeaponId): void {
    const normalizedSkin = ((Math.floor(skinIndex) % 4) + 4) % 4;
    if (this.lobbySkinIndex === normalizedSkin && this.lobbyWeapon === weapon && this.lobbyGroup) {
      return;
    }
    this.lobbySkinIndex = normalizedSkin;
    this.lobbyWeapon = weapon;
    if (this.assets && !this.disposed) {
      this.buildLobbyStage();
    }
  }

  private disposeLobbyAnimations(): void {
    for (const anim of this.lobbyAnimations) {
      anim.stop();
      anim.dispose();
    }
    this.lobbyAnimations = [];
  }

  private buildLobbyStage(): void {
    if (!this.assets || this.disposed) return;

    this.lobbyPatrolRunner = null;
    this.disposeLobbyAnimations();
    if (this.lobbyRimLight) {
      this.lobbyRimLight.dispose();
      this.lobbyRimLight = null;
    }
    if (this.lobbyGroup) {
      this.lobbyGroup.dispose();
      this.lobbyGroup = null;
    }

    const group = new TransformNode('lobby_stage', this.scene);

    // Hero operator staged center-right on Main Avenue
    const hero = instantiateOperator(this.assets, false, 'lobby_hero', this.lobbySkinIndex);
    this.lobbyAnimations.push(...Object.values(hero.animations));
    hero.root.parent = group;
    hero.root.position.set(0.4, 0, -20.5);
    hero.root.rotation.y = Math.PI - 0.18;
    for (const m of hero.root.getChildMeshes()) {
      this.shadowGen.addShadowCaster(m);
    }
    const heroIdle = hero.animations['Rifle_Aiming_Idle'];
    if (heroIdle) {
      heroIdle.start(true);
      heroIdle.goToFrame(heroIdle.from);
    }

    if (hero.handRight) {
      const gunScale = (this.lobbyWeapon === 'sniper' ? 1.40 : 0.68) * hero.invScale;
      const gun = instantiateWeapon(this.assets, this.lobbyWeapon, 'lobby_hero_gun', this.scene, gunScale);
      gun.parent = hero.handRight;
      gun.rotation.set(-Math.PI / 2, 0, -Math.PI / 2);
      const gunYOffset = this.lobbyWeapon === 'sniper' ? 0.21 : 0.18;
      gun.position.set(0, gunYOffset * hero.invScale, 0.04 * hero.invScale);
      for (const m of gun.getChildMeshes()) {
        this.shadowGen.addShadowCaster(m);
      }
    }

    // Warm amber rim light behind the lobby hero operator
    const rim = new PointLight('lobby_rim_light', new Vector3(-0.35, 2.05, -19.1), this.scene);
    rim.parent = group;
    rim.intensity = 1.85;
    rim.range = 6.5;
    rim.diffuse = new Color3(1.0, 0.68, 0.28);
    rim.specular = new Color3(1.0, 0.72, 0.35);
    rim.includedOnlyMeshes = hero.root.getChildMeshes();
    this.lobbyRimLight = rim;

    // Background patrol 1: crouching/aiming further down Main Avenue
    const patrol1Skin = (this.lobbySkinIndex + 1) % 4;
    const patrol1 = instantiateOperator(this.assets, false, 'lobby_patrol_1', patrol1Skin);
    this.lobbyAnimations.push(...Object.values(patrol1.animations));
    patrol1.root.parent = group;
    patrol1.root.position.set(-3.2, 0, -2.5);
    patrol1.root.rotation.y = Math.PI - 0.35;
    for (const m of patrol1.root.getChildMeshes()) {
      this.shadowGen.addShadowCaster(m);
    }
    if (patrol1.handRight) {
      const gun1 = instantiateWeapon(this.assets, 'ar', 'lobby_patrol_1_gun', this.scene, 0.68 * patrol1.invScale);
      gun1.parent = patrol1.handRight;
      gun1.rotation.set(-Math.PI / 2, 0, -Math.PI / 2);
      gun1.position.set(0, 0.18 * patrol1.invScale, 0.04 * patrol1.invScale);
      for (const m of gun1.getChildMeshes()) {
        this.shadowGen.addShadowCaster(m);
      }
    }
    const p1Idle = patrol1.animations['Idle_Crouching_Aiming'];
    if (p1Idle) {
      p1Idle.start(true);
      p1Idle.goToFrame(p1Idle.from);
    }

    // Background patrol 2: running/patrolling back and forth down Main Avenue
    const patrol2Skin = (this.lobbySkinIndex + 2) % 4;
    const patrol2 = instantiateOperator(this.assets, false, 'lobby_patrol_2', patrol2Skin);
    this.lobbyAnimations.push(...Object.values(patrol2.animations));
    patrol2.root.parent = group;
    patrol2.root.position.set(2.6, 0, 5.5);
    patrol2.root.rotation.y = 0;
    for (const m of patrol2.root.getChildMeshes()) {
      this.shadowGen.addShadowCaster(m);
    }
    if (patrol2.handRight) {
      const gun2 = instantiateWeapon(this.assets, 'ar', 'lobby_patrol_2_gun', this.scene, 0.68 * patrol2.invScale);
      gun2.parent = patrol2.handRight;
      gun2.rotation.set(-Math.PI / 2, 0, -Math.PI / 2);
      gun2.position.set(0, 0.18 * patrol2.invScale, 0.04 * patrol2.invScale);
      for (const m of gun2.getChildMeshes()) {
        this.shadowGen.addShadowCaster(m);
      }
    }
    const runAnim = patrol2.animations['Run_Forward'];
    if (runAnim) {
      runAnim.start(true);
      runAnim.speedRatio = 0.72;
    }
    this.lobbyPatrolRunner = patrol2.root;

    group.setEnabled(this.introMode === 'lobby');
    this.lobbyGroup = group;
  }

  private setLobbySceneCulling(hideDistant: boolean): void {
    if (hideDistant) {
      if (this.lobbyHiddenMeshes.length > 0) return;
      for (const m of this.scene.meshes) {
        if (
          !m.isEnabled(false) ||
          m.name === 'skyDome' ||
          m.name.startsWith('lobby_') ||
          m.name.startsWith('op_') ||
          m.name.startsWith('fp_') ||
          m.parent === this.camera ||
          m.parent === this.weaponRoot ||
          m.parent === this.fpMixamoRoot ||
          m.parent === this.fpMixamoGun ||
          m.parent === this.lobbyGroup
        ) {
          continue;
        }
        let p = m.parent;
        let inLobby = false;
        while (p) {
          if (p === this.lobbyGroup) {
            inLobby = true;
            break;
          }
          p = p.parent;
        }
        if (inLobby) continue;

        if (
          m.name.startsWith('furn_') ||
          m.name.startsWith('sp_') ||
          m.name.startsWith('mural_spray_')
        ) {
          m.setEnabled(false);
          this.lobbyHiddenMeshes.push(m);
        }
      }
    } else if (this.lobbyHiddenMeshes.length > 0) {
      for (const m of this.lobbyHiddenMeshes) {
        if (!m.isDisposed()) {
          m.setEnabled(true);
        }
      }
      this.lobbyHiddenMeshes = [];
    }
  }

  public setMatchEnded(ended: boolean): void {
    this.matchEnded = ended;
    if (ended) {
      this.mouseDown = false;
      this.setAds(false);
    }
  }

  public setIntroMode(mode: 'lobby' | 'briefing' | null) {
    if (this.introModeInitialized && this.introMode === mode) return;
    this.introModeInitialized = true;
    this.introMode = mode;
    this.introStartedAt = performance.now();
    this.lobbyGroup?.setEnabled(mode === 'lobby');
    this.setLobbySceneCulling(mode === 'lobby');
    if (mode === 'lobby') {
      this.scene.fogMode = Scene.FOGMODE_EXP2;
      this.scene.fogDensity = 0.038;
      this.scene.fogColor = new Color3(0.08, 0.1, 0.14);
    } else {
      this.scene.fogMode = Scene.FOGMODE_NONE;
    }
    if (mode !== null) {
      this.fpMixamoRoot?.setEnabled(false);
      this.fpMixamoGun?.setEnabled(false);
      this.weaponRoot.setEnabled(false);
      this.muzzleFlash.setEnabled(false);
      this.muzzleLight.intensity = 0;
      this.mouseDown = false;
      this.setAds(false);
    } else {
      this.switchWeapon(this.lobbyWeapon);
      this.emitAmmo();
      this.weaponRoot.setEnabled(false);
      if (this.fpMixamoRoot) {
        this.fpMixamoRoot.setEnabled(true);
        this.fpMixamoGun?.setEnabled(true);
      }
      const isPortrait = this.canvas.clientHeight > this.canvas.clientWidth;
      this.camera.fov = ((isPortrait ? 82 : 75) * Math.PI) / 180;
    }
  }

  public requestLock() {
    this.canvas.requestPointerLock();
  }

  public enableTouchPlay() {
    this.locked = true;
    this.callbacks.onPointerLockChange(true);
  }

  public setTouchMove(x: number, y: number) {
    this.touchMove.set(Math.max(-1, Math.min(1, x)), Math.max(-1, Math.min(1, y)));
  }

  public addTouchLook(dx: number, dy: number) {
    if (!this.locked || !this.alive) return;
    const speed = Math.hypot(dx, dy);
    const accel = 1 + Math.min(1.15, speed * 0.032);
    const sens = (this.ads ? (this.weapon === 'sniper' ? 0.0034 : 0.006) : 0.009) * accel;
    this.targetYaw -= dx * sens;
    this.targetPitch = Math.max(-Math.PI / 2.1, Math.min(Math.PI / 2.1, this.targetPitch - dy * sens));
    // Apply directly to yaw/pitch on touch so there is zero exponential lag
    this.yaw = this.targetYaw;
    this.pitch = this.targetPitch;
  }

  public setTouchFire(active: boolean) {
    if (!this.locked) return;
    this.mouseDown = active;
    if (active) this.tryShoot();
  }

  public triggerJump() {
    if (this.grounded && this.alive && this.locked) {
      if (this.crouched) {
        this.crouched = false;
        this.callbacks.onCrouchChange?.(false);
      }
      this.velocityY = 7.4;
      this.grounded = false;
      this.touchJumpUntil = performance.now() + 260;
    }
  }

  public triggerReload() {
    this.startReload();
  }

  public toggleCrouch() {
    if (!this.alive || !this.locked) return;
    const isSprintingNow =
      this.keys.has('ShiftLeft') || (this.touchMove.y > 0.5 && this.touchMove.length() > 0.72);
    if (this.grounded && isSprintingNow && !this.crouched) {
      this.slideUntil = performance.now() + 520;
      return;
    }
    this.crouched = !this.crouched;
    this.callbacks.onCrouchChange?.(this.crouched);
  }

  public toggleAds() {
    if (!this.locked) return;
    this.setAds(!this.ads);
  }

  public toggleWeapon() {
    if (!this.locked) return;
    this.switchWeapon(this.weapon === 'ar' ? 'sniper' : 'ar');
  }

  public triggerSlide() {
    this.toggleCrouch();
  }

  public syncLocalPlayer(me: PlayerState | undefined) {
    if (!me) return;
    if ((!this.hasInitialServerSpawn || !this.alive) && me.alive) {
      this.hasInitialServerSpawn = true;
      this.position.set(me.position.x, me.position.y, me.position.z);
      this.velocityXZ.set(0, 0);
      this.velocityY = 0;
      this.ammo = { ar: WEAPONS.ar.maxAmmo, sniper: WEAPONS.sniper.maxAmmo };
      this.reloading = false;
      this.emitAmmo();
    }
    this.alive = me.alive;
  }

  public syncRemotePlayers(players: PlayerState[], localId: string | null) {
    if (!this.assets) return;
    const activeIds = new Set<string>();

    for (const p of players) {
      if (p.id === localId) continue;
      activeIds.add(p.id);

      let avatar = this.remoteAvatars.get(p.id);
      if (!avatar) {
        avatar = this.createOperatorAvatar(p.isBot, p.id, p.skinIndex, p.weapon);
        avatar.targetPos.set(p.position.x, p.position.y, p.position.z);
        avatar.root.position.copyFrom(avatar.targetPos);
        this.remoteAvatars.set(p.id, avatar);
      }

      if (avatar.wasAlive && !p.alive) {
        const deathAnims = ['Death_From_Front_Headshot', 'Death', 'Standing_Death_Forward_01'];
        const chosenDeath =
          avatar.stance === 'crouch'
            ? 'Crouch_Death'
            : deathAnims[Math.floor(Math.random() * deathAnims.length)];
        this.playAvatarAnim(avatar, chosenDeath, true);
      } else if (!avatar.wasAlive && p.alive) {
        this.playAvatarAnim(avatar, 'Rifle_Aiming_Idle', false);
      } else if (p.alive && p.hp < avatar.prevHp && performance.now() > avatar.oneShotUntil) {
        this.playAvatarAnim(avatar, Math.random() < 0.5 ? 'Hit_Reaction' : 'Hit_Reaction_1', true);
      }
      avatar.wasAlive = p.alive;
      avatar.stance = p.stance;
      avatar.prevHp = p.hp;
      avatar.root.setEnabled(p.alive || Object.keys(avatar.animations).length > 0);
      const nextPos = new Vector3(p.position.x, p.position.y, p.position.z);
      if (Vector3.DistanceSquared(avatar.targetPos, nextPos) > 0.0004) {
        avatar.lastMovedAt = performance.now();
      }
      avatar.targetPos.copyFrom(nextPos);
      avatar.root.rotation.y = p.yaw;

      avatar.hpBar.setEnabled(false);
    }

    for (const [id, avatar] of this.remoteAvatars.entries()) {
      if (!activeIds.has(id)) {
        avatar.root.dispose();
        this.remoteAvatars.delete(id);
      }
    }
  }

  public spawnShotEffects(origin: Vec3, end: Vec3, weapon: WeaponId, shooterId?: string) {
    // never show tracers for local player shots or during lobby/briefing intro
    if (!shooterId || this.introMode !== null || this.matchEnded) return;
    const now = performance.now();

    // play directional 3d gunshot sound for bots/opponents
    soundFX.playSpatialShot(weapon, origin, this.position, this.yaw);

    if (!this.sharedSparkMat) {
      this.sharedSparkMat = new StandardMaterial('sparkMatShared', this.scene);
      this.sharedSparkMat.emissiveColor = new Color3(1, 0.78, 0.25);
      this.sharedSparkMat.disableLighting = true;
    }

    const avatar = this.remoteAvatars.get(shooterId);
    if (avatar && avatar.wasAlive) {
      const isMoving = now - avatar.lastMovedAt < 220;
      if (!isMoving && avatar.stance !== 'crouch') {
        this.playAvatarAnim(avatar, 'Firing_Rifle', true);
      }
      const fwdX = -Math.sin(avatar.root.rotation.y);
      const fwdZ = -Math.cos(avatar.root.rotation.y);
      const flash = MeshBuilder.CreateSphere('muzzle_bot', { diameter: 0.14, segments: 6 }, this.scene);
      flash.material = this.sharedSparkMat;
      flash.position.set(origin.x + fwdX * 0.55, origin.y - 0.16, origin.z + fwdZ * 0.55);
      this.tracers.push({ mesh: flash, expiresAt: now + 38 });
    }

    // brief near-miss tracer only when an enemy shoots toward you and misses (0.65m..4.8m from camera)
    const startVec = new Vector3(origin.x, origin.y - 0.08, origin.z);
    const endVec = new Vector3(end.x, end.y, end.z);
    const seg = endVec.subtract(startVec);
    const segLen = seg.length();
    if (segLen > 1.2) {
      const segDir = seg.scale(1 / segLen);
      const camPos = new Vector3(this.position.x, this.visualY + this.eyeHeight, this.position.z);
      const t = Math.max(0, Math.min(segLen, Vector3.Dot(camPos.subtract(startVec), segDir)));
      const closestPt = startVec.add(segDir.scale(t));
      const missDist = Vector3.Distance(camPos, closestPt);
      if (missDist >= 0.65 && missDist <= 4.8) {
        const streakLen = Math.min(2.2, segLen * 0.4);
        const streak = MeshBuilder.CreateCylinder(
          'tracer_miss',
          { height: streakLen, diameter: 0.008, tessellation: 6 },
          this.scene,
        );
        streak.material = this.sharedSparkMat;
        streak.position.copyFrom(closestPt);
        streak.lookAt(endVec);
        streak.rotate(new Vector3(1, 0, 0), Math.PI / 2);
        this.tracers.push({ mesh: streak, expiresAt: now + 45 });
      }
    }

    const puff = MeshBuilder.CreateBox('spark', { size: 0.014 }, this.scene);
    puff.material = this.sharedSparkMat;
    puff.position.set(end.x, end.y, end.z);
    this.sparks.push({
      mesh: puff,
      vel: new Vector3((Math.random() - 0.5) * 1.4, 0.6 + Math.random() * 1.0, (Math.random() - 0.5) * 1.4),
      expiresAt: now + 110,
    });
  }

  private playAvatarAnim(avatar: RemoteAvatar, name: string, oneShot: boolean) {
    const next = avatar.animations[name];
    if (!next) return;
    if (!oneShot && avatar.currentAnim === name) return;

    const prev = avatar.currentAnim ? avatar.animations[avatar.currentAnim] : null;
    if (prev && prev !== next) {
      prev.stop();
    }
    next.start(!oneShot, 1.0, next.from, next.to, false);
    avatar.currentAnim = name;
    if (oneShot) {
      avatar.oneShotUntil = performance.now() + 320;
    }
  }

  private createCamoSleeveMaterial(): PBRMaterial {
    const tex = new DynamicTexture('fpCamoTex', 256, this.scene, true);
    const ctx = tex.getContext();
    ctx.fillStyle = '#3f4739';
    ctx.fillRect(0, 0, 256, 256);
    const colors = ['#2b3127', '#545d4a', '#1f241d', '#69725d'];
    for (let i = 0; i < 240; i++) {
      ctx.fillStyle = colors[i % colors.length];
      ctx.fillRect((i * 37) % 240, (i * 53) % 240, 14 + (i % 18), 8 + (i % 12));
    }
    tex.update();

    const mat = new PBRMaterial('fpSleeveMat', this.scene);
    mat.albedoTexture = tex;
    mat.roughness = 0.82;
    mat.metallic = 0.05;
    return mat;
  }

  private buildGlovedHand(
    name: string,
    gloveMat: PBRMaterial,
    armorMat: PBRMaterial,
    skinMat: PBRMaterial,
    mirrorX: number,
  ): TransformNode {
    const hand = new TransformNode(name, this.scene);

    // Rounded palm
    const palm = MeshBuilder.CreateBox(`${name}_palm`, { width: 0.062, height: 0.036, depth: 0.075 }, this.scene);
    palm.material = gloveMat;
    palm.parent = hand;

    // Armored knuckle guard
    const knuckle = MeshBuilder.CreateBox(`${name}_knuckle`, { width: 0.064, height: 0.016, depth: 0.026 }, this.scene);
    knuckle.material = armorMat;
    knuckle.position.set(0, 0.018, -0.02);
    knuckle.parent = hand;

    // 4 curled fingers
    for (let i = 0; i < 4; i++) {
      const f = MeshBuilder.CreateCapsule(
        `${name}_f${i}`,
        { radius: 0.0075, height: 0.052, tessellation: 8 },
        this.scene,
      );
      f.material = i === 1 ? skinMat : gloveMat; // trigger/index accent
      f.parent = hand;
      f.position.set((-0.02 + i * 0.013) * mirrorX, -0.014, -0.042);
      f.rotation.x = Math.PI / 2.3;
    }

    // Thumb
    const thumb = MeshBuilder.CreateCapsule(
      `${name}_thumb`,
      { radius: 0.009, height: 0.05, tessellation: 8 },
      this.scene,
    );
    thumb.material = gloveMat;
    thumb.parent = hand;
    thumb.position.set(0.03 * mirrorX, 0.008, -0.012);
    thumb.rotation.set(Math.PI / 3, 0, -0.45 * mirrorX);

    return hand;
  }

  private buildFirstPersonArms(): TransformNode {
    const arms = new TransformNode('fpArms', this.scene);
    const sleeveMat = this.createCamoSleeveMaterial();

    const cuffMat = new PBRMaterial('fpCuffMat', this.scene);
    cuffMat.albedoColor = Color3.FromHexString('#1e293b');
    cuffMat.roughness = 0.7;
    cuffMat.metallic = 0.1;

    const gloveMat = new PBRMaterial('fpGloveMat', this.scene);
    gloveMat.albedoColor = Color3.FromHexString('#18181b');
    gloveMat.roughness = 0.52;
    gloveMat.metallic = 0.25;

    const armorMat = new PBRMaterial('fpArmorMat', this.scene);
    armorMat.albedoColor = Color3.FromHexString('#27272a');
    armorMat.roughness = 0.35;
    armorMat.metallic = 0.7;

    const skinMat = new PBRMaterial('fpSkinMat', this.scene);
    skinMat.albedoColor = Color3.FromHexString('#c68b67');
    skinMat.roughness = 0.65;
    skinMat.metallic = 0.02;

    // Left tapered forearm + cuff + tactical watch + gloved hand on mag/handguard
    const leftArmPivot = new TransformNode('fpLeftPivot', this.scene);
    leftArmPivot.parent = arms;
    leftArmPivot.position.set(-0.02, -0.055, -0.14);

    const leftForearm = MeshBuilder.CreateCylinder(
      'fpLeftForearm',
      { height: 0.38, diameterTop: 0.068, diameterBottom: 0.098, tessellation: 16 },
      this.scene,
    );
    leftForearm.material = sleeveMat;
    leftForearm.parent = leftArmPivot;
    leftForearm.position.set(-0.12, -0.095, 0.18);
    leftForearm.rotation.set(1.18, -0.52, -0.2);

    const leftCuff = MeshBuilder.CreateCylinder(
      'fpLeftCuff',
      { height: 0.045, diameter: 0.072, tessellation: 16 },
      this.scene,
    );
    leftCuff.material = cuffMat;
    leftCuff.parent = leftArmPivot;
    leftCuff.position.set(-0.025, -0.02, 0.045);
    leftCuff.rotation.set(1.18, -0.52, -0.2);

    // Tactical watch on left wrist
    const watch = MeshBuilder.CreateCylinder('fpWatch', { height: 0.014, diameter: 0.036, tessellation: 12 }, this.scene);
    watch.material = armorMat;
    watch.parent = leftArmPivot;
    watch.position.set(-0.035, 0.012, 0.025);
    const watchFace = new StandardMaterial('fpWatchFace', this.scene);
    watchFace.emissiveColor = new Color3(0.15, 0.85, 0.45);
    watchFace.disableLighting = true;
    const dial = MeshBuilder.CreateDisc('fpWatchDial', { radius: 0.012, tessellation: 12 }, this.scene);
    dial.material = watchFace;
    dial.parent = watch;
    dial.position.y = 0.008;
    dial.rotation.x = Math.PI / 2;

    const leftHand = this.buildGlovedHand('fpLeftHand', gloveMat, armorMat, skinMat, 1);
    leftHand.parent = leftArmPivot;
    leftHand.rotation.set(0, -0.22, -0.55);

    // Right tapered forearm + cuff + gloved hand on pistol grip
    const rightArmPivot = new TransformNode('fpRightPivot', this.scene);
    rightArmPivot.parent = arms;
    rightArmPivot.position.set(0.0, -0.05, 0.06);

    const rightForearm = MeshBuilder.CreateCylinder(
      'fpRightForearm',
      { height: 0.36, diameterTop: 0.068, diameterBottom: 0.098, tessellation: 16 },
      this.scene,
    );
    rightForearm.material = sleeveMat;
    rightForearm.parent = rightArmPivot;
    rightForearm.position.set(0.1, -0.1, 0.16);
    rightForearm.rotation.set(1.12, 0.42, 0.18);

    const rightCuff = MeshBuilder.CreateCylinder(
      'fpRightCuff',
      { height: 0.045, diameter: 0.072, tessellation: 16 },
      this.scene,
    );
    rightCuff.material = cuffMat;
    rightCuff.parent = rightArmPivot;
    rightCuff.position.set(0.02, -0.022, 0.04);
    rightCuff.rotation.set(1.12, 0.42, 0.18);

    const rightHand = this.buildGlovedHand('fpRightHand', gloveMat, armorMat, skinMat, -1);
    rightHand.parent = rightArmPivot;
    rightHand.rotation.set(0.2, 0, 1.35);

    return arms;
  }

  private buildFallbackGun(isSniper: boolean): TransformNode {
    const root = new TransformNode(isSniper ? 'tacticalSniper' : 'tacticalAR', this.scene);

    const gunmetal = new PBRMaterial(`gunmetal_${isSniper ? 's' : 'a'}`, this.scene);
    gunmetal.albedoColor = Color3.FromHexString('#18181b');
    gunmetal.metallic = 0.85;
    gunmetal.roughness = 0.28;

    const polymer = new PBRMaterial(`polymer_${isSniper ? 's' : 'a'}`, this.scene);
    polymer.albedoColor = Color3.FromHexString('#27272a');
    polymer.metallic = 0.15;
    polymer.roughness = 0.65;

    const accent = new PBRMaterial(`accent_${isSniper ? 's' : 'a'}`, this.scene);
    accent.albedoColor = Color3.FromHexString(isSniper ? '#0284c7' : '#d97706');
    accent.metallic = 0.7;
    accent.roughness = 0.3;

    const opticGlow = new StandardMaterial(`opticGlow_${isSniper ? 's' : 'a'}`, this.scene);
    opticGlow.emissiveColor = isSniper ? new Color3(0.2, 0.78, 1) : new Color3(1, 0.72, 0.15);
    opticGlow.disableLighting = true;

    // Upper + lower receiver
    const receiver = MeshBuilder.CreateBox('rec', { width: 0.068, height: 0.095, depth: isSniper ? 0.48 : 0.36 }, this.scene);
    receiver.material = gunmetal;
    receiver.parent = root;

    // Handguard / rail
    const handguard = MeshBuilder.CreateBox('hg', { width: 0.056, height: 0.068, depth: isSniper ? 0.34 : 0.26 }, this.scene);
    handguard.position.set(0, 0.008, isSniper ? -0.36 : -0.27);
    handguard.material = polymer;
    handguard.parent = root;

    // Barrel + suppressor / muzzle brake
    const barrel = MeshBuilder.CreateCylinder('brl', { height: isSniper ? 0.56 : 0.32, diameter: 0.024 }, this.scene);
    barrel.rotation.x = Math.PI / 2;
    barrel.position.set(0, 0.012, isSniper ? -0.58 : -0.4);
    barrel.material = gunmetal;
    barrel.parent = root;

    const muzzle = MeshBuilder.CreateCylinder('muz', { height: 0.13, diameter: isSniper ? 0.042 : 0.038 }, this.scene);
    muzzle.rotation.x = Math.PI / 2;
    muzzle.position.set(0, 0.012, isSniper ? -0.84 : -0.55);
    muzzle.material = polymer;
    muzzle.parent = root;

    // Angled magazine
    const mag = MeshBuilder.CreateBox('mag', { width: 0.038, height: 0.14, depth: 0.068 }, this.scene);
    mag.position.set(0, -0.1, -0.05);
    mag.rotation.x = 0.22;
    mag.material = accent;
    mag.parent = root;

    if (isSniper) {
      const scopeTube = MeshBuilder.CreateCylinder('scope', { height: 0.28, diameter: 0.046 }, this.scene);
      scopeTube.rotation.x = Math.PI / 2;
      scopeTube.position.set(0, 0.078, -0.04);
      scopeTube.material = gunmetal;
      scopeTube.parent = root;

      const lens = MeshBuilder.CreateCylinder('lens', { height: 0.01, diameter: 0.038 }, this.scene);
      lens.rotation.x = Math.PI / 2;
      lens.position.set(0, 0.078, 0.1);
      lens.material = opticGlow;
      lens.parent = root;
    } else {
      // Holo sight housing + glowing reticle dot
      const holo = MeshBuilder.CreateBox('holo', { width: 0.048, height: 0.044, depth: 0.09 }, this.scene);
      holo.position.set(0, 0.068, -0.02);
      holo.material = polymer;
      holo.parent = root;

      const dot = MeshBuilder.CreateSphere('dot', { diameter: 0.01 }, this.scene);
      dot.position.set(0, 0.072, -0.02);
      dot.material = opticGlow;
      dot.parent = root;

      // Foregrip
      const grip = MeshBuilder.CreateBox('grip', { width: 0.032, height: 0.09, depth: 0.038 }, this.scene);
      grip.position.set(0, -0.065, -0.26);
      grip.material = polymer;
      grip.parent = root;
    }

    return root;
  }

  private createOperatorAvatar(
    isBot: boolean,
    id: string,
    skinIndex?: number,
    weapon: WeaponId = 'ar',
  ): RemoteAvatar {
    const root = new TransformNode(`op_${id}`, this.scene);

    const hpBar = MeshBuilder.CreatePlane(`hp_${id}`, { width: 0.8, height: 0.08 }, this.scene);
    const hpMat = new StandardMaterial(`hpMat_${id}`, this.scene);
    hpMat.emissiveColor = isBot ? new Color3(0.95, 0.25, 0.25) : new Color3(0.15, 0.85, 0.45);
    hpMat.disableLighting = true;
    hpMat.backFaceCulling = false;
    hpBar.material = hpMat;
    hpBar.billboardMode = Mesh.BILLBOARDMODE_ALL;
    hpBar.position.y = 2.1;
    hpBar.parent = root;
    hpBar.setEnabled(false);
    this.glowLayer?.addExcludedMesh(hpBar);

    if (this.assets) {
      const { root: opRoot, handRight, invScale, animations } = instantiateOperator(
        this.assets,
        isBot,
        `op_${id}`,
        skinIndex,
      );
      opRoot.parent = root;
      opRoot.rotation.y = Math.PI; // Face -Z to match server yaw

      for (const m of opRoot.getChildMeshes()) {
        this.shadowGen.addShadowCaster(m);
      }

      if (handRight) {
        const gun = instantiateWeapon(this.assets, weapon, `op_${id}`, this.scene, 0.68 * invScale);
        gun.parent = handRight;
        gun.rotation.set(-Math.PI / 2, 0, -Math.PI / 2);
        gun.position.set(0, 0.18 * invScale, 0.04 * invScale);
      }

      const avatar: RemoteAvatar = {
        root,
        hpBar,
        targetPos: new Vector3(),
        animations,
        oneShotUntil: 0,
        lastMovedAt: 0,
        wasAlive: true,
        isBot,
        skinIndex,
        weapon,
        prevHp: 100,
        stepDistAcc: 0,
      };
      this.playAvatarAnim(avatar, 'Rifle_Aiming_Idle', false);
      return avatar;
    }

    return {
      root,
      hpBar,
      targetPos: new Vector3(),
      animations: {},
      oneShotUntil: 0,
      lastMovedAt: 0,
      wasAlive: true,
      isBot,
      skinIndex,
      weapon,
      prevHp: 100,
      stepDistAcc: 0,
    };
  }

  private getSurfaceAt(x: number, y: number, z: number): FootstepSurface {
    const inCornerHouse = Math.abs(Math.abs(x) - 18) < 5.0 && Math.abs(Math.abs(z) - 16) < 5.0;
    const inGableHouse = x > -30.5 && x < -23.5 && Math.abs(z) < 3.8;
    if (y > 0.15 && y < 3.45 && inCornerHouse) return 'stairs';
    if (y >= 3.45 || inCornerHouse || inGableHouse) return 'wood';
    if (y > 0.4 && Math.abs(x) < 5.0) return 'metal';
    if (Math.abs(x) < 6.4 || (x > 10 && z < -8)) return 'concrete';
    if (x > 10 && z > 20) return 'gravel';
    return 'grass';
  }

  private createStuccoMat(hexColor: string): PBRMaterial {
    const tex = new DynamicTexture(`tex_${hexColor}`, 256, this.scene, true);
    const ctx = tex.getContext();
    ctx.fillStyle = hexColor;
    ctx.fillRect(0, 0, 256, 256);

    let seed = 1337;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };

    for (let i = 0; i < 1800; i++) {
      const gx = rand() * 256;
      const gy = rand() * 256;
      const sz = 1 + rand() * 3;
      ctx.fillStyle = i % 2 === 0 ? 'rgba(40,28,16,0.06)' : 'rgba(255,246,230,0.05)';
      ctx.fillRect(gx, gy, sz, sz);
    }

    const grad = ctx.createLinearGradient(0, 200, 0, 256);
    grad.addColorStop(0, 'rgba(65, 48, 30, 0)');
    grad.addColorStop(1, 'rgba(65, 48, 30, 0.22)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 200, 256, 56);
    tex.update();
    tex.uScale = 2;
    tex.vScale = 2;

    const mat = new PBRMaterial(`mat_${hexColor}`, this.scene);
    mat.albedoTexture = tex;
    mat.metallic = 0.03;
    mat.roughness = 0.92;
    return mat;
  }

  private makeTexMat(name: string, file: string, uScale: number, vScale: number, roughness = 0.94): PBRMaterial {
    const tex = new Texture(`/assets/textures/${file}`, this.scene);
    tex.uScale = uScale;
    tex.vScale = vScale;
    const mat = new PBRMaterial(name, this.scene);
    mat.albedoTexture = tex;
    mat.metallic = 0.02;
    mat.roughness = roughness;
    return mat;
  }

  private makeAlphaKeyTexMat(name: string, file: string, keyBlack: boolean): PBRMaterial {
    const mat = new PBRMaterial(name, this.scene);
    mat.metallic = 0.0;
    mat.roughness = 0.9;
    mat.backFaceCulling = false;
    mat.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHATEST;
    mat.alphaCutOff = 0.25;

    if (!keyBlack) {
      const tex = new Texture(`/assets/textures/${file}`, this.scene);
      tex.hasAlpha = true;
      mat.albedoTexture = tex;
      mat.useAlphaFromAlbedoTexture = true;
      return mat;
    }

    const dyn = new DynamicTexture(`${name}_dyn`, 256, this.scene, true);
    dyn.hasAlpha = true;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (this.disposed) return;
      const ctx = dyn.getContext();
      ctx.clearRect(0, 0, 256, 256);
      ctx.drawImage(img, 0, 0, 256, 256);
      const imgData = ctx.getImageData(0, 0, 256, 256);
      const d = imgData.data;
      for (let i = 0; i < d.length; i += 4) {
        if (d[i] < 22 && d[i + 1] < 22 && d[i + 2] < 22) {
          d[i + 3] = 0;
        }
      }
      ctx.putImageData(imgData, 0, 0);
      dyn.update();
    };
    img.src = `/assets/textures/${file}`;
    mat.albedoTexture = dyn;
    mat.useAlphaFromAlbedoTexture = true;
    return mat;
  }

  private buildArena() {
    const floorMat = this.makeTexMat('farMudLeavesMat', 'mud_leaves.jpg', 14, 14, 0.96);
    const outerFloorMat = this.makeTexMat('outerMudLeavesMat', 'mud_leaves.jpg', 36, 36, 0.96);

    const floor = MeshBuilder.CreateGround(
      'floor',
      { width: ARENA_HALF_SIZE * 2, height: ARENA_HALF_SIZE * 2 },
      this.scene,
    );
    floor.material = floorMat;
    floor.receiveShadows = true;

    const outerFloor = MeshBuilder.CreateGround('outerFloor', { width: 180, height: 180 }, this.scene);
    outerFloor.position.y = -0.05;
    outerFloor.material = outerFloorMat;

    // Gravel zone at the southeast corner around the golden gate (14, 33)
    const gravelSideMat = this.makeTexMat('dtGravelSideMat', 'gravel_far.jpg', 7, 5, 0.96);
    const gravelSide = MeshBuilder.CreateGround(
      'dt_gravel_side',
      { width: 28, height: 18 },
      this.scene,
    );
    gravelSide.position.set(24, 0.005, 29);
    gravelSide.material = gravelSideMat;
    gravelSide.receiveShadows = true;

    const wallMat = this.makeTexMat('wallMat', 'old_stone_wall.jpg', 16, 1, 0.94);
    const copingMat = this.makeTexMat('wallCopingMat', 'old_stone_wall.jpg', 18, 1, 0.9);
    copingMat.albedoColor = Color3.FromHexString('#7a533d');

    const wallH = 2.6;
    const size = ARENA_HALF_SIZE * 2;
    const walls: Array<[number, number, number, number, number]> = [
      [0, -ARENA_HALF_SIZE, size, wallH, 1],
      [0, ARENA_HALF_SIZE, size, wallH, 1],
      [-ARENA_HALF_SIZE, 0, 1, wallH, size],
      [ARENA_HALF_SIZE, 0, 1, wallH, size],
    ];
    for (let i = 0; i < walls.length; i++) {
      const [x, z, w, h, d] = walls[i];
      const wall = MeshBuilder.CreateBox(`wall_${i}`, { width: w, height: h, depth: d }, this.scene);
      wall.position.set(x, h / 2, z);
      wall.material = wallMat;
      wall.receiveShadows = true;
      this.solidPropBounds.push({
        minX: x - w / 2,
        maxX: x + w / 2,
        minY: 0,
        maxY: h + 0.25,
        minZ: z - d / 2,
        maxZ: z + d / 2,
      });

      const cap = MeshBuilder.CreateBox(`wall_cap_${i}`, {
        width: w > d ? w : w + 0.24,
        height: 0.22,
        depth: d > w ? d : d + 0.24,
      }, this.scene);
      cap.position.set(x, h + 0.11, z);
      cap.material = copingMat;

      // Fence pillars every 8.5m
      const steps = 8;
      for (let p = 0; p <= steps; p++) {
        const offset = -ARENA_HALF_SIZE + (p / steps) * size;
        const px = w > d ? offset : x;
        const pz = d > w ? offset : z;
        const pillar = MeshBuilder.CreateBox(`wall_pil_${i}_${p}`, { width: 1.35, height: h + 0.45, depth: 1.35 }, this.scene);
        pillar.position.set(px, (h + 0.45) / 2, pz);
        pillar.material = copingMat;
        pillar.receiveShadows = true;
      }
    }

    this.buildEnterableCityBuildings();

    const brickTexH = new Texture('/assets/models/newpacks/downtown/T_RedBrick_BaseColor.png', this.scene);
    brickTexH.uScale = 2;
    brickTexH.vScale = 1.5;
    const brickWallHorizMat = new PBRMaterial('dtBrickHorizMat', this.scene);
    brickWallHorizMat.albedoTexture = brickTexH;
    brickWallHorizMat.metallic = 0.02;
    brickWallHorizMat.roughness = 0.92;

    const brickTexV = new Texture('/assets/models/newpacks/downtown/T_RedBrick_BaseColor.png', this.scene);
    brickTexV.uScale = 1.5;
    brickTexV.vScale = 2;
    brickTexV.wAng = Math.PI / 2;
    const brickWallSideMat = new PBRMaterial('dtBrickSideMat', this.scene);
    brickWallSideMat.albedoTexture = brickTexV;
    brickWallSideMat.metallic = 0.02;
    brickWallSideMat.roughness = 0.92;

    const concTex = new Texture('/assets/models/newpacks/downtown/T_Concrete_BaseColor.png', this.scene);
    concTex.uScale = 2;
    concTex.vScale = 1.5;
    const concWallMat = new PBRMaterial('dtConcWallMat', this.scene);
    concWallMat.albedoTexture = concTex;
    concWallMat.metallic = 0.02;
    concWallMat.roughness = 0.92;

    const paintedConcWallMat = new PBRMaterial('dtPaintedConcWallMat', this.scene);
    paintedConcWallMat.albedoTexture = concTex;
    paintedConcWallMat.albedoColor = Color3.FromHexString('#7a858d');
    paintedConcWallMat.metallic = 0.02;
    paintedConcWallMat.roughness = 0.9;

    const matCache = new Map<string, PBRMaterial>();
    for (const box of ARENA_BOXES) {
      let mat: PBRMaterial;
      if (box.id.startsWith('dt-nw-') && !box.id.endsWith('-desk')) {
        mat = box.d > box.w ? brickWallSideMat : brickWallHorizMat;
      } else if (box.id.startsWith('dt-ne-') && !box.id.endsWith('-sofa') && !box.id.endsWith('-desk')) {
        mat = concWallMat;
      } else if (box.id.startsWith('dt-se-') && !box.id.endsWith('-sofa') && !box.id.endsWith('-desk')) {
        mat = paintedConcWallMat;
      } else {
        let cached = matCache.get(box.color);
        if (!cached) {
          cached = this.createStuccoMat(box.color);
          matCache.set(box.color, cached);
        }
        mat = cached;
      }
      const mesh = MeshBuilder.CreateBox(box.id, { width: box.w, height: box.h, depth: box.d }, this.scene);
      mesh.position.set(box.x, box.y, box.z);
      mesh.material = mat;
      mesh.receiveShadows = true;
      this.shadowGen.addShadowCaster(mesh);
      this.boxMeshes.set(box.id, mesh);
    }

    void this.populateArenaProps();
  }

  private buildEnterableCityBuildings() {
    const floorMat = this.makeTexMat('dtIndoorTileMat', 'indoor_tiles.jpg', 4, 4, 0.85);
    const woodMat = this.makeTexMat('dtIndoorWoodMat', 'indoor_wood.jpg', 3, 3, 0.84);
    const patioMat = this.makeTexMat('dtPatioMat', 'patio_tiles.jpg', 4, 4, 0.94);
    const clayRoofMat = this.makeTexMat('dtClayRoofMat', 'clay_roof.jpg', 3, 3, 0.9);
    const ceramicRoofMat = this.makeTexMat('dtCeramicRoofMat', 'ceramic_roof.jpg', 3, 3, 0.88);
    const roadMat = this.makeTexMat('dtMainRoadMat', 'main_road.jpg', 1, 7, 0.95);

    const grassTex = new DynamicTexture('dtGrassTex', 256, this.scene, true);
    const gCtx = grassTex.getContext();
    gCtx.fillStyle = '#476135';
    gCtx.fillRect(0, 0, 256, 256);
    const grassShades = ['#374e28', '#567340', '#638049', '#3f572d', '#4f6939'];
    let gs = 9001;
    const gRnd = () => {
      gs = (gs * 1664525 + 1013904223) >>> 0;
      return gs / 4294967296;
    };
    for (let i = 0; i < 4800; i++) {
      const gx = gRnd() * 256;
      const gy = gRnd() * 256;
      gCtx.fillStyle = grassShades[i % grassShades.length];
      gCtx.fillRect(gx, gy, 2, 4 + gRnd() * 4);
    }
    grassTex.update();
    grassTex.uScale = 8;
    grassTex.vScale = 8;
    const grassMat = new PBRMaterial('dtGrassMat', this.scene);
    grassMat.albedoTexture = grassTex;
    grassMat.metallic = 0.01;
    grassMat.roughness = 0.96;

    const trimTex = new Texture('/assets/models/newpacks/downtown/T_Trim_BaseColor.png', this.scene);
    trimTex.uScale = 4;
    trimTex.vScale = 1;
    const trimMat = new PBRMaterial('dtTrimMat', this.scene);
    trimMat.albedoTexture = trimTex;
    trimMat.roughness = 0.82;

    const buildings: Array<{ cx: number; cz: number; useClay: boolean }> = [
      { cx: -18, cz: -16, useClay: true },
      { cx: 18, cz: -16, useClay: false },
      { cx: -18, cz: 16, useClay: false },
      { cx: 18, cz: 16, useClay: true },
    ];

    for (const b of buildings) {
      // Tiny ground border surrounding only two of the houses (SW grass, NE patio tiles)
      const isGrassYard = b.cx === -18 && b.cz === 16;
      const isTileYard = b.cx === 18 && b.cz === -16;
      if (isGrassYard || isTileYard) {
        const patio = MeshBuilder.CreateGround(
          `dt_patio_${b.cx}_${b.cz}`,
          { width: 11.4, height: 11.4 },
          this.scene,
        );
        patio.position.set(b.cx, 0.009, b.cz);
        patio.material = isGrassYard ? grassMat : patioMat;
        patio.receiveShadows = true;
      }

      // Ground floor slab
      const slab = MeshBuilder.CreateGround(`dt_floor1_${b.cx}_${b.cz}`, { width: 9.8, height: 9.8 }, this.scene);
      slab.position.set(b.cx, 0.02, b.cz);
      slab.material = floorMat;
      slab.receiveShadows = true;

      // Second floor slab at y=3.6m with unobstructed stairwell cutout along the back side
      const stairX = b.cx < 0 ? b.cx - 3.4 : b.cx + 3.4;
      const mainFloor2 = MeshBuilder.CreateBox(`dt_f2_main_${b.cx}_${b.cz}`, { width: 7.1, height: 0.24, depth: 9.6 }, this.scene);
      mainFloor2.position.set(b.cx < 0 ? b.cx + 1.25 : b.cx - 1.25, 3.48, b.cz);
      mainFloor2.material = woodMat;
      mainFloor2.receiveShadows = true;
      this.shadowGen.addShadowCaster(mainFloor2);

      // Front and back landings around stairwell (z < cz-3 and z > cz+3)
      for (const lz of [b.cz - 3.9, b.cz + 3.9]) {
        const land = MeshBuilder.CreateBox(`dt_f2_land_${b.cx}_${lz}`, { width: 2.3, height: 0.24, depth: 1.8 }, this.scene);
        land.position.set(stairX, 3.48, lz);
        land.material = woodMat;
      }

      // 12-step stairs with dark risers, oak treads and 2nd floor guardrail
      const riserMat = new PBRMaterial(`dt_riser_${b.cx}_${b.cz}`, this.scene);
      riserMat.albedoColor = Color3.FromHexString('#59412e');
      riserMat.roughness = 0.85;

      const treadMat = new PBRMaterial(`dt_tread_${b.cx}_${b.cz}`, this.scene);
      treadMat.albedoColor = Color3.FromHexString('#cfa678');
      treadMat.roughness = 0.78;

      const steps = 12;
      for (let s = 0; s < steps; s++) {
        const stepH = 3.6 / steps;
        const stepD = 6.0 / steps;
        const stepZ = b.cz - 3.0 + stepD * (s + 0.5);
        const step = MeshBuilder.CreateBox(`dt_step_${b.cx}_${b.cz}_${s}`, { width: 2.2, height: stepH, depth: stepD + 0.06 }, this.scene);
        step.position.set(stairX, stepH * (s + 0.5), stepZ);
        step.material = riserMat;
        step.receiveShadows = true;

        const tread = MeshBuilder.CreateBox(`dt_tread_${b.cx}_${b.cz}_${s}`, { width: 2.24, height: 0.05, depth: stepD + 0.08 }, this.scene);
        tread.position.set(stairX, stepH * (s + 1) + 0.01, stepZ);
        tread.material = treadMat;
      }

      // Stairwell handrail on the inner edge + 2nd-floor stairwell guardrail sitting cleanly on mainFloor2 edge
      const railX = b.cx < 0 ? stairX + 1.16 : stairX - 1.16;
      const rail = MeshBuilder.CreateBox(`dt_rail_${b.cx}_${b.cz}`, { width: 0.1, height: 0.9, depth: 6.2 }, this.scene);
      rail.position.set(railX, 2.2, b.cz);
      rail.rotation.x = -Math.atan2(3.6, 6.0);
      rail.material = trimMat;

      const topRail = MeshBuilder.CreateBox(`dt_toprail_${b.cx}_${b.cz}`, { width: 0.1, height: 0.1, depth: 5.4 }, this.scene);
      topRail.position.set(railX, 4.5, b.cz - 0.3);
      topRail.material = trimMat;
      for (const pz of [b.cz - 2.9, b.cz - 1.1, b.cz + 0.7, b.cz + 2.3]) {
        const post = MeshBuilder.CreateBox(`dt_toppost_${b.cx}_${b.cz}_${pz}`, { width: 0.09, height: 0.9, depth: 0.09 }, this.scene);
        post.position.set(railX, 4.05, pz);
        post.material = trimMat;
      }
      this.solidPropBounds.push({
        minX: railX - 0.06, maxX: railX + 0.06, minY: 3.6, maxY: 4.55, minZ: b.cz - 3.0, maxZ: b.cz + 2.4,
      });

      // Soft indoor lights on ground and 2nd floor (skip on mobile to keep PBR shader light count fast)
      if (!this.isMobile) {
        for (const ly of [3.1, 6.5]) {
          const pt = new PointLight(`dt_light_${b.cx}_${b.cz}_${ly}`, new Vector3(b.cx, ly, b.cz), this.scene);
          pt.diffuse = new Color3(1, 0.93, 0.84);
          pt.intensity = 0.65;
          pt.range = 14;
        }
      }

      // Textured roof (clay or ceramic tiles)
      const roof = MeshBuilder.CreateBox(`dt_roof_${b.cx}_${b.cz}`, { width: 10.6, height: 0.35, depth: 10.6 }, this.scene);
      roof.position.set(b.cx, 7.25, b.cz);
      roof.material = b.useClay ? clayRoofMat : ceramicRoofMat;
      roof.receiveShadows = true;
      this.shadowGen.addShadowCaster(roof);

      // Exterior perimeter cornice trim strips (hollow outside the walls so interior stairwell stays open)
      for (const [cxOff, czOff, cw, cd] of [
        [0, -5.12, 10.4, 0.16],
        [0, 5.12, 10.4, 0.16],
        [-5.12, 0, 0.16, 10.1],
        [5.12, 0, 0.16, 10.1],
      ] as Array<[number, number, number, number]>) {
        const cStrip = MeshBuilder.CreateBox(
          `dt_cornice_${b.cx}_${b.cz}_${cxOff}_${czOff}`,
          { width: cw, height: 0.16, depth: cd },
          this.scene,
        );
        cStrip.position.set(b.cx + cxOff, 3.68, b.cz + czOff);
        cStrip.material = trimMat;
      }

      // Ground-floor & 2nd-floor doorway/window headers
      const streetX = b.cx < 0 ? b.cx + 5 : b.cx - 5;
      const alleyZ = b.cz < 0 ? b.cz + 5 : b.cz - 5;
      for (const hy of [3.05, 6.65]) {
        const lintel = MeshBuilder.CreateBox(`dt_lintel_${b.cx}_${b.cz}_${hy}`, { width: 0.45, height: 1.1, depth: 3.2 }, this.scene);
        lintel.position.set(streetX, hy, b.cz);
        lintel.material = trimMat;

        const winHead = MeshBuilder.CreateBox(`dt_winh_${b.cx}_${b.cz}_${hy}`, { width: 3.2, height: 1.1, depth: 0.45 }, this.scene);
        winHead.position.set(b.cx, hy, alleyZ);
        winHead.material = trimMat;
      }
    }

    // Painted indoor drywall lining inside the brick house (dt-nw at x=-18, z=-16) so brick stays exterior-only
    const drywallMat = new PBRMaterial('dtDrywallMat', this.scene);
    drywallMat.albedoColor = Color3.FromHexString('#cfc7ba');
    drywallMat.roughness = 0.94;
    drywallMat.metallic = 0.01;
    for (const box of ARENA_BOXES) {
      if (!box.id.startsWith('dt-nw-') || box.id.endsWith('-desk')) continue;
      const isEW = box.d > box.w;
      const dx = isEW ? (box.x < -18 ? 0.24 : -0.24) : 0;
      const dz = !isEW ? (box.z < -16 ? 0.24 : -0.24) : 0;
      const liner = MeshBuilder.CreateBox(`liner_${box.id}`, {
        width: isEW ? 0.04 : box.w - 0.1,
        height: box.h - 0.04,
        depth: isEW ? box.d - 0.1 : 0.04,
      }, this.scene);
      liner.position.set(box.x + dx, box.y, box.z + dz);
      liner.material = drywallMat;
      liner.receiveShadows = true;
    }

    // Main road down x=0
    const road = MeshBuilder.CreateGround('dt_avenue', { width: 9.2, height: 66 }, this.scene);
    road.position.set(0, 0.012, 0);
    road.material = roadMat;
    road.receiveShadows = true;

    // Indoor floor + clay tile gable roof for 1-story house at (-27, 0, 0)
    const gabFloor = MeshBuilder.CreateGround('dt_gab_floor', { width: 6.2, height: 7.0 }, this.scene);
    gabFloor.position.set(-27, 0.02, 0);
    gabFloor.material = floorMat;
    const gabRoofL = MeshBuilder.CreateBox('dt_gab_rl', { width: 4.1, height: 0.2, depth: 7.6 }, this.scene);
    gabRoofL.position.set(-28.7, 4.15, 0);
    gabRoofL.rotation.z = 0.36;
    gabRoofL.material = clayRoofMat;
    const gabRoofR = MeshBuilder.CreateBox('dt_gab_rr', { width: 4.1, height: 0.2, depth: 7.6 }, this.scene);
    gabRoofR.position.set(-25.3, 4.15, 0);
    gabRoofR.rotation.z = -0.36;
    gabRoofR.material = clayRoofMat;
    const gabDoorHead = MeshBuilder.CreateBox('dt_gab_dh', { width: 0.42, height: 1.0, depth: 2.38 }, this.scene);
    gabDoorHead.position.set(-23.8, 3.1, 0);
    gabDoorHead.material = trimMat;
    for (const wz of [-3.6, 3.6]) {
      const wh = MeshBuilder.CreateBox(`dt_gab_wh_${wz}`, { width: 1.19, height: 1.0, depth: 0.42 }, this.scene);
      wh.position.set(-27, 3.1, wz);
      wh.material = trimMat;
    }

    // Architectural details for the 1-story gable house: timber corner posts, shutters, porch awning, chimney & warm lights
    const gabTimberMat = new PBRMaterial('dtGabTimberMat', this.scene);
    gabTimberMat.albedoColor = Color3.FromHexString('#5c3e26');
    gabTimberMat.roughness = 0.88;

    for (const [cx, cz] of [[-30.2, -3.6], [-30.2, 3.6], [-23.8, -3.6], [-23.8, 3.6]] as Array<[number, number]>) {
      const post = MeshBuilder.CreateBox(`dt_gab_corner_${cx}_${cz}`, { width: 0.46, height: 3.65, depth: 0.46 }, this.scene);
      post.position.set(cx, 1.825, cz);
      post.material = gabTimberMat;
      this.shadowGen.addShadowCaster(post);
    }

    // Window shutters & sills on north & south windows
    for (const wz of [-3.6, 3.6]) {
      const sillTrim = MeshBuilder.CreateBox(`dt_gab_silltrim_${wz}`, { width: 1.32, height: 0.08, depth: 0.52 }, this.scene);
      sillTrim.position.set(-27, 1.02, wz);
      sillTrim.material = gabTimberMat;
      for (const sx of [-27.82, -26.18]) {
        const shutter = MeshBuilder.CreateBox(`dt_gab_shutter_${wz}_${sx}`, { width: 0.36, height: 1.55, depth: 0.08 }, this.scene);
        shutter.position.set(sx, 1.8, wz + (wz < 0 ? -0.22 : 0.22));
        shutter.material = gabTimberMat;
      }
    }

    // Front porch overhang awning, timber posts, step & warm porch lantern
    const porchAwning = MeshBuilder.CreateBox('dt_gab_awning', { width: 1.65, height: 0.14, depth: 3.1 }, this.scene);
    porchAwning.position.set(-23.0, 2.75, 0);
    porchAwning.rotation.z = -0.18;
    porchAwning.material = clayRoofMat;
    this.shadowGen.addShadowCaster(porchAwning);

    for (const pz of [-1.35, 1.35]) {
      const pPost = MeshBuilder.CreateBox(`dt_gab_ppost_${pz}`, { width: 0.14, height: 2.65, depth: 0.14 }, this.scene);
      pPost.position.set(-22.35, 1.325, pz);
      pPost.material = gabTimberMat;
      this.shadowGen.addShadowCaster(pPost);
      this.solidPropBounds.push({
        minX: -22.45, maxX: -22.25, minY: 0, maxY: 2.65, minZ: pz - 0.1, maxZ: pz + 0.1,
      });
    }

    const porchStep = MeshBuilder.CreateBox('dt_gab_step', { width: 1.35, height: 0.1, depth: 2.8 }, this.scene);
    porchStep.position.set(-23.05, 0.05, 0);
    porchStep.material = gabTimberMat;
    porchStep.receiveShadows = true;

    const lanternMat = new StandardMaterial('dtGabLanternMat', this.scene);
    lanternMat.emissiveColor = Color3.FromHexString('#fbbf24');
    lanternMat.disableLighting = true;
    const porchLantern = MeshBuilder.CreateBox('dt_gab_lantern', { width: 0.16, height: 0.22, depth: 0.16 }, this.scene);
    porchLantern.position.set(-23.48, 2.45, 0);
    porchLantern.material = lanternMat;

    if (!this.isMobile) {
      const porchLight = new PointLight('dt_gab_porch_light', new Vector3(-22.9, 2.4, 0), this.scene);
      porchLight.diffuse = new Color3(1, 0.85, 0.6);
      porchLight.intensity = 0.75;
      porchLight.range = 8;

      const gabIndoorLight = new PointLight('dt_gab_in_light', new Vector3(-27, 2.9, 0), this.scene);
      gabIndoorLight.diffuse = new Color3(1, 0.9, 0.75);
      gabIndoorLight.intensity = 0.7;
      gabIndoorLight.range = 10;
    }

    // Brick chimney on the back-left roof slope
    const chimneyMat = this.makeTexMat('dtGabChimneyMat', '../models/newpacks/downtown/T_RedBrick_BaseColor.png', 1, 2, 0.92);
    const chimney = MeshBuilder.CreateBox('dt_gab_chimney', { width: 0.75, height: 1.9, depth: 0.75 }, this.scene);
    chimney.position.set(-28.8, 4.7, -2.0);
    chimney.material = chimneyMat;
    this.shadowGen.addShadowCaster(chimney);
    const chimneyCap = MeshBuilder.CreateBox('dt_gab_chimney_cap', { width: 0.88, height: 0.12, depth: 0.88 }, this.scene);
    chimneyCap.position.set(-28.8, 5.68, -2.0);
    chimneyCap.material = trimMat;
  }

  private getBulletHoleType(meshName: string): 'wood' | 'soft' | 'default' {
    const n = meshName.toLowerCase();
    if (
      n.includes('bed') || n.includes('couch') || n.includes('sofa') ||
      n.includes('rug') || n.includes('trash') || n.includes('compost')
    ) {
      return 'soft';
    }
    if (
      n.includes('tree') || n.includes('stump') || n.includes('crate') ||
      n.includes('step') || n.includes('tread') || n.includes('rail') ||
      n.includes('f2_main') || n.includes('f2_land') || n.includes('yard_fence') ||
      n.includes('ladder_wooden') || n === 'sp_ladder' || n.includes('table') ||
      n.includes('rtbl') || n.includes('closet') || n.includes('drawer') ||
      n.includes('night') || n.includes('desk') || n.includes('kcab') ||
      n.includes('old_cab') || n.includes('lean_window') || n.includes('lintel') ||
      n.includes('winh') || n.includes('gab_dh') || n.includes('gab_wh')
    ) {
      return 'wood';
    }
    return 'default';
  }

  private spawnBulletHole(hitPoint: Vector3, normal: Vector3, now: number, hitMeshName: string) {
    if (!this.bulletHoleMat) {
      const tex = new Texture('/assets/textures/bullet_hole.png', this.scene);
      tex.hasAlpha = true;
      const mat = new PBRMaterial('bulletHoleMat', this.scene);
      mat.albedoTexture = tex;
      mat.useAlphaFromAlbedoTexture = true;
      mat.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHABLEND;
      mat.roughness = 0.9;
      mat.metallic = 0.0;
      mat.backFaceCulling = false;
      this.bulletHoleMat = mat;
    }
    if (!this.woodBulletHoleMat) {
      const wTex = new DynamicTexture('woodBulletHoleTex', 128, this.scene, true);
      const wCtx = wTex.getContext() as unknown as CanvasRenderingContext2D;
      wCtx.clearRect(0, 0, 128, 128);
      // Splintered tan/brown wood fibers radiating from dark center puncture
      const splinters = [
        [-38, -6, 38, 6, '#b08354', 10],
        [-32, -16, 30, 14, '#7c532e', 7],
        [-28, 14, 34, -12, '#9c6e42', 6],
        [-18, -28, 18, 28, '#5c3c20', 5],
      ] as Array<[number, number, number, number, string, number]>;
      wCtx.lineCap = 'round';
      for (const [x1, y1, x2, y2, col, lw] of splinters) {
        wCtx.strokeStyle = col;
        wCtx.lineWidth = lw;
        wCtx.beginPath();
        wCtx.moveTo(64 + x1, 64 + y1);
        wCtx.lineTo(64 + x2, 64 + y2);
        wCtx.stroke();
      }
      wCtx.fillStyle = '#1c120b';
      wCtx.beginPath();
      wCtx.arc(64, 64, 22, 0, Math.PI * 2);
      wCtx.fill();
      wCtx.fillStyle = '#090603';
      wCtx.beginPath();
      wCtx.arc(64, 64, 14, 0, Math.PI * 2);
      wCtx.fill();
      wTex.update();
      wTex.hasAlpha = true;
      const wMat = new PBRMaterial('woodBulletHoleMat', this.scene);
      wMat.albedoTexture = wTex;
      wMat.useAlphaFromAlbedoTexture = true;
      wMat.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHABLEND;
      wMat.roughness = 0.92;
      wMat.metallic = 0.0;
      wMat.backFaceCulling = false;
      this.woodBulletHoleMat = wMat;
    }
    if (!this.softBulletHoleMat) {
      const sTex = new DynamicTexture('softBulletHoleTex', 64, this.scene, true);
      const sCtx = sTex.getContext() as unknown as CanvasRenderingContext2D;
      sCtx.clearRect(0, 0, 64, 64);
      const grad = sCtx.createRadialGradient(32, 32, 8, 32, 32, 26);
      grad.addColorStop(0, 'rgba(8, 8, 10, 0.96)');
      grad.addColorStop(0.65, 'rgba(18, 18, 22, 0.85)');
      grad.addColorStop(1, 'rgba(18, 18, 22, 0)');
      sCtx.fillStyle = grad;
      sCtx.beginPath();
      sCtx.arc(32, 32, 26, 0, Math.PI * 2);
      sCtx.fill();
      sTex.update();
      sTex.hasAlpha = true;
      const sMat = new PBRMaterial('softBulletHoleMat', this.scene);
      sMat.albedoTexture = sTex;
      sMat.useAlphaFromAlbedoTexture = true;
      sMat.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHABLEND;
      sMat.roughness = 0.98;
      sMat.metallic = 0.0;
      sMat.backFaceCulling = false;
      this.softBulletHoleMat = sMat;
    }

    const kind = this.getBulletHoleType(hitMeshName);
    const size =
      kind === 'soft'
        ? (this.weapon === 'sniper' ? 0.075 : 0.055)
        : (this.weapon === 'sniper' ? 0.11 : 0.08);
    const hole = MeshBuilder.CreatePlane(`bullet_hole_${Math.round(now)}_${Math.random()}`, { size }, this.scene);
    hole.position.copyFrom(hitPoint).addInPlace(normal.scale(0.015));
    hole.lookAt(hitPoint.add(normal.scale(2)));
    hole.rotate(Axis.Z, Math.random() * Math.PI * 2, Space.LOCAL);
    hole.material = kind === 'wood' ? this.woodBulletHoleMat : kind === 'soft' ? this.softBulletHoleMat : this.bulletHoleMat;
    hole.isPickable = false;
    this.bulletHoles.push({ mesh: hole, expiresAt: now + 5500 });
    if (this.bulletHoles.length > 48) {
      const oldest = this.bulletHoles.shift();
      oldest?.mesh.dispose();
    }
  }

  private spawnWoodSawmillChips(pos: Vector3, normal: Vector3, now: number) {
    if (this.woodChipMats.length === 0) {
      for (const [idx, hex] of ['#cfa678', '#b08354', '#8b5a2b', '#dfc19b'].entries()) {
        const m = new PBRMaterial(`woodChipMat_${idx}`, this.scene);
        m.albedoColor = Color3.FromHexString(hex);
        m.roughness = 0.94;
        m.metallic = 0.0;
        this.woodChipMats.push(m);
      }
    }
    // Physical matte wood splinters & fine sawdust specks tumbling outward (halved count)
    for (let i = 0; i < 5; i++) {
      const isSpeck = i >= 3;
      const chip = MeshBuilder.CreateBox(
        `wood_chip_${Math.round(now)}_${i}`,
        {
          width: isSpeck ? 0.009 : 0.02 + Math.random() * 0.025,
          height: isSpeck ? 0.005 : 0.005 + Math.random() * 0.005,
          depth: isSpeck ? 0.007 : 0.009 + Math.random() * 0.01,
        },
        this.scene,
      );
      chip.position.copyFrom(pos).addInPlace(normal.scale(0.03));
      chip.rotation.set(Math.random() * Math.PI, Math.random() * Math.PI, Math.random() * Math.PI);
      const mat = this.woodChipMats[i % this.woodChipMats.length];
      chip.material = mat;
      chip.isPickable = false;
      this.sawdustPuffs.push({
        mesh: chip,
        vel: new Vector3(
          normal.x * (1.1 + Math.random() * 1.4) + (Math.random() - 0.5) * 1.6,
          0.5 + Math.random() * 1.2,
          normal.z * (1.1 + Math.random() * 1.4) + (Math.random() - 0.5) * 1.6,
        ),
        rotVel: new Vector3((Math.random() - 0.5) * 14, (Math.random() - 0.5) * 14, (Math.random() - 0.5) * 14),
        mat,
        expiresAt: now + 480 + Math.random() * 200,
        maxLife: 680,
      });
    }
  }

  private spawnBurst(
    pos: Vector3,
    colors: string[],
    count: number,
    speed: number,
    size: number,
    lifeMs: number,
    upBias = 1,
  ) {
    const now = performance.now();
    for (let i = 0; i < count; i++) {
      const mat = new StandardMaterial(`burstMat_${now}_${i}`, this.scene);
      mat.emissiveColor = Color3.FromHexString(colors[i % colors.length]);
      mat.disableLighting = true;
      const mesh = MeshBuilder.CreateBox('spark', { size: size * (0.7 + Math.random() * 0.6) }, this.scene);
      mesh.material = mat;
      mesh.position.copyFrom(pos);
      this.sparks.push({
        mesh,
        vel: new Vector3(
          (Math.random() - 0.5) * speed * 2,
          Math.random() * speed * upBias + (upBias > 1 ? 1.2 : 0.2),
          (Math.random() - 0.5) * speed * 2,
        ),
        expiresAt: now + lifeMs * (0.75 + Math.random() * 0.5),
      });
    }
  }

  private registerReactProp(
    node: TransformNode | null,
    kind: 'car' | 'furniture',
    maxHp: number,
    floorY: number,
    halfExtents: Vector3,
    boxId?: string,
    boundIdx?: number,
  ) {
    if (!node) return;
    const reactId = this.reactProps.length;
    this.reactProps.push({
      root: node,
      hp: maxHp,
      maxHp,
      kind,
      basePos: node.position.clone(),
      baseRot: node.rotation.clone(),
      shakeVel: new Vector2(),
      boxId,
      boundIdx,
      floorY,
      halfExtents,
      destroyed: false,
      smokeAt: 0,
    });
    for (const m of node.getChildMeshes()) {
      m.isPickable = true;
      m.metadata = { ...m.metadata, reactId };
    }
  }

  private registerMovable(node: TransformNode | null, floorY = 0, halfH = 0.12) {
    if (!node) return;
    const idx = this.movableProps.length;
    this.movableProps.push({
      node,
      vel: new Vector3(),
      angVel: new Vector3(),
      floorY,
      halfH,
    });
    if (node instanceof Mesh) {
      node.isPickable = true;
      node.metadata = { movableIndex: idx };
    }
    for (const m of node.getChildMeshes()) {
      m.isPickable = true;
      m.metadata = { movableIndex: idx };
    }
  }

  private async populateArenaProps() {
    const loadProp = async (baseUrl: string, file: string) => {
      try {
        return await SceneLoader.LoadAssetContainerAsync(baseUrl, file, this.scene);
      } catch (err) {
        console.error(`[KILLSHOT] Failed to load prop ${file}:`, err);
        return null;
      }
    };

    const makeMat = (name: string, hex: string, roughness: number, metallic = 0.04) => {
      const m = new PBRMaterial(name, this.scene);
      m.albedoColor = Color3.FromHexString(hex);
      m.roughness = roughness;
      m.metallic = metallic;
      return m;
    };

    type PropCont = NonNullable<Awaited<ReturnType<typeof loadProp>>>;

    const placeProp = (
      container: PropCont,
      name: string,
      x: number,
      yBottom: number,
      z: number,
      targetW: number,
      targetH: number,
      targetD: number,
      rotY = 0,
      rotZ = 0,
      overrideMat?: PBRMaterial,
      weatherCar = false,
      isSolid = false,
    ): TransformNode | null => {
      const inst = container.instantiateModelsToScene((n) => `${name}_${n}`, false);
      const root = new TransformNode(name, this.scene);
      const inner = new TransformNode(`${name}_in`, this.scene);
      inner.parent = root;
      for (const r of inst.rootNodes) r.parent = inner;

      inner.computeWorldMatrix(true);
      let min = new Vector3(Infinity, Infinity, Infinity);
      let max = new Vector3(-Infinity, -Infinity, -Infinity);
      for (const m of inner.getChildMeshes()) {
        m.computeWorldMatrix(true);
        const b = m.getBoundingInfo().boundingBox;
        min = Vector3.Minimize(min, b.minimumWorld);
        max = Vector3.Maximize(max, b.maximumWorld);
        if (overrideMat) {
          m.useVertexColors = false;
          m.material = overrideMat;
        } else if (m.material instanceof StandardMaterial) {
          const cloned = m.material.clone(`${name}_${m.material.name}_lit`);
          if (cloned) {
            if (weatherCar) {
              cloned.specularColor = new Color3(0.03, 0.03, 0.03);
              cloned.diffuseColor = Color3.Lerp(cloned.diffuseColor, Color3.FromHexString('#6b5744'), 0.32);
            } else {
              // Keep dark woods readable while preventing white/light surfaces from blowing out
              const dc = cloned.diffuseColor;
              const lum = 0.299 * dc.r + 0.587 * dc.g + 0.114 * dc.b;
              if (lum < 0.28) {
                cloned.diffuseColor = new Color3(
                  Math.min(0.55, Math.pow(Math.max(0.05, dc.r), 0.55)),
                  Math.min(0.55, Math.pow(Math.max(0.05, dc.g), 0.55)),
                  Math.min(0.55, Math.pow(Math.max(0.05, dc.b), 0.55)),
                );
              } else {
                cloned.diffuseColor = new Color3(
                  Math.min(0.62, dc.r * 0.72),
                  Math.min(0.62, dc.g * 0.72),
                  Math.min(0.62, dc.b * 0.72),
                );
              }
              cloned.emissiveColor = Color3.Black();
              cloned.specularColor = Color3.Black();
            }
            m.material = cloned;
          }
        } else if (weatherCar && m.material instanceof PBRMaterial) {
          const cloned = m.material.clone(`${name}_${m.material.name}_weathered`);
          if (cloned) {
            cloned.roughness = Math.max(cloned.roughness ?? 0.5, 0.82);
            cloned.metallic = Math.min(cloned.metallic ?? 0.2, 0.22);
            if (cloned.albedoColor) {
              cloned.albedoColor = Color3.Lerp(cloned.albedoColor, Color3.FromHexString('#6b5744'), 0.36);
            }
            m.material = cloned;
          }
        }
        m.receiveShadows = true;
        if (
          !this.isMobile ||
          name.startsWith('prop_car-dt-') ||
          name === 'prop_dt_tank' ||
          name.startsWith('dt_tree') ||
          name.startsWith('dt_boulder_')
        ) {
          this.shadowGen.addShadowCaster(m);
        }
      }
      if (!Number.isFinite(min.x) || !Number.isFinite(max.x)) return null;
      const size = max.subtract(min);
      const sx = targetW / (size.x || 1);
      const sy = targetH / (size.y || 1);
      const sz = targetD / (size.z || 1);
      inner.scaling.set(sx, sy, sz);
      const center = min.add(max).scale(0.5);
      inner.position.set(-center.x * sx, -min.y * sy, -center.z * sz);
      root.position.set(x, yBottom, z);
      root.rotation.y = rotY;
      root.rotation.z = rotZ;
      if (isSolid) {
        const swapXZ = Math.abs(Math.sin(rotY)) > 0.7;
        const hw = (swapXZ ? targetD : targetW) * 0.5;
        const hd = (swapXZ ? targetW : targetD) * 0.5;
        this.solidPropBounds.push({
          minX: x - hw,
          maxX: x + hw,
          minY: yBottom,
          maxY: yBottom + targetH,
          minZ: z - hd,
          maxZ: z + hd,
        });
      }
      return root;
    };

    const rockMat = this.makeTexMat('propRockMat', 'dark_rock.jpg', 2, 2, 0.95);
    const crateMat = makeMat('propCrateMat', '#6b4f35', 0.9);
    const tireMat = makeMat('propTireMat', '#1c1c1c', 0.92);
    const bumperMat = makeMat('propBumperMat', '#4a433d', 0.86, 0.35);
    const deadTreeMat = this.makeTexMat('propDeadTreeMat', 'eucalyptus_bark.jpg', 2, 3, 0.94);

    {
      const [
        plantC, tankC,
        car1C, car2C, suvC, copC, tireC, bumperC,
        crateC, barrelC, barricadeC, rockC, wallC, tree1C, tree2C, bollardC, barrelOpenC, crateOpenC, pipeC, acC, dtAcC, columnC, fenceC, sidewalkC, street2C, balcC,
        couchLC, fireplaceC, carpet1C, carpet2C, roundTblC, lampFlC, chandelierC, hp2C, hp6C, trashC,
        fridgeC, ovenC, kSinkC, kCabC, tableC, chairC, stoolC,
        bedKingC, bedBunkC, bedDblC, bedSingleC, nightC, closetC, shortClosetC, drawerC, deskC, offChairC, lightDeskC,
        tubC, toiletC, bSinkC, mirrorC, washerC, towelC,
        plateC, forkC, knifeC, spoonC, chair2C, winRoundC,
      ] = await Promise.all([
        loadProp('/assets/models/newpacks/downtown/', 'Prop_Planter_Single.gltf'),
        loadProp('/assets/models/packs/tanks/', 'Tank.obj'),
        loadProp('/assets/models/packs/cars/', 'NormalCar1.obj'),
        loadProp('/assets/models/packs/cars/', 'NormalCar2.obj'),
        loadProp('/assets/models/packs/cars/', 'SUV.obj'),
        loadProp('/assets/models/packs/cars/', 'Cop.obj'),
        loadProp('/assets/models/props/', 'car_tire.glb'),
        loadProp('/assets/models/props/', 'car_bumper.glb'),
        loadProp('/assets/models/props/', 'crate.glb'),
        loadProp('/assets/models/props/', 'barrel.glb'),
        loadProp('/assets/models/props/', 'barricade.glb'),
        loadProp('/assets/models/props/', 'desert_rock.glb'),
        loadProp('/assets/models/props/', 'metal_wall.glb'),
        loadProp('/assets/models/props/', 'dead_tree_1.glb'),
        loadProp('/assets/models/props/', 'dead_tree_2.glb'),
        loadProp('/assets/models/newpacks/downtown/', 'Prop_Bollard.gltf'),
        loadProp('/assets/models/props/', 'barrel_open.glb'),
        loadProp('/assets/models/props/', 'crate_open.glb'),
        loadProp('/assets/models/props/', 'pipe.glb'),
        loadProp('/assets/models/packs/buildings/', 'AC_Unit.obj'),
        loadProp('/assets/models/newpacks/downtown/', 'Prop_ACUnit.gltf'),
        loadProp('/assets/models/props/', 'column.glb'),
        loadProp('/assets/models/props/', 'fence.glb'),
        loadProp('/assets/models/newpacks/downtown/', 'Sidewalk_Straight_3m.gltf'),
        loadProp('/assets/models/newpacks/downtown/', 'Street_2Lane.gltf'),
        loadProp('/assets/models/packs/buildings/', 'Balcony.obj'),
        loadProp('/assets/models/newpacks/interior/', 'Couch_L.obj'),
        loadProp('/assets/models/newpacks/interior/', 'Fireplace.obj'),
        loadProp('/assets/models/newpacks/interior/', 'Carpet_1.obj'),
        loadProp('/assets/models/newpacks/interior/', 'Carpet_2.obj'),
        loadProp('/assets/models/newpacks/interior/', 'Table_RoundLarge.obj'),
        loadProp('/assets/models/newpacks/interior/', 'Light_Floor1.obj'),
        loadProp('/assets/models/newpacks/interior/', 'Light_Chandelier.obj'),
        loadProp('/assets/models/newpacks/interior/', 'Houseplant_2.obj'),
        loadProp('/assets/models/newpacks/interior/', 'Houseplant_6.obj'),
        loadProp('/assets/models/newpacks/interior/', 'Trashcan_Small1.obj'),
        loadProp('/assets/models/newpacks/interior/', 'Kitchen_Fridge.obj'),
        loadProp('/assets/models/newpacks/interior/', 'Kitchen_Oven_Large.obj'),
        loadProp('/assets/models/newpacks/interior/', 'Kitchen_Sink.obj'),
        loadProp('/assets/models/newpacks/interior/', 'Kitchen_Cabinet1.obj'),
        loadProp('/assets/models/newpacks/furniture/', 'Table.obj'),
        loadProp('/assets/models/newpacks/interior/', 'Chair_1.obj'),
        loadProp('/assets/models/newpacks/interior/', 'Stool.obj'),
        loadProp('/assets/models/newpacks/interior/', 'Bed_King.obj'),
        loadProp('/assets/models/newpacks/interior/', 'Bed_Bunk.obj'),
        loadProp('/assets/models/newpacks/furniture/', 'BedDouble.obj'),
        loadProp('/assets/models/newpacks/interior/', 'Bed_Single.obj'),
        loadProp('/assets/models/newpacks/interior/', 'NightStand_1.obj'),
        loadProp('/assets/models/newpacks/furniture/', 'Closet.obj'),
        loadProp('/assets/models/newpacks/furniture/', 'ShortCloset.obj'),
        loadProp('/assets/models/newpacks/interior/', 'Drawer_1.obj'),
        loadProp('/assets/models/newpacks/furniture/', 'Desk.obj'),
        loadProp('/assets/models/newpacks/furniture/', 'OfficeChair.obj'),
        loadProp('/assets/models/newpacks/interior/', 'Light_Desk.obj'),
        loadProp('/assets/models/newpacks/interior/', 'Bathroom_Bathtub.obj'),
        loadProp('/assets/models/newpacks/interior/', 'Bathroom_Toilet.obj'),
        loadProp('/assets/models/newpacks/interior/', 'Bathroom_Sink.obj'),
        loadProp('/assets/models/newpacks/interior/', 'Bathroom_Mirror1.obj'),
        loadProp('/assets/models/newpacks/interior/', 'Bathroom_WashingMachine.obj'),
        loadProp('/assets/models/newpacks/interior/', 'Bathroom_Towel.obj'),
        loadProp('/assets/models/newpacks/interior/', 'Plate_1.obj'),
        loadProp('/assets/models/newpacks/interior/', 'Fork.obj'),
        loadProp('/assets/models/newpacks/interior/', 'Knife.obj'),
        loadProp('/assets/models/newpacks/interior/', 'Spoon.obj'),
        loadProp('/assets/models/newpacks/interior/', 'Chair_2.obj'),
        loadProp('/assets/models/newpacks/interior/', 'Window_Round2.obj'),
      ]);
      if (this.disposed) return;

      const bldTex = new Texture('/assets/models/packs/buildings/Texture_Light.png', this.scene, false, true, Texture.NEAREST_SAMPLINGMODE);
      const bldMat = new PBRMaterial('dtShowBldMat', this.scene);
      bldMat.albedoTexture = bldTex;
      bldMat.albedoColor = Color3.FromHexString('#b0a79a');
      bldMat.roughness = 0.95;
      bldMat.metallic = 0.02;

      const steelMat = makeMat('dtSteelMat', '#6e7680', 0.85, 0.2);
      const ceramicMat = makeMat('dtCeramicMat', '#9ca3af', 0.9, 0.04);
      const barrelMat = makeMat('dtBarrelMat', '#9a3412', 0.9, 0.15);
      const barricadeMat = makeMat('dtBarricadeMat', '#8a6843', 0.92);
      const metalWallMat = makeMat('dtMetalWallMat', '#4b5563', 0.88, 0.2);

      const houseCenters: Array<[number, number]> = [
        [-18, -16],
        [18, -16],
        [-18, 16],
        [18, 16],
      ];

      const rustedBedMat = this.makeTexMat('dtRustedBedMat', 'props/rusted_bed.jpg', 1, 1, 0.92);
      const oldCabMat = this.makeTexMat('dtOldCabMat', 'props/old_cabinet.jpg', 1, 1, 0.9);
      const oldStoolMat = this.makeTexMat('dtOldStoolMat', 'props/old_stool.jpg', 1, 1, 0.9);
      const oldCartMat = this.makeTexMat('dtOldCartMat', 'props/storage_cart.jpg', 1, 1, 0.9);
      const boardMat = this.makeTexMat('dtBoardMat', 'props/cutting_board.jpg', 1, 1, 0.85);
      const croissantMat = this.makeTexMat('dtCroissantMat', 'props/croissant.jpg', 1, 1, 0.8);

      houseCenters.forEach(([cx, cz], idx) => {
        const dir = cx < 0 ? 1 : -1;
        if (idx >= 2 && dtAcC) {
          placeProp(dtAcC, `dt_ac_new_${idx}`, cx + dir * 5.2, 2.4, cz - 3.6, 0.85, 0.65, 0.55, dir * Math.PI / 2);
        } else if (acC) {
          placeProp(acC, `dt_ac_${idx}`, cx + dir * 5.2, 2.4, cz - 3.6, 0.7, 0.7, 0.9, dir * Math.PI / 2, 0, bldMat);
        }
        if (balcC) {
          placeProp(balcC, `dt_balc_${idx}`, cx + dir * 5.4, 3.6, cz, 1.4, 1.2, 3.4, dir * Math.PI / 2, 0, bldMat);
          const balcFloor = MeshBuilder.CreateBox(`dt_balc_floor_${idx}`, { width: 1.5, height: 0.16, depth: 3.4 }, this.scene);
          balcFloor.position.set(cx + dir * 5.45, 3.52, cz);
          balcFloor.material = bldMat;
          balcFloor.receiveShadows = true;
          const outerEdgeX = cx + dir * 6.18;
          this.solidPropBounds.push(
            { minX: outerEdgeX - 0.08, maxX: outerEdgeX + 0.08, minY: 3.6, maxY: 4.55, minZ: cz - 1.72, maxZ: cz + 1.72 },
            { minX: cx + dir * 4.7, maxX: cx + dir * 6.2, minY: 3.6, maxY: 4.55, minZ: cz - 1.78, maxZ: cz - 1.62 },
            { minX: cx + dir * 4.7, maxX: cx + dir * 6.2, minY: 3.6, maxY: 4.55, minZ: cz + 1.62, maxZ: cz + 1.78 },
          );
        }

        // Southeast house (idx === 3): scanty rusted/old furniture only
        if (idx === 3) {
          if (bedSingleC) placeProp(bedSingleC, 'dt_old_bed_3', cx + dir * 2.6, 3.6, cz - 2.6, 1.4, 0.9, 2.2, -dir * Math.PI / 2, 0, rustedBedMat, false, true);
          if (shortClosetC) placeProp(shortClosetC, 'dt_old_cab_3', cx - dir * 1.0, 3.6, cz - 4.1, 1.2, 1.4, 0.7, 0, 0, oldCabMat, false, true);
          if (stoolC) this.registerMovable(placeProp(stoolC, 'dt_old_stool_3', cx + dir * 1.4, 0.02, cz + 1.4, 0.55, 0.65, 0.55, 0.4, 0, oldStoolMat), 0.02, 0);
          if (chair2C) this.registerMovable(placeProp(chair2C, 'dt_old_chair_3', cx + dir * 2.2, 0.02, cz - 1.8, 0.8, 0.9, 0.8, -0.5, 0, oldCartMat), 0.02, 0);
          return;
        }

        // Ground floor: Living room & Kitchen/Dining (varied per house)
        if (carpet1C && idx !== 1) placeProp(carpet1C, `dt_rug1_${idx}`, cx + dir * 1.2, 0.02, cz, 3.8, 0.06, 3.0, 0);
        if (couchLC && idx !== 2) placeProp(couchLC, `dt_couch_${idx}`, cx + dir * 1.6, 0.02, cz - 2.6, 2.6, 1.0, 2.2, 0, 0, undefined, false, true);
        if (roundTblC && idx !== 1) placeProp(roundTblC, `dt_rtbl_${idx}`, cx + dir * 1.2, 0.02, cz - 0.8, 1.4, 0.65, 1.4, 0, 0, undefined, false, true);
        if (fireplaceC && idx === 0) placeProp(fireplaceC, `dt_fire_${idx}`, cx + dir * 1.4, 0.02, cz - 4.3, 1.8, 1.8, 0.7, 0, 0, undefined, false, true);
        if (lampFlC && idx !== 0) placeProp(lampFlC, `dt_lampfl_${idx}`, cx + dir * 3.8, 0.02, cz - 4.0, 0.6, 1.8, 0.6, 0);
        if (chandelierC && idx !== 2) placeProp(chandelierC, `dt_chand_${idx}`, cx + dir * 1.0, 2.7, cz, 1.2, 0.7, 1.2, 0);
        if (hp2C && idx === 0) placeProp(hp2C, `dt_hp2_${idx}`, cx + dir * 4.0, 0.02, cz + 3.8, 0.8, 1.4, 0.8, 0);
        if (hp6C && idx === 2) placeProp(hp6C, `dt_hp6_${idx}`, cx + dir * 4.0, 0.02, cz - 2.4, 0.8, 1.6, 0.8, 0);
        if (trashC && idx === 1) this.registerMovable(placeProp(trashC, `dt_trash_${idx}`, cx - dir * 1.2, 0.02, cz + 4.1, 0.45, 0.6, 0.45, 0), 0.02, 0);

        // Kitchen corner (ground floor, varied table items per house)
        if (fridgeC) placeProp(fridgeC, `dt_fridge_${idx}`, cx - dir * 1.4, 0.02, cz + 3.9, 1.0, 2.1, 0.9, Math.PI, 0, steelMat, false, true);
        if (ovenC && idx !== 2) placeProp(ovenC, `dt_oven_${idx}`, cx - dir * 0.2, 0.02, cz + 4.0, 1.0, 1.0, 0.8, Math.PI, 0, steelMat, false, true);
        if (kSinkC) placeProp(kSinkC, `dt_ksink_${idx}`, cx + dir * 1.0, 0.02, cz + 4.0, 1.1, 1.0, 0.8, Math.PI, 0, ceramicMat, false, true);
        if (kCabC && idx !== 1) placeProp(kCabC, `dt_kcab_${idx}`, cx + dir * 2.2, 0.02, cz + 4.0, 1.1, 1.0, 0.8, Math.PI, 0, undefined, false, true);
        if (tableC) placeProp(tableC, `dt_table_${idx}`, cx + dir * 1.2, 0.02, cz + 1.8, 1.8, 0.8, 1.2, 0, 0, undefined, false, true);
        if (idx === 0) {
          if (plateC) this.registerMovable(placeProp(plateC, `dt_plate_${idx}`, cx + dir * 1.2, 0.82, cz + 1.8, 0.28, 0.04, 0.28, 0), 0.02, 0);
          if (forkC) this.registerMovable(placeProp(forkC, `dt_fork_${idx}`, cx + dir * 1.0, 0.83, cz + 1.8, 0.05, 0.02, 0.22, 0.2), 0.02, 0);
          if (knifeC) this.registerMovable(placeProp(knifeC, `dt_knife_${idx}`, cx + dir * 1.4, 0.83, cz + 1.8, 0.04, 0.02, 0.24, -0.15), 0.02, 0);
        } else if (idx === 1) {
          if (plateC) this.registerMovable(placeProp(plateC, `dt_plate_${idx}`, cx + dir * 1.5, 0.82, cz + 1.9, 0.28, 0.04, 0.28, 0.3), 0.02, 0);
          if (spoonC) this.registerMovable(placeProp(spoonC, `dt_spoon_${idx}`, cx + dir * 1.2, 0.83, cz + 1.6, 0.05, 0.02, 0.2, 1.1), 0.02, 0);
        } else if (idx === 2) {
          if (forkC) this.registerMovable(placeProp(forkC, `dt_fork_${idx}`, cx + dir * 0.9, 0.83, cz + 1.7, 0.05, 0.02, 0.22, 0.8), 0.02, 0);
          if (spoonC) this.registerMovable(placeProp(spoonC, `dt_spoon_${idx}`, cx + dir * 1.4, 0.83, cz + 2.0, 0.05, 0.02, 0.2, 2.2), 0.02, 0);
          if (lightDeskC) this.registerMovable(placeProp(lightDeskC, `dt_tlight_${idx}`, cx + dir * 1.1, 0.82, cz + 1.5, 0.35, 0.45, 0.35, 0), 0.02, 0);
        }
        if (chairC && idx !== 1) this.registerMovable(placeProp(chairC, `dt_chair_${idx}`, cx + dir * 0.2, 0.02, cz + 1.8, 0.7, 0.95, 0.7, Math.PI / 2), 0.02, 0);
        if (stoolC && idx !== 2) this.registerMovable(placeProp(stoolC, `dt_stool_${idx}`, cx + dir * 2.2, 0.02, cz + 1.8, 0.55, 0.7, 0.55, 0), 0.02, 0);

        // Randomized kitchen cutting boards & croissants on counters/tables
        if (idx === 0 || idx === 2) {
          const board = MeshBuilder.CreateBox(`dt_board_${idx}`, { width: 0.42, height: 0.03, depth: 0.28 }, this.scene);
          board.position.set(cx + dir * 2.1, 1.02, cz + 3.9);
          board.rotation.y = idx === 0 ? 0.2 : -0.35;
          board.material = boardMat;
          this.registerMovable(board, 0.02, 0.015);
        }
        if (idx === 1 || idx === 2) {
          const cr = MeshBuilder.CreateSphere(`dt_croissant_${idx}`, { diameterX: 0.18, diameterY: 0.08, diameterZ: 0.1, segments: 8 }, this.scene);
          cr.position.set(cx + dir * (idx === 1 ? 1.5 : 1.0), 0.86, cz + (idx === 1 ? 1.9 : 1.85));
          cr.material = croissantMat;
          this.registerMovable(cr, 0.02, 0.04);
        }

        // 2nd Floor (y=3.6m): Bedroom zone
        const bedChoices = [bedKingC, bedBunkC, bedDblC, bedKingC];
        const bedC = bedChoices[idx % bedChoices.length];
        if (carpet2C) placeProp(carpet2C, `dt_rug2_${idx}`, cx + dir * 1.4, 3.6, cz - 1.5, 3.4, 0.06, 2.8, 0);
        if (bedC) placeProp(bedC, `dt_bed2_${idx}`, cx + dir * 2.6, 3.6, cz - 2.6, 2.2, 1.0, 2.4, -dir * Math.PI / 2, 0, undefined, false, true);
        if (nightC) placeProp(nightC, `dt_night2_${idx}`, cx + dir * 3.8, 3.6, cz - 4.1, 0.7, 0.65, 0.6, 0, 0, undefined, false, true);
        if (closetC) placeProp(closetC, `dt_closet2_${idx}`, cx - dir * 1.2, 3.6, cz - 4.1, 1.6, 2.1, 0.8, 0, 0, undefined, false, true);
        if (drawerC) placeProp(drawerC, `dt_drawer2_${idx}`, cx + dir * 0.6, 3.6, cz - 4.1, 1.2, 1.0, 0.65, 0, 0, undefined, false, true);
        if (deskC) placeProp(deskC, `dt_desk2_${idx}`, cx + dir * 3.5, 3.6, cz + 0.8, 1.8, 0.85, 0.9, -dir * Math.PI / 2, 0, undefined, false, true);
        if (offChairC) this.registerMovable(placeProp(offChairC, `dt_ochair2_${idx}`, cx + dir * 2.4, 3.6, cz + 0.8, 0.75, 1.0, 0.75, dir * Math.PI / 2), 3.6, 0);
        if (lightDeskC) this.registerMovable(placeProp(lightDeskC, `dt_ldesk2_${idx}`, cx + dir * 3.5, 4.45, cz + 0.5, 0.35, 0.45, 0.35, 0), 3.6, 0);

        // 2nd Floor (y=3.6m): Bathroom corner
        if (tubC) placeProp(tubC, `dt_tub2_${idx}`, cx + dir * 3.0, 3.6, cz + 3.6, 1.8, 0.75, 1.0, Math.PI, 0, ceramicMat, false, true);
        if (toiletC) placeProp(toiletC, `dt_toilet2_${idx}`, cx + dir * 1.0, 3.6, cz + 4.1, 0.65, 0.85, 0.75, Math.PI, 0, ceramicMat, false, true);
        if (bSinkC) placeProp(bSinkC, `dt_bsink2_${idx}`, cx - dir * 0.4, 3.6, cz + 4.1, 0.75, 0.95, 0.6, Math.PI, 0, ceramicMat, false, true);
        if (mirrorC) placeProp(mirrorC, `dt_mirror2_${idx}`, cx - dir * 0.4, 4.7, cz + 4.6, 0.75, 0.85, 0.1, Math.PI);
        if (washerC) placeProp(washerC, `dt_washer2_${idx}`, cx - dir * 1.4, 3.6, cz + 3.9, 0.8, 1.0, 0.8, Math.PI, 0, steelMat, false, true);
        if (towelC) placeProp(towelC, `dt_towel2_${idx}`, cx + dir * 1.8, 4.6, cz + 4.6, 0.6, 0.7, 0.15, Math.PI);
      });

      const carList = [copC, car1C, suvC, car2C].filter((c): c is PropCont => c !== null);
      let dtCarIdx = 0;

      for (const box of ARENA_BOXES) {
        if (box.id.endsWith('-desk') && deskC) {
          this.boxMeshes.get(box.id)?.setEnabled(false);
        } else if (box.id.endsWith('-sofa') && couchLC) {
          this.boxMeshes.get(box.id)?.setEnabled(false);
        } else if (box.id.endsWith('-book') && closetC) {
          this.boxMeshes.get(box.id)?.setEnabled(false);
        } else if (box.id === 'dt-tank-1' && tankC) {
          this.boxMeshes.get(box.id)?.setEnabled(false);
          placeProp(tankC, 'prop_dt_tank', box.x, 0, box.z, box.w, box.h, box.d, 0.25);
        } else if (box.id.startsWith('car-dt-') && carList.length > 0) {
          this.boxMeshes.get(box.id)?.setEnabled(false);
          const cc = carList[dtCarIdx % carList.length];
          const carNode = placeProp(cc, `prop_${box.id}`, box.x, 0, box.z, box.w, box.h, box.d, box.x < 0 ? 0.1 : Math.PI - 0.1);
          this.registerReactProp(carNode, 'car', 250, 0, new Vector3(box.w * 0.5, box.h * 0.5, box.d * 0.5), box.id);
          if (tireC) placeProp(tireC, `dt_tire_${dtCarIdx}`, box.x + (box.x < 0 ? -1.4 : 1.4), 0, box.z + 1.2, 0.7, 0.35, 0.7, dtCarIdx, 0, tireMat);
          if (bumperC && dtCarIdx % 2 === 0) placeProp(bumperC, `dt_bump_${dtCarIdx}`, box.x, 0, box.z - 2.6, 1.4, 0.35, 0.5, 0.3, 0, bumperMat);
          dtCarIdx++;
        } else if (box.id.startsWith('dt-planter-') && plantC) {
          this.boxMeshes.get(box.id)?.setEnabled(false);
          placeProp(plantC, `prop_${box.id}`, box.x, 0, box.z, box.w, box.h, box.d, 0);
        } else if (box.id.startsWith('dt-crate-') && crateC) {
          this.boxMeshes.get(box.id)?.setEnabled(false);
          placeProp(crateC, `prop_${box.id}`, box.x, 0, box.z, box.w, box.h, box.d, 0.2, 0, crateMat);
        } else if (box.id.startsWith('dt-barrel-') && barrelC) {
          this.boxMeshes.get(box.id)?.setEnabled(false);
          placeProp(barrelC, `prop_${box.id}`, box.x, 0, box.z, box.w, box.h, box.d, 0, 0, barrelMat);
        } else if (box.id.startsWith('dt-barricade-') && barricadeC) {
          this.boxMeshes.get(box.id)?.setEnabled(false);
          placeProp(barricadeC, `prop_${box.id}`, box.x, 0, box.z, box.w, box.h, box.d, 0, 0, barricadeMat);
        } else if (box.id.startsWith('dt-rock-') && rockC) {
          this.boxMeshes.get(box.id)?.setEnabled(false);
          placeProp(rockC, `prop_${box.id}`, box.x, 0, box.z, box.w, box.h, box.d, 0.4, 0, rockMat);
        } else if (box.id.startsWith('dt-wall-') && wallC) {
          this.boxMeshes.get(box.id)?.setEnabled(false);
          placeProp(wallC, `prop_${box.id}`, box.x, 0, box.z, box.w, box.h, box.d, 0, 0, metalWallMat);
        }
      }
      if (tree1C) {
        const root1Mat = this.makeTexMat('dtRoot1Mat', 'props/root1.jpg', 1, 1, 0.94);
        const root2Mat = this.makeTexMat('dtRoot2Mat', 'props/root2.jpg', 1, 1, 0.94);
        const treeCoords: Array<[number, number, number, number]> = [
          [28, -18, 4.8, 0.6],
          [-28, 26, 4.6, 2.1],
        ];
        let trSeed = 5150;
        const trRnd = () => {
          trSeed = (trSeed * 1664525 + 1013904223) >>> 0;
          return trSeed / 4294967296;
        };
        treeCoords.forEach(([tx, tz, th, rot], idx) => {
          placeProp(tree1C, `dt_tree_${idx}`, tx, 0, tz, 3.0, th, 3.0, rot, 0, deadTreeMat);
          this.solidPropBounds.push({
            minX: tx - 0.55, maxX: tx + 0.55, minY: 0, maxY: th, minZ: tz - 0.55, maxZ: tz + 0.55,
          });

          // Only the first tree gets root clusters; the second tree has clean ground around its base
          if (idx === 0) {
            const rootCount = 5;
            for (let r = 0; r < rootCount; r++) {
              const ang = (r / rootCount) * Math.PI * 2 + (trRnd() - 0.5) * 0.6;
              const dist = 0.22 + trRnd() * 0.28;
              const len = 0.75 + trRnd() * 0.55;
              const rootSeg = MeshBuilder.CreateCylinder(
                `dt_root_${idx}_${r}`,
                { diameterTop: 0.12, diameterBottom: 0.3, height: len, tessellation: 8 },
                this.scene,
              );
              rootSeg.position.set(tx + Math.cos(ang) * dist, 0.06, tz + Math.sin(ang) * dist);
              rootSeg.rotation.y = -ang + Math.PI / 2;
              rootSeg.rotation.x = 1.42 + (trRnd() - 0.5) * 0.15;
              rootSeg.material = r % 2 === 0 ? root1Mat : root2Mat;
              this.shadowGen.addShadowCaster(rootSeg);
            }
          }
        });
      }

      // Additional dead_tree_2 trees + tree stumps
      if (tree2C) {
        placeProp(tree2C, 'dt_tree2_0', -29, 0, -24, 2.8, 4.4, 2.8, 0.9, 0, deadTreeMat);
        placeProp(tree2C, 'dt_tree2_1', 29, 0, 20, 2.9, 4.7, 2.9, 2.4, 0, deadTreeMat);
        this.solidPropBounds.push(
          { minX: -29.55, maxX: -28.45, minY: 0, maxY: 4.4, minZ: -24.55, maxZ: -23.45 },
          { minX: 28.45, maxX: 29.55, minY: 0, maxY: 4.7, minZ: 19.45, maxZ: 20.55 },
        );
      }

      const stumpTopMat = this.makeTexMat('dtStumpTopMat', 'indoor_wood.jpg', 1, 1, 0.88);
      const stumpCoords: Array<[number, number, number, number]> = [
        [-22, -26, 0.65, 0.62],
        [23, -24, 0.75, 0.54],
        [-25, 19, 0.58, 0.7],
        [12, -28, 0.62, 0.5],
      ];
      stumpCoords.forEach(([sx, sz, sd, sh], idx) => {
        const stump = MeshBuilder.CreateCylinder(
          `dt_stump_${idx}`,
          { diameterTop: sd * 0.88, diameterBottom: sd * 1.15, height: sh, tessellation: 10 },
          this.scene,
        );
        stump.position.set(sx, sh / 2, sz);
        stump.material = deadTreeMat;
        this.shadowGen.addShadowCaster(stump);
        const top = MeshBuilder.CreateDisc(`dt_stump_top_${idx}`, { radius: sd * 0.43, tessellation: 10 }, this.scene);
        top.position.set(sx, sh + 0.005, sz);
        top.rotation.x = Math.PI / 2;
        top.material = stumpTopMat;
        this.solidPropBounds.push({
          minX: sx - sd * 0.55, maxX: sx + sd * 0.55, minY: 0, maxY: sh, minZ: sz - sd * 0.55, maxZ: sz + sd * 0.55,
        });
      });

      // Boulders using unused boulder1..3 & rock_moss textures
      if (rockC) {
        const boulderMats = [
          this.makeTexMat('dtBoulder1Mat', 'props/boulder1.jpg', 1, 1, 0.95),
          this.makeTexMat('dtBoulder2Mat', 'props/boulder2.jpg', 1, 1, 0.95),
          this.makeTexMat('dtBoulder3Mat', 'props/boulder3.jpg', 1, 1, 0.95),
          this.makeTexMat('dtRockMossMat', 'props/rock_moss.jpg', 1, 1, 0.95),
        ];
        const boulderSpots: Array<[number, number, number, number, number, number]> = [
          [-32, -28, 2.2, 1.85, 0.5, 1.5],
          [-32, 30, 2.2, 1.85, 2.1, 1.5],
          [32, 31, 2.2, 1.85, 0.8, -1.5],
        ];
        boulderSpots.forEach(([bx, bz, bs, bh, brot, stepDx], idx) => {
          // Lower stepping stone beside the tall corner boulder so players can climb up & jump over the 2.85m fence
          const sx = bx + stepDx;
          const sz = bz + (bz < 0 ? 1.3 : -1.3);
          placeProp(rockC, `dt_boulder_step_${idx}`, sx, 0, sz, 1.4, 0.95, 1.4, brot + 0.9, 0, boulderMats[(idx + 1) % boulderMats.length]);
          this.solidPropBounds.push({
            minX: sx - 0.65, maxX: sx + 0.65, minY: 0, maxY: 0.95, minZ: sz - 0.65, maxZ: sz + 0.65,
          });

          placeProp(rockC, `dt_boulder_${idx}`, bx, 0, bz, bs, bh, bs, brot, 0, boulderMats[idx % boulderMats.length]);
          this.solidPropBounds.push({
            minX: bx - bs * 0.48, maxX: bx + bs * 0.48, minY: 0, maxY: bh * 0.96, minZ: bz - bs * 0.48, maxZ: bz + bs * 0.48,
          });
        });
      }

      // Unused industrial & street props: open barrels, open crates, pipes, bollards
      if (barrelOpenC) {
        placeProp(barrelOpenC, 'dt_barrel_open_0', 11.2, 0, 14.5, 0.95, 1.1, 0.95, 0.4, 0, barrelMat);
        placeProp(barrelOpenC, 'dt_barrel_open_1', -11.4, 0, -21.2, 0.95, 1.1, 0.95, 1.1, 0, barrelMat);
        this.solidPropBounds.push(
          { minX: 10.7, maxX: 11.7, minY: 0, maxY: 1.1, minZ: 14.0, maxZ: 15.0 },
          { minX: -11.9, maxX: -10.9, minY: 0, maxY: 1.1, minZ: -21.7, maxZ: -20.7 },
        );
      }
      if (crateOpenC) {
        placeProp(crateOpenC, 'dt_crate_open_0', 16.5, 0, 9.8, 1.1, 0.95, 1.1, 0.3, 0, crateMat);
        placeProp(crateOpenC, 'dt_crate_open_1', -7.2, 0, 8.2, 1.1, 0.95, 1.1, 1.2, 0, crateMat);
        this.solidPropBounds.push(
          { minX: 15.95, maxX: 17.05, minY: 0, maxY: 0.95, minZ: 9.25, maxZ: 10.35 },
          { minX: -7.75, maxX: -6.65, minY: 0, maxY: 0.95, minZ: 7.65, maxZ: 8.75 },
        );
      }
      if (pipeC) {
        placeProp(pipeC, 'dt_pipe_0', 22.8, 0, 11.5, 2.2, 0.55, 0.55, 0.25, 0, metalWallMat);
        placeProp(pipeC, 'dt_pipe_1', -22.8, 0, -9.8, 2.0, 0.5, 0.5, 1.4, 0, metalWallMat);
        this.solidPropBounds.push(
          { minX: 21.7, maxX: 23.9, minY: 0, maxY: 0.55, minZ: 11.1, maxZ: 11.9 },
          { minX: -23.3, maxX: -22.3, minY: 0, maxY: 0.5, minZ: -10.8, maxZ: -8.8 },
        );
      }
      if (bollardC) {
        const bollardMat = makeMat('dtBollardMat', '#d9a426', 0.65, 0.3);
        for (const [bx, bz] of [[-4.8, -24.5], [4.8, -22.5], [-4.8, 22.5], [4.8, 24.5]] as Array<[number, number]>) {
          placeProp(bollardC, `dt_bollard_${bx}_${bz}`, bx, 0, bz, 0.4, 0.95, 0.4, 0, 0, bollardMat);
          this.solidPropBounds.push({
            minX: bx - 0.22, maxX: bx + 0.22, minY: 0, maxY: 0.95, minZ: bz - 0.22, maxZ: bz + 0.22,
          });
        }
      }

      // Columns flanking NE concrete house entrance (warm limestone)
      if (columnC) {
        const colMat = makeMat('dtColumnMat', '#b5a894', 0.88);
        placeProp(columnC, 'dt_col_0', 12.6, 0, -17.5, 0.55, 3.5, 0.55, 0, 0, colMat, false, true);
        placeProp(columnC, 'dt_col_1', 12.6, 0, -14.5, 0.55, 3.5, 0.55, 0, 0, colMat, false, true);
      }

      // Rustic yard fence segments bordering SW grass yard (weathered timber)
      if (fenceC) {
        const yardFenceMat = this.makeTexMat('dtYardFenceMat', 'indoor_wood.jpg', 2, 1, 0.9);
        yardFenceMat.albedoColor = Color3.FromHexString('#7a5b3e');
        placeProp(fenceC, 'dt_yard_fence_0', -11.8, 0, 21.8, 4.4, 1.35, 0.32, 0, 0, yardFenceMat, false, true);
        placeProp(fenceC, 'dt_yard_fence_1', -24.2, 0, 21.8, 4.4, 1.35, 0.32, 0, 0, yardFenceMat, false, true);
      }

      // 3m sidewalk curb segments along both sides of the main road (paved slab tiles)
      if (sidewalkC) {
        const swTex = new Texture('/assets/models/newpacks/downtown/T_MarbleFloor_BaseColor.png', this.scene);
        swTex.uScale = 1;
        swTex.vScale = 2;
        const swMat = new PBRMaterial('dtSidewalkMat', this.scene);
        swMat.albedoTexture = swTex;
        swMat.albedoColor = Color3.FromHexString('#9fa3a8');
        swMat.metallic = 0.02;
        swMat.roughness = 0.94;
        for (const sz of [-27, -21, -9, 9, 21, 27]) {
          placeProp(sidewalkC, `dt_sw_w_${sz}`, -5.4, 0, sz, 1.6, 0.16, 3.0, Math.PI / 2, 0, swMat);
          placeProp(sidewalkC, `dt_sw_e_${sz}`, 5.4, 0, sz, 1.6, 0.16, 3.0, -Math.PI / 2, 0, swMat);
        }
      }

      // 2-lane street section overlaid at the central intersection (damaged weathered asphalt)
      if (street2C) {
        const streetTex = new Texture('/assets/models/newpacks/downtown/T_Concrete_Asphalt_BaseColor.png', this.scene);
        streetTex.uScale = 2;
        streetTex.vScale = 3;
        const street2Mat = new PBRMaterial('dtStreet2AsphaltMat', this.scene);
        street2Mat.albedoTexture = streetTex;
        street2Mat.metallic = 0.02;
        street2Mat.roughness = 0.96;
        placeProp(street2C, 'dt_street_2lane', 0, 0.015, 0, 9.2, 0.04, 16.0, 0, 0, street2Mat);
      }

      // Ornate designed window frame resting against SW house exterior wall
      if (winRoundC) {
        const winFrameMat = makeMat('dtWinFrameMat', '#5c4028', 0.88);
        placeProp(winRoundC, 'dt_lean_window', -12.6, 0, 19.2, 1.4, 1.6, 0.25, Math.PI / 2, -0.18, winFrameMat);
      }

      // Interior & porch furnishing for the 1-story gable house at (-27, 0, 0) — clear of wine barrels at (-28.8, ±2.0)
      if (carpet1C) placeProp(carpet1C, 'dt_gab_rug', -26.8, 0.02, 0.0, 2.6, 0.05, 2.2, 0);
      if (tableC) placeProp(tableC, 'dt_gab_table', -25.6, 0.02, 2.1, 1.3, 0.8, 0.9, 0, 0, undefined, false, true);
      if (stoolC) this.registerMovable(placeProp(stoolC, 'dt_gab_stool', -26.5, 0.02, 2.1, 0.55, 0.68, 0.55, 0.3, 0, oldStoolMat), 0.02, 0);
      if (lightDeskC) this.registerMovable(placeProp(lightDeskC, 'dt_gab_lamp', -25.6, 0.82, 2.2, 0.32, 0.42, 0.32, 0), 0.02, 0);
      if (shortClosetC) placeProp(shortClosetC, 'dt_gab_cab', -25.7, 0.02, -2.6, 1.2, 1.5, 0.7, 0, 0, oldCabMat, false, true);
      if (plantC) placeProp(plantC, 'dt_gab_planter', -23.0, 0, 2.1, 0.85, 0.75, 0.85, 0, 0, undefined, false, true);
      if (crateC) placeProp(crateC, 'dt_gab_crate', -23.0, 0, -2.2, 0.85, 0.85, 0.85, 0.15, 0, crateMat, false, true);

      // Two climb-back-in exterior ladders on the east fence (both ladder_sectioned.jpg & ladder_wooden2.jpg)
      const ladderSectionedMat = this.makeTexMat('dtFenceLadderSecMat', 'props/ladder_sectioned.jpg', 1, 1, 0.72);
      const ladderWooden2Mat = this.makeTexMat('dtFenceLadderWoodMat', 'props/ladder_wooden2.jpg', 1, 1, 0.86);
      const buildFenceLadder = (name: string, lz: number, mat: PBRMaterial) => {
        const baseX = ARENA_HALF_SIZE + 1.55;
        const topX = ARENA_HALF_SIZE + 0.52;
        const topY = 3.05;
        const dx = baseX - topX;
        const len = Math.hypot(dx, topY);
        const tiltZ = Math.atan2(dx, topY);
        const lRoot = new TransformNode(name, this.scene);
        lRoot.position.set((baseX + topX) * 0.5, topY * 0.5, lz);
        lRoot.rotation.z = tiltZ;

        for (const rz of [-0.28, 0.28]) {
          const rail = MeshBuilder.CreateBox(`${name}_rail_${rz}`, { width: 0.08, height: len, depth: 0.08 }, this.scene);
          rail.position.set(0, 0, rz);
          rail.material = mat;
          rail.parent = lRoot;
          this.shadowGen.addShadowCaster(rail);
        }
        const rungs = 9;
        for (let r = 0; r < rungs; r++) {
          const ry = -len * 0.44 + (r / (rungs - 1)) * (len * 0.88);
          const rung = MeshBuilder.CreateCylinder(`${name}_rung_${r}`, { diameter: 0.055, height: 0.56, tessellation: 8 }, this.scene);
          rung.position.set(0, ry, 0);
          rung.rotation.x = Math.PI / 2;
          rung.material = mat;
          rung.parent = lRoot;
        }
        this.ladderZones.push({
          minX: topX - 0.35,
          maxX: baseX + 0.35,
          minZ: lz - 0.55,
          maxZ: lz + 0.55,
          baseX,
          topX,
          topY,
        });
      };
      buildFenceLadder('dt_fence_ladder_sectioned', -7.5, ladderSectionedMat);
      buildFenceLadder('dt_fence_ladder_wooden', -4.5, ladderWooden2Mat);

      this.populateClutterAndFence();
    }
    this.markPhaseReady();
  }

  private populateClutterAndFence() {
    const makePropTexMat = (name: string, file: string, hasAlpha = false, tintHex?: string) => {
      const tex = new Texture(`/assets/textures/props/${file}`, this.scene);
      tex.hasAlpha = hasAlpha;
      const mat = new PBRMaterial(name, this.scene);
      mat.albedoTexture = tex;
      if (hasAlpha) mat.useAlphaFromAlbedoTexture = true;
      if (tintHex) mat.albedoColor = Color3.FromHexString(tintHex);
      mat.roughness = 0.86;
      mat.metallic = 0.08;
      return mat;
    };

    const cigMat = makePropTexMat('clutterCigMat', 'cig_pack.jpg');
    const trashMat = makePropTexMat('clutterTrashMat', 'trashbag.jpg');
    const ammoMat = makePropTexMat('clutterAmmoMat', 'ammo_box.jpg');
    const milMat = makePropTexMat('clutterMilMat', 'mil_crate.jpg');
    const jerryRedMat = makePropTexMat('clutterJerryRedMat', 'jerrycan_red.jpg');
    const jerryGreenMat = makePropTexMat('clutterJerryGreenMat', 'jerrycan_green.jpg');
    const propaneMat = makePropTexMat('clutterPropaneMat', 'propane.jpg');
    const propaneBlueMat = makePropTexMat('clutterPropaneBlueMat', 'propane.jpg', false, '#60a5fa');
    const suitcaseMat = makePropTexMat('clutterSuitcaseMat', 'suitcase.jpg');

    const fenceMat = makePropTexMat('clutterFenceMat', 'fence_wire.png', true);
    fenceMat.backFaceCulling = false;
    const paintedFenceMat = makePropTexMat('clutterFencePaintedMat', 'fence_wire.png', true, '#7a533d');
    paintedFenceMat.backFaceCulling = false;
    const postMat = new PBRMaterial('clutterPostMat', this.scene);
    postMat.albedoColor = Color3.FromHexString('#525860');
    postMat.metallic = 0.4;
    postMat.roughness = 0.6;
    const paintedPostMat = new PBRMaterial('clutterPaintedPostMat', this.scene);
    paintedPostMat.albedoColor = Color3.FromHexString('#5c3e2c');
    paintedPostMat.metallic = 0.2;
    paintedPostMat.roughness = 0.75;

    // Only two chainlink gates near the perimeter fence: one bare steel, one painted
    const fences: Array<[number, number, number, number, boolean]> = [
      [-12, -33.0, 0, 0.22, false],
      [14, 33.0, Math.PI, 0.2, true],
    ];
    fences.forEach(([fx, fz, ry, tilt, painted], idx) => {
      const root = new TransformNode(`lean_fence_${idx}`, this.scene);
      const panel = MeshBuilder.CreateBox(`lf_panel_${idx}`, { width: 4.2, height: 2.2, depth: 0.04 }, this.scene);
      panel.position.y = 1.1;
      panel.material = painted ? paintedFenceMat : fenceMat;
      panel.parent = root;
      for (const px of [-2.08, 2.08]) {
        const post = MeshBuilder.CreateCylinder(`lf_post_${idx}_${px}`, { diameter: 0.08, height: 2.3 }, this.scene);
        post.position.set(px, 1.15, 0);
        post.material = painted ? paintedPostMat : postMat;
        post.parent = root;
      }
      root.position.set(fx, 0, fz);
      root.rotation.y = ry;
      root.rotation.x = tilt;
      this.solidPropBounds.push({
        minX: fx - 2.1,
        maxX: fx + 2.1,
        minY: 0,
        maxY: 2.25,
        minZ: fz - 0.3,
        maxZ: fz + 0.3,
      });
    });

    // Seeded pseudo-random clutter placement
    let seed = 7719;
    const rnd = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };

    // Cigarette packs: 1 on House 0 dining table, 1 on House 2 desk, + 6 randomized outside on ground
    const cigLocations: Array<[number, number, number]> = [
      [-16.9, 0.84, -14.1],
      [-14.5, 4.46, 16.9],
      [-4.2, 0.03, 2.4],
      [3.8, 0.03, -6.5],
      [-6.8, 0.03, -15.2],
      [6.2, 0.03, 14.8],
      [-1.5, 0.03, 22.0],
      [12.4, 0.03, -2.5],
    ];
    cigLocations.forEach(([cx, cy, cz], i) => {
      const pack = MeshBuilder.CreateBox(`cig_pack_${i}`, { width: 0.09, height: 0.03, depth: 0.14 }, this.scene);
      pack.position.set(cx, cy, cz);
      pack.rotation.y = rnd() * Math.PI * 2;
      pack.material = cigMat;
      this.registerMovable(pack, cy > 1 ? 3.6 : 0.015, 0.015);
    });

    // trashbags along curbs, alleys and walls
    const trashSpots: Array<[number, number]> = [
      [-8.2, -10.5], [-8.6, -11.1], [8.5, 11.2], [9.1, 10.6],
      [-23.2, -6.0], [23.8, 8.2], [-4.8, 25.0], [5.2, -25.4],
    ];
    trashSpots.forEach(([tx, tz], i) => {
      const bag = MeshBuilder.CreateSphere(`trashbag_${i}`, { diameterX: 0.72, diameterY: 0.58, diameterZ: 0.68, segments: 10 }, this.scene);
      bag.position.set(tx + (rnd() - 0.5) * 0.4, 0.25, tz + (rnd() - 0.5) * 0.4);
      bag.rotation.y = rnd() * Math.PI;
      bag.material = trashMat;
      this.shadowGen.addShadowCaster(bag);
      this.registerMovable(bag, 0, 0.25);
    });

    // jerrycans near cars, tank and yards
    const jerrySpots: Array<[number, number, boolean]> = [
      [-4.4, -11.5, true], [4.4, 11.8, false], [-1.8, 3.4, true],
      [2.1, -3.5, false], [-21.7, 1.8, true], [12.1, -19.5, false],
    ];
    jerrySpots.forEach(([jx, jz, isRed], i) => {
      const can = MeshBuilder.CreateBox(`jerry_${i}`, { width: 0.34, height: 0.48, depth: 0.22 }, this.scene);
      can.position.set(jx, 0.24, jz);
      can.rotation.y = rnd() * Math.PI * 2;
      can.material = isRed ? jerryRedMat : jerryGreenMat;
      this.shadowGen.addShadowCaster(can);
      this.registerMovable(can, 0, 0.24);
    });

    // Propane tanks (varied colors)
    const propaneSpots: Array<[number, number, boolean]> = [
      [-12.2, -19.2, false], [12.3, 19.4, true], [-22.0, -2.8, false],
      [24.5, 4.2, true], [-7.2, 23.0, false], [7.5, -23.0, true],
    ];
    propaneSpots.forEach(([px, pz, isBlue], i) => {
      const tank = MeshBuilder.CreateCylinder(`propane_${i}`, { diameter: 0.38, height: 0.72, tessellation: 14 }, this.scene);
      tank.position.set(px, 0.36, pz);
      tank.material = isBlue ? propaneBlueMat : propaneMat;
      this.shadowGen.addShadowCaster(tank);
      this.registerMovable(tank, 0, 0.36);
    });

    // Ammo boxes & wooden military crates near the tank and barricades
    const milSpots: Array<[number, number, boolean]> = [
      [-3.4, -2.5, true], [3.6, 2.2, false], [-4.8, 4.2, true],
      [4.6, -4.4, false], [24.8, -3.2, false], [-11.5, 5.2, true],
    ];
    milSpots.forEach(([mx, mz, isAmmo], i) => {
      const box = MeshBuilder.CreateBox(`mil_${i}`, {
        width: isAmmo ? 0.45 : 0.95,
        height: isAmmo ? 0.28 : 0.45,
        depth: isAmmo ? 0.26 : 0.55,
      }, this.scene);
      box.position.set(mx, isAmmo ? 0.14 : 0.22, mz);
      box.rotation.y = rnd() * Math.PI;
      box.material = isAmmo ? ammoMat : milMat;
      this.shadowGen.addShadowCaster(box);
      this.registerMovable(box, 0, isAmmo ? 0.14 : 0.22);
    });

    // Plastic crates (varied colors) & vintage suitcases
    const crateColors = ['#2563eb', '#dc2626', '#ca8a04', '#0d9488'];
    for (let i = 0; i < 6; i++) {
      const pMat = new PBRMaterial(`plasticCrateMat_${i}`, this.scene);
      pMat.albedoColor = Color3.FromHexString(crateColors[i % crateColors.length]);
      pMat.roughness = 0.65;
      pMat.metallic = 0.05;
      const pc = MeshBuilder.CreateBox(`plastic_crate_${i}`, { width: 0.58, height: 0.38, depth: 0.42 }, this.scene);
      const px = (i % 2 === 0 ? -1 : 1) * (10 + rnd() * 14);
      const pz = (i < 3 ? -1 : 1) * (4 + rnd() * 16);
      pc.position.set(px, 0.19, pz);
      pc.rotation.y = rnd() * Math.PI;
      pc.material = pMat;
      this.shadowGen.addShadowCaster(pc);
      this.registerMovable(pc, 0, 0.19);
    }

    const suitcaseSpots: Array<[number, number]> = [[-13.5, -12.5], [14.2, 12.8], [-25.5, 2.4]];
    suitcaseSpots.forEach(([sx, sz], i) => {
      const sc = MeshBuilder.CreateBox(`suitcase_${i}`, { width: 0.68, height: 0.24, depth: 0.48 }, this.scene);
      sc.position.set(sx, 0.12, sz);
      sc.rotation.y = rnd() * Math.PI;
      sc.material = suitcaseMat;
      this.shadowGen.addShadowCaster(sc);
      this.registerMovable(sc, 0, 0.12);
    });

    // Compost bags beside the northeast tree (28, -18)
    const compostMat = makePropTexMat('clutterCompostMat', 'compost.jpg');
    const compostSpots: Array<[number, number, number]> = [
      [26.2, 0.14, -16.8],
      [26.6, 0.14, -17.4],
      [26.4, 0.36, -17.0],
    ];
    compostSpots.forEach(([cx, cy, cz], i) => {
      const bag = MeshBuilder.CreateBox(`compost_${i}`, { width: 0.65, height: 0.24, depth: 0.45 }, this.scene);
      bag.position.set(cx, cy, cz);
      bag.rotation.y = i * 0.5;
      bag.material = compostMat;
      this.shadowGen.addShadowCaster(bag);
      this.registerMovable(bag, 0, 0.12);
    });

    // Vintage binoculars on 2nd-floor window sills
    const binoMat = makePropTexMat('clutterBinoMat', 'binocular.jpg');
    for (const [bx, bz] of [[-18, -11.0], [18, -11.0]] as Array<[number, number]>) {
      const bino = MeshBuilder.CreateBox(`bino_${bx}`, { width: 0.22, height: 0.09, depth: 0.18 }, this.scene);
      bino.position.set(bx, 4.65, bz);
      bino.rotation.y = 0.2;
      bino.material = binoMat;
      this.registerMovable(bino, 3.6, 0.045);
    }

    this.populateSpecialItems(makePropTexMat);
  }

  private populateSpecialItems(
    makePropTexMat: (name: string, file: string, hasAlpha?: boolean, tintHex?: string) => PBRMaterial,
  ) {
    const tvMat = makePropTexMat('spTvMat', 'tv.jpg');
    const pillowMat = makePropTexMat('spPillowMat', 'pillow.jpg');
    const vaseMat = makePropTexMat('spVaseMat', 'vase.jpg');
    const mirrorMat = makePropTexMat('spMirrorMat', 'mirror_frame.jpg');
    const camMat = makePropTexMat('spCamMat', 'camera.jpg');
    const foodMat = makePropTexMat('spFoodMat', 'food_box.jpg');
    const gallonMat = makePropTexMat('spGallonMat', 'gallon.jpg');
    const clean1Mat = makePropTexMat('spClean1Mat', 'cleaner1.jpg');
    const clean2Mat = makePropTexMat('spClean2Mat', 'cleaner2.jpg');
    const wickerMat = makePropTexMat('spWickerMat', 'wicker.jpg');
    const barrelMat = makePropTexMat('spWineBarrelMat', 'wine_barrel.jpg');
    const trashCanMat = makePropTexMat('spMetalTrashMat', 'metal_trash.jpg');
    const cardMat = makePropTexMat('spCardboardMat', 'cardboard.jpg');
    const sprayMat = makePropTexMat('spSprayMat', 'spray1.jpg');
    const rustedCanMat = makePropTexMat('spRustedCanMat', 'rusted_can.jpg');
    const oilCanMat = makePropTexMat('spOilCanMat', 'oil_can.jpg');

    const houses: Array<[number, number, number]> = [
      [-18, -16, 1],
      [18, -16, -1],
      [-18, 16, 1],
    ];

    houses.forEach(([cx, cz, dir], idx) => {
      // Living room: TV, throw pillows on couch & bed, vase on round table
      if (idx < 2) {
        const tv = MeshBuilder.CreateBox(`sp_tv_${idx}`, { width: 0.95, height: 0.62, depth: 0.14 }, this.scene);
        tv.position.set(cx + dir * 1.4, idx === 0 ? 1.85 : 0.65, cz - 4.2);
        tv.material = tvMat;
        this.registerMovable(tv, 0, 0.31);
      }
      if (idx !== 2) {
        const couchPillow = MeshBuilder.CreateBox(`sp_cpillow_${idx}`, { width: 0.42, height: 0.28, depth: 0.16 }, this.scene);
        couchPillow.position.set(cx + dir * 1.9, 0.58, cz - 2.6);
        couchPillow.rotation.set(0.25, 0.3, 0);
        couchPillow.material = pillowMat;
        this.registerMovable(couchPillow, 0, 0.14);
      }
      const bedPillow = MeshBuilder.CreateBox(`sp_bpillow_${idx}`, { width: 0.55, height: 0.16, depth: 0.36 }, this.scene);
      bedPillow.position.set(cx + dir * 2.8, 4.18, cz - 3.1);
      bedPillow.material = pillowMat;
      this.registerMovable(bedPillow, 3.6, 0.08);

      if (idx !== 1) {
        const vase = MeshBuilder.CreateCylinder(`sp_vase_${idx}`, { diameterTop: 0.18, diameterBottom: 0.12, height: 0.34, tessellation: 12 }, this.scene);
        vase.position.set(cx + dir * 1.2, 0.84, cz - 0.8);
        vase.material = vaseMat;
        this.registerMovable(vase, 0, 0.17);

        const mirror = MeshBuilder.CreateBox(`sp_mirror_${idx}`, { width: 0.75, height: 1.05, depth: 0.06 }, this.scene);
        mirror.position.set(cx + dir * 0.6, 5.2, cz - 4.72);
        mirror.material = mirrorMat;
      }

      if (idx >= 1) {
        const cam = MeshBuilder.CreateBox(`sp_cam_${idx}`, { width: 0.16, height: 0.11, depth: 0.12 }, this.scene);
        cam.position.set(cx + dir * 3.4, 4.5, cz + 1.0);
        cam.rotation.y = 0.4;
        cam.material = camMat;
        this.registerMovable(cam, 3.6, 0.055);
      }

      // Kitchen & Bathroom: food boxes, gallon bottles, cleaner bottles, wicker baskets
      const food = MeshBuilder.CreateBox(`sp_food_${idx}`, { width: 0.24, height: 0.3, depth: 0.14 }, this.scene);
      food.position.set(cx + dir * (idx === 1 ? 0.8 : 1.5), 0.97, cz + 1.7);
      food.rotation.y = idx * 0.6;
      food.material = foodMat;
      this.registerMovable(food, 0, 0.15);

      const gallon = MeshBuilder.CreateCylinder(`sp_gallon_${idx}`, { diameter: 0.24, height: 0.38, tessellation: 12 }, this.scene);
      gallon.position.set(cx - dir * 1.9, 0.19, cz + 3.4);
      gallon.material = gallonMat;
      this.registerMovable(gallon, 0, 0.19);

      const cl1 = MeshBuilder.CreateCylinder(`sp_cl1_${idx}`, { diameter: 0.1, height: 0.28, tessellation: 10 }, this.scene);
      cl1.position.set(cx + dir * 1.3, 1.14, cz + 4.0);
      cl1.material = clean1Mat;
      this.registerMovable(cl1, 0, 0.14);

      const cl2 = MeshBuilder.CreateCylinder(`sp_cl2_${idx}`, { diameter: 0.1, height: 0.26, tessellation: 10 }, this.scene);
      cl2.position.set(cx - dir * 0.4, 4.68, cz + 4.1);
      cl2.material = clean2Mat;
      this.registerMovable(cl2, 3.6, 0.13);

      const wicker = MeshBuilder.CreateCylinder(`sp_wicker_${idx}`, { diameterTop: 0.48, diameterBottom: 0.36, height: 0.42, tessellation: 14 }, this.scene);
      wicker.position.set(cx + dir * 2.1, 3.81, cz + 3.2);
      wicker.material = wickerMat;
      this.registerMovable(wicker, 3.6, 0.21);
    });

    // Wine barrels inside the 1-story gable house (-27, 0, 0)
    for (const wz of [-2.0, 2.0]) {
      const wb = MeshBuilder.CreateCylinder(`sp_wbarrel_${wz}`, { diameter: 0.72, height: 0.95, tessellation: 16 }, this.scene);
      wb.position.set(-28.8, 0.48, wz);
      wb.material = barrelMat;
      this.shadowGen.addShadowCaster(wb);
      this.solidPropBounds.push({
        minX: -29.16, maxX: -28.44, minY: 0, maxY: 0.95, minZ: wz - 0.36, maxZ: wz + 0.36,
      });
    }

    // Cardboard boxes stacked in the emptied house (18, 16)
    for (const [bx, by, bz] of [[15.8, 0.25, 13.5], [16.4, 0.25, 13.8], [16.0, 0.7, 13.6]] as Array<[number, number, number]>) {
      const cb = MeshBuilder.CreateBox(`sp_card_${bx}_${by}`, { width: 0.6, height: 0.48, depth: 0.5 }, this.scene);
      cb.position.set(bx, by, bz);
      cb.rotation.y = bx * 0.4;
      cb.material = cardMat;
      this.registerMovable(cb, 0, 0.24);
    }

    // Metal trash cans along curbs beside trashbags
    for (const [tx, tz] of [[-8.8, -9.8], [8.8, 10.0], [-5.4, 24.5], [5.8, -24.8]] as Array<[number, number]>) {
      const tc = MeshBuilder.CreateCylinder(`sp_tcan_${tx}`, { diameterTop: 0.56, diameterBottom: 0.46, height: 0.78, tessellation: 14 }, this.scene);
      tc.position.set(tx, 0.39, tz);
      tc.material = trashCanMat;
      this.shadowGen.addShadowCaster(tc);
      this.registerMovable(tc, 0, 0.39);
    }

    // Spray paint bottles near the 2 leaning gates
    for (const [sx, sz] of [[-11.2, -32.1], [-11.5, -32.2], [13.4, 32.1]] as Array<[number, number]>) {
      const sp = MeshBuilder.CreateCylinder(`sp_spray_${sx}`, { diameter: 0.08, height: 0.22, tessellation: 10 }, this.scene);
      sp.position.set(sx, 0.11, sz);
      sp.material = sprayMat;
      this.registerMovable(sp, 0, 0.11);
    }

    // Rusted cans & oil cans near vehicles and tank (clear of car & planter bounds)
    for (const [ox, oz, isOil] of [
      [-1.2, -3.4, true], [1.4, 3.4, false], [-4.4, -10.6, true], [4.4, 11.0, false], [-21.5, 2.5, true],
    ] as Array<[number, number, boolean]>) {
      const oc = MeshBuilder.CreateCylinder(`sp_can_${ox}`, { diameter: isOil ? 0.14 : 0.11, height: isOil ? 0.24 : 0.16, tessellation: 10 }, this.scene);
      oc.position.set(ox, isOil ? 0.12 : 0.08, oz);
      oc.material = isOil ? oilCanMat : rustedCanMat;
      this.registerMovable(oc, 0, isOil ? 0.12 : 0.08);
    }

    // Kid-painted messy wall patch on SE house solid street wall (z=11.0..14.4, clear of doorway) + randomized spraypaint bottles
    const kidTex = new DynamicTexture('dtKidPaintTex', { width: 512, height: 256 }, this.scene, true);
    const kCtx = kidTex.getContext();
    kCtx.clearRect(0, 0, 512, 256);
    const kidColors = ['#dc2626', '#eab308', '#2563eb', '#16a34a', '#9333ea', '#f97316', '#111827'];
    let ks = 313;
    const krnd = () => {
      ks = (ks * 1664525 + 1013904223) >>> 0;
      return ks / 4294967296;
    };
    // Jagged overlapping scribbles
    for (let i = 0; i < 45; i++) {
      kCtx.strokeStyle = kidColors[i % kidColors.length];
      kCtx.lineWidth = 3 + krnd() * 14;
      kCtx.beginPath();
      let sx = 15 + krnd() * 480;
      let sy = 25 + krnd() * 200;
      kCtx.moveTo(sx, sy);
      const segs = 3 + Math.floor(krnd() * 5);
      for (let g = 0; g < segs; g++) {
        sx += (krnd() - 0.5) * 90;
        sy += (krnd() - 0.5) * 70;
        kCtx.lineTo(sx, sy);
      }
      kCtx.stroke();
    }
    // Paint splatters & messy vertical drips
    for (let d = 0; d < 85; d++) {
      kCtx.fillStyle = kidColors[d % kidColors.length];
      const dx = 15 + krnd() * 480;
      const dy = 20 + krnd() * 210;
      kCtx.fillRect(dx, dy, 2 + krnd() * 8, 2 + krnd() * 8);
      if (d % 3 === 0) {
        kCtx.fillRect(dx, dy, 2 + krnd() * 3, 18 + krnd() * 45);
      }
    }
    kidTex.update();
    kidTex.hasAlpha = true;
    const kidMat = new PBRMaterial('dtKidPaintMat', this.scene);
    kidMat.albedoTexture = kidTex;
    kidMat.useAlphaFromAlbedoTexture = true;
    kidMat.roughness = 0.94;
    const mural = MeshBuilder.CreatePlane('dt_kid_mural', { width: 3.1, height: 1.76 }, this.scene);
    mural.position.set(12.76, 0.88, 12.7);
    mural.rotation.y = Math.PI / 2;
    mural.material = kidMat;

    const spraySpots: Array<[number, number, boolean]> = [
      [12.35, 11.4, false],
      [11.7, 12.2, true],
      [12.45, 13.7, false],
      [11.4, 13.1, true],
    ];
    spraySpots.forEach(([sx, sz, tipped], i) => {
      const sp = MeshBuilder.CreateCylinder(`mural_spray_${i}`, { diameter: 0.08, height: 0.22, tessellation: 10 }, this.scene);
      sp.position.set(sx, tipped ? 0.04 : 0.11, sz);
      if (tipped) {
        sp.rotation.x = Math.PI / 2;
        sp.rotation.z = krnd() * Math.PI;
      } else {
        sp.rotation.y = krnd() * Math.PI;
      }
      sp.material = sprayMat;
      this.registerMovable(sp, 0, tipped ? 0.04 : 0.11);
    });

    // Real street-graffiti "ckB" throw-up + official Nervos Network emblem underneath (#3CC68A / #111827 / #ffffff)
    const ckbTex = new DynamicTexture('dtCkbTagTex', { width: 512, height: 384 }, this.scene, true);
    const cCtx = ckbTex.getContext() as unknown as CanvasRenderingContext2D;
    cCtx.clearRect(0, 0, 512, 384);
    let cSeed = 7719;
    const crnd = () => {
      cSeed = (cSeed * 1664525 + 1013904223) >>> 0;
      return cSeed / 4294967296;
    };
    const drawDrip = (x: number, y: number, len: number, color: string) => {
      cCtx.save();
      cCtx.strokeStyle = color;
      cCtx.lineWidth = 3 + crnd() * 3.5;
      cCtx.lineCap = 'round';
      cCtx.globalAlpha = 0.85;
      cCtx.beginPath();
      cCtx.moveTo(x, y);
      cCtx.lineTo(x + (crnd() - 0.5) * 3, y + len);
      cCtx.stroke();
      cCtx.beginPath();
      cCtx.arc(x, y + len, cCtx.lineWidth * 0.65, 0, Math.PI * 2);
      cCtx.fillStyle = color;
      cCtx.fill();
      cCtx.restore();
    };

    // Soft airbrushed spray halo behind graffiti
    for (const [hx, hy, hr, col] of [
      [256, 110, 145, 'rgba(17, 24, 39, 0.45)'],
      [256, 105, 115, 'rgba(60, 198, 138, 0.28)'],
      [256, 266, 95, 'rgba(17, 24, 39, 0.42)'],
      [256, 266, 75, 'rgba(60, 198, 138, 0.25)'],
    ] as Array<[number, number, number, string]>) {
      const grad = cCtx.createRadialGradient(hx, hy, 8, hx, hy, hr);
      grad.addColorStop(0, col);
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      cCtx.fillStyle = grad;
      cCtx.fillRect(0, 0, 512, 384);
    }

    // Graffiti throw-up "ckB" (tilted, 3D drop shadow, thick black outline, Nervos green gradient fill + white shine)
    cCtx.save();
    cCtx.translate(256, 112);
    cCtx.rotate(-0.07);
    cCtx.font = 'italic 900 138px Impact, Arial Black, sans-serif';
    cCtx.textAlign = 'center';
    cCtx.textBaseline = 'middle';
    cCtx.lineJoin = 'round';
    cCtx.lineCap = 'round';

    // 3D extruded graffiti shadow
    for (let d = 12; d >= 2; d -= 2) {
      cCtx.lineWidth = 22;
      cCtx.strokeStyle = '#090d11';
      cCtx.strokeText('ckB', d, d);
      cCtx.fillStyle = '#090d11';
      cCtx.fillText('ckB', d, d);
    }
    // Thick black outline
    cCtx.lineWidth = 20;
    cCtx.strokeStyle = '#111827';
    cCtx.strokeText('ckB', 0, 0);

    // Spray-painted Nervos emerald fill gradient
    const textGrad = cCtx.createLinearGradient(0, -68, 0, 68);
    textGrad.addColorStop(0, '#6ee7b7');
    textGrad.addColorStop(0.45, '#3cc68a');
    textGrad.addColorStop(1, '#15803d');
    cCtx.fillStyle = textGrad;
    cCtx.fillText('ckB', 0, 0);

    // Inner white graffiti highlight rim
    cCtx.lineWidth = 4;
    cCtx.strokeStyle = 'rgba(255, 255, 255, 0.72)';
    cCtx.strokeText('ckB', -3, -3);
    cCtx.restore();

    drawDrip(162, 162, 32, '#3cc68a');
    drawDrip(248, 156, 40, '#111827');
    drawDrip(334, 148, 28, '#3cc68a');

    // Official Nervos Network (CKB) SVG logo geometry (34x34 viewBox scaled to 116x116) in graffiti style
    cCtx.save();
    cCtx.translate(198, 208);
    cCtx.rotate(0.04);
    const s = 116 / 34;
    const traceLeftWedge = () => {
      cCtx.beginPath();
      cCtx.moveTo(0.5 * s, 0.5 * s);
      cCtx.lineTo(0.5 * s, 33.5 * s);
      cCtx.lineTo(8.945 * s, 33.5 * s);
      cCtx.lineTo(8.945 * s, 15.519 * s);
      cCtx.lineTo(15.421 * s, 15.519 * s);
      cCtx.closePath();
    };
    const traceRightWedge = () => {
      cCtx.beginPath();
      cCtx.moveTo(25.054 * s, 0.5 * s);
      cCtx.lineTo(25.054 * s, 18.481 * s);
      cCtx.lineTo(18.579 * s, 18.481 * s);
      cCtx.lineTo(33.5 * s, 33.5 * s);
      cCtx.lineTo(33.5 * s, 0.5 * s);
      cCtx.closePath();
    };
    // 3D black outline + fill for both official Nervos wedges
    cCtx.lineJoin = 'round';
    for (const trace of [traceLeftWedge, traceRightWedge]) {
      cCtx.save();
      cCtx.translate(5, 5);
      trace();
      cCtx.fillStyle = '#090d11';
      cCtx.fill();
      cCtx.restore();

      trace();
      cCtx.lineWidth = 10;
      cCtx.strokeStyle = '#111827';
      cCtx.stroke();
      cCtx.fillStyle = '#3cc68a';
      cCtx.fill();
      cCtx.lineWidth = 2.5;
      cCtx.strokeStyle = 'rgba(255,255,255,0.75)';
      cCtx.stroke();
    }
    cCtx.restore();

    drawDrip(205, 322, 26, '#3cc68a');
    drawDrip(306, 324, 30, '#3cc68a');

    // Fine spray-can overspray mist
    for (let i = 0; i < 160; i++) {
      cCtx.fillStyle = i % 4 === 0 ? '#ffffff' : i % 4 === 1 ? '#111827' : '#3cc68a';
      cCtx.globalAlpha = 0.2 + crnd() * 0.45;
      cCtx.beginPath();
      cCtx.arc(85 + crnd() * 340, 28 + crnd() * 330, 1 + crnd() * 3, 0, Math.PI * 2);
      cCtx.fill();
    }
    cCtx.globalAlpha = 1;
    ckbTex.update();
    ckbTex.hasAlpha = true;

    const ckbMat = new PBRMaterial('dtCkbTagMat', this.scene);
    ckbMat.albedoTexture = ckbTex;
    ckbMat.useAlphaFromAlbedoTexture = true;
    ckbMat.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHATEST;
    ckbMat.alphaCutOff = 0.25;
    ckbMat.backFaceCulling = false;
    ckbMat.roughness = 0.85;

    const ckbPlane = MeshBuilder.CreatePlane('dt_ckb_tag', { width: 2.6, height: 1.95 }, this.scene);
    ckbPlane.position.set(-12.74, 1.65, 12.6);
    ckbPlane.rotation.y = Math.PI / 2;
    ckbPlane.material = ckbMat;
    ckbPlane.isPickable = false;

    const ckbSpray = MeshBuilder.CreateCylinder('sp_ckb_spray', { diameter: 0.08, height: 0.22, tessellation: 10 }, this.scene);
    ckbSpray.position.set(-12.2, 0.11, 12.7);
    ckbSpray.rotation.y = 0.7;
    ckbSpray.material = sprayMat;
    this.registerMovable(ckbSpray, 0, 0.11);

    // New batch items in their special places
    const extMat = makePropTexMat('spExtMat', 'extinguisher.jpg');
    const alarmMat = makePropTexMat('spAlarmMat', 'fire_alarm.jpg');
    const secCamMat = makePropTexMat('spSecCamMat', 'sec_cam.jpg');
    const dartMat = makePropTexMat('spDartMat', 'dartboard.jpg');
    const chessMat = makePropTexMat('spChessMat', 'chess.jpg');
    const duckMat = makePropTexMat('spDuckMat', 'duck.jpg');
    const baseMat = makePropTexMat('spBaseMat', 'baseball.jpg');
    const footMat = makePropTexMat('spFootMat', 'football.jpg');
    const socMat = makePropTexMat('spSocMat', 'soccer.jpg');
    const ladMat = makePropTexMat('spLadMat', 'ladder.jpg');
    const broomMat = makePropTexMat('spBroomMat', 'broom.jpg');
    const waterCanMat = makePropTexMat('spWaterCanMat', 'watering_can.jpg');
    const barrierMat = makePropTexMat('spBarrierMat', 'barrier.jpg');
    const rimMat = makePropTexMat('spRimMat', 'wheel_rim.jpg');
    const staplerMat = makePropTexMat('spStaplerMat', 'stapler.jpg');

    // Fire extinguishers & alarms inside Houses 0 & 1 near doorways
    for (const [fx, fz] of [[-13.4, -13.5], [13.4, -13.5]] as Array<[number, number]>) {
      const ext = MeshBuilder.CreateCylinder(`sp_ext_${fx}`, { diameter: 0.18, height: 0.56, tessellation: 12 }, this.scene);
      ext.position.set(fx, 0.28, fz);
      ext.material = extMat;
      this.registerMovable(ext, 0, 0.28);

      const alarm = MeshBuilder.CreateBox(`sp_alarm_${fx}`, { width: 0.08, height: 0.16, depth: 0.14 }, this.scene);
      alarm.position.set(fx < 0 ? -13.24 : 13.24, 1.5, fz);
      alarm.material = alarmMat;
    }

    // Security cameras on exterior building corners
    for (const [sx, sz, ry] of [[-13.0, -11.2, 0.6], [13.0, 11.2, -2.5]] as Array<[number, number, number]>) {
      const sc = MeshBuilder.CreateBox(`sp_seccam_${sx}`, { width: 0.18, height: 0.14, depth: 0.28 }, this.scene);
      sc.position.set(sx, 3.3, sz);
      sc.rotation.y = ry;
      sc.material = secCamMat;
    }

    // Dartboard on House 0 living wall & chess set on round table
    const dart = MeshBuilder.CreateCylinder('sp_dartboard', { diameter: 0.52, height: 0.05, tessellation: 20 }, this.scene);
    dart.position.set(-13.28, 1.65, -18.2);
    dart.rotation.z = Math.PI / 2;
    dart.material = dartMat;

    const chess = MeshBuilder.CreateBox('sp_chess', { width: 0.42, height: 0.04, depth: 0.42 }, this.scene);
    chess.position.set(-16.8, 0.69, -16.8);
    chess.material = chessMat;
    this.registerMovable(chess, 0, 0.02);

    // Rubber duck in 2nd-floor bathtub (House 0 & 2)
    for (const [dx, dz] of [[-15.0, -12.4], [-15.0, 19.6]] as Array<[number, number]>) {
      const duck = MeshBuilder.CreateSphere(`sp_duck_${dz}`, { diameter: 0.16, segments: 8 }, this.scene);
      duck.position.set(dx, 4.05, dz);
      duck.material = duckMat;
      this.registerMovable(duck, 3.6, 0.08);
    }

    // Sports balls in the grass yard (-18, 16) + watering can
    const ball1 = MeshBuilder.CreateSphere('sp_soccer', { diameter: 0.28, segments: 10 }, this.scene);
    ball1.position.set(-11.2, 0.14, 18.0);
    ball1.material = socMat;
    this.registerMovable(ball1, 0, 0.14);

    const ball2 = MeshBuilder.CreateSphere('sp_football', { diameterX: 0.32, diameterY: 0.2, diameterZ: 0.2, segments: 10 }, this.scene);
    ball2.position.set(-10.5, 0.1, 13.5);
    ball2.material = footMat;
    this.registerMovable(ball2, 0, 0.1);

    const ball3 = MeshBuilder.CreateSphere('sp_baseball', { diameter: 0.12, segments: 8 }, this.scene);
    ball3.position.set(-16.5, 4.46, 16.5);
    ball3.material = baseMat;
    this.registerMovable(ball3, 3.6, 0.06);

    const wcan = MeshBuilder.CreateCylinder('sp_watercan', { diameter: 0.28, height: 0.34, tessellation: 12 }, this.scene);
    wcan.position.set(-11.8, 0.17, 15.0);
    wcan.material = waterCanMat;
    this.registerMovable(wcan, 0, 0.17);

    // Wooden broom in House 0 kitchen corner & stapler on House 1 desk
    const broom = MeshBuilder.CreateCylinder('sp_broom', { diameter: 0.05, height: 1.35, tessellation: 8 }, this.scene);
    broom.position.set(-19.8, 0.68, -12.2);
    broom.rotation.z = 0.15;
    broom.material = broomMat;
    this.registerMovable(broom, 0, 0.1);

    const stapler = MeshBuilder.CreateBox('sp_stapler', { width: 0.16, height: 0.06, depth: 0.06 }, this.scene);
    stapler.position.set(14.5, 4.5, -15.2);
    stapler.material = staplerMat;
    this.registerMovable(stapler, 3.6, 0.03);

    // Wooden ladder leaning against NE house wall (clear of AC unit at z=-19.6 & doorway at z=-16)
    const ladder = MeshBuilder.CreateBox('sp_ladder', { width: 0.55, height: 3.6, depth: 0.1 }, this.scene);
    ladder.position.set(12.45, 1.75, -12.4);
    ladder.rotation.z = -0.22;
    ladder.material = ladMat;

    // Concrete roadblocks on main road & rusted wheel rim by car
    const roadblockCoords: Array<[number, number]> = [
      [-2.4, -24.5],
      [2.5, -22.5],
      [-3.4, -6.0],
      [3.4, 6.0],
      [-2.5, 22.5],
      [2.4, 24.5],
    ];
    for (const [bx, bz] of roadblockCoords) {
      const bar = MeshBuilder.CreateBox(`sp_barrier_${bx}_${bz}`, { width: 2.8, height: 1.05, depth: 0.7 }, this.scene);
      bar.position.set(bx, 0.525, bz);
      bar.material = barrierMat;
      this.shadowGen.addShadowCaster(bar);
      this.solidPropBounds.push({
        minX: bx - 1.4, maxX: bx + 1.4, minY: 0, maxY: 1.05, minZ: bz - 0.35, maxZ: bz + 0.35,
      });
    }

    const rim = MeshBuilder.CreateCylinder('sp_wheel_rim', { diameter: 0.52, height: 0.24, tessellation: 14 }, this.scene);
    rim.position.set(-4.2, 0.12, -13.8);
    rim.material = rimMat;
    this.registerMovable(rim, 0, 0.12);

    // Big, obvious compiled-together 3D grass clumps (not everywhere — 3 thick patches using bermuda/grass1/grass2/plant_green)
    const grassMats = [
      this.makeAlphaKeyTexMat('dtBermudaMat', 'props/bermuda.png', false),
      this.makeAlphaKeyTexMat('dtGrass1Mat', 'props/grass1.jpg', true),
      this.makeAlphaKeyTexMat('dtGrass2Mat', 'props/grass2.jpg', true),
      this.makeAlphaKeyTexMat('dtPlantGreenMat', 'props/plant_green.jpg', true),
    ];
    let gSeed = 4242;
    const gRnd = () => {
      gSeed = (gSeed * 1664525 + 1013904223) >>> 0;
      return gSeed / 4294967296;
    };
    const clumpCenters: Array<[number, number]> = [
      [-11.5, 23.5],
      [25.5, -8.5],
      [-24.0, -23.5],
    ];
    clumpCenters.forEach(([cx, cz], cIdx) => {
      const clumpCount = 16;
      for (let i = 0; i < clumpCount; i++) {
        const ang = gRnd() * Math.PI * 2;
        const rad = gRnd() * 1.45;
        const gx = cx + Math.cos(ang) * rad;
        const gz = cz + Math.sin(ang) * rad;
        const w = 0.9 + gRnd() * 0.55;
        const h = 0.72 + gRnd() * 0.48;
        const mat = grassMats[(i + cIdx) % grassMats.length];
        const baseRot = gRnd() * Math.PI;
        for (let p = 0; p < 2; p++) {
          const card = MeshBuilder.CreatePlane(`big_grass_${cIdx}_${i}_${p}`, { width: w, height: h }, this.scene);
          card.position.set(gx, h * 0.45, gz);
          card.rotation.y = baseRot + (p * Math.PI) / 2;
          card.material = mat;
          card.isPickable = false;
        }
      }
    });

    // Fast-scurrying street rat
    const ratMat = this.makeTexMat('streetRatMat', 'rat.jpg', 1, 1, 0.85);
    const tailMat = new PBRMaterial('ratTailMat', this.scene);
    tailMat.albedoColor = Color3.FromHexString('#9c7b78');
    tailMat.roughness = 0.8;

    const ratRoot = new TransformNode('street_rat', this.scene);
    const ratBody = MeshBuilder.CreateSphere('rat_body', { diameterX: 0.2, diameterY: 0.14, diameterZ: 0.36, segments: 8 }, this.scene);
    ratBody.position.set(0, 0.08, 0);
    ratBody.material = ratMat;
    ratBody.parent = ratRoot;

    const ratHead = MeshBuilder.CreateSphere('rat_head', { diameterX: 0.13, diameterY: 0.1, diameterZ: 0.16, segments: 8 }, this.scene);
    ratHead.position.set(0, 0.09, 0.2);
    ratHead.material = ratMat;
    ratHead.parent = ratRoot;

    const ratTail = MeshBuilder.CreateCylinder('rat_tail', { diameterTop: 0.015, diameterBottom: 0.035, height: 0.34, tessellation: 6 }, this.scene);
    ratTail.position.set(0, 0.06, -0.3);
    ratTail.rotation.x = Math.PI / 2.2;
    ratTail.material = tailMat;
    ratTail.parent = ratRoot;

    for (const m of ratRoot.getChildMeshes()) {
      m.isPickable = true;
      m.metadata = { isRat: true };
    }
    ratRoot.position.set(-42, 0, -10);
    ratRoot.setEnabled(false);

    // Small dark rat-holes at the base of the perimeter fence for the rat to dart in & out
    const holeMat = new PBRMaterial('ratHoleMat', this.scene);
    holeMat.albedoColor = Color3.FromHexString('#0b0a09');
    holeMat.roughness = 1.0;
    const holeSpots: Array<[number, number, boolean]> = [
      [-ARENA_HALF_SIZE + 0.52, -10, true],
      [ARENA_HALF_SIZE - 0.52, -10, true],
      [-ARENA_HALF_SIZE + 0.52, 10, true],
      [ARENA_HALF_SIZE - 0.52, 10, true],
      [-2, -ARENA_HALF_SIZE + 0.52, false],
      [-2, ARENA_HALF_SIZE - 0.52, false],
    ];
    holeSpots.forEach(([hx, hz, ew], idx) => {
      const hole = MeshBuilder.CreateBox(
        `dt_rat_hole_${idx}`,
        { width: ew ? 0.08 : 0.42, height: 0.32, depth: ew ? 0.42 : 0.08 },
        this.scene,
      );
      hole.position.set(hx, 0.16, hz);
      hole.material = holeMat;
    });

    this.streetRat = {
      root: ratRoot,
      state: 'wait',
      vel: new Vector3(),
      targetX: 42,
      targetZ: -10,
      nextRunAt: performance.now() + 2500,
    };
  }

  private applyRenderScale() {
    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    const effective = Math.max(1.0, dpr / this.dynScale);
    this.engine.setHardwareScalingLevel(this.isMobile ? Math.min(2.2, effective) : Math.min(1.6, effective));
  }

  private sampleDynRes(frameMs: number, now: number) {
    if (!this.isMobile || frameMs > 250) return;
    if (this.dynWarmup > 0) {
      this.dynWarmup -= 1;
      return;
    }
    if (this.frameRingCount < 30) {
      this.frameRing[this.frameRingCount] = frameMs;
      this.frameRingSum += frameMs;
      this.frameRingCount += 1;
    } else {
      this.frameRingSum -= this.frameRing[this.frameRingIdx];
      this.frameRing[this.frameRingIdx] = frameMs;
      this.frameRingSum += frameMs;
      this.frameRingIdx = (this.frameRingIdx + 1) % 30;
    }
    this.goodFrameStreak = frameMs <= 18.5 ? this.goodFrameStreak + 1 : 0;
    if (now - this.lastDynChangeAt < 2000) return;

    if (this.frameRingCount === 30 && this.frameRingSum / 30 > 22 && this.dynScale > 0.6) {
      this.dynScale = Math.max(0.6, Math.round((this.dynScale - 0.1) * 10) / 10);
      this.applyRenderScale();
      this.lastDynChangeAt = now;
      this.frameRingCount = 0;
      this.frameRingSum = 0;
      this.goodFrameStreak = 0;
    } else if (this.goodFrameStreak >= 120 && this.dynScale < 0.95) {
      this.dynScale = Math.min(0.95, Math.round((this.dynScale + 0.1) * 10) / 10);
      this.applyRenderScale();
      this.lastDynChangeAt = now;
      this.goodFrameStreak = 0;
    }
  }

  private bindEvents() {
    window.addEventListener('resize', this.onResize);
    window.addEventListener('orientationchange', this.onOrientationResize);
    window.visualViewport?.addEventListener('resize', this.onResize);
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    document.addEventListener('pointerlockchange', this.onPointerLockChange);
    document.addEventListener('mousemove', this.onMouseMove);
    window.addEventListener('mousedown', this.onMouseDown);
    window.addEventListener('mouseup', this.onMouseUp);
    window.addEventListener('contextmenu', this.onContextMenu);
  }

  private onResize = () => {
    this.engine.resize();
    this.dynWarmup = 20;
    this.lastCrosshairKickPx = -9999;
  };

  private onOrientationResize = () => {
    setTimeout(() => {
      if (!this.disposed) this.onResize();
    }, 65);
  };

  private onPointerLockChange = () => {
    this.locked = document.pointerLockElement === this.canvas;
    if (!this.locked) {
      this.mouseDown = false;
      this.setAds(false);
    }
    this.callbacks.onPointerLockChange(this.locked);
  };

  private onMouseMove = (e: MouseEvent) => {
    if (!this.locked || !this.alive) return;
    const sens = this.ads ? (this.weapon === 'sniper' ? 0.00075 : 0.0013) : 0.002;
    this.targetYaw -= e.movementX * sens;
    this.targetPitch = Math.max(-Math.PI / 2.1, Math.min(Math.PI / 2.1, this.targetPitch - e.movementY * sens));
    this.swayX = Math.max(-0.035, Math.min(0.035, this.swayX - e.movementX * 0.00045));
    this.swayY = Math.max(-0.035, Math.min(0.035, this.swayY + e.movementY * 0.00045));
  };

  private onMouseDown = (e: MouseEvent) => {
    if (!this.locked) return;
    if (e.button === 0) {
      this.mouseDown = true;
      this.tryShoot();
    } else if (e.button === 2) {
      this.setAds(true);
    }
  };

  private onMouseUp = (e: MouseEvent) => {
    if (e.button === 0) this.mouseDown = false;
    if (e.button === 2) this.setAds(false);
  };

  private onContextMenu = (e: MouseEvent) => {
    if (this.locked) e.preventDefault();
  };

  private onKeyDown = (e: KeyboardEvent) => {
    if (e.code.startsWith('Arrow') && this.locked) e.preventDefault();
    this.keys.add(e.code);
    if (e.code === 'Digit1') this.switchWeapon('ar');
    if (e.code === 'Digit2') this.switchWeapon('sniper');
    if (e.code === 'KeyR') this.startReload();
    if (e.code === 'KeyQ' && this.alive && this.locked) this.toggleAds();
    if ((e.code === 'KeyC' || e.code === 'ControlLeft') && this.alive && this.locked) {
      this.toggleCrouch();
    }
    if (e.code === 'Space' && this.grounded && this.alive && this.locked) {
      if (this.crouched) {
        this.crouched = false;
        this.callbacks.onCrouchChange?.(false);
      }
      this.velocityY = 7.5;
      this.grounded = false;
    }
  };

  private onKeyUp = (e: KeyboardEvent) => {
    this.keys.delete(e.code);
  };

  private getFpGunPose(weapon: WeaponId) {
    if (weapon === 'sniper') {
      return {
        scale: 0.96,
        posX: 0.125,
        posY: -0.165,
        posZ: -0.32,
        rotX: -0.04,
        baseRotY: Math.PI + 0.22,
        tightRotY: Math.PI + 0.05,
      };
    }
    return {
      scale: 0.56,
      posX: 0.105,
      posY: -0.155,
      posZ: -0.25,
      rotX: -0.06,
      baseRotY: Math.PI / 2 + 0.26,
      tightRotY: Math.PI / 2 + 0.06,
    };
  }

  private switchWeapon(next: WeaponId) {
    if (this.weapon === next) return;
    if (this.reloading) {
      if (this.reloadTimerId !== null) {
        window.clearTimeout(this.reloadTimerId);
        this.reloadTimerId = null;
      }
      this.reloading = false;
      soundFX.stopReload();
    }
    this.weapon = next;
    if (this.fpMixamoRoot && this.assets) {
      const fpPose = this.getFpGunPose(next);
      this.fpMixamoGun?.dispose();
      this.fpMixamoGun =
        next === 'ar'
          ? instantiateWeaponFromContainer(this.assets.fpArContainer, fpPose.scale, 'fp_mix_ar', this.scene)
          : instantiateWeapon(this.assets, next, 'fp_mix', this.scene, fpPose.scale);
      this.tintRifleNeutral(this.fpMixamoGun);
      this.fpMixamoGun.parent = this.camera;
      this.fpMixamoGun.rotation.set(fpPose.rotX, fpPose.baseRotY, 0);
      this.fpMixamoGun.position.set(fpPose.posX, fpPose.posY, fpPose.posZ);
    } else {
      this.arModel.setEnabled(false);
      this.sniperModel.setEnabled(false);
    }
    this.setAds(false);
    this.emitAmmo();
  }

  private tintRifleNeutral(gunRoot: TransformNode) {
    for (const mesh of gunRoot.getChildMeshes()) {
      const mat = mesh.material;
      if (mat instanceof PBRMaterial) {
        mat.albedoColor = new Color3(0.06, 0.065, 0.08);
      }
    }
  }

  private setAds(active: boolean) {
    this.ads = active;
    this.callbacks.onAdsChange(active);
  }

  private dropSpentMag() {
    if (!this.magMat) {
      const m = new PBRMaterial('spentMagMat', this.scene);
      m.albedoColor = Color3.FromHexString('#181c22');
      m.metallic = 0.45;
      m.roughness = 0.5;
      this.magMat = m;
    }
    const mag = MeshBuilder.CreateBox(
      `spent_mag_${Date.now()}`,
      { width: 0.045, height: 0.19, depth: 0.085 },
      this.scene,
    );
    mag.material = this.magMat;
    const fwd = new Vector3(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    const right = new Vector3(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
    mag.position.set(
      this.position.x + fwd.x * 0.42 + right.x * 0.12,
      this.visualY + this.eyeHeight - 0.3,
      this.position.z + fwd.z * 0.42 + right.z * 0.12,
    );
    mag.rotation.set(0.3, this.yaw, 0.25);
    this.sparks.push({
      mesh: mag,
      vel: new Vector3(
        fwd.x * 0.8 + right.x * 0.45 + (Math.random() - 0.5) * 0.3,
        -0.4,
        fwd.z * 0.8 + right.z * 0.45 + (Math.random() - 0.5) * 0.3,
      ),
      expiresAt: performance.now() + 2600,
    });
  }

  private startReload() {
    if (this.reloading) return;
    const spec = WEAPONS[this.weapon];
    if (this.ammo[this.weapon] === spec.maxAmmo) return;
    this.setAds(false);
    this.reloading = true;
    this.reloadStartAt = performance.now();
    this.reloadDurationMs = spec.reloadMs;
    this.reloadMagDropped = false;
    soundFX.playReload(this.weapon, spec.reloadMs);
    this.emitAmmo();
    this.reloadTimerId = window.setTimeout(() => {
      this.ammo[this.weapon] = spec.maxAmmo;
      this.reloading = false;
      this.reloadTimerId = null;
      this.emitAmmo();
    }, spec.reloadMs);
  }

  private tryShoot() {
    if (!this.alive || this.reloading || !this.locked || this.matchEnded) return;
    const now = performance.now();
    const spec = WEAPONS[this.weapon];
    if (now - this.lastShotAt < spec.fireRateMs) return;

    if (this.ammo[this.weapon] <= 0) {
      this.startReload();
      return;
    }

    this.lastShotAt = now;
    this.ammo[this.weapon] -= 1;
    this.emitAmmo();

    soundFX.playShot(this.weapon);
    this.recoilOffset = spec.recoilKick * (this.crouched ? 0.72 : 1) * (this.ads ? 0.65 : 1);
    this.shotRollKick = (Math.random() - 0.5) * (this.weapon === 'sniper' ? 0.032 : 0.014);
    this.muzzleLight.intensity = this.weapon === 'sniper' ? 3.2 : 2.1;
    this.muzzleOffAt = now + 44;

    const rw = this.engine.getRenderWidth();
    const rh = this.engine.getRenderHeight();
    const aimX = rw * 0.5;
    const aimY = rh * 0.5;
    const ray = this.scene.createPickingRay(aimX, aimY, null, this.camera);
    const forward = ray.direction.normalize();
    const ratHit = this.scene.pickWithRay(ray, (m) => m.metadata?.isRat === true);
    if (ratHit?.hit && ratHit.distance < 85 && this.streetRat && this.streetRat.state !== 'dead') {
      this.streetRat.state = 'dead';
      this.streetRat.vel.set(forward.x * 4.5, 3.0, forward.z * 4.5);
      this.streetRat.root.rotation.z = Math.PI / 2;
    }
    const hit = this.scene.pickWithRay(ray, (m) => m.metadata?.movableIndex !== undefined);
    if (hit?.hit && hit.pickedMesh && hit.distance < 85) {
      const mp = this.movableProps[hit.pickedMesh.metadata.movableIndex as number];
      if (mp) {
        const power = this.weapon === 'sniper' ? 9.5 : 5.2;
        mp.vel.addInPlace(new Vector3(forward.x * power, 2.2 + Math.random() * 1.4, forward.z * power));
        mp.angVel.set((Math.random() - 0.5) * 9, (Math.random() - 0.5) * 10, (Math.random() - 0.5) * 9);
      }
    }

    const reactHit = this.scene.pickWithRay(ray, (m) => m.metadata?.reactId !== undefined);
    if (reactHit?.hit && reactHit.pickedMesh && reactHit.distance < 85) {
      const rp = this.reactProps[reactHit.pickedMesh.metadata.reactId as number];
      if (rp && rp.kind === 'car') {
        const hitPos = reactHit.pickedPoint ?? rp.basePos.add(new Vector3(0, rp.halfExtents.y, 0));
        rp.shakeVel.x += (Math.random() - 0.5) * 0.35;
        rp.shakeVel.y += (Math.random() - 0.5) * 0.35;
        this.spawnBurst(hitPos, ['#9ca3af', '#cbd5e1', '#64748b', '#e5e7eb'], 2, 1.8, 0.013, 140, 0.4);
      }
    }

    const fpSet = new Set<Mesh>();
    if (this.fpMixamoRoot) {
      for (const m of this.fpMixamoRoot.getChildMeshes()) fpSet.add(m as Mesh);
    }
    for (const m of this.weaponRoot.getChildMeshes()) fpSet.add(m as Mesh);
    const holeHit = this.scene.pickWithRay(ray, (m) => {
      if (!m.isVisible || !m.isEnabled() || fpSet.has(m as Mesh)) return false;
      if (m.metadata?.isRat || m.metadata?.movableIndex !== undefined) return false;
      const n = m.name;
      if (
        n === 'sky' || n === 'floor' || n === 'outerFloor' ||
        n === 'dt_gravel_side' || n === 'dt_avenue' || n === 'dt_street_2lane' ||
        n.startsWith('dt_patio_') || n.startsWith('dt_floor1_') || n === 'dt_gab_floor' ||
        n.startsWith('muzzle') || n.startsWith('tracer') ||
        n.startsWith('spark') || n === 'expSphere' || n.startsWith('bullet_hole_') ||
        n.startsWith('big_grass_')
      ) {
        return false;
      }
      return true;
    });
    if (holeHit?.hit && holeHit.pickedMesh && holeHit.pickedPoint && holeHit.distance < 85) {
      const hitName = holeHit.pickedMesh.name;
      const isOperatorMesh =
        hitName.startsWith('op_') ||
        hitName.startsWith('hp_') ||
        hitName.startsWith('torso_') ||
        hitName.startsWith('head_');
      if (!isOperatorMesh) {
        const normal = holeHit.getNormal(true, true)?.normalize() ?? forward.scale(-1);
        this.spawnBulletHole(holeHit.pickedPoint, normal, now, hitName);
        if (this.getBulletHoleType(hitName) === 'wood') {
          this.spawnWoodSawmillChips(holeHit.pickedPoint, normal, now);
        }
      }
    }
    const origin: Vec3 = {
      x: this.camera.position.x,
      y: this.camera.position.y,
      z: this.camera.position.z,
    };
    this.callbacks.onShoot(origin, { x: forward.x, y: forward.y, z: forward.z }, this.weapon);

    if (this.ammo[this.weapon] === 0) {
      this.startReload();
    }
  }

  private emitAmmo() {
    const spec = WEAPONS[this.weapon];
    this.callbacks.onAmmoChange(this.ammo[this.weapon], spec.maxAmmo, this.reloading, this.weapon);
  }

  private getGroundSupportY(x: number, z: number, currentY: number): number {
    let supportY = getFloorElevation(x, z, currentY, ACTIVE_MAP.id, this.disabledBoxIds);
    for (const lz of this.ladderZones) {
      if (x >= lz.minX && x <= lz.maxX && z >= lz.minZ && z <= lz.maxZ) {
        const t = Math.max(0, Math.min(1, (lz.baseX - x) / (lz.baseX - lz.topX)));
        const ladderY = t * lz.topY;
        if (ladderY <= currentY + 0.65) {
          supportY = Math.max(supportY, ladderY);
        }
      }
    }
    for (const sb of this.solidPropBounds) {
      if (sb.maxY > 3.2) continue;
      if (
        currentY >= sb.maxY - 0.25 &&
        x + PLAYER_RADIUS * 0.6 > sb.minX &&
        x - PLAYER_RADIUS * 0.6 < sb.maxX &&
        z + PLAYER_RADIUS * 0.6 > sb.minZ &&
        z - PLAYER_RADIUS * 0.6 < sb.maxZ
      ) {
        supportY = Math.max(supportY, sb.maxY);
      }
    }
    return supportY;
  }

  private collides(x: number, z: number, y = this.position.y): boolean {
    if (Math.abs(x) > 84 || Math.abs(z) > 84) return true;
    for (const b of ARENA_BOXES) {
      if (this.disabledBoxIds.has(b.id)) continue;
      const boxBottom = b.y - b.h / 2;
      const boxTop = b.y + b.h / 2;
      if (y + PLAYER_HEIGHT <= boxBottom + 0.08 || y >= boxTop - 0.08) continue;
      if (Math.abs(x - b.x) < b.w / 2 + PLAYER_RADIUS && Math.abs(z - b.z) < b.d / 2 + PLAYER_RADIUS) {
        return true;
      }
    }
    for (const sb of this.solidPropBounds) {
      if (y + PLAYER_HEIGHT <= sb.minY + 0.08 || y >= sb.maxY - 0.08) continue;
      if (x + PLAYER_RADIUS > sb.minX && x - PLAYER_RADIUS < sb.maxX && z + PLAYER_RADIUS > sb.minZ && z - PLAYER_RADIUS < sb.maxZ) {
        return true;
      }
    }
    if (ACTIVE_MAP.id === 'downtown-block') {
      for (const [cx, cz] of [[-18, -16], [18, -16], [-18, 16], [18, 16]] as Array<[number, number]>) {
        const stairX = cx < 0 ? cx - 3.4 : cx + 3.4;
        if (Math.abs(x - stairX) < 1.15 + PLAYER_RADIUS && z > cz - 3.0 && z < cz + 3.0) {
          const stairY = ((z - (cz - 3.0)) / 6.0) * 3.6;
          if (stairY > y + 0.55 && y + PLAYER_HEIGHT > stairY - 0.25) {
            return true;
          }
        }
      }
    }
    for (const avatar of this.remoteAvatars.values()) {
      if (!avatar.wasAlive) continue;
      if (Math.hypot(x - avatar.targetPos.x, z - avatar.targetPos.z) < PLAYER_RADIUS * 2.1) {
        return true;
      }
    }
    return false;
  }

  private loop = () => {
    const now = performance.now();
    const rawFrameMs = now - this.lastFrameAt;
    const dt = Math.min(0.05, rawFrameMs / 1000);
    this.lastFrameAt = now;
    this.sampleDynRes(rawFrameMs, now);

    if (this.introMode !== null) {
      this.fpMixamoRoot?.setEnabled(false);
      this.fpMixamoGun?.setEnabled(false);
      this.weaponRoot.setEnabled(false);
      this.muzzleFlash.setEnabled(false);
      this.muzzleLight.intensity = 0;

      let px = 0;
      let py = 8;
      let pz = -18;
      let lx = 0;
      let ly = 1.6;
      let lz = 0;
      let bankRoll = 0;
      let targetFovDeg = 66;

      const smooth = (u: number) => u * u * (3 - 2 * u);
      const lerp = (a: number, b: number, u: number) => a + (b - a) * u;

      if (this.introMode === 'lobby') {
        this.lobbyGroup?.setEnabled(true);
        const t = (now - this.introStartedAt) * 0.001;
        if (this.lobbyPatrolRunner) {
          const patrolPhase = t * 0.55;
          const zOff = Math.sin(patrolPhase) * 3.2;
          const velZ = Math.cos(patrolPhase);
          this.lobbyPatrolRunner.position.set(2.6, 0, 5.5 + zOff);
          this.lobbyPatrolRunner.rotation.y = velZ >= 0 ? 0 : Math.PI;
        }
        const isPortrait = this.canvas.clientHeight > this.canvas.clientWidth;
        if (isPortrait) {
          px = 0.65 + Math.sin(t * 0.7) * 0.05;
          py = 1.44 + Math.cos(t * 0.55) * 0.02;
          pz = -22.75;
          lx = 0.35 + Math.sin(t * 0.45) * 0.02;
          ly = 1.28;
          lz = -20.5;
          targetFovDeg = 52;
        } else {
          px = 1.45 + Math.sin(t * 0.7) * 0.06;
          py = 1.48 + Math.cos(t * 0.55) * 0.02;
          pz = -22.45;
          lx = 0.15 + Math.sin(t * 0.45) * 0.025;
          ly = 1.36;
          lz = -20.3;
          targetFovDeg = 44;
        }
        bankRoll = Math.sin(t * 0.4) * 0.006;
      } else {
        this.lobbyGroup?.setEnabled(false);
        const t = Math.max(0, Math.min(1, (now - this.introStartedAt) / 4200));
        const u = smooth(t);
        px = lerp(14.0, -2.2, u);
        py = lerp(15.0, 9.0, u);
        pz = lerp(-23.5, -5.5, u);
        lx = lerp(1.5, 0.0, u);
        ly = lerp(2.2, 1.6, u);
        lz = lerp(2.0, 0.0, u);
        bankRoll = -0.032 * Math.sin(u * Math.PI);
        targetFovDeg = lerp(66, 56, u);
      }

      this.camera.position.set(px, py, pz);
      this.camera.fov += ((targetFovDeg * Math.PI) / 180 - this.camera.fov) * Math.min(1, dt * 6);
      const dx = lx - px;
      const dy = ly - py;
      const dz = lz - pz;
      this.camera.rotation.set(-Math.atan2(dy, Math.hypot(dx, dz)), Math.atan2(-dx, -dz), bankRoll);
      this.scene.render();
      return;
    }

    if (this.mouseDown && WEAPONS[this.weapon].automatic) {
      this.tryShoot();
    }

    if (this.muzzleLight.intensity > 0 && now > this.muzzleOffAt) {
      this.muzzleFlash.setEnabled(false);
      this.muzzleLight.intensity = 0;
    }

    const sliding = now < this.slideUntil;
    const targetEye = sliding ? 0.92 : this.crouched ? 1.08 : PLAYER_EYE_HEIGHT;
    this.eyeHeight += (targetEye - this.eyeHeight) * Math.min(1, dt * 15);

    let moving = false;
    let sprinting = false;
    const prevX = this.position.x;
    const prevZ = this.position.z;
    let landedNow = false;
    if (this.alive && this.locked) {
      this._fwd.set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
      this._right.set(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
      const forward = this._fwd;
      const right = this._right;
      const wishDir = this._wishDir;
      wishDir.set(0, 0, 0);

      if (this.keys.has('ArrowUp')) wishDir.addInPlace(forward);
      if (this.keys.has('ArrowDown')) wishDir.subtractInPlace(forward);
      if (this.keys.has('ArrowRight')) wishDir.addInPlace(right);
      if (this.keys.has('ArrowLeft')) wishDir.subtractInPlace(right);
      if (Math.abs(this.touchMove.y) > 0.08) wishDir.addInPlace(forward.scale(this.touchMove.y));
      if (Math.abs(this.touchMove.x) > 0.08) wishDir.addInPlace(right.scale(this.touchMove.x));

      if (wishDir.lengthSquared() > 0 || sliding) {
        moving = true;
        if (wishDir.lengthSquared() === 0) wishDir.copyFrom(forward);
        wishDir.normalize();
        sprinting =
          (this.keys.has('ShiftLeft') || (this.touchMove.y > 0.5 && this.touchMove.length() > 0.72)) &&
          !this.ads &&
          !sliding &&
          !this.crouched;
        const wpnMobility = this.weapon === 'sniper' ? 0.8 : 1.0;
        const targetSpeed = (sliding ? 11.4 : this.crouched ? 3.6 : sprinting ? 8.8 : this.ads ? 4.2 : 6.3) * wpnMobility;
        const accel = this.grounded ? 14 : 5;
        const lerpT = Math.min(1, dt * accel);
        this.velocityXZ.x += (wishDir.x * targetSpeed - this.velocityXZ.x) * lerpT;
        this.velocityXZ.y += (wishDir.z * targetSpeed - this.velocityXZ.y) * lerpT;
      } else {
        const friction = this.grounded ? 12 : 2;
        this.velocityXZ.scaleInPlace(Math.max(0, 1 - dt * friction));
      }

      const wasGrounded = this.grounded;
      const wasStuck = this.collides(this.position.x, this.position.z);
      const preImpactVy = this.velocityY;
      const nx = this.position.x + this.velocityXZ.x * dt;
      const nz = this.position.z + this.velocityXZ.y * dt;
      const tryVault = (tx: number, tz: number): boolean => {
        if (!this.collides(tx, tz, this.position.y)) return false;
        // Allow vaulting/climbing onto low obstacles (e.g. 1.05m roadblocks, crates, stumps) when jumping or pressing in
        if ((!wasGrounded || this.keys.has('Space') || now < this.touchJumpUntil) && !this.collides(tx, tz, this.position.y + 0.72)) {
          const topY = this.getGroundSupportY(tx, tz, this.position.y + 1.15);
          if (topY > this.position.y + 0.15 && topY <= this.position.y + 1.15) {
            this.position.x = tx;
            this.position.z = tz;
            this.position.y = topY;
            this.velocityY = 0;
            this.grounded = true;
            this.landingDip = -0.14;
            return true;
          }
        }
        return false;
      };
      if (wasStuck || !this.collides(nx, this.position.z)) this.position.x = nx;
      else if (!tryVault(nx, this.position.z)) this.velocityXZ.x = 0;
      if (wasStuck || !this.collides(this.position.x, nz)) this.position.z = nz;
      else if (!tryVault(this.position.x, nz)) this.velocityXZ.y = 0;

      const supportY = this.getGroundSupportY(this.position.x, this.position.z, this.position.y);
      if (wasGrounded && this.velocityY <= 0) {
        const deltaY = supportY - this.position.y;
        if (deltaY >= -0.48 && deltaY <= 0.55) {
          // Smoothly follow stairs up and down without bouncing into airborne freefall
          this.position.y = supportY;
          this.velocityY = 0;
          this.grounded = true;
        } else {
          this.velocityY -= 19.5 * dt;
          this.position.y += this.velocityY * dt;
          if (this.position.y <= supportY) {
            if (preImpactVy < -2.2) {
              this.landingDip = -Math.min(0.34, Math.abs(preImpactVy) * 0.035);
              this.swayY -= Math.min(0.045, Math.abs(preImpactVy) * 0.004);
            }
            this.position.y = supportY;
            this.velocityY = 0;
            this.grounded = true;
          } else {
            this.grounded = false;
          }
        }
      } else {
        this.velocityY -= 19.5 * dt;
        this.position.y += this.velocityY * dt;
        if (this.position.y <= supportY) {
          if (!wasGrounded && preImpactVy < -2.2) {
            this.landingDip = -Math.min(0.34, Math.abs(preImpactVy) * 0.035);
            this.swayY -= Math.min(0.045, Math.abs(preImpactVy) * 0.004);
            landedNow = true;
          }
          this.position.y = supportY;
          this.velocityY = 0;
          this.grounded = true;
        }
      }
    }

    this.visualY += (this.position.y - this.visualY) * Math.min(1, dt * 18);
    this.landingDip += (0 - this.landingDip) * Math.min(1, dt * 13);

    const camSmooth = 1 - Math.exp(-34 * dt);
    this.yaw += (this.targetYaw - this.yaw) * camSmooth;
    this.pitch += (this.targetPitch - this.pitch) * camSmooth;

    const targetAds = this.ads ? 1 : 0;
    this.adsBlend += (targetAds - this.adsBlend) * (1 - Math.exp(-15 * dt));
    const isPortrait = this.canvas.clientHeight > this.canvas.clientWidth;
    const baseFov = (sprinting ? 81 : sliding ? 84 : 75) + (isPortrait ? 7 : 0);
    const targetFovDeg = baseFov + (WEAPONS[this.weapon].adsFov - baseFov) * this.adsBlend;
    this.camera.fov += ((targetFovDeg * Math.PI) / 180 - this.camera.fov) * (1 - Math.exp(-14 * dt));

    const targetRoll = (sliding ? -0.07 : 0) + this.shotRollKick;
    this.shotRollKick *= Math.max(0, 1 - dt * 18);
    this.cameraRoll += (targetRoll - this.cameraRoll) * Math.min(1, dt * 14);
    const targetSprint = sprinting && this.grounded && !this.reloading && !this.ads && now - this.lastShotAt > 260 ? 1 : 0;
    this.sprintBlend += (targetSprint - this.sprintBlend) * Math.min(1, dt * 10);

    const movedDist = Math.hypot(this.position.x - prevX, this.position.z - prevZ);
    const stride = sprinting ? 2.15 : 1.45;
    if (landedNow) {
      soundFX.playFootstep(this.getSurfaceAt(this.position.x, this.position.y, this.position.z), 0.34);
      this.stepDistAcc = 0;
    }
    if (this.grounded && !sliding && movedDist > 0.002) {
      this.stepDistAcc += movedDist;
      this.bobPhase += (movedDist / stride) * Math.PI;
      if (this.stepDistAcc >= stride) {
        this.stepDistAcc -= stride;
        soundFX.playFootstep(
          this.getSurfaceAt(this.position.x, this.position.y, this.position.z),
          sprinting ? 0.3 : 0.22,
        );
      }
    } else {
      this.bobPhase = 0;
      // prime close to a step so a single quick sidestep triggers a footstep
      this.stepDistAcc = stride * 0.78;
    }

    this.recoilOffset = Math.max(0, this.recoilOffset - dt * 0.36);
    this.swayX *= Math.max(0, 1 - dt * 10);
    this.swayY *= Math.max(0, 1 - dt * 10);

    this.camera.position.set(this.position.x, this.visualY + this.eyeHeight + this.landingDip, this.position.z);
    this.camera.rotation.set(this.pitch + this.recoilOffset, this.yaw, this.cameraRoll);

    // keep gun barrel from clipping into walls, trees or props (throttled on mobile)
    this.frameCounter += 1;
    if (this.alive && (!this.isMobile || this.frameCounter % 2 === 0)) {
      let minObstacleDist = 1.15;
      const camPos = this.camera.position;
      const camFwd = this.camera.getDirection(new Vector3(0, 0, -1)).normalize();
      const camRight = this.camera.getDirection(new Vector3(1, 0, 0)).normalize();
      const fpSet = this.fpMeshSet;
      const isObstacle = (m: AbstractMesh) => {
        if (!m.isVisible || !m.isEnabled() || fpSet.has(m as Mesh)) return false;
        const n = m.name;
        if (
          n === 'sky' || n === 'skyDome' || n === 'floor' || n === 'outerFloor' || n === 'dt_gravel_side' ||
          n === 'dt_avenue' || n.startsWith('dt_patio_') || n.startsWith('big_grass_') ||
          n.startsWith('muzzle') || n.startsWith('tracer') || n.startsWith('spark')
        ) {
          return false;
        }
        return true;
      };
      if (this.isMobile) {
        const hit = this.scene.pickWithRay(new Ray(camPos.add(camRight.scale(0.1)), camFwd, 1.15), isObstacle);
        if (hit?.hit && hit.distance < minObstacleDist) minObstacleDist = hit.distance;
      } else {
        const probes: Array<[Vector3, Vector3]> = [
          [camPos, camFwd],
          [camPos.add(camRight.scale(0.14)), camFwd],
          [camPos.add(camRight.scale(0.12)), camFwd.add(camRight.scale(0.14)).normalize()],
        ];
        for (const [orig, dir] of probes) {
          const hit = this.scene.pickWithRay(new Ray(orig, dir, 1.15), isObstacle);
          if (hit?.hit && hit.distance < minObstacleDist) {
            minObstacleDist = hit.distance;
          }
        }
      }
      this.lastWallDist = minObstacleDist;
    }
    const targetTuck = this.lastWallDist < 1.05 ? Math.min(1, (1.05 - this.lastWallDist) / 0.52) : 0;
    this.wallTuck += (targetTuck - this.wallTuck) * Math.min(1, dt * 24);

    // 4-stage procedural reload pose: dip/tilt -> drop spent mag -> slap fresh mag -> bolt rack
    let relX = 0;
    let relY = 0;
    let relZ = 0;
    let relPitch = 0;
    let relRoll = 0;
    if (this.reloading) {
      const p = Math.max(0, Math.min(1, (now - this.reloadStartAt) / this.reloadDurationMs));
      if (p >= 0.22 && !this.reloadMagDropped) {
        this.reloadMagDropped = true;
        this.dropSpentMag();
      }
      if (p < 0.22) {
        const u = p / 0.22;
        const s = u * u * (3 - 2 * u);
        relX = -0.05 * s;
        relY = -0.09 * s;
        relPitch = 0.38 * s;
        relRoll = 0.55 * s;
      } else if (p < 0.58) {
        const u = (p - 0.22) / 0.36;
        relX = -0.05 - Math.sin(u * Math.PI) * 0.025;
        relY = -0.09 - Math.sin(u * Math.PI) * 0.045;
        relPitch = 0.38 + Math.sin(u * Math.PI) * 0.08;
        relRoll = 0.55;
      } else if (p < 0.74) {
        // crisp mag-seat upward slap
        const u = (p - 0.58) / 0.16;
        const bump = Math.sin(u * Math.PI);
        relX = -0.05 * (1 - u * 0.4);
        relY = -0.09 + bump * 0.055 + u * 0.04;
        relPitch = 0.38 - bump * 0.14 - u * 0.16;
        relRoll = 0.55 * (1 - u * 0.4);
      } else if (p < 0.9) {
        // bolt rack pullback & twist
        const u = (p - 0.74) / 0.16;
        const snap = Math.sin(u * Math.PI);
        relX = -0.03 * (1 - u);
        relY = -0.05 * (1 - u);
        relZ = snap * 0.055;
        relPitch = 0.22 * (1 - u);
        relRoll = 0.33 * (1 - u) - snap * 0.26;
      } else {
        const u = (p - 0.9) / 0.1;
        relY = -0.01 * (1 - u);
      }
    }

    const bobX = moving && !sliding ? Math.cos(this.bobPhase) * 0.012 * (1 - this.adsBlend * 0.7) : 0;
    const bobY = moving && !sliding ? Math.abs(Math.sin(this.bobPhase)) * 0.014 * (1 - this.adsBlend * 0.7) : 0;
    const hideFp = this.adsBlend > 0.75 && this.weapon === 'sniper';
    if (this.fpMixamoRoot) {
      const shooting = now - this.lastShotAt < 260 ? 1 : 0;
      const poseBlend = Math.max(this.adsBlend, shooting);
      this.fpMixamoRoot.position.set(
        0.010 - 0.02 * poseBlend - 0.055 * this.adsBlend + bobX + this.swayX - 0.04 * this.wallTuck + relX * 0.6,
        -1.635 + 0.02 * poseBlend + 0.028 * this.adsBlend - bobY + this.swayY - 0.06 * this.wallTuck + relY * 0.85,
        0.32 + 0.05 * this.adsBlend + this.recoilOffset * 0.9 + 0.42 * this.wallTuck + relZ,
      );
      this.fpMixamoRoot.rotation.x = 0.24 * this.wallTuck + relPitch * 0.55;
      if (this.fpMixamoGun) {
        const fpPose = this.getFpGunPose(this.weapon);
        this.fpMixamoGun.rotation.x = fpPose.rotX * (1 - this.adsBlend) + relPitch + 0.14 * this.sprintBlend;
        this.fpMixamoGun.rotation.y =
          fpPose.baseRotY + (fpPose.tightRotY - fpPose.baseRotY) * this.adsBlend - 0.05 * shooting - 0.45 * this.wallTuck - 0.36 * this.sprintBlend;
        this.fpMixamoGun.rotation.z = 0.42 * this.wallTuck + relRoll + 0.28 * this.sprintBlend;
        this.fpMixamoGun.position.set(
          fpPose.posX - 0.082 * this.adsBlend - 0.015 * shooting + bobX + this.swayX - 0.05 * this.wallTuck - 0.04 * this.sprintBlend + relX,
          fpPose.posY + 0.042 * this.adsBlend + 0.01 * shooting - bobY + this.swayY - 0.05 * this.wallTuck - 0.035 * this.sprintBlend + relY,
          fpPose.posZ + 0.055 * this.adsBlend + this.recoilOffset * 0.9 + 0.34 * this.wallTuck + relZ,
        );
      }
      const spreadPct = Math.round(100 + (moving ? 14 : 0) + this.recoilOffset * 1800);
      if (spreadPct !== this.lastCrosshairKickPx) {
        this.lastCrosshairKickPx = spreadPct;
        if (!this.crosshairEl || !this.crosshairEl.isConnected) {
          this.crosshairEl = document.querySelector('.crosshair') as HTMLElement | null;
        }
        if (this.crosshairEl) {
          this.crosshairEl.style.transform = `translate(-50%, -50%) scale(${(spreadPct / 100).toFixed(2)})`;
        }
      }
      this.fpMixamoRoot.setEnabled(!hideFp);
      this.weaponRoot.setEnabled(false);
    } else {
      this.weaponRoot.setEnabled(false);
    }

    for (const avatar of this.remoteAvatars.values()) {
      const prevBotX = avatar.root.position.x;
      const prevBotZ = avatar.root.position.z;
      Vector3.LerpToRef(avatar.root.position, avatar.targetPos, Math.min(1, dt * 14), avatar.root.position);
      if (avatar.wasAlive) {
        const botMoved = Math.hypot(avatar.root.position.x - prevBotX, avatar.root.position.z - prevBotZ);
        if (botMoved > 0.002) {
          avatar.stepDistAcc += botMoved;
          if (avatar.stepDistAcc >= 1.65) {
            avatar.stepDistAcc -= 1.65;
            if (!this.matchEnded) {
              const pos = avatar.root.position;
              soundFX.playSpatialFootstep(
                this.getSurfaceAt(pos.x, pos.y, pos.z),
                { x: pos.x, y: pos.y, z: pos.z },
                this.position,
                this.yaw,
              );
            }
          }
        }
        if (now > avatar.oneShotUntil) {
          const speedNow = botMoved / Math.max(dt, 0.001);
          if (avatar.stance === 'reload') {
            this.playAvatarAnim(avatar, 'Reloading', false);
          } else if (avatar.stance === 'crouch') {
            this.playAvatarAnim(avatar, speedNow > 0.28 ? 'Crouch_Walking' : 'Idle_Crouching_Aiming', false);
          } else if (speedNow > 0.35) {
            const dxM = avatar.root.position.x - prevBotX;
            const dzM = avatar.root.position.z - prevBotZ;
            const yawB = avatar.root.rotation.y;
            const fwdDot = dxM * -Math.sin(yawB) + dzM * -Math.cos(yawB);
            const rightDot = dxM * Math.cos(yawB) - dzM * Math.sin(yawB);
            let anim = 'Run_Forward';
            if (Math.abs(rightDot) > Math.abs(fwdDot) * 1.15) {
              anim = rightDot > 0 ? 'Strafe_Right' : 'Strafe_Left';
            } else if (fwdDot < 0) {
              anim = 'Backwards_Rifle_Run';
            }
            this.playAvatarAnim(avatar, anim, false);
          } else {
            this.playAvatarAnim(avatar, avatar.skinIndex && avatar.skinIndex % 2 === 1 ? 'Idle_Aiming' : 'Rifle_Aiming_Idle', false);
          }
        }
      }
    }

    for (let i = this.tracers.length - 1; i >= 0; i--) {
      if (now > this.tracers[i].expiresAt) {
        this.tracers[i].mesh.dispose();
        this.tracers.splice(i, 1);
      }
    }

    for (let i = this.sparks.length - 1; i >= 0; i--) {
      const s = this.sparks[i];
      if (now > s.expiresAt) {
        s.mesh.dispose();
        this.sparks.splice(i, 1);
      } else {
        s.vel.y -= 9.8 * dt;
        s.mesh.position.addInPlace(s.vel.scale(dt));
      }
    }

    for (let i = this.fireballs.length - 1; i >= 0; i--) {
      const fb = this.fireballs[i];
      const rem = fb.expiresAt - now;
      if (rem <= 0) {
        fb.mesh.dispose();
        fb.mat.dispose();
        this.fireballs.splice(i, 1);
      } else {
        const p = 1 - rem / fb.maxLife;
        const sc = fb.startScale + (fb.endScale - fb.startScale) * Math.sqrt(p);
        fb.mesh.scaling.setAll(sc);
        fb.mesh.position.y += dt * 1.4;
        fb.mat.alpha = Math.max(0, (1 - p) * 0.9);
      }
    }

    for (let i = this.bulletHoles.length - 1; i >= 0; i--) {
      if (now > this.bulletHoles[i].expiresAt) {
        this.bulletHoles[i].mesh.dispose();
        this.bulletHoles.splice(i, 1);
      }
    }

    for (let i = this.sawdustPuffs.length - 1; i >= 0; i--) {
      const p = this.sawdustPuffs[i];
      const rem = p.expiresAt - now;
      if (rem <= 0) {
        p.mesh.dispose();
        if (p.mesh.name.startsWith('sawdust_')) p.mat.dispose();
        this.sawdustPuffs.splice(i, 1);
      } else if (p.mesh.name.startsWith('sawdust_')) {
        p.mesh.position.addInPlace(p.vel.scale(dt));
        p.vel.scaleInPlace(Math.max(0, 1 - dt * 3));
        p.mesh.scaling.addInPlace(new Vector3(dt * 2.2, dt * 2.2, dt * 2.2));
        p.mat.alpha = Math.max(0, (rem / p.maxLife) * 0.55);
      } else {
        p.vel.y -= 11 * dt;
        p.mesh.position.addInPlace(p.vel.scale(dt));
        p.mesh.rotation.addInPlace(p.rotVel.scale(dt));
      }
    }

    if (now - this.lastSyncAt > 50) {
      this.lastSyncAt = now;
      this.callbacks.onStateSync(
        { x: this.position.x, y: this.position.y, z: this.position.z },
        this.yaw,
        this.pitch,
        this.weapon,
      );
    }

    if (this.waterTex) {
      this.waterTex.uOffset = (this.waterTex.uOffset + dt * 0.06) % 1;
    }
    if (this.swimmingFish.length > 0) {
      const tSec = now * 0.001;
      for (const f of this.swimmingFish) {
        const s = Math.sin(tSec * f.speed + f.phase);
        const dir = Math.cos(tSec * f.speed + f.phase) >= 0 ? 0 : Math.PI;
        f.node.position.x = f.baseX + s * f.range;
        f.node.position.z = f.baseZ + Math.sin(tSec * 1.4 + f.phase) * 0.35;
        f.node.rotation.y = dir;
      }
    }

    for (const mp of this.movableProps) {
      if (mp.vel.lengthSquared() < 0.0004 && mp.angVel.lengthSquared() < 0.0004 && mp.node.position.y <= mp.floorY + mp.halfH + 0.35) continue;
      mp.vel.y -= 18 * dt;

      mp.node.computeWorldMatrix(true);
      const { min: initMin, max: initMax } = mp.node.getHierarchyBoundingVectors(true);
      const halfX = Math.max(0.12, (initMax.x - initMin.x) * 0.5);
      const halfZ = Math.max(0.12, (initMax.z - initMin.z) * 0.5);
      const halfY = Math.max(0.08, (initMax.y - initMin.y) * 0.5);
      const centerOffsetY = (initMin.y + initMax.y) * 0.5 - mp.node.position.y;
      const pad = Math.max(halfX, halfZ);
      const subSteps = Math.max(1, Math.min(8, Math.ceil((mp.vel.length() * dt) / 0.14)));
      const subDt = dt / subSteps;
      const hitsObstacle = (tx: number, tz: number, posY: number) => {
        if (Math.abs(tx) + halfX > ARENA_HALF_SIZE - 0.5 || Math.abs(tz) + halfZ > ARENA_HALF_SIZE - 0.5) return true;
        const cy = posY + centerOffsetY;
        for (const b of ARENA_BOXES) {
          if (this.disabledBoxIds.has(b.id)) continue;
          if (cy + halfY <= b.y - b.h / 2 || cy - halfY >= b.y + b.h / 2) continue;
          if (Math.abs(tx - b.x) < b.w / 2 + halfX && Math.abs(tz - b.z) < b.d / 2 + halfZ) {
            return true;
          }
        }
        for (const sb of this.solidPropBounds) {
          if (cy + halfY <= sb.minY || cy - halfY >= sb.maxY) continue;
          if (tx + halfX > sb.minX && tx - halfX < sb.maxX && tz + halfZ > sb.minZ && tz - halfZ < sb.maxZ) {
            return true;
          }
        }
        return false;
      };

      for (let s = 0; s < subSteps; s++) {
        const curY = mp.node.position.y;
        const nx = mp.node.position.x + mp.vel.x * subDt;
        if (!hitsObstacle(nx, mp.node.position.z, curY)) {
          mp.node.position.x = nx;
        } else {
          mp.vel.x *= -0.4;
        }

        const nz = mp.node.position.z + mp.vel.z * subDt;
        if (!hitsObstacle(mp.node.position.x, nz, curY)) {
          mp.node.position.z = nz;
        } else {
          mp.vel.z *= -0.4;
        }

        mp.node.position.y += mp.vel.y * subDt;
      }
      mp.node.rotation.addInPlace(mp.angVel.scale(dt));

      let propFloor = Math.max(
        mp.floorY,
        getFloorElevation(mp.node.position.x, mp.node.position.z, mp.node.position.y, ACTIVE_MAP.id, this.disabledBoxIds),
      );
      for (const sb of this.solidPropBounds) {
        if (
          mp.node.position.y >= sb.maxY - 0.15 &&
          mp.node.position.x + pad > sb.minX &&
          mp.node.position.x - pad < sb.maxX &&
          mp.node.position.z + pad > sb.minZ &&
          mp.node.position.z - pad < sb.maxZ
        ) {
          propFloor = Math.max(propFloor, sb.maxY);
        }
      }
      mp.node.computeWorldMatrix(true);
      const { min: worldMin } = mp.node.getHierarchyBoundingVectors(true);
      if (worldMin.y <= propFloor) {
        mp.node.position.y += propFloor - worldMin.y;
        if (mp.vel.y < -0.8) {
          mp.vel.y = -mp.vel.y * 0.35;
        } else {
          mp.vel.y = 0;
          // Settle onto the nearest flat resting face (0°, ±90°, 180°) instead of forcing upright
          const snap90 = (a: number) => Math.round(a / (Math.PI / 2)) * (Math.PI / 2);
          const targetRx = snap90(mp.node.rotation.x);
          const targetRz = snap90(mp.node.rotation.z);
          mp.node.rotation.x += (targetRx - mp.node.rotation.x) * Math.min(1, dt * 12);
          mp.node.rotation.z += (targetRz - mp.node.rotation.z) * Math.min(1, dt * 12);
          // Re-align exact bottom after tilting onto resting face so edges never enter the floor
          mp.node.computeWorldMatrix(true);
          const { min: settledMin } = mp.node.getHierarchyBoundingVectors(true);
          if (settledMin.y !== propFloor) {
            mp.node.position.y += propFloor - settledMin.y;
          }
        }
        mp.vel.x *= Math.max(0, 1 - dt * 7);
        mp.vel.z *= Math.max(0, 1 - dt * 7);
        mp.angVel.scaleInPlace(Math.max(0, 1 - dt * 8));
      }
    }

    if (this.reactProps.length > 0) {
      for (const rp of this.reactProps) {
        if (rp.shakeVel.lengthSquared() > 0.0001 || Math.abs(rp.root.rotation.x - rp.baseRot.x) > 0.001 || Math.abs(rp.root.rotation.z - rp.baseRot.z) > 0.001) {
          const rx = rp.root.rotation.x - rp.baseRot.x;
          const rz = rp.root.rotation.z - rp.baseRot.z;
          rp.shakeVel.x += (-rx * 42 - rp.shakeVel.x * 8) * dt;
          rp.shakeVel.y += (-rz * 42 - rp.shakeVel.y * 8) * dt;
          rp.root.rotation.x = rp.baseRot.x + rx + rp.shakeVel.x * dt;
          rp.root.rotation.z = rp.baseRot.z + rz + rp.shakeVel.y * dt;
        }
      }
    }

    if (this.streetRat) {
      const rat = this.streetRat;
      if (rat.state === 'wait' && now >= rat.nextRunAt) {
        const lanes: Array<[number, number, number, number]> = [
          [-42, -10, 42, -10],
          [42, 10, -42, 10],
          [-2, -42, -2, 42],
          [-2, 42, -2, -42],
        ];
        const lane = lanes[Math.floor(Math.random() * lanes.length)];
        rat.root.position.set(lane[0], 0, lane[1]);
        rat.targetX = lane[2];
        rat.targetZ = lane[3];
        rat.root.rotation.y = Math.atan2(rat.targetX - lane[0], rat.targetZ - lane[1]);
        rat.root.rotation.z = 0;
        rat.root.setEnabled(true);
        rat.state = 'run';
      } else if (rat.state === 'run') {
        const dx = rat.targetX - rat.root.position.x;
        const dz = rat.targetZ - rat.root.position.z;
        const dist = Math.hypot(dx, dz);
        if (dist < 0.45) {
          rat.state = 'wait';
          rat.root.setEnabled(false);
          rat.nextRunAt = now + 4000 + Math.random() * 5000;
        } else {
          const speed = 9.2;
          rat.root.position.x += (dx / dist) * speed * dt;
          rat.root.position.z += (dz / dist) * speed * dt;
          rat.root.position.y = Math.abs(Math.sin(now * 0.035)) * 0.03;
        }
      } else if (rat.state === 'dead') {
        if (rat.vel.lengthSquared() > 0.001 || rat.root.position.y > 0.1) {
          rat.vel.y -= 18 * dt;
          rat.root.position.addInPlace(rat.vel.scale(dt));
          if (rat.root.position.y <= 0.1) {
            rat.root.position.y = 0.1;
            rat.vel.set(0, 0, 0);
          }
        }
      }
    }

    this.scene.render();
  };
}
