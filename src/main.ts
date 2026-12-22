import './ui/styles.css';
import { GameEngine } from './core/GameEngine';

function bootstrap(): void {
  const canvas = document.getElementById('game-canvas');
  const hudRoot = document.getElementById('hud-root');
  const touchRoot = document.getElementById('touch-root');

  if (
    !(canvas instanceof HTMLCanvasElement) ||
    !(hudRoot instanceof HTMLElement) ||
    !(touchRoot instanceof HTMLElement)
  ) {
    throw new Error('Primal Splice mount elements are missing in index.html');
  }

  const engine = new GameEngine({
    canvas,
    hudRoot,
    touchRoot,
  });

  engine.start();
}

bootstrap();
