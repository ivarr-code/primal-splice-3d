import {
  ANIMAL_BY_ID,
  hexToCss,
  TIER_COLORS,
  type AnimalId,
  type SynergyDef,
} from '../data/animals';
import { formatRomanWorldTier } from './InfamySystem';
import { formatSurvivalTime } from './LeaderboardService';

export interface ScoreCardInput {
  readonly playerName: string;
  readonly powerScore: number;
  readonly survivalTime: number;
  readonly killsCount: number;
  readonly apexKills: number;
  readonly dnaIds: readonly AnimalId[];
  readonly apexIds: readonly AnimalId[];
  readonly activeSynergies: readonly SynergyDef[];
  readonly isNewRecord: boolean;
  readonly rank: number | null;
  readonly codexPercent: number;
  readonly isVictory?: boolean;
  readonly worldTier?: number;
  readonly isDailyChallenge?: boolean;
  readonly dailyModifierLabels?: readonly string[];
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

/**
 * Generates a crisp 1080x1350 low-poly dark score card PNG via HTML5 Canvas,
 * ready for Web Share API (WhatsApp/Instagram/Discord) or direct download.
 */
export async function generateScoreCardBlob(input: ScoreCardInput): Promise<Blob> {
  const W = 1080;
  const H = 1350;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('2D canvas context unavailable');
  }

  // 1. Deep night-ocean gradient background
  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, '#09131e');
  bg.addColorStop(0.55, '#101f30');
  bg.addColorStop(1, '#191326');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  // Subtle low-poly geometric facets in background
  const drawFacet = (pts: Array<[number, number]>, fill: string): void => {
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
  };

  drawFacet([[0, 0], [540, 0], [210, 340]], 'rgba(94, 234, 212, 0.06)');
  drawFacet([[1080, 0], [640, 0], [1080, 420]], 'rgba(192, 38, 211, 0.08)');
  drawFacet([[0, 960], [420, 1350], [0, 1350]], 'rgba(249, 115, 22, 0.06)');
  drawFacet([[1080, 860], [680, 1350], [1080, 1350]], 'rgba(56, 189, 248, 0.07)');

  // Outer sleek border frame
  drawRoundedRect(ctx, 36, 36, W - 72, H - 72, 36);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
  ctx.lineWidth = 3;
  ctx.stroke();

  // 2. Header: PRIMAL SPLICE + New Record badge
  ctx.textAlign = 'center';
  ctx.fillStyle = '#5eead4';
  ctx.font = '800 24px Inter, Segoe UI, sans-serif';
  ctx.fillText('3D CHIMERA SANDBOX', W / 2, 110);

  ctx.fillStyle = '#ffffff';
  ctx.font = '900 72px Inter, Segoe UI, sans-serif';
  ctx.fillText('PRIMAL SPLICE', W / 2, 186);

  const hasBanner = Boolean(input.isVictory || input.isNewRecord || input.isDailyChallenge);
  if (hasBanner) {
    const wtRoman = formatRomanWorldTier(input.worldTier ?? 1);
    const label = input.isVictory
      ? input.isDailyChallenge
        ? `⚡ DAILY VICTOR • WORLD TIER ${wtRoman}`
        : `👑 APEX VICTOR • WORLD TIER ${wtRoman}`
      : input.isDailyChallenge
        ? `⚡ DAILY CHALLENGE (+30% SKOR)`
        : input.rank === 1
          ? '★ REKOR BARU #1!'
          : input.rank !== null
            ? `★ REKOR BARU! (#${input.rank})`
            : '★ REKOR BARU!';
    const badgeW = input.isVictory || input.isDailyChallenge ? 580 : 380;
    drawRoundedRect(ctx, W / 2 - badgeW / 2, 210, badgeW, 56, 28);
    const badgeGrad = ctx.createLinearGradient(W / 2 - badgeW / 2, 210, W / 2 + badgeW / 2, 266);
    badgeGrad.addColorStop(0, input.isVictory ? '#d97706' : '#f59e0b');
    badgeGrad.addColorStop(0.5, '#fde047');
    badgeGrad.addColorStop(1, input.isVictory ? '#f59e0b' : '#fbbf24');
    ctx.fillStyle = badgeGrad;
    ctx.fill();

    ctx.fillStyle = '#241302';
    ctx.font = '900 27px Inter, Segoe UI, sans-serif';
    ctx.fillText(label, W / 2, 248);
  }

  // 3. Hunter Name & Hero Power Score Card
  const heroY = hasBanner ? 296 : 244;
  drawRoundedRect(ctx, 84, heroY, W - 168, 246, 28);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.06)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(94, 234, 212, 0.35)';
  ctx.lineWidth = 2.5;
  ctx.stroke();

  ctx.fillStyle = 'rgba(226, 232, 240, 0.78)';
  ctx.font = '700 30px Inter, Segoe UI, sans-serif';
  ctx.fillText(input.playerName.slice(0, 24) || 'Survivor', W / 2, heroY + 60);

  ctx.fillStyle = '#5eead4';
  ctx.font = '900 116px Inter, Segoe UI, sans-serif';
  ctx.fillText(`${input.powerScore}`, W / 2, heroY + 178);

  ctx.fillStyle = 'rgba(153, 246, 228, 0.8)';
  ctx.font = '800 24px Inter, Segoe UI, sans-serif';
  ctx.fillText('POWER SCORE', W / 2, heroY + 218);

  // 4. 3 Stat Summary Boxes (Survival Time, Kills, Boss/Apex)
  const statY = heroY + 276;
  const boxGap = 24;
  const boxW = (W - 168 - boxGap * 2) / 3;
  const stats = [
    { label: 'DURASI HIDUP', value: formatSurvivalTime(input.survivalTime), color: '#f8fafc' },
    { label: 'TOTAL BURUAN', value: `${input.killsCount}`, color: '#fde68a' },
    { label: 'BOSS / APEX', value: `${input.apexKills}`, color: '#fb7185' },
  ];

  for (let i = 0; i < stats.length; i++) {
    const bx = 84 + i * (boxW + boxGap);
    drawRoundedRect(ctx, bx, statY, boxW, 134, 22);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.05)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.fillStyle = 'rgba(203, 213, 225, 0.7)';
    ctx.font = '800 20px Inter, Segoe UI, sans-serif';
    ctx.fillText(stats[i].label, bx + boxW / 2, statY + 46);

    ctx.fillStyle = stats[i].color;
    ctx.font = '900 46px Inter, Segoe UI, sans-serif';
    ctx.fillText(stats[i].value, bx + boxW / 2, statY + 104);
  }

  // 5. Final 5 DNA Composition Row
  const dnaSectionY = statY + 186;
  ctx.fillStyle = 'rgba(226, 232, 240, 0.78)';
  ctx.font = '800 22px Inter, Segoe UI, sans-serif';
  ctx.fillText('KOMPOSISI 5 SLOT DNA AKHIR', W / 2, dnaSectionY);

  const slotY = dnaSectionY + 26;
  const slotGap = 18;
  const slotW = (W - 168 - slotGap * 4) / 5;
  const slotH = 190;
  const apexSet = new Set(input.apexIds);

  for (let i = 0; i < 5; i++) {
    const sx = 84 + i * (slotW + slotGap);
    const id = input.dnaIds[i];
    const animal = id ? ANIMAL_BY_ID[id] : undefined;

    drawRoundedRect(ctx, sx, slotY, slotW, slotH, 20);
    if (animal) {
      const isApex = apexSet.has(animal.id);
      const borderHex = isApex ? '#fbbf24' : hexToCss(TIER_COLORS[animal.tier]);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.08)';
      ctx.fill();
      ctx.strokeStyle = borderHex;
      ctx.lineWidth = isApex ? 4 : 2.5;
      ctx.stroke();

      // Colored species emblem circle
      ctx.beginPath();
      ctx.arc(sx + slotW / 2, slotY + 62, 34, 0, Math.PI * 2);
      ctx.fillStyle = hexToCss(animal.color);
      ctx.fill();
      ctx.strokeStyle = borderHex;
      ctx.lineWidth = 3;
      ctx.stroke();

      ctx.fillStyle = '#ffffff';
      ctx.font = '900 24px Inter, Segoe UI, sans-serif';
      ctx.fillText(animal.iconCode, sx + slotW / 2, slotY + 71);

      // Species name (compact single/wrapped fit)
      ctx.fillStyle = '#f8fafc';
      ctx.font = '800 20px Inter, Segoe UI, sans-serif';
      const shortName = animal.name.length > 12 ? `${animal.name.slice(0, 11)}…` : animal.name;
      ctx.fillText(shortName, sx + slotW / 2, slotY + 132);

      // Tier / Apex badge
      ctx.fillStyle = borderHex;
      ctx.font = '900 18px Inter, Segoe UI, sans-serif';
      ctx.fillText(isApex ? `⚡APEX T${animal.tier}` : `TIER ${animal.tier}`, sx + slotW / 2, slotY + 166);
    } else {
      ctx.fillStyle = 'rgba(255, 255, 255, 0.025)';
      ctx.fill();
      ctx.setLineDash([8, 8]);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.2)';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.fillStyle = 'rgba(203, 213, 225, 0.4)';
      ctx.font = '700 20px Inter, Segoe UI, sans-serif';
      ctx.fillText('Kosong', sx + slotW / 2, slotY + 104);
    }
  }

  // 6. Active Synergies Row
  const synY = slotY + slotH + 54;
  ctx.fillStyle = 'rgba(226, 232, 240, 0.72)';
  ctx.font = '800 20px Inter, Segoe UI, sans-serif';
  ctx.fillText('SINERGI MUTASI AKTIF', W / 2, synY);

  if (input.activeSynergies.length === 0) {
    ctx.fillStyle = 'rgba(148, 163, 184, 0.65)';
    ctx.font = '600 22px Inter, Segoe UI, sans-serif';
    ctx.fillText('Belum ada sinergi aktif pada run ini', W / 2, synY + 46);
  } else {
    const shown = input.activeSynergies.slice(0, 3);
    const pillW = 286;
    const pillGap = 18;
    const totalW = shown.length * pillW + (shown.length - 1) * pillGap;
    const startX = (W - totalW) / 2;

    for (let i = 0; i < shown.length; i++) {
      const syn = shown[i];
      const px = startX + i * (pillW + pillGap);
      drawRoundedRect(ctx, px, synY + 20, pillW, 50, 25);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.08)';
      ctx.fill();
      ctx.strokeStyle = syn.accentColor;
      ctx.lineWidth = 2.5;
      ctx.stroke();

      ctx.fillStyle = syn.accentColor;
      ctx.font = '800 21px Inter, Segoe UI, sans-serif';
      ctx.fillText(`★ ${syn.name}`, px + pillW / 2, synY + 53);
    }
  }

  // 7. Footer: DNA Codex progress + Live Game URL
  const footerY = H - 140;
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(84, footerY - 26);
  ctx.lineTo(W - 84, footerY - 26);
  ctx.stroke();

  ctx.textAlign = 'left';
  ctx.fillStyle = '#fde68a';
  ctx.font = '800 24px Inter, Segoe UI, sans-serif';
  ctx.fillText(`DNA Codex: ${input.codexPercent}%`, 84, footerY + 18);

  const barX = 84;
  const barY = footerY + 34;
  const barW = 260;
  drawRoundedRect(ctx, barX, barY, barW, 14, 7);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.14)';
  ctx.fill();
  if (input.codexPercent > 0) {
    drawRoundedRect(ctx, barX, barY, Math.max(14, (barW * input.codexPercent) / 100), 14, 7);
    ctx.fillStyle = '#5eead4';
    ctx.fill();
  }

  ctx.textAlign = 'right';
  ctx.fillStyle = 'rgba(226, 232, 240, 0.9)';
  ctx.font = '700 24px Inter, Segoe UI, sans-serif';
  const displayUrl = window.location.origin.replace(/^https?:\/\//, '');
  ctx.fillText(displayUrl, W - 84, footerY + 26);
  ctx.fillStyle = 'rgba(148, 163, 184, 0.72)';
  ctx.font = '600 18px Inter, Segoe UI, sans-serif';
  ctx.fillText('Mainkan gratis di browser!', W - 84, footerY + 54);

  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error('Failed to generate score card PNG'));
      },
      'image/png',
      0.95,
    );
  });
}

export function buildScoreShareText(input: ScoreCardInput): string {
  const dnaNames =
    input.dnaIds.length > 0
      ? input.dnaIds.map((id) => ANIMAL_BY_ID[id]?.name ?? id).join(', ')
      : 'Manusia Dasar (0/5)';
  const synLine =
    input.activeSynergies.length > 0
      ? `\n★ Sinergi: ${input.activeSynergies.map((s) => s.name).join(', ')}`
      : '';
  const wtRoman = formatRomanWorldTier(input.worldTier ?? 1);
  const victoryTag = input.isVictory ? ` 👑 APEX VICTOR (WT ${wtRoman})` : '';
  const recordTag = !input.isVictory && input.isNewRecord ? ' 🏆 REKOR BARU!' : '';

  return (
    `🧬 PRIMAL SPLICE${victoryTag}${recordTag}\n` +
    `Pemburu: ${input.playerName}\n` +
    `⚡ Power Score: ${input.powerScore} PWR\n` +
    `⏱ Bertahan: ${formatSurvivalTime(input.survivalTime)} | 🐾 Buruan: ${input.killsCount} (Boss/Apex: ${input.apexKills})\n` +
    `🔬 DNA Akhir: ${dnaNames}${synLine}\n` +
    `📖 DNA Codex: ${input.codexPercent}%\n` +
    `Mainkan sekarang: ${window.location.origin}`
  );
}

/**
 * Shares the PNG score card using native Web Share API with files on mobile,
 * or triggers a clean PNG file download on desktop / unsupported browsers.
 */
export async function shareScoreCard(
  input: ScoreCardInput,
): Promise<{ method: 'webshare' | 'download'; previewUrl: string }> {
  const blob = await generateScoreCardBlob(input);
  const file = new File([blob], 'primal-splice-score.png', { type: 'image/png' });
  const text = buildScoreShareText(input);
  const previewUrl = URL.createObjectURL(blob);

  if (
    typeof navigator !== 'undefined' &&
    typeof navigator.share === 'function' &&
    typeof navigator.canShare === 'function' &&
    navigator.canShare({ files: [file] })
  ) {
    try {
      await navigator.share({
        title: 'Primal Splice — Kartu Skor',
        text,
        files: [file],
      });
      return { method: 'webshare', previewUrl };
    } catch (err) {
      // If user dismissed share sheet, still return gracefully without erroring
      if (err instanceof DOMException && err.name === 'AbortError') {
        return { method: 'webshare', previewUrl };
      }
    }
  }

  // Fallback: direct download of primal-splice-score.png
  const link = document.createElement('a');
  link.href = previewUrl;
  link.download = 'primal-splice-score.png';
  document.body.appendChild(link);
  link.click();
  link.remove();

  return { method: 'download', previewUrl };
}

export async function copyScoreText(input: ScoreCardInput): Promise<boolean> {
  const text = buildScoreShareText(input);
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to execCommand fallback
  }

  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    return ok;
  } catch {
    return false;
  }
}
