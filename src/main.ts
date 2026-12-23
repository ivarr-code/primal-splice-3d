import './ui/styles.css';
import { GameEngine } from './core/GameEngine';

function registerServiceWorker(): void {
  if (!('serviceWorker' in navigator) || !window.isSecureContext) return;
  window.addEventListener('load', () => {
    void navigator.serviceWorker
      .register('/sw.js', { scope: '/' })
      .catch(() => {
        // Ignore registration errors in restricted or unsupported webviews
      });
  });
}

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
  registerServiceWorker();
}

bootstrap();
