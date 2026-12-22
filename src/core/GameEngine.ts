import * as THREE from 'three';
import { AssetFactory } from './AssetFactory';
import { EventBus, type GameSettings } from './EventBus';
import { InputManager, type CameraLookDelta, type MoveVector } from './InputManager';
import { CollisionRegistry } from '../world/CollisionRegistry';
import { WorldGenerator } from '../world/WorldGenerator';
import { EntityManager } from '../entities/EntityManager';
import { Player } from '../entities/Player';
import { AnimalAISystem } from '../systems/AnimalAISystem';
import { AudioSystem } from '../systems/AudioSystem';
import { CameraRig } from '../systems/CameraRig';
import { CodexManager } from '../systems/CodexManager';
import { CombatSystem } from '../systems/CombatSystem';
import { DayNightSystem, DEFAULT_START_TIME_OF_DAY } from '../systems/DayNightSystem';
import { LeaderboardService } from '../systems/LeaderboardService';
import { MutationCutscene } from '../systems/MutationCutscene';
import { MutationSystem } from '../systems/MutationSystem';
import { SaveManager } from '../systems/SaveManager';
import { VfxSystem } from '../systems/VfxSystem';
import { CodexModal } from '../ui/CodexModal';
import { HudOverlay } from '../ui/HudOverlay';
import { LeaderboardPanel } from '../ui/LeaderboardPanel';
import { MutationModal } from '../ui/MutationModal';
import {
  toggleFullscreenLandscape,
  TouchControls,
  tryLockLandscape,
} from '../ui/TouchControls';

export interface EngineMountTargets {
  canvas: HTMLCanvasElement;
  hudRoot: HTMLElement;
  touchRoot: HTMLElement;
}

type GameMode = 'menu' | 'playing' | 'paused' | 'gameover';

const AUTO_SAVE_INTERVAL_SEC = 15;

/**
 * Main game loop coordinator for Primal Splice.
 * Owns WebGLRenderer, scene lighting with shadow-camera follow, lifecycle state
 * (menu / playing / paused / gameover), auto-save, procedural audio, and leaderboard.
 */
export class GameEngine {
  readonly events = new EventBus();
  readonly assets = new AssetFactory();
  readonly collisions = new CollisionRegistry(8);
  readonly scene = new THREE.Scene();

  readonly renderer: THREE.WebGLRenderer;
  readonly cameraRig: CameraRig;
  readonly input: InputManager;
  readonly world: WorldGenerator;
  readonly entities: EntityManager;
  readonly animalAI: AnimalAISystem;
  readonly combat: CombatSystem;
  readonly mutations: MutationSystem;
  readonly mutationCutscene: MutationCutscene;
  readonly codex: CodexManager;
  readonly dayNight: DayNightSystem;
  readonly vfx: VfxSystem;
  readonly audio: AudioSystem;
  readonly saveManager: SaveManager;
  readonly leaderboard: LeaderboardService;
  readonly player: Player;
  readonly hud: HudOverlay;
  readonly mutationModal: MutationModal;
  readonly leaderboardPanel: LeaderboardPanel;
  readonly codexModal: CodexModal;
  readonly touchControls: TouchControls;

  private readonly sunLight: THREE.DirectionalLight;
  private readonly hemiLight: THREE.HemisphereLight;
  private readonly sunOffset = new THREE.Vector3(38, 60, 30);
  private readonly shadowWorldUp = new THREE.Vector3(0, 1, 0);
  private readonly shadowFwd = new THREE.Vector3();
  private readonly shadowRight = new THREE.Vector3();
  private readonly shadowUp = new THREE.Vector3();
  private readonly shadowSnappedTarget = new THREE.Vector3();
  private shadowMapResolution = 2048;
  private readonly shadowFrustumExtent = 52;
  private readonly moveBuffer: MoveVector = { x: 0, z: 0 };
  private readonly cameraLookBuffer: CameraLookDelta = { yaw: 0, pitch: 0 };

  private rafId: number | null = null;
  private lastTimestamp = 0;
  private elapsedSeconds = 0;
  private hitstopTimer = 0;
  private timeScale = 1.0;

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

    // Optimized renderer with DPR capped at 1.75
    this.renderer = new THREE.WebGLRenderer({
      canvas: targets.canvas,
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
    this.renderer.setSize(window.innerWidth, window.innerHeight, false);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.06;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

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

    // Phase 4, 6 & 7 Core Services (Audio, Save, Settings, Codex, Leaderboard, DayNight, Pooled VFX)
    this.audio = new AudioSystem(this.events);
    this.saveManager = new SaveManager(this.events);
    this.codex = new CodexManager(this.events);
    this.leaderboard = new LeaderboardService();
    this.playerName = this.saveManager.getPlayerName();
    this.currentSettings = this.saveManager.loadSettings();

    this.dayNight = new DayNightSystem(this.scene, this.sunLight, this.hemiLight, this.events);
    this.vfx = new VfxSystem(this.scene);

    // World, Player & Wildlife Ecosystem
    this.world = new WorldGenerator(this.assets, this.collisions);
    this.world.build(this.scene);

    this.player = new Player(this.assets, this.collisions, this.events);
    this.scene.add(this.player.mesh);

    this.entities = new EntityManager(this.scene, this.assets, this.collisions, this.events);
    this.entities.populateInitialWildlife(this.player.position);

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

    // Phase 3 & 9 Mutation System, Purge Modal & Painful Mutation Cutscene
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
      this.entities,
      this.events,
    );
    this.mutationModal = new MutationModal(targets.hudRoot, this.events, {
      onConfirm: (replaceIndex) => this.mutations.confirmPurgeAndSplice(replaceIndex),
      onCancel: () => this.mutations.cancelPurge(),
    });

    // Phase 4 & 6 Start / Pause Leaderboard / Settings / Game Over Overlays
    this.leaderboardPanel = new LeaderboardPanel(targets.hudRoot, this.playerName, {
      onStartNew: () => this.startNewRun(),
      onContinue: () => this.continueSavedRun(),
      onOpenLeaderboard: () => void this.openMenuLeaderboard(),
      onCloseLeaderboard: () => this.closeLeaderboard(),
      onOpenSettings: () => this.openSettingsModal(this.mode === 'paused'),
      onCloseSettings: () => this.closeSettingsModal(),
      onSettingsChange: (next) => {
        this.currentSettings = this.saveManager.saveSettings(next);
        this.applySettings(this.currentSettings);
      },
      onOpenCodex: () => this.openCodexModal(),
      onPlayAgain: () => this.startNewRun(),
      onBackToMenu: () => this.returnToStartMenu(),
      onNameChange: (name) => {
        this.playerName = this.saveManager.setPlayerName(name);
      },
    });
    this.leaderboardPanel.setCodexPercent(this.codex.getCompletionPercent());

    this.codexModal = new CodexModal(targets.hudRoot, this.codex, () => this.closeCodexModal());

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
      this.events.on('engine:timeScaleChanged', ({ timeScale }) => {
        this.timeScale = timeScale;
      }),
      this.events.on('mutation:purgeRequired', () => {
        this.input.setInputLocked(true);
        this.touchControls.setGameplayVisible(false);
      }),
      this.events.on('mutation:modalClosed', () => {
        if (this.mode === 'playing' && !this.mutationCutscene.isActive()) {
          this.input.setInputLocked(false);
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
        this.touchControls.setGameplayVisible(false);
        this.audio.setBgmDucked(true);
        this.mutationCutscene.start(req, () => {
          this.audio.setBgmDucked(this.mode === 'paused');
          if (this.mode === 'playing') {
            this.hud.setGameplayVisible(true);
            this.touchControls.setGameplayVisible(true);
            this.input.setInputLocked(this.orientationPaused || this.mutations.isPurgeModalOpen());
          }
        });
      }),
      this.events.on('mutation:spliced', () => {
        if (this.mode === 'playing' && !this.player.isDead) {
          this.saveCurrentRun();
        }
      }),
      this.events.on('combat:animalDefeated', ({ animal }) => {
        if (this.mode !== 'playing') return;
        this.killsCount += 1;
        if (animal.isBoss || animal.tier === 3) {
          this.apexKills += 1;
        }
      }),
      this.events.on('player:died', () => {
        void this.handlePlayerDeath();
      }),
      this.events.on('codex:updated', ({ percent }) => {
        this.leaderboardPanel.setCodexPercent(percent);
      }),
    );

    // Begin in live Start Menu state over the orbiting 3D island
    this.cameraRig.updateMenuOrbit(0);
    this.updateShadowCameraFollow();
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
    this.codexModal.dispose();
    this.leaderboardPanel.dispose();
    this.mutationModal.dispose();
    this.mutationCutscene.dispose();
    this.mutations.dispose();
    this.codex.dispose();
    this.combat.dispose();
    this.vfx.dispose();
    this.dayNight.dispose();
    this.audio.dispose();
    this.hud.dispose();
    this.input.dispose();
    this.entities.dispose();
    this.world.dispose();
    this.assets.dispose();
    this.events.clear();
    this.renderer.dispose();
  }

  private applySettings(settings: GameSettings): void {
    const isLow = settings.graphicsMode === 'low';
    this.input.setCameraSensitivity(settings.cameraSensitivity);
    this.cameraRig.setShakeEnabled(settings.cameraShake);
    this.vfx.setLowGraphics(isLow);
    this.mutationCutscene.setMode(settings.cutsceneMode);
    this.audio.setVolumes(settings.bgmVolume, settings.sfxVolume, settings.voiceVolume);

    const maxDpr = isLow ? 1.0 : 1.75;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, maxDpr));
    this.renderer.setSize(window.innerWidth, window.innerHeight, false);

    // Realistic PCFSoftShadowMap in both modes: 2048x2048 (Normal) vs 1024x1024 (Hemat HP)
    const targetShadowRes = isLow ? 1024 : 2048;
    this.sunLight.castShadow = true;
    this.renderer.shadowMap.enabled = true;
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

  private openSettingsModal(fromRankModal: boolean): void {
    this.settingsOpenedFromRank = fromRankModal;
    if (this.mode === 'playing') {
      this.mode = 'paused';
      this.input.setInputLocked(true);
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
      this.touchControls.setGameplayVisible(true);
      this.audio.setBgmDucked(false);
    }
    this.settingsOpenedFromRank = false;
  }

  private openCodexModal(): void {
    this.codexOpenedFromPlaying = this.mode === 'playing';
    if (this.mode === 'playing') {
      this.mode = 'paused';
      this.input.setInputLocked(true);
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
      this.touchControls.setGameplayVisible(true);
      this.audio.setBgmDucked(false);
    }
    this.codexOpenedFromPlaying = false;
  }

  private enterStartMenu(): void {
    this.mode = 'menu';
    this.timeScale = 1.0;
    this.audio.setBgmDucked(false);
    this.audio.music.resetToCalm();
    this.input.setInputLocked(true);
    this.hud.setGameplayVisible(false);
    this.touchControls.setGameplayVisible(false);
    this.leaderboardPanel.showStartScreen(this.saveManager.load());
  }

  private returnToStartMenu(): void {
    this.hud.clearFloatingTexts();
    this.combat.resetForNewRun();
    this.player.respawn();
    this.entities.calmAllAnimals();
    this.enterStartMenu();
  }

  private startNewRun(): void {
    if (this.touchControls.isTouchDevice()) {
      void tryLockLandscape();
    }
    this.saveManager.clear();
    this.codex.resetRunTrackers();
    this.currentRunSessionId = `run_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    this.survivalTime = 0;
    this.killsCount = 0;
    this.apexKills = 0;
    this.autoSaveAccum = 0;
    this.hitstopTimer = 0;
    this.timeScale = 1.0;

    this.hud.clearFloatingTexts();
    this.hud.setSurvivalTime(0);
    this.leaderboardPanel.hideStartScreen();
    this.leaderboardPanel.hideGameOver();
    this.leaderboardPanel.hideLeaderboard();

    this.combat.respawnPlayer();
    this.dayNight.setTimeOfDay(DEFAULT_START_TIME_OF_DAY);
    this.cameraRig.resetAngles(Math.PI, 18);
    this.cameraRig.snapToTarget(this.player.position);

    this.mode = 'playing';
    this.audio.setBgmDucked(false);
    this.audio.music.resetToCalm();
    this.input.setInputLocked(this.orientationPaused);
    this.hud.setGameplayVisible(true);
    this.touchControls.setGameplayVisible(true);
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
    this.timeScale = 1.0;

    this.hud.clearFloatingTexts();
    this.hud.setSurvivalTime(this.survivalTime);
    this.leaderboardPanel.hideStartScreen();
    this.leaderboardPanel.hideGameOver();
    this.leaderboardPanel.hideLeaderboard();

    this.combat.resetForNewRun();
    // Restore mutations & Apex upgrades first so maxHp, chimera rig, and cameraRig.scaleFactor match saved run
    this.mutations.restoreFromIds(snap.activeDNAIds, snap.apexDNAIds ?? []);
    this.player.restoreState(snap.playerX, snap.playerZ, snap.hp, snap.xp);
    this.dayNight.setTimeOfDay(snap.timeOfDay ?? DEFAULT_START_TIME_OF_DAY);
    this.entities.calmAllAnimals();
    this.cameraRig.snapToTarget(this.player.position);

    this.mode = 'playing';
    this.audio.setBgmDucked(false);
    this.audio.music.resetToCalm();
    this.input.setInputLocked(this.orientationPaused);
    this.hud.setGameplayVisible(true);
    this.touchControls.setGameplayVisible(true);
    this.events.emit('hud:toast', {
      message: `Permainan dilanjutkan (${snap.activeDNAIds.length}/5 DNA • PWR ${this.mutations.getPowerScore()})`,
      accentColor: '#5eead4',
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
      this.touchControls.setGameplayVisible(true);
      this.audio.setBgmDucked(false);
    }
  }

  private async handlePlayerDeath(): Promise<void> {
    if (this.mode === 'gameover') return;
    this.mode = 'gameover';
    this.timeScale = 1.0;
    this.input.setInputLocked(true);
    this.touchControls.setGameplayVisible(false);

    // Clear active save immediately so defeated runs cannot be resumed
    this.saveManager.clear();

    const dnaIds = this.mutations.getActiveDNA().map((d) => d.id);
    const apexIds = this.mutations.getApexDNAIds();
    const activeSynergies = [...this.mutations.getActiveSynergies()];
    const codexPercent = this.codex.getCompletionPercent();
    const powerScore = this.mutations.getPowerScore();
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
    });

    const submitResult = await this.leaderboard.submitRun({
      playerName: this.playerName,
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
      survivalTime: this.survivalTime,
      killsCount: this.killsCount,
      apexKills: this.apexKills,
      powerScore: this.mutations.getPowerScore(),
      timeOfDay: this.dayNight.getTimeOfDay(),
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
      this.world.update(dt, this.elapsedSeconds);
      this.entities.update(dt, this.player.position, this.cameraRig.camera.quaternion);
      this.cameraRig.updateMenuOrbit(dt);
      this.updateShadowCameraFollow();
      this.renderer.render(this.scene, this.cameraRig.camera);
      return;
    }

    if (this.mode === 'paused' || this.orientationPaused) {
      // Freeze gameplay cleanly while paused or while Portrait Rotate Overlay is active
      this.renderer.render(this.scene, this.cameraRig.camera);
      this.hud.updateFps(rawDt > 0 ? rawDt : dt);
      return;
    }

    if (this.mutationCutscene.isActive()) {
      // World, AI & combat timers freeze while the character undergoes painful transformation!
      this.mutationCutscene.update(dt);
      this.entities.updateParticlesOnly(dt);
      this.updateShadowCameraFollow();
      this.renderer.render(this.scene, this.cameraRig.camera);
      this.hud.updateFps(rawDt > 0 ? rawDt : dt);
      return;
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
      this.survivalTime += simDt;
      this.hud.setSurvivalTime(this.survivalTime);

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
      this.dayNight.update(simDt, this.player.position);
      this.dayNight.getLightOffset(this.sunOffset);

      this.input.getMoveVector(this.moveBuffer);
      if (this.mode === 'playing') {
        this.combat.update(simDt, this.input, cameraYaw, isNight);
        const hitstop = this.combat.consumeHitstop();
        if (hitstop > 0) {
          this.hitstopTimer = hitstop;
        }
      }

      this.player.update(simDt, this.moveBuffer, cameraYaw);
      this.animalAI.update(
        simDt,
        this.player,
        (animal) => this.combat.handleAnimalAttackPlayer(animal),
        (boss, cx, cz, r) => this.combat.handleBossAoeDetonate(boss, cx, cz, r),
        isNight,
      );
      this.entities.update(simDt, this.player.position, this.cameraRig.camera.quaternion);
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

    this.cameraRig.update(dt, this.player.position);
    this.audio.update(
      dt,
      this.player.position,
      this.cameraRig.getYaw(),
      this.entities.getAnimals(),
      this.mode === 'playing' && !this.player.isDead,
    );
    this.updateShadowCameraFollow();

    this.renderer.render(this.scene, this.cameraRig.camera);
    this.hud.updateFloatingTexts(simDt, this.cameraRig.camera, window.innerWidth, window.innerHeight);
    this.hud.updateBossBar(
      this.mode === 'playing' ? this.entities.findNearbyBoss(this.player.position, 28) : null,
    );
    this.hud.updateMinimap(
      dt,
      this.player.position,
      this.player.facingYaw,
      this.entities.getAnimals(),
      this.entities.getOrbs(),
      this.elapsedSeconds,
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

  private handleResize(): void {
    const width = window.innerWidth;
    const height = window.innerHeight;
    const maxDpr = this.currentSettings.graphicsMode === 'low' ? 1.0 : 1.75;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, maxDpr));
    this.renderer.setSize(width, height, false);
    this.cameraRig.resize(width, height);
  }
}
