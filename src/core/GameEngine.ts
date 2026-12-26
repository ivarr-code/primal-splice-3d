import * as THREE from 'three';
import { AssetFactory } from './AssetFactory';
import { EventBus, type GameSettings, type GraphicsMode } from './EventBus';
import { InputManager, type CameraLookDelta, type MoveVector } from './InputManager';
import { TextureFactory } from './TextureFactory';
import { CollisionRegistry } from '../world/CollisionRegistry';
import { FoliageSystem } from '../world/FoliageSystem';
import { WorldGenerator } from '../world/WorldGenerator';
import { ANIMAL_BY_ID, type AnimalId, type BodyZone } from '../data/animals';
import { getHeight } from '../world/TerrainHeight';
import { EntityManager } from '../entities/EntityManager';
import { DODGE_STAMINA_COST, Player } from '../entities/Player';
import { AnimalAISystem } from '../systems/AnimalAISystem';
import { AudioSystem } from '../systems/AudioSystem';
import { CameraRig } from '../systems/CameraRig';
import { CodexManager } from '../systems/CodexManager';
import { CombatSystem } from '../systems/CombatSystem';
import { DailyChallengeManager } from '../systems/DailyChallengeManager';
import { DayNightSystem, DEFAULT_START_TIME_OF_DAY } from '../systems/DayNightSystem';
import { formatRomanWorldTier, InfamySystem } from '../systems/InfamySystem';
import { LeaderboardService, sanitizePlayerName, type SubmitRunResult } from '../systems/LeaderboardService';
import { MutationCutscene } from '../systems/MutationCutscene';
import { MutationSystem } from '../systems/MutationSystem';
import { RivalAISystem } from '../systems/RivalAISystem';
import { SaveManager } from '../systems/SaveManager';
import { VfxSystem } from '../systems/VfxSystem';
import { WeatherSystem } from '../systems/WeatherSystem';
import { isInSnowBiome } from '../data/biomes';
import { CodexModal } from '../ui/CodexModal';
import { HudOverlay } from '../ui/HudOverlay';
import { LeaderboardPanel } from '../ui/LeaderboardPanel';
import { MutationModal } from '../ui/MutationModal';
import {
  toggleFullscreenLandscape,
  TouchControls,
  tryLockLandscape,
} from '../ui/TouchControls';
import { TutorialOverlay } from '../ui/TutorialOverlay';
import { VictoryModal } from '../ui/VictoryModal';

export interface EngineMountTargets {
  canvas: HTMLCanvasElement;
  hudRoot: HTMLElement;
  touchRoot: HTMLElement;
}

type GameMode = 'menu' | 'playing' | 'paused' | 'gameover' | 'victory';

const AUTO_SAVE_INTERVAL_SEC = 15;

/**
 * Main game loop coordinator for Primal Splice.
 * Owns WebGLRenderer, scene lighting with shadow-camera follow, lifecycle state
 * (menu / playing / paused / gameover), auto-save, procedural audio, and leaderboard.
 */
export class GameEngine {
  readonly events = new EventBus();
  readonly assets: AssetFactory;
  readonly collisions = new CollisionRegistry(8);
  readonly scene = new THREE.Scene();

  readonly renderer: THREE.WebGLRenderer;
  readonly cameraRig: CameraRig;
  readonly input: InputManager;
  readonly world: WorldGenerator;
  readonly foliage: FoliageSystem;
  readonly entities: EntityManager;
  readonly animalAI: AnimalAISystem;
  readonly rivalAI: RivalAISystem;
  readonly infamy: InfamySystem;
  readonly combat: CombatSystem;
  readonly mutations: MutationSystem;
  readonly mutationCutscene: MutationCutscene;
  readonly codex: CodexManager;
  readonly dailyChallenge: DailyChallengeManager;
  readonly dayNight: DayNightSystem;
  readonly weather: WeatherSystem;
  readonly vfx: VfxSystem;
  readonly audio: AudioSystem;
  readonly saveManager: SaveManager;
  readonly leaderboard: LeaderboardService;
  readonly player: Player;
  readonly hud: HudOverlay;
  readonly mutationModal: MutationModal;
  readonly victoryModal: VictoryModal;
  readonly leaderboardPanel: LeaderboardPanel;
  readonly codexModal: CodexModal;
  readonly tutorial: TutorialOverlay;
  readonly touchControls: TouchControls;

  private readonly sunLight: THREE.DirectionalLight;
  private readonly hemiLight: THREE.HemisphereLight;
  private readonly envRenderTarget: THREE.WebGLRenderTarget;
  private readonly isMobileDevice: boolean;
  private readonly isAndroidDevice: boolean;
  private readonly sunOffset = new THREE.Vector3(38, 60, 30);
  private readonly tmpWaterSunDir = new THREE.Vector3();
  private readonly tmpWaterSunCol = new THREE.Color();
  private readonly tmpWaterHorizonCol = new THREE.Color();
  private readonly shadowWorldUp = new THREE.Vector3(0, 1, 0);
  private readonly shadowFwd = new THREE.Vector3();
  private readonly shadowRight = new THREE.Vector3();
  private readonly shadowUp = new THREE.Vector3();
  private readonly shadowSnappedTarget = new THREE.Vector3();
  private shadowMapResolution = 1024;
  private shadowFrustumExtent: number;
  private allowAnimalShadows = true;
  // Adaptive Dynamic Resolution Scaler state (Mobile safety net: steps down if FPS < 38 for 2.5s)
  private smoothedFps = 60;
  private lowFpsAccum = 0;
  private highFpsAccum = 0;
  private adaptiveTier: 0 | 1 | 2 = 0;
  private currentAppliedDpr = 1.0;
  private readonly moveBuffer: MoveVector = { x: 0, z: 0 };
  private readonly cameraLookBuffer: CameraLookDelta = { yaw: 0, pitch: 0 };

  private rafId: number | null = null;
  private lastTimestamp = 0;
  private elapsedSeconds = 0;
  private hitstopTimer = 0;
  private perfectDodgeSlowMoTimer = 0;
  private timeScale = 1.0;
  private readonly perfDebugEnabled: boolean;
  private readonly testGhostEnabled: boolean;
  private readonly testBossEnabled: boolean;
  private readonly testRhinoEnabled: boolean;
  private readonly testDnaIds: AnimalId[];
  private readonly testOrbIds: AnimalId[];
  private readonly testStormEnabled: boolean;
  private testGhostTriggered = false;
  private readonly usedGhostIds = new Set<string>();
  private perfLogAccum = 0;
  private perfFpsFrames = 0;

  // Full-Body Showcase Camera transition state while 5-Zone Mutation Selector is open
  private selectorActive = false;
  private selectorElapsed = 0;
  private selectorHighlightZone: BodyZone | null = null;
  private selectorHighlightColor = 0x38e8ff;
  private selectorCurrentYawOffset = 0;
  private selectorTargetYawOffset = 0;
  private readonly selectorStartCamPos = new THREE.Vector3();
  private readonly selectorStartLookAt = new THREE.Vector3();
  private readonly selectorTargetCamPos = new THREE.Vector3();
  private readonly selectorTargetLookAt = new THREE.Vector3();
  private readonly selectorTmpCamPos = new THREE.Vector3();
  private readonly selectorTmpLookAt = new THREE.Vector3();
  private readonly selectorAnchorVec = new THREE.Vector3();

  private mode: GameMode = 'menu';
  private orientationPaused = false;
  private orientationResizeTimeoutId: number | null = null;
  private settingsOpenedFromRank = false;
  private codexOpenedFromPlaying = false;
  private currentSettings: GameSettings;
  private currentRunSessionId = '';
  private survivalTime = 0;
  private killsCount = 0;
  private apexKills = 0;
  private autoSaveAccum = 0;
  private victorySlowMoTimer = 0;
  private playerName: string;

  private readonly engineUnsubscribers: Array<() => void> = [];
  private readonly onResizeBound: () => void;
  private readonly onOrientationChangeBound: () => void;
  private readonly onBeforeUnloadBound: () => void;
  private readonly onVisibilityChangeBound: () => void;
  private readonly onPauseKeyBound: (e: KeyboardEvent) => void;
  private readonly tickBound: (timestamp: number) => void;

  constructor(targets: EngineMountTargets) {
    // Horizon-matched bright sky & exponential atmospheric fog for behind-the-back TPS vista
    const skyColor = 0x93d4ee;
    this.scene.background = new THREE.Color(skyColor);
    this.scene.fog = new THREE.FogExp2(skyColor, 0.0028);

    const urlParams = new URLSearchParams(window.location.search);
    this.isAndroidDevice =
      /Android/i.test(navigator.userAgent) || urlParams.get('testAndroid') === '1';
    if (this.isAndroidDevice) {
      document.body.classList.add('is-android');
    }
    this.isMobileDevice =
      this.isAndroidDevice ||
      /iPhone|iPad|iPod/i.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1) ||
      window.matchMedia('(pointer: coarse)').matches;
    this.shadowFrustumExtent = this.isAndroidDevice ? 22 : this.isMobileDevice ? 36 : 52;
    this.shadowMapResolution = this.isAndroidDevice ? 512 : this.isMobileDevice ? 1024 : 2048;
    this.perfDebugEnabled = urlParams.get('perf') === '1';
    this.testGhostEnabled = urlParams.get('testGhost') === '1';
    this.testBossEnabled = urlParams.get('testBoss') === '1';
    this.testRhinoEnabled = urlParams.get('testRhino') === '1';
    this.testStormEnabled = urlParams.get('testStorm') === '1';
    const rawTestDna = urlParams.get('testDna');
    this.testDnaIds = rawTestDna
      ? rawTestDna
          .split(',')
          .map((s) => s.trim())
          .filter((s): s is AnimalId => s in ANIMAL_BY_ID)
          .slice(0, 5)
      : [];
    const rawTestOrb = urlParams.get('testOrb');
    this.testOrbIds = rawTestOrb
      ? rawTestOrb
          .split(',')
          .map((s) => s.trim())
          .filter((s): s is AnimalId => s in ANIMAL_BY_ID)
          .slice(0, 6)
      : [];

    // Load saved settings BEFORE building PBR/shader assets so Android skips heavy shader hooks upfront!
    this.saveManager = new SaveManager(this.events);
    this.playerName = this.saveManager.getPlayerName();
    this.currentSettings = this.saveManager.loadSettings();
    TextureFactory.getInstance().setAndroidProfile(
      this.isAndroidDevice,
      this.currentSettings.graphicsMode,
    );
    this.assets = new AssetFactory();

    // Optimized PBR renderer: disable heavy MSAA on mobile/Android GPUs for steady 60 FPS
    this.renderer = new THREE.WebGLRenderer({
      canvas: targets.canvas,
      antialias: !(this.isMobileDevice || this.isAndroidDevice),
      powerPreference: 'high-performance',
    });
    const initDpr = this.getTargetDpr(this.currentSettings.graphicsMode);
    this.currentAppliedDpr = initDpr;
    this.renderer.setPixelRatio(initDpr);
    this.renderer.setSize(window.innerWidth, window.innerHeight, false);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = this.isAndroidDevice
      ? THREE.BasicShadowMap
      : THREE.PCFSoftShadowMap;

    // Lightweight Procedural Sky Environment Map via PMREMGenerator (disabled on Android Normal/Low)
    this.envRenderTarget = this.buildProceduralSkyEnvironment();
    const useEnvMap = !this.isAndroidDevice || this.currentSettings.graphicsMode === 'high';
    this.scene.environment = useEnvMap ? this.envRenderTarget.texture : null;
    this.scene.environmentIntensity = 0.45;

    // Hemisphere + shadow-casting DirectionalLight (driven dynamically by DayNightSystem)
    this.hemiLight = new THREE.HemisphereLight(0xbce6ff, 0x4b5a3c, 0.66);
    this.scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight(0xfff3d4, 1.92);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(this.shadowMapResolution, this.shadowMapResolution);
    this.sunLight.shadow.camera.near = 4;
    this.sunLight.shadow.camera.far = 195;
    const shadowExtent = this.shadowFrustumExtent;
    this.sunLight.shadow.camera.left = -shadowExtent;
    this.sunLight.shadow.camera.right = shadowExtent;
    this.sunLight.shadow.camera.top = shadowExtent;
    this.sunLight.shadow.camera.bottom = -shadowExtent;
    this.sunLight.shadow.bias = -0.0004;
    this.sunLight.shadow.normalBias = 0.045;
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);

    // Phase 4, 6 & 7 Core Services (Audio, Codex, Leaderboard, DayNight, Pooled VFX)
    this.audio = new AudioSystem(this.events);
    this.codex = new CodexManager(this.events);
    this.dailyChallenge = new DailyChallengeManager();
    this.leaderboard = new LeaderboardService();
    // Pre-fetch Top 25 Ghost Rival pool once at startup (cached in memory, automatic local fallback)
    void this.leaderboard.fetchGhostRivalPool();

    this.dayNight = new DayNightSystem(this.scene, this.sunLight, this.hemiLight, this.events);
    this.vfx = new VfxSystem(this.scene);

    // World, GPU Wind Foliage, Player & Wildlife Ecosystem
    this.world = new WorldGenerator(this.assets, this.collisions);
    this.world.build(this.scene);
    this.foliage = new FoliageSystem(this.scene);

    this.player = new Player(this.assets, this.collisions, this.events);
    this.scene.add(this.player.mesh);

    this.entities = new EntityManager(this.scene, this.assets, this.collisions, this.events);
    this.entities.populateInitialWildlife(this.player.position);
    this.weather = new WeatherSystem(this.scene, this.entities, this.events);

    // Behind-the-back TPS Camera & Input
    const aspect = window.innerWidth / Math.max(1, window.innerHeight);
    this.cameraRig = new CameraRig(aspect, {
      baseDistance: 8.0,
      defaultPitchDeg: 18,
      minPitchDeg: 5,
      maxPitchDeg: 55,
      fov: 54,
    });

    this.animalAI = new AnimalAISystem(this.entities, this.collisions, this.events);
    this.rivalAI = new RivalAISystem(this.entities, this.collisions, this.events);
    this.infamy = new InfamySystem(this.events);
    this.combat = new CombatSystem(
      this.player,
      this.entities,
      this.events,
      this.vfx,
      this.cameraRig,
    );

    this.input = new InputManager(targets.canvas);
    this.hud = new HudOverlay(
      targets.hudRoot,
      this.events,
      this.player.getCurrentBiome(),
      this.audio.isMuted(),
    );
    this.hud.onToggleMute(() => {
      this.audio.toggleMute();
    });
    this.hud.onOpenCodex(() => {
      if (this.mode === 'playing' && !this.mutations.isPurgeModalOpen()) {
        this.openCodexModal();
      }
    });
    this.hud.onOpenSettings(() => {
      if (this.mode === 'playing' && !this.mutations.isPurgeModalOpen()) {
        this.openSettingsModal(false);
      }
    });
    this.hud.onOpenLeaderboard(() => {
      if (this.mode === 'playing' && !this.mutations.isPurgeModalOpen()) {
        void this.openPauseLeaderboard();
      }
    });
    this.hud.onToggleFullscreen(() => {
      void toggleFullscreenLandscape();
    });

    // Phase 3, 9 & 17 Mutation System, Full-Body 5-Zone Selector & Progressive Visceral Cutscene
    this.mutations = new MutationSystem(
      this.player,
      this.cameraRig,
      this.entities,
      this.events,
    );
    this.mutationCutscene = new MutationCutscene(
      targets.hudRoot,
      this.player,
      this.cameraRig,
      this.mutations.rigBuilder,
      this.vfx,
      this.events,
    );
    this.mutationModal = new MutationModal(targets.hudRoot, this.events, {
      onConfirmZone: (zone) => this.mutations.confirmZoneMutation(zone),
      onCancel: () => this.mutations.cancelPurge(),
      onHighlightZone: (zone, accentHex) => {
        this.selectorHighlightZone = zone;
        this.selectorHighlightColor = accentHex;
        // Turn character smoothly to a 3/4 rear-side showcase angle (~130 deg) when previewing back_tail!
        this.selectorTargetYawOffset = zone === 'back_tail' ? 2.25 : 0;
        this.mutations.highlightBodyZone(zone, accentHex, 0.85);
      },
    });

    this.victoryModal = new VictoryModal(targets.hudRoot, {
      onClaimVictory: () => this.handleClaimVictory(),
      onContinueEndless: (heirloomId) => this.handleEnterNextWorldTier(heirloomId),
      onPlayAgain: () => this.startNewRun(this.dailyChallenge.isActiveRun()),
      onBackToMenu: () => this.returnToStartMenu(),
    });

    // Phase 4, 6 & 13 Start / Pause Leaderboard / Settings / Game Over Overlays
    this.leaderboardPanel = new LeaderboardPanel(targets.hudRoot, this.playerName, {
      onStartNew: () => this.startNewRun(false),
      onStartDaily: () => this.startNewRun(true),
      onContinue: () => this.continueSavedRun(),
      onOpenLeaderboard: () => void this.openMenuLeaderboard(),
      onCloseLeaderboard: () => this.closeLeaderboard(),
      onOpenSettings: () => this.openSettingsModal(this.mode === 'paused'),
      onCloseSettings: () => this.closeSettingsModal(),
      onSettingsChange: (next) => {
        this.currentSettings = this.saveManager.saveSettings(next);
        this.applySettings(this.currentSettings);
      },
      onReplayTutorial: () => this.handleReplayTutorial(),
      onOpenCodex: () => this.openCodexModal(),
      onPlayAgain: () => this.startNewRun(this.dailyChallenge.isActiveRun()),
      onBackToMenu: () => this.returnToStartMenu(),
      onNameChange: (name) => {
        this.playerName = this.saveManager.setPlayerName(name);
      },
    });
    this.leaderboardPanel.setCodexPercent(this.codex.getCompletionPercent());

    this.codexModal = new CodexModal(targets.hudRoot, this.codex, () => this.closeCodexModal());

    // Phase 14: 30s Non-Blocking Micro-Tutorial (auto-completed for returning veterans)
    this.tutorial = new TutorialOverlay(targets.hudRoot, this.events);
    this.tutorial.autoCompleteForVeteranIfNeeded(
      this.saveManager.hasValidSave() || this.codex.getCompletionPercent() > 0,
    );

    this.touchControls = new TouchControls(targets.touchRoot, this.input);
    this.touchControls.onOrientationPauseChange((paused) => {
      this.orientationPaused = paused;
      if (paused) {
        this.input.setInputLocked(true);
      } else if (this.mode === 'playing' && !this.mutations.isPurgeModalOpen()) {
        this.input.setInputLocked(false);
      }
    });
    this.applySettings(this.currentSettings);

    // Wire cross-system events
    this.engineUnsubscribers.push(
      this.events.on('hud:orbPrompt', ({ animal }) => {
        this.touchControls.setInteractAvailable(animal !== null);
      }),
      this.events.on('skill:cooldowns', ({ slots }) => {
        this.touchControls.updateSkills(slots);
      }),
      this.events.on('combat:perfectDodge', () => {
        if (this.mode === 'playing') {
          this.perfectDodgeSlowMoTimer = 0.35;
          this.timeScale = 0.28;
          this.hud.flashPerfectDodge();
        }
      }),
      this.events.on('combat:counterStateChanged', ({ active }) => {
        this.touchControls.setCounterReady(active);
      }),
      this.events.on('combat:chargeChanged', ({ progress }) => {
        this.touchControls.setAttackChargeProgress(progress);
      }),
      this.events.on('engine:timeScaleChanged', ({ timeScale }) => {
        this.timeScale = timeScale;
      }),
      this.events.on('mutation:selectZoneRequired', () => {
        this.enterFullBodySelectorShowcase();
      }),
      this.events.on('mutation:purgeRequired', () => {
        this.enterFullBodySelectorShowcase();
      }),
      this.events.on('mutation:modalClosed', () => {
        this.selectorActive = false;
        this.selectorHighlightZone = null;
        if (this.mode === 'playing' && !this.mutationCutscene.isActive()) {
          this.player.setCutscenePose('none', 0);
          this.cameraRig.snapToTarget(this.player.position);
          this.audio.setBgmDucked(false);
          this.hud.setGameplayVisible(true);
          this.input.setInputLocked(this.orientationPaused);
          this.tutorial.setGameplayVisible(true);
          this.touchControls.setGameplayVisible(true);
        }
      }),
      this.events.on('mutation:cutsceneRequested', (req) => {
        if (this.mode !== 'playing') {
          req.onTransformPeak();
          return;
        }
        this.input.setInputLocked(true);
        this.hud.setGameplayVisible(false);
        this.tutorial.setGameplayVisible(false);
        this.touchControls.setGameplayVisible(false);
        this.audio.setBgmDucked(true);
        this.mutationCutscene.start(req, () => {
          this.audio.setBgmDucked(this.mode === 'paused');
          if (this.mode === 'playing') {
            this.hud.setGameplayVisible(true);
            this.tutorial.setGameplayVisible(true);
            this.touchControls.setGameplayVisible(true);
            this.input.setInputLocked(this.orientationPaused || this.mutations.isPurgeModalOpen());
          }
        });
      }),
      this.events.on('mutation:spliced', ({ isPurge }) => {
        if (this.mode === 'playing' && !this.player.isDead) {
          this.infamy.addThreatFromMutation(this.mutations.getActiveDNA().length, isPurge);
          this.saveCurrentRun();
        }
      }),
      this.events.on('combat:animalDefeated', ({ animal }) => {
        if (this.mode !== 'playing') return;
        this.killsCount += 1;
        if (animal.isBoss || animal.tier === 3) {
          this.apexKills += 1;
        }
        this.infamy.addThreatFromKill(animal.tier, Boolean(animal.isBoss));
      }),
      this.events.on(
        'rival:defeated',
        ({ name, level, isPrime, isGhost, ghostPlayerName, mutagenPowerBonus, xpReward }) => {
          if (this.mode !== 'playing') return;
          this.killsCount += 1;
          this.apexKills += 1;
          this.infamy.markRivalDefeated(level, isPrime);
          this.mutations.addMutagenPowerBonus(mutagenPowerBonus);
          this.audio.setRivalEncounter(false);
          this.dayNight.setPrimeShowdown(false);

          if (isPrime) {
            // Dramatic 1.2s slow-motion climax before opening the Victory Modal!
            this.timeScale = 0.18;
            this.victorySlowMoTimer = 1.2;
            this.cameraRig.addTrauma(0.75);
            this.events.emit('hud:toast', {
              message: `👑 ${name} TUMBANG! Pulau telah ditaklukkan!`,
              accentColor: '#fbbf24',
            });
          } else if (isGhost) {
            this.events.emit('hud:toast', {
              message: `👻 Ghost ${ghostPlayerName ?? name} berhasil ditumbangkan! (+${mutagenPowerBonus} PWR +25% & Apex DNA Orb)`,
              accentColor: '#38e8ff',
            });
            this.saveCurrentRun();
          } else {
            this.events.emit('hud:toast', {
              message: `⚡ MUTAGEN CORE (${name}): +${mutagenPowerBonus} PWR, +${xpReward} XP & Apex DNA Orb!`,
              accentColor: '#fbbf24',
            });
            this.saveCurrentRun();
          }
        },
      ),
      this.events.on('player:died', () => {
        void this.handlePlayerDeath();
      }),
      this.events.on('weather:lightningStrike', ({ x, z, radius }) => {
        if (this.mode !== 'playing') return;
        this.audio.playThunder();
        this.combat.handleLightningStrike(x, z, radius);
      }),
      this.events.on('codex:updated', ({ percent }) => {
        this.leaderboardPanel.setCodexPercent(percent);
      }),
    );

    // Begin in live Start Menu state over the orbiting 3D island
    this.cameraRig.updateMenuOrbit(0);
    this.updateShadowCameraFollow();
    // Pre-compile all active WebGL shaders once upfront to eliminate first-turn stutter on Android!
    this.renderer.compile(this.scene, this.cameraRig.camera);
    this.enterStartMenu();

    this.onResizeBound = this.handleResize.bind(this);
    this.onOrientationChangeBound = () => {
      this.handleResize();
      if (this.orientationResizeTimeoutId !== null) {
        window.clearTimeout(this.orientationResizeTimeoutId);
      }
      this.orientationResizeTimeoutId = window.setTimeout(() => {
        this.orientationResizeTimeoutId = null;
        this.handleResize();
      }, 140);
    };
    this.onBeforeUnloadBound = () => this.saveIfPlaying();
    this.onVisibilityChangeBound = () => {
      if (document.visibilityState === 'hidden') {
        this.saveIfPlaying();
      }
    };
    this.onPauseKeyBound = (e: KeyboardEvent) => {
      if (e.code === 'KeyP' && !e.repeat && !this.mutationCutscene.isActive()) {
        if (this.mode === 'playing' && !this.mutations.isPurgeModalOpen()) {
          void this.openPauseLeaderboard();
        } else if (this.mode === 'paused') {
          this.closeLeaderboard();
        }
      }
    };
    this.tickBound = this.tick.bind(this);

    window.addEventListener('resize', this.onResizeBound);
    window.addEventListener('orientationchange', this.onOrientationChangeBound);
    window.addEventListener('beforeunload', this.onBeforeUnloadBound);
    document.addEventListener('visibilitychange', this.onVisibilityChangeBound);
    window.addEventListener('keydown', this.onPauseKeyBound);
  }

  start(): void {
    if (this.rafId !== null) return;
    this.lastTimestamp = performance.now();
    this.rafId = requestAnimationFrame(this.tickBound);
  }

  stop(): void {
    if (this.rafId === null) return;
    cancelAnimationFrame(this.rafId);
    this.rafId = null;
  }

  dispose(): void {
    this.stop();
    if (this.orientationResizeTimeoutId !== null) {
      window.clearTimeout(this.orientationResizeTimeoutId);
      this.orientationResizeTimeoutId = null;
    }
    window.removeEventListener('resize', this.onResizeBound);
    window.removeEventListener('orientationchange', this.onOrientationChangeBound);
    window.removeEventListener('beforeunload', this.onBeforeUnloadBound);
    document.removeEventListener('visibilitychange', this.onVisibilityChangeBound);
    window.removeEventListener('keydown', this.onPauseKeyBound);
    for (const unsub of this.engineUnsubscribers) {
      unsub();
    }
    this.engineUnsubscribers.length = 0;
    this.touchControls.dispose();
    this.tutorial.dispose();
    this.codexModal.dispose();
    this.victoryModal.dispose();
    this.leaderboardPanel.dispose();
    this.mutationModal.dispose();
    this.mutationCutscene.dispose();
    this.mutations.dispose();
    this.codex.dispose();
    this.combat.dispose();
    this.weather.dispose();
    this.vfx.dispose();
    this.dayNight.dispose();
    this.audio.dispose();
    this.hud.dispose();
    this.input.dispose();
    this.entities.dispose();
    this.foliage.dispose();
    this.world.dispose();
    this.assets.dispose();
    this.envRenderTarget.dispose();
    TextureFactory.getInstance().dispose();
    this.events.clear();
    this.renderer.dispose();
  }

  /**
   * Builds a lightweight procedural gradient sky+ground+sun dome and bakes it into a PMREM
   * environment cubemap once at startup (zero external HDR downloads, instant load on mobile).
   */
  private buildProceduralSkyEnvironment(): THREE.WebGLRenderTarget {
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    pmrem.compileEquirectangularShader();

    const envScene = new THREE.Scene();
    const domeGeo = new THREE.SphereGeometry(12, 20, 14);
    const posAttr = domeGeo.getAttribute('position') as THREE.BufferAttribute;
    const colors = new Float32Array(posAttr.count * 3);

    const zenithCol = new THREE.Color(0x4ba6e3);
    const horizonCol = new THREE.Color(0xdcf1ff);
    const groundCol = new THREE.Color(0x4b5f3d);
    const sunCol = new THREE.Color(0xfff4d0);
    const sunDir = new THREE.Vector3(0.45, 0.72, 0.52).normalize();
    const v = new THREE.Vector3();
    const outCol = new THREE.Color();

    for (let i = 0; i < posAttr.count; i++) {
      v.fromBufferAttribute(posAttr, i).normalize();
      if (v.y >= 0) {
        const t = Math.pow(v.y, 0.6);
        outCol.copy(horizonCol).lerp(zenithCol, t);
      } else {
        const t = Math.pow(-v.y, 0.55);
        outCol.copy(horizonCol).lerp(groundCol, t);
      }
      const sunDot = Math.max(0, v.dot(sunDir));
      if (sunDot > 0.84) {
        const glow = Math.pow((sunDot - 0.84) / 0.16, 2);
        outCol.lerp(sunCol, Math.min(1, glow * 1.4));
      }
      colors[i * 3] = outCol.r;
      colors[i * 3 + 1] = outCol.g;
      colors[i * 3 + 2] = outCol.b;
    }

    domeGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    const domeMat = new THREE.MeshBasicMaterial({
      vertexColors: true,
      side: THREE.BackSide,
    });
    const domeMesh = new THREE.Mesh(domeGeo, domeMat);
    envScene.add(domeMesh);

    const rt = pmrem.fromScene(envScene, 0.04);
    domeGeo.dispose();
    domeMat.dispose();
    pmrem.dispose();
    return rt;
  }

  private getTargetDpr(mode: GraphicsMode): number {
    const rawDpr = window.devicePixelRatio || 1;
    let base: number;
    if (this.isAndroidDevice) {
      // Android GPU-friendly DPR caps (Desktop & iOS remain untouched!)
      base =
        mode === 'high'
          ? Math.min(rawDpr, 1.15)
          : mode === 'normal'
            ? Math.min(rawDpr, 0.95)
            : Math.min(rawDpr, 0.75);
    } else if (mode === 'high') {
      base = Math.min(rawDpr, this.isMobileDevice ? 1.5 : 1.75);
    } else if (mode === 'normal') {
      base = Math.min(rawDpr, this.isMobileDevice ? 1.25 : 1.5);
    } else {
      base = 1.0;
    }

    if (this.isMobileDevice || this.isAndroidDevice) {
      if (this.adaptiveTier === 1) return Math.min(base, 0.85);
      if (this.adaptiveTier >= 2) return Math.min(base, 0.72);
    }
    return base;
  }

  private applySettings(settings: GameSettings): void {
    this.adaptiveTier = 0;
    this.lowFpsAccum = 0;
    this.highFpsAccum = 0;
    this.input.setCameraSensitivity(settings.cameraSensitivity);
    this.cameraRig.setShakeEnabled(settings.cameraShake);
    this.mutationCutscene.setMode(settings.cutsceneMode);
    this.audio.setVolumes(settings.bgmVolume, settings.sfxVolume, settings.voiceVolume);
    this.applyRenderProfile();
  }

  /** Applies active GraphicsMode + Android-specific shader/shadow profile + Adaptive Scaler tier cleanly. */
  private applyRenderProfile(): void {
    const mode = this.currentSettings.graphicsMode;
    const isLow = mode === 'low';
    const isAndroid = this.isAndroidDevice;
    const isSimplifiedAndroid = isAndroid && mode !== 'high';
    const tier = this.adaptiveTier;

    this.vfx.setLowGraphics(isLow || tier >= 2);
    this.weather.setGraphicsMode(
      mode,
      isAndroid,
      tier >= 2 ? 32 : tier === 1 ? 48 : undefined,
    );
    this.dayNight.setGraphicsMode(mode);
    this.foliage.setGraphicsMode(mode, isAndroid, tier >= 1);
    this.world.setSimpleWater(isSimplifiedAndroid || isLow || tier >= 2);

    // Update procedural PBR texture bump maps, rim shaders & anisotropy live with zero reload
    TextureFactory.getInstance().setGraphicsMode(mode, isAndroid || tier >= 2);

    // Disable PMREM scene.environment on Android Normal/Low (or adaptive tier 2) and compensate with brighter HemisphereLight
    const disableEnv = isSimplifiedAndroid || tier >= 2;
    this.scene.environment = disableEnv ? null : this.envRenderTarget.texture;
    this.dayNight.setNoEnvCompensation(disableEnv);
    const envScale = mode === 'high' ? 1.0 : mode === 'normal' ? 0.68 : 0.35;
    this.dayNight.setEnvironmentScale(envScale);

    const nextDpr = this.getTargetDpr(mode);
    this.currentAppliedDpr = nextDpr;
    this.renderer.setPixelRatio(nextDpr);
    this.renderer.setSize(window.innerWidth, window.innerHeight, false);

    // Shadow configuration:
    // - Low preset ("Hemat") or adaptive tier 2: shadows off (Contact Shadows remain!)
    // - Android Normal: BasicShadowMap 512x512, tight +-22u frustum
    // - Android High: BasicShadowMap 1024x1024, +-28u frustum
    // - Desktop & iOS Normal/High: PCFSoftShadowMap 2048 / 1024 (unchanged!)
    const disableShadows = isLow || tier >= 2;
    const targetShadowType = isAndroid ? THREE.BasicShadowMap : THREE.PCFSoftShadowMap;
    const targetShadowRes = isAndroid
      ? mode === 'high'
        ? 1024
        : 512
      : mode === 'high'
        ? 2048
        : mode === 'normal'
          ? 1024
          : 512;
    const targetFrustum = isAndroid
      ? mode === 'high'
        ? 28
        : 22
      : this.isMobileDevice
        ? 36
        : 52;

    this.sunLight.castShadow = !disableShadows;
    this.renderer.shadowMap.enabled = !disableShadows;
    this.allowAnimalShadows = !disableShadows && !isLow;

    if (this.renderer.shadowMap.type !== targetShadowType) {
      this.renderer.shadowMap.type = targetShadowType;
    }
    if (this.shadowFrustumExtent !== targetFrustum) {
      this.shadowFrustumExtent = targetFrustum;
      this.sunLight.shadow.camera.left = -targetFrustum;
      this.sunLight.shadow.camera.right = targetFrustum;
      this.sunLight.shadow.camera.top = targetFrustum;
      this.sunLight.shadow.camera.bottom = -targetFrustum;
      this.sunLight.shadow.camera.updateProjectionMatrix();
    }
    if (this.shadowMapResolution !== targetShadowRes) {
      this.shadowMapResolution = targetShadowRes;
      this.sunLight.shadow.mapSize.set(targetShadowRes, targetShadowRes);
      if (this.sunLight.shadow.map) {
        this.sunLight.shadow.map.dispose();
        this.sunLight.shadow.map = null;
      }
    }
    this.renderer.shadowMap.needsUpdate = true;
  }

  /** Mobile-only Adaptive Dynamic Resolution Scaler with hysteresis (zero GC allocations). */
  private updateAdaptiveResolution(rawDt: number): void {
    if (!(this.isMobileDevice || this.isAndroidDevice)) return;
    if (
      this.mode !== 'playing' ||
      this.player.isDead ||
      this.orientationPaused ||
      this.mutations.isPurgeModalOpen() ||
      this.mutationCutscene.isActive()
    ) {
      return;
    }
    if (rawDt <= 0.001 || rawDt > 0.25) return;

    const instFps = Math.max(5, Math.min(120, 1 / rawDt));
    const emaAlpha = 1 - Math.exp(-2.8 * rawDt);
    this.smoothedFps += (instFps - this.smoothedFps) * emaAlpha;

    if (this.smoothedFps < 38) {
      this.lowFpsAccum += rawDt;
      this.highFpsAccum = 0;
      if (this.lowFpsAccum >= 2.5 && this.adaptiveTier < 2) {
        this.adaptiveTier = (this.adaptiveTier + 1) as 0 | 1 | 2;
        this.lowFpsAccum = 0;
        this.applyRenderProfile();
      }
    } else if (this.smoothedFps > 56 && this.adaptiveTier > 0) {
      this.highFpsAccum += rawDt;
      this.lowFpsAccum = 0;
      if (this.highFpsAccum >= 6.0) {
        this.adaptiveTier = (this.adaptiveTier - 1) as 0 | 1 | 2;
        this.highFpsAccum = 0;
        this.applyRenderProfile();
      }
    } else {
      this.lowFpsAccum = Math.max(0, this.lowFpsAccum - rawDt * 0.5);
      this.highFpsAccum = Math.max(0, this.highFpsAccum - rawDt * 0.5);
    }
  }

  private openSettingsModal(fromRankModal: boolean): void {
    this.settingsOpenedFromRank = fromRankModal;
    if (this.mode === 'playing') {
      this.mode = 'paused';
      this.input.setInputLocked(true);
      this.tutorial.setGameplayVisible(false);
      this.touchControls.setGameplayVisible(false);
      this.audio.setBgmDucked(true);
      this.saveCurrentRun();
    }
    this.leaderboardPanel.showSettings(this.currentSettings, this.mode === 'paused');
  }

  private closeSettingsModal(): void {
    this.leaderboardPanel.hideSettings();
    if (this.mode === 'paused' && !this.settingsOpenedFromRank) {
      this.mode = 'playing';
      this.input.setInputLocked(false);
      this.tutorial.setGameplayVisible(true);
      this.touchControls.setGameplayVisible(true);
      this.audio.setBgmDucked(false);
    }
    this.settingsOpenedFromRank = false;
  }

  private handleReplayTutorial(): void {
    this.tutorial.replayFromSettings(this.player.position.x, this.player.position.z);
    if (this.mode === 'paused') {
      this.leaderboardPanel.hideSettings();
      this.leaderboardPanel.hideLeaderboard();
      this.settingsOpenedFromRank = false;
      this.mode = 'playing';
      this.input.setInputLocked(this.orientationPaused);
      this.tutorial.setGameplayVisible(true);
      this.touchControls.setGameplayVisible(true);
      this.audio.setBgmDucked(false);
    }
  }

  private openCodexModal(): void {
    this.codexOpenedFromPlaying = this.mode === 'playing';
    if (this.mode === 'playing') {
      this.mode = 'paused';
      this.input.setInputLocked(true);
      this.tutorial.setGameplayVisible(false);
      this.touchControls.setGameplayVisible(false);
      this.audio.setBgmDucked(true);
      this.saveCurrentRun();
    }
    this.codexModal.open(this.mode === 'paused');
  }

  private closeCodexModal(): void {
    this.codexModal.close();
    if (this.codexOpenedFromPlaying && this.mode === 'paused') {
      this.mode = 'playing';
      this.input.setInputLocked(false);
      this.tutorial.setGameplayVisible(true);
      this.touchControls.setGameplayVisible(true);
      this.audio.setBgmDucked(false);
    }
    this.codexOpenedFromPlaying = false;
  }

  private applyDailyChallengeModifiers(isDaily: boolean): void {
    this.dailyChallenge.setActiveRun(isDaily);
    const eternalNight = this.dailyChallenge.hasModifier('eternal_night');
    const extremeStorm = this.dailyChallenge.hasModifier('extreme_storm');
    const toughPrey = this.dailyChallenge.hasModifier('tough_prey');
    const huntedTarget = this.dailyChallenge.hasModifier('hunted_target');
    const noPassiveRegen = this.dailyChallenge.hasModifier('no_passive_regen');

    this.dayNight.setEternalNight(eternalNight);
    this.weather.setExtremeStormLock(extremeStorm);
    this.entities.setExtraEnemyHpMultiplier(toughPrey ? 1.4 : 1.0);
    this.infamy.setThreatMultiplier(huntedTarget ? 2.0 : 1.0);
    this.player.passiveRegenDisabled = noPassiveRegen;
    this.mutations.setDailyScoreMultiplier(this.dailyChallenge.getScoreMultiplier());

    const mods = this.dailyChallenge.getActiveModifiers();
    const tooltip = mods.map((m) => `${m.icon} ${m.name}: ${m.description}`).join(' | ');
    this.hud.setDailyChallengeBadge(isDaily, tooltip);
  }

  private enterStartMenu(): void {
    this.mode = 'menu';
    this.timeScale = 1.0;
    this.audio.setBgmDucked(false);
    this.audio.setWeatherAmbience('clear', false, false);
    this.audio.music.resetToCalm();
    this.input.setInputLocked(true);
    this.hud.setGameplayVisible(false);
    this.tutorial.setGameplayVisible(false);
    this.touchControls.setGameplayVisible(false);
    this.leaderboardPanel.showStartScreen(
      this.saveManager.load(),
      this.dailyChallenge.getTodayChallenge(),
      this.dailyChallenge.getTodayRecord(),
    );
  }

  private returnToStartMenu(): void {
    this.victoryModal.hide();
    this.victorySlowMoTimer = 0;
    this.applyDailyChallengeModifiers(false);
    this.weather.resetForNewRun(false);
    this.entities.removeRival();
    this.dayNight.setPrimeShowdown(false);
    this.dayNight.setWorldTier(1);
    this.audio.setRivalEncounter(false);
    this.hud.clearFloatingTexts();
    this.combat.resetForNewRun();
    this.player.respawn();
    this.entities.calmAllAnimals();
    this.enterStartMenu();
  }

  private startNewRun(isDaily = false): void {
    if (this.touchControls.isTouchDevice()) {
      void tryLockLandscape();
    }
    this.saveManager.clear();
    this.codex.resetRunTrackers();
    this.infamy.resetForNewRun();
    this.usedGhostIds.clear();
    this.testGhostTriggered = false;
    if (this.leaderboard.getCachedGhostPool().length === 0) {
      void this.leaderboard.fetchGhostRivalPool();
    }
    this.currentRunSessionId = `run_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    this.survivalTime = 0;
    this.killsCount = 0;
    this.apexKills = 0;
    this.autoSaveAccum = 0;
    this.hitstopTimer = 0;
    this.perfectDodgeSlowMoTimer = 0;
    this.victorySlowMoTimer = 0;
    this.timeScale = 1.0;

    this.hud.clearFloatingTexts();
    this.hud.setSurvivalTime(0);
    this.victoryModal.hide();
    this.leaderboardPanel.hideStartScreen();
    this.leaderboardPanel.hideGameOver();
    this.leaderboardPanel.hideLeaderboard();

    this.applyDailyChallengeModifiers(isDaily);
    this.weather.resetForNewRun(
      this.dailyChallenge.hasModifier('extreme_storm') || this.testStormEnabled,
    );
    this.combat.setXpMultiplier(1.0);
    this.combat.respawnPlayer();
    if (this.testDnaIds.length > 0) {
      this.mutations.restoreFromIds(this.testDnaIds);
    }
    this.entities.repopulateForWorldTier(1, this.player.position);
    if (this.testOrbIds.length > 0) {
      for (let i = 0; i < this.testOrbIds.length; i++) {
        const orbData = ANIMAL_BY_ID[this.testOrbIds[i]];
        if (orbData && !orbData.isBoss) {
          const angle = (i / Math.max(1, this.testOrbIds.length)) * Math.PI * 2;
          const dist = i === 0 ? 1.5 : 2.1;
          const ox = this.player.position.x + Math.sin(angle) * dist;
          const oz = this.player.position.z - Math.cos(angle) * dist;
          this.entities.spawnDnaOrb(orbData, ox, oz, false);
        }
      }
    }
    if (this.testBossEnabled) {
      const bossData = ANIMAL_BY_ID['boss_alpha_bear'];
      if (bossData) {
        this.entities.spawnSpecificAnimal(bossData, this.player.position.x, this.player.position.z - 6.2);
      }
    }
    if (this.testRhinoEnabled) {
      const rhinoData = ANIMAL_BY_ID['rhino'];
      if (rhinoData) {
        this.entities.spawnSpecificAnimal(rhinoData, this.player.position.x, this.player.position.z - 3.0);
      }
    }
    this.dayNight.setPrimeShowdown(false);
    this.dayNight.setWorldTier(1);
    if (!this.dailyChallenge.hasModifier('eternal_night')) {
      this.dayNight.setTimeOfDay(DEFAULT_START_TIME_OF_DAY);
    }
    this.cameraRig.resetAngles(Math.PI, 18);
    this.cameraRig.snapToTarget(this.player.position);

    this.mode = 'playing';
    this.audio.setBgmDucked(false);
    this.audio.setRivalEncounter(false);
    this.audio.music.resetToCalm();
    this.input.setInputLocked(this.orientationPaused);
    this.hud.setGameplayVisible(true);
    this.tutorial.startIfNeeded(this.player.position.x, this.player.position.z);
    this.tutorial.setGameplayVisible(true);
    this.touchControls.setGameplayVisible(true);

    if (isDaily) {
      const mods = this.dailyChallenge.getActiveModifiers();
      this.events.emit('hud:toast', {
        message: `⚡ DAILY CHALLENGE (+30% SKOR): ${mods.map((m) => `${m.icon} ${m.name}`).join(' + ')}`,
        accentColor: '#38bdf8',
      });
    }
  }

  private continueSavedRun(): void {
    const snap = this.saveManager.load();
    if (!snap) {
      this.startNewRun();
      return;
    }
    if (this.touchControls.isTouchDevice()) {
      void tryLockLandscape();
    }

    this.currentRunSessionId = `run_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    this.survivalTime = snap.survivalTime;
    this.killsCount = snap.killsCount;
    this.apexKills = snap.apexKills;
    this.autoSaveAccum = 0;
    this.hitstopTimer = 0;
    this.perfectDodgeSlowMoTimer = 0;
    this.victorySlowMoTimer = 0;
    this.timeScale = 1.0;

    const wt = snap.worldTier ?? 1;
    this.infamy.restoreState(
      wt,
      snap.threatLevel ?? 0,
      snap.threatPoints ?? 0,
      snap.rivalKills ?? 0,
    );

    this.hud.clearFloatingTexts();
    this.hud.setSurvivalTime(this.survivalTime);
    this.victoryModal.hide();
    this.leaderboardPanel.hideStartScreen();
    this.leaderboardPanel.hideGameOver();
    this.leaderboardPanel.hideLeaderboard();

    const isDaily = Boolean(snap.isDailyChallenge);
    this.applyDailyChallengeModifiers(isDaily);
    this.weather.resetForNewRun(this.dailyChallenge.hasModifier('extreme_storm'));
    this.combat.resetForNewRun();
    this.combat.setXpMultiplier(this.infamy.getScoreMultiplier());
    this.mutations.setWorldTierAndMutagen(wt, snap.mutagenPowerBonus ?? 0);
    if (snap.zoneMutations && Object.keys(snap.zoneMutations).length > 0) {
      this.mutations.restoreFromZones(snap.zoneMutations);
    } else {
      this.mutations.restoreFromIds(snap.activeDNAIds, snap.apexDNAIds ?? []);
    }
    this.player.restoreState(snap.playerX, snap.playerZ, snap.hp, snap.xp);
    this.entities.repopulateForWorldTier(wt, this.player.position);
    this.dayNight.setPrimeShowdown(false);
    this.dayNight.setWorldTier(wt);
    if (!this.dailyChallenge.hasModifier('eternal_night')) {
      this.dayNight.setTimeOfDay(snap.timeOfDay ?? DEFAULT_START_TIME_OF_DAY);
    }
    this.cameraRig.snapToTarget(this.player.position);

    this.mode = 'playing';
    this.audio.setBgmDucked(false);
    this.audio.setRivalEncounter(false);
    this.audio.music.resetToCalm();
    this.input.setInputLocked(this.orientationPaused);
    this.hud.setGameplayVisible(true);
    this.tutorial.startIfNeeded(this.player.position.x, this.player.position.z);
    this.tutorial.setGameplayVisible(true);
    this.touchControls.setGameplayVisible(true);
    const wtNote = wt > 1 ? ` • WT ${formatRomanWorldTier(wt)}` : '';
    this.events.emit('hud:toast', {
      message: `Permainan dilanjutkan (${snap.activeDNAIds.length}/5 DNA • PWR ${this.mutations.getPowerScore()}${wtNote})`,
      accentColor: '#5eead4',
    });
  }

  private openVictoryScreen(): void {
    this.mode = 'victory';
    this.timeScale = 1.0;
    this.victorySlowMoTimer = 0;
    this.input.setInputLocked(true);
    this.tutorial.setGameplayVisible(false);
    this.touchControls.setGameplayVisible(false);
    this.audio.setBgmDucked(true);
    if (document.pointerLockElement) {
      document.exitPointerLock?.();
    }

    this.victoryModal.show({
      playerName: this.playerName,
      worldTier: this.infamy.getWorldTier(),
      powerScore: this.mutations.getPowerScore(),
      survivalTime: this.survivalTime,
      killsCount: this.killsCount,
      apexKills: this.apexKills,
      rivalKills: this.infamy.getRivalKills(),
      dnaIds: this.mutations.getActiveDNA().map((d) => d.id),
      apexIds: this.mutations.getApexDNAIds(),
      activeSynergies: [...this.mutations.getActiveSynergies()],
      codexPercent: this.codex.getCompletionPercent(),
      isDailyChallenge: this.dailyChallenge.isActiveRun(),
      dailyModifierLabels: this.dailyChallenge.getActiveModifiers().map((m) => `${m.icon} ${m.shortLabel}`),
    });
  }

  private formatLeaderboardPlayerName(): string {
    const wt = this.infamy.getWorldTier();
    const isDaily = this.dailyChallenge.isActiveRun();
    const cleanBase = sanitizePlayerName(this.playerName);
    const suffixParts: string[] = [];
    if (isDaily) suffixParts.push('[D]');
    if (wt > 1) suffixParts.push(`[WT${wt}]`);
    if (suffixParts.length === 0) return cleanBase;
    const tag = ` ${suffixParts.join(' ')}`;
    if (cleanBase.length + tag.length <= 24) {
      return `${cleanBase}${tag}`;
    }
    return `${cleanBase.slice(0, Math.max(1, 24 - tag.length))}${tag}`;
  }

  private async handleClaimVictory(): Promise<SubmitRunResult> {
    this.saveManager.clear();
    if (this.dailyChallenge.isActiveRun()) {
      this.dailyChallenge.recordRunResult(this.mutations.getPowerScore(), this.survivalTime, true);
    }
    const sessionId =
      this.currentRunSessionId || `vic_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    return this.leaderboard.submitRun({
      playerName: this.formatLeaderboardPlayerName(),
      powerScore: this.mutations.getPowerScore(),
      survivalTime: this.survivalTime,
      killsCount: this.killsCount,
      apexKills: this.apexKills,
      dnaIds: this.mutations.getActiveDNA().map((d) => d.id),
      sessionId,
    });
  }

  private handleEnterNextWorldTier(heirloomId: import('../data/animals').AnimalId | null): void {
    const nextWt = this.infamy.advanceWorldTier();
    this.mutations.enterNextWorldTier(heirloomId, nextWt);
    this.combat.setXpMultiplier(this.infamy.getScoreMultiplier());
    this.combat.resetForNewRun();

    this.player.restoreState(0, 0, this.player.maxHp, this.player.xp);
    this.entities.repopulateForWorldTier(nextWt, this.player.position);
    this.dayNight.setPrimeShowdown(false);
    this.dayNight.setWorldTier(nextWt);
    this.cameraRig.snapToTarget(this.player.position);

    this.mode = 'playing';
    this.timeScale = 1.0;
    this.audio.setBgmDucked(false);
    this.audio.setRivalEncounter(false);
    this.audio.music.resetToCalm();
    this.input.setInputLocked(this.orientationPaused);
    this.hud.setGameplayVisible(true);
    this.touchControls.setGameplayVisible(true);

    if (heirloomId) {
      this.events.emit('worldTier:advanced', { worldTier: nextWt, heirloomId });
    }
    this.saveCurrentRun();
    this.events.emit('hud:toast', {
      message: `🔥 WORLD TIER ${formatRomanWorldTier(nextWt)} AKTIF! Skor x${this.infamy.getScoreMultiplier().toFixed(1)} • Musuh lebih tangguh!`,
      accentColor: '#fbbf24',
    });
  }

  private async openMenuLeaderboard(): Promise<void> {
    this.leaderboardPanel.showLeaderboardLoading(false);
    const result = await this.leaderboard.getTop10();
    if (this.mode === 'menu') {
      this.leaderboardPanel.showLeaderboard(result.entries, result.source, false);
    }
  }

  private async openPauseLeaderboard(): Promise<void> {
    this.mode = 'paused';
    this.input.setInputLocked(true);
    this.tutorial.setGameplayVisible(false);
    this.touchControls.setGameplayVisible(false);
    this.audio.setBgmDucked(true);
    this.saveCurrentRun();

    this.leaderboardPanel.showLeaderboardLoading(true);
    const result = await this.leaderboard.getTop10();
    if (this.mode === 'paused') {
      this.leaderboardPanel.showLeaderboard(result.entries, result.source, true);
    }
  }

  private closeLeaderboard(): void {
    this.leaderboardPanel.hideLeaderboard();
    if (this.mode === 'paused') {
      this.mode = 'playing';
      this.input.setInputLocked(false);
      this.tutorial.setGameplayVisible(true);
      this.touchControls.setGameplayVisible(true);
      this.audio.setBgmDucked(false);
    }
  }

  private async handlePlayerDeath(): Promise<void> {
    if (this.mode === 'gameover') return;
    this.mode = 'gameover';
    this.timeScale = 1.0;
    this.input.setInputLocked(true);
    this.tutorial.setGameplayVisible(false);
    this.touchControls.setGameplayVisible(false);

    // Clear active save immediately so defeated runs cannot be resumed
    this.saveManager.clear();
    this.audio.setWeatherAmbience('clear', false, false);

    const isDaily = this.dailyChallenge.isActiveRun();
    const dailyModifierLabels = this.dailyChallenge
      .getActiveModifiers()
      .map((m) => `${m.icon} ${m.shortLabel}`);

    const dnaIds = this.mutations.getActiveDNA().map((d) => d.id);
    const apexIds = this.mutations.getApexDNAIds();
    const activeSynergies = [...this.mutations.getActiveSynergies()];
    const codexPercent = this.codex.getCompletionPercent();
    const powerScore = this.mutations.getPowerScore();
    if (isDaily) {
      this.dailyChallenge.recordRunResult(powerScore, this.survivalTime, false);
    }
    const sessionId =
      this.currentRunSessionId || `run_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

    // Show Game Over immediately with loading spinner while submitting to Supabase
    this.leaderboardPanel.showGameOver({
      playerName: this.playerName,
      powerScore,
      survivalTime: this.survivalTime,
      killsCount: this.killsCount,
      apexKills: this.apexKills,
      dnaIds,
      apexIds,
      activeSynergies,
      codexPercent,
      isDailyChallenge: isDaily,
      dailyModifierLabels,
    });

    const submitResult = await this.leaderboard.submitRun({
      playerName: this.formatLeaderboardPlayerName(),
      powerScore,
      survivalTime: this.survivalTime,
      killsCount: this.killsCount,
      apexKills: this.apexKills,
      dnaIds,
      sessionId,
    });

    if (this.mode === 'gameover') {
      this.leaderboardPanel.showGameOver({
        playerName: this.playerName,
        powerScore,
        survivalTime: this.survivalTime,
        killsCount: this.killsCount,
        apexKills: this.apexKills,
        dnaIds,
        apexIds,
        activeSynergies,
        codexPercent,
        isDailyChallenge: isDaily,
        dailyModifierLabels,
        submitResult,
      });
    }
  }

  private saveIfPlaying(): void {
    if (this.mode === 'playing' && !this.player.isDead) {
      this.saveCurrentRun();
    }
  }

  private saveCurrentRun(): void {
    if (this.player.isDead || this.player.hp <= 0) return;
    this.autoSaveAccum = 0;
    this.saveManager.save({
      version: 1,
      playerX: this.player.position.x,
      playerZ: this.player.position.z,
      hp: this.player.hp,
      maxHp: this.player.maxHp,
      xp: this.player.xp,
      activeDNAIds: this.mutations.getActiveDNA().map((d) => d.id),
      apexDNAIds: this.mutations.getApexDNAIds(),
      zoneMutations: this.mutations.getSavedZoneMap(),
      survivalTime: this.survivalTime,
      killsCount: this.killsCount,
      apexKills: this.apexKills,
      powerScore: this.mutations.getPowerScore(),
      timeOfDay: this.dayNight.getTimeOfDay(),
      worldTier: this.infamy.getWorldTier(),
      threatLevel: this.infamy.getThreatLevel(),
      threatPoints: this.infamy.getThreatPoints(),
      rivalKills: this.infamy.getRivalKills(),
      mutagenPowerBonus: this.mutations.getMutagenPowerBonus(),
      isDailyChallenge: this.dailyChallenge.isActiveRun(),
      timestamp: Date.now(),
    });
  }

  private tick(timestamp: number): void {
    this.rafId = requestAnimationFrame(this.tickBound);

    const rawDt = (timestamp - this.lastTimestamp) * 0.001;
    this.lastTimestamp = timestamp;
    const dt = Math.min(Math.max(rawDt, 0.0001), 0.05);

    if (this.mode === 'menu') {
      // Live orbiting 3D island background
      this.elapsedSeconds += dt;
      this.dayNight.update(dt * 0.25, this.player.position);
      this.dayNight.getSkyLighting(
        this.tmpWaterSunDir,
        this.tmpWaterSunCol,
        this.tmpWaterHorizonCol,
      );
      this.world.setSkyLighting(
        this.tmpWaterSunDir,
        this.tmpWaterSunCol,
        this.tmpWaterHorizonCol,
      );
      this.world.update(dt, this.elapsedSeconds);
      this.foliage.update(dt, this.player.position, false);
      this.entities.update(
        dt,
        this.player.position,
        this.cameraRig.camera.quaternion,
        this.allowAnimalShadows,
        this.isMobileDevice,
        this.isAndroidDevice,
      );
      this.cameraRig.updateMenuOrbit(dt);
      this.updateShadowCameraFollow();
      this.renderer.render(this.scene, this.cameraRig.camera);
      this.recordPerfTelemetry(rawDt > 0 ? rawDt : dt);
      return;
    }

    if (this.mode === 'paused' || this.mode === 'victory' || this.orientationPaused) {
      // Freeze gameplay cleanly while paused, on Victory Modal, or while Portrait Rotate Overlay is active
      this.renderer.render(this.scene, this.cameraRig.camera);
      this.recordPerfTelemetry(rawDt > 0 ? rawDt : dt);
      this.hud.updateFps(rawDt > 0 ? rawDt : dt);
      return;
    }

    if (this.selectorActive) {
      // Full world freeze while Front Full-Body Showcase Camera frames the player for 5-Zone selection!
      this.selectorElapsed += dt;
      const t = Math.min(1, this.selectorElapsed / 0.45);
      const ease = t * t * (3 - 2 * t);
      this.selectorTmpCamPos.lerpVectors(this.selectorStartCamPos, this.selectorTargetCamPos, ease);
      this.selectorTmpLookAt.lerpVectors(this.selectorStartLookAt, this.selectorTargetLookAt, ease);
      this.cameraRig.camera.position.copy(this.selectorTmpCamPos);
      this.cameraRig.camera.lookAt(this.selectorTmpLookAt);

      // Smoothly turn character toward 3/4 rear-side when previewing Punggung & Ekor, back to front otherwise!
      const yawAlpha = 1 - Math.exp(-9.5 * dt);
      this.selectorCurrentYawOffset +=
        (this.selectorTargetYawOffset - this.selectorCurrentYawOffset) * yawAlpha;
      this.player.setShowcaseYawOffset(this.selectorCurrentYawOffset);
      this.player.setCutscenePose('showcase', 1);
      this.player.updateCutsceneAnimation(dt, true);
      if (this.selectorHighlightZone) {
        const pulse = 0.68 + Math.sin(this.selectorElapsed * 6.5) * 0.28;
        this.mutations.highlightBodyZone(this.selectorHighlightZone, this.selectorHighlightColor, pulse);
      }

      this.updateShadowCameraFollow();
      this.renderer.render(this.scene, this.cameraRig.camera);
      this.mutationModal.updateConnectorLines(
        this.cameraRig.camera,
        (zone, out) => this.mutations.rigBuilder.getZoneWorldAnchor(this.player.getRig(), zone, out),
        window.innerWidth,
        window.innerHeight,
      );
      this.hud.updateFps(rawDt > 0 ? rawDt : dt);
      return;
    }

    if (this.mutationCutscene.isActive()) {
      // World, AI & combat timers freeze while the character undergoes staged painful transformation!
      this.mutationCutscene.update(dt);
      this.vfx.updateParticlesOnly(dt);
      this.entities.updateParticlesOnly(dt);
      this.updateShadowCameraFollow();
      this.renderer.render(this.scene, this.cameraRig.camera);
      this.recordPerfTelemetry(rawDt > 0 ? rawDt : dt);
      this.hud.updateFps(rawDt > 0 ? rawDt : dt);
      return;
    }

    // Advance wall-clock Perfect Dodge Slow-Motion timer (0.35s real time) so timeScale NEVER gets stuck!
    if (this.perfectDodgeSlowMoTimer > 0) {
      this.perfectDodgeSlowMoTimer = Math.max(0, this.perfectDodgeSlowMoTimer - dt);
      if (this.perfectDodgeSlowMoTimer <= 0 && this.victorySlowMoTimer <= 0) {
        this.timeScale = 1.0;
      }
    }

    const simDt = dt * this.timeScale;
    this.elapsedSeconds += simDt;

    // Apply mouse / touch camera look & scroll zoom during active gameplay outside Purge Modal
    if (this.mode === 'playing' && !this.mutations.isPurgeModalOpen()) {
      this.input.consumeCameraDelta(this.cameraLookBuffer);
      if (this.cameraLookBuffer.yaw !== 0 || this.cameraLookBuffer.pitch !== 0) {
        this.cameraRig.rotate(this.cameraLookBuffer.yaw, this.cameraLookBuffer.pitch);
      }

      const zoomDelta = this.input.consumeZoomDelta();
      if (zoomDelta !== 0) {
        this.cameraRig.applyZoomDelta(zoomDelta);
      }
    } else {
      this.input.consumeCameraDelta(this.cameraLookBuffer);
      this.input.consumeZoomDelta();
    }

    if (this.mode === 'playing' && !this.player.isDead) {
      if (this.victorySlowMoTimer > 0) {
        this.victorySlowMoTimer -= dt;
        if (this.victorySlowMoTimer <= 0) {
          this.openVictoryScreen();
          return;
        }
      }

      this.survivalTime += simDt;
      this.hud.setSurvivalTime(this.survivalTime);

      // Optional QA showcase trigger (?testGhost=1) spawns a live Supabase Ghost Rival Lv.1 nearby
      if (
        this.testGhostEnabled &&
        !this.testGhostTriggered &&
        this.survivalTime >= 2.2 &&
        this.leaderboard.getCachedGhostPool().length > 0 &&
        !this.entities.getActiveRival()
      ) {
        this.testGhostTriggered = true;
        this.spawnRivalEncounter(1, 20);
      }

      // Evaluate Infamy level -> spawn Ghost/Bot Rival Chimera (Lv.1..4) or Prime Sovereign (Lv.5)
      const activeRivalBefore = this.entities.getActiveRival();
      const nextRivalLv = this.infamy.update(
        simDt,
        activeRivalBefore !== null && activeRivalBefore.alive,
      );
      if (nextRivalLv !== null && !this.mutations.isPurgeModalOpen()) {
        this.spawnRivalEncounter(nextRivalLv);
      }

      this.autoSaveAccum += dt;
      if (this.autoSaveAccum >= AUTO_SAVE_INTERVAL_SEC && !this.mutations.isPurgeModalOpen()) {
        this.saveCurrentRun();
      }
    }

    const cameraYaw = this.cameraRig.getYaw();
    const isNight = this.dayNight.isNight();

    // Brief melee hitstop (~45ms) freezes combat simulation for crisp impact feel
    if (this.hitstopTimer > 0) {
      this.hitstopTimer = Math.max(0, this.hitstopTimer - dt);
    } else {
      this.weather.update(
        simDt,
        this.player.position,
        this.mode === 'playing' && !this.player.isDead && !this.mutations.isPurgeModalOpen(),
        this.elapsedSeconds,
      );
      const wf = this.weather.getLightingFrame();
      this.dayNight.setWeatherLighting(
        wf.fogMultiplier,
        wf.sunDimFactor,
        wf.lightningFlash,
        this.weather.isStorm() ? 1.0 : 0.0,
      );
      this.dayNight.update(simDt, this.player.position);
      this.dayNight.getLightOffset(this.sunOffset);
      this.dayNight.getSkyLighting(
        this.tmpWaterSunDir,
        this.tmpWaterSunCol,
        this.tmpWaterHorizonCol,
      );
      this.world.setSkyLighting(
        this.tmpWaterSunDir,
        this.tmpWaterSunCol,
        this.tmpWaterHorizonCol,
      );
      this.world.setWetness(wf.wetness);
      this.foliage.update(simDt, this.player.position, this.weather.isStorm());

      this.input.getMoveVector(this.moveBuffer);
      if (this.mode === 'playing') {
        this.combat.update(simDt, this.input, cameraYaw, isNight);
        const hitstop = this.combat.consumeHitstop();
        if (hitstop > 0) {
          this.hitstopTimer = hitstop;
        }
      }

      const coldMult = this.dailyChallenge.hasModifier('deep_freeze') ? 1.8 : 1.0;
      this.player.updateColdGauge(simDt, isNight, this.weather.isStorm(), coldMult);
      this.player.update(simDt, this.moveBuffer, cameraYaw);
      if (this.player.consumeDodgeLandDust()) {
        const landCol = this.player.waterDepth > 0.15 ? 0xbae6fd : 0xd6d3d1;
        this.vfx.spawnDustRing(
          this.player.position.x,
          this.player.position.y,
          this.player.position.z,
          1.2,
          landCol,
          this.isAndroidDevice ? 6 : 9,
        );
      }
      if (this.mode === 'playing' && !this.player.isDead) {
        this.tutorial.update(
          simDt,
          this.player.position.x,
          this.player.position.z,
          this.cameraLookBuffer.yaw,
          this.cameraLookBuffer.pitch,
        );
      }
      this.animalAI.update(
        simDt,
        this.player,
        (animal) => this.combat.handleAnimalAttackPlayer(animal),
        (boss, cx, cz, r, overrideAoe) =>
          this.combat.handleBossAoeDetonate(boss, cx, cz, r, overrideAoe),
        isNight,
        this.weather.isFog(),
      );
      this.rivalAI.update(simDt, this.player, {
        onRivalMeleeStrike: (r, mult) => this.combat.handleRivalMeleeStrike(r, mult),
        onRivalAoeDetonate: (r, cx, cz, rad, mult, col, kb) =>
          this.combat.handleRivalAoeDetonate(r, cx, cz, rad, mult, col, kb),
        onRivalProjectileHitPlayer: (r, dmg, px, pz) =>
          this.combat.handleRivalProjectileHitPlayer(r, dmg, px, pz),
        onPrimePhaseTwoRoar: (r) => {
          this.cameraRig.addTrauma(0.65);
          this.events.emit('prime:phaseTwo', { name: r.name });
          this.events.emit('hud:toast', {
            message: '🔥 PRIME SOVEREIGN — PHASE II: ENRAGED! Waspadai Cataclysm Slam!',
            accentColor: '#d946ef',
          });
        },
      });
      this.entities.update(
        simDt,
        this.player.position,
        this.cameraRig.camera.quaternion,
        this.allowAnimalShadows,
        this.isMobileDevice,
        this.isAndroidDevice,
      );
      this.vfx.update(
        simDt,
        this.player.position,
        this.player.isMovingOnGround,
        this.player.getCurrentBiome().id,
        this.dayNight.getNightIntensity(),
        this.player.waterDepth,
      );
      this.world.update(simDt, this.elapsedSeconds);
    }

    const activeRival = this.entities.getActiveRival();
    const rivalInDuelRange =
      activeRival !== null &&
      activeRival.alive &&
      (activeRival.isPrime ||
        Math.hypot(
          activeRival.position.x - this.player.position.x,
          activeRival.position.z - this.player.position.z,
        ) <= 48);
    this.audio.setRivalEncounter(this.mode === 'playing' && rivalInDuelRange);

    this.cameraRig.update(dt, this.player.position);
    this.audio.setWeatherAmbience(
      this.weather.getWeather(),
      isInSnowBiome(this.player.position.x, this.player.position.z),
      this.mode === 'playing' && !this.player.isDead,
    );
    this.audio.update(
      dt,
      this.player.position,
      this.cameraRig.getYaw(),
      this.entities.getAnimals(),
      this.mode === 'playing' && !this.player.isDead,
    );
    this.updateShadowCameraFollow();

    this.renderer.render(this.scene, this.cameraRig.camera);
    this.updateAdaptiveResolution(rawDt > 0 ? rawDt : dt);
    this.recordPerfTelemetry(rawDt > 0 ? rawDt : dt);
    this.hud.updateFloatingTexts(simDt, this.cameraRig.camera, window.innerWidth, window.innerHeight);
    this.touchControls.updateDodgeState(
      this.player.dodgeCooldownRemaining,
      this.player.dodgeCooldownTotal,
      this.player.canSpendStamina(DODGE_STAMINA_COST),
    );
    this.hud.updateBossBar(
      this.mode === 'playing' ? this.entities.findNearbyBoss(this.player.position, 28) : null,
      this.mode === 'playing' && rivalInDuelRange ? activeRival : null,
    );
    this.hud.updateMinimap(
      dt,
      this.player.position,
      this.player.facingYaw,
      this.entities.getAnimals(),
      this.entities.getOrbs(),
      this.elapsedSeconds,
      activeRival,
    );
    this.hud.updateFps(rawDt > 0 ? rawDt : dt);
  }

  private updateShadowCameraFollow(): void {
    // True light-space texel snapping eliminates shadow-edge crawling/shimmer while running
    this.shadowFwd.copy(this.sunOffset).negate().normalize();
    this.shadowRight.crossVectors(this.shadowWorldUp, this.shadowFwd);
    if (this.shadowRight.lengthSq() < 1e-5) {
      this.shadowRight.set(1, 0, 0);
    } else {
      this.shadowRight.normalize();
    }
    this.shadowUp.crossVectors(this.shadowFwd, this.shadowRight).normalize();

    const texelWorldSize = (this.shadowFrustumExtent * 2) / this.shadowMapResolution;
    const target = this.player.position;

    const projR = Math.round(target.dot(this.shadowRight) / texelWorldSize) * texelWorldSize;
    const projU = Math.round(target.dot(this.shadowUp) / texelWorldSize) * texelWorldSize;
    const projF = target.dot(this.shadowFwd);

    this.shadowSnappedTarget
      .set(0, 0, 0)
      .addScaledVector(this.shadowRight, projR)
      .addScaledVector(this.shadowUp, projU)
      .addScaledVector(this.shadowFwd, projF);

    this.sunLight.target.position.copy(this.shadowSnappedTarget);
    this.sunLight.position.copy(this.shadowSnappedTarget).add(this.sunOffset);
    this.sunLight.target.updateMatrixWorld();
    this.sunLight.shadow.camera.updateMatrixWorld();
  }

  private spawnRivalEncounter(level: number, overrideSpawnDistance?: number): void {
    const allowGhost = level < 5 && this.currentSettings.ghostRivalsEnabled !== false;
    const ghostSpec = allowGhost
      ? this.leaderboard.pickGhostRival(level, this.playerName, this.usedGhostIds)
      : null;
    if (ghostSpec) {
      this.usedGhostIds.add(ghostSpec.id);
    }

    const spawned = this.entities.spawnRival(
      level,
      this.infamy.getWorldTier(),
      this.player.position,
      ghostSpec,
      overrideSpawnDistance,
    );
    this.infamy.markRivalSpawned(level, spawned.isPrime);
    this.dayNight.setPrimeShowdown(spawned.isPrime);
    this.events.emit('rival:spawned', {
      name: spawned.name,
      title: spawned.title,
      level: spawned.level,
      isPrime: spawned.isPrime,
      dna: spawned.dna,
      isGhost: spawned.isGhost,
      ghostRank: spawned.ghostRank ?? undefined,
      ghostPowerScore: spawned.ghostPowerScore || undefined,
      ghostPlayerName: spawned.ghostPlayerName || undefined,
    });

    if (spawned.isPrime) {
      this.events.emit('hud:toast', {
        message: '👑 FINAL SHOWDOWN: PRIME SOVEREIGN CHIMERA muncul di Altar Pusat!',
        accentColor: '#fbbf24',
      });
    } else if (spawned.isGhost) {
      this.events.emit('hud:toast', {
        message: `👻 GHOST RIVAL MASUK — ${spawned.ghostPlayerName} (Rank #${spawned.ghostRank} • ${spawned.ghostPowerScore} PWR)`,
        accentColor: '#38e8ff',
      });
    } else {
      this.events.emit('hud:toast', {
        message: `⚠ ${spawned.name} muncul memburumu! (Lihat ikon merah di Mini-Map)`,
        accentColor: '#ef4444',
      });
    }
  }

  private enterFullBodySelectorShowcase(): void {
    this.selectorActive = true;
    this.selectorElapsed = 0;
    this.selectorCurrentYawOffset = 0;
    this.selectorTargetYawOffset = this.selectorHighlightZone === 'back_tail' ? 2.25 : 0;
    this.input.setInputLocked(true);
    if (document.pointerLockElement) {
      document.exitPointerLock?.();
    }
    this.hud.setGameplayVisible(false);
    this.tutorial.setGameplayVisible(false);
    this.touchControls.setGameplayVisible(false);
    this.audio.setBgmDucked(true);

    // Snapshot current camera pose for smooth ~0.45s transition to Front Full-Body Showcase
    this.selectorStartCamPos.copy(this.cameraRig.camera.position);
    this.cameraRig.getDesiredPose(this.player.position, this.selectorAnchorVec, this.selectorStartLookAt);

    const scale = Math.max(1.0, this.player.visualScale);
    const yaw = this.player.facingYaw;
    const fwdX = Math.sin(yaw);
    const fwdZ = Math.cos(yaw);
    // Slightly wider on short mobile landscape so head-to-toe fits cleanly between top header and bottom edge
    const aspect = window.innerWidth / Math.max(1, window.innerHeight);
    const frontDist = (aspect > 1.9 ? 4.35 : 3.95) * scale;
    const cx = this.player.position.x + fwdX * frontDist;
    const cz = this.player.position.z + fwdZ * frontDist;
    const groundAtCam = getHeight(cx, cz);
    const cy = Math.max(this.player.position.y + 1.12 * scale, groundAtCam + 0.85);

    this.selectorTargetCamPos.set(cx, cy, cz);
    this.selectorTargetLookAt.set(
      this.player.position.x,
      this.player.position.y + 1.02 * scale,
      this.player.position.z,
    );
    this.player.setCutscenePose('showcase', 1);
  }

  private recordPerfTelemetry(frameDt: number): void {
    if (!this.perfDebugEnabled) return;
    this.perfFpsFrames++;
    this.perfLogAccum += frameDt;
    if (this.perfLogAccum >= 2.0) {
      const fps = Math.round(this.perfFpsFrames / this.perfLogAccum);
      const info = this.renderer.info.render;
      console.info(
        `[PERF] calls=${info.calls} triangles=${info.triangles} geometries=${this.renderer.info.memory.geometries} textures=${this.renderer.info.memory.textures} fps=${fps} animals=${this.entities.getAnimals().length} android=${this.isAndroidDevice ? 1 : 0} dpr=${this.currentAppliedDpr.toFixed(2)} adaptive=${this.adaptiveTier}`,
      );
      this.perfLogAccum = 0;
      this.perfFpsFrames = 0;
    }
  }

  private handleResize(): void {
    const width = window.innerWidth;
    const height = window.innerHeight;
    const nextDpr = this.getTargetDpr(this.currentSettings.graphicsMode);
    this.currentAppliedDpr = nextDpr;
    this.renderer.setPixelRatio(nextDpr);
    this.renderer.setSize(width, height, false);
    this.cameraRig.resize(width, height);
  }
}
