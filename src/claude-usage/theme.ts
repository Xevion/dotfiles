import chalk from 'chalk';

/**
 * Interpolate between two hex colors
 */
export function interpolateColor(color1: string, color2: string, ratio: number): string {
  const r1 = parseInt(color1.slice(1, 3), 16);
  const g1 = parseInt(color1.slice(3, 5), 16);
  const b1 = parseInt(color1.slice(5, 7), 16);
  
  const r2 = parseInt(color2.slice(1, 3), 16);
  const g2 = parseInt(color2.slice(3, 5), 16);
  const b2 = parseInt(color2.slice(5, 7), 16);
  
  const r = Math.round(r1 + (r2 - r1) * ratio);
  const g = Math.round(g1 + (g2 - g1) * ratio);
  const b = Math.round(b1 + (b2 - b1) * ratio);
  
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
}

/**
 * Get pastel color based on usage percentage (soft rainbow gradient)
 */
export function getColorForPercentage(pct: number): string {
  const stops = [
    { threshold: 0,   color: '#A5D8DD' }, // Soft cyan
    { threshold: 15,  color: '#9DCCB4' }, // Soft teal
    { threshold: 30,  color: '#B8D99A' }, // Soft lime
    { threshold: 45,  color: '#E8D4A2' }, // Soft yellow
    { threshold: 60,  color: '#F4B8A4' }, // Soft orange
    { threshold: 75,  color: '#F5A6A6' }, // Soft red
    { threshold: 85,  color: '#E89999' }, // Medium red
    { threshold: 95,  color: '#D88888' }, // Deeper red
  ];
  
  let lower = stops[0];
  let upper = stops[stops.length - 1];
  
  for (let i = 0; i < stops.length - 1; i++) {
    if (pct >= stops[i].threshold && pct < stops[i + 1].threshold) {
      lower = stops[i];
      upper = stops[i + 1];
      break;
    }
  }
  
  if (pct >= stops[stops.length - 1].threshold) {
    return stops[stops.length - 1].color;
  }
  
  const range = upper.threshold - lower.threshold;
  const position = range > 0 ? (pct - lower.threshold) / range : 0;
  
  return interpolateColor(lower.color, upper.color, position);
}

/**
 * Get pastel color for ahead/under pace difference
 */
export function getDiffColor(diffPct: number): string {
  if (diffPct > 15) return '#E89999';      // Soft red - way ahead
  if (diffPct > 5) return '#F4B8A4';       // Soft orange - ahead
  if (diffPct >= -5) return '#E8D4A2';     // Soft yellow - on track
  if (diffPct >= -15) return '#B8D99A';    // Soft lime - below (good)
  return '#A5D8DD';                        // Soft cyan - well under limit
}

/**
 * Get pastel color for reset time based on urgency
 */
export function getResetColor(resetTimestamp: number): string {
  const now = Date.now() / 1000;
  const hoursRemaining = (resetTimestamp - now) / 3600;
  
  if (hoursRemaining < 1) return '#E89999';      // Soft red - < 1 hour
  if (hoursRemaining < 3) return '#F4B8A4';      // Soft orange - < 3 hours
  if (hoursRemaining < 12) return '#E8D4A2';     // Soft yellow - < 12 hours
  if (hoursRemaining < 48) return '#B8D99A';     // Soft lime - < 2 days
  return '#9DCCB4';                              // Soft teal - plenty of time
}

// Deliberately small palette. LABEL_HEX is bright — labels are a primary piece of
// info, not a caption. DETAIL_HEX is the one dim tone for prose/secondary numbers
// (budget, absolute reset time), so it never competes with the colored numbers next
// to it. Nothing here is bold — color alone carries the emphasis.
export const LABEL_HEX = '#E5E7EB';
export const DETAIL_HEX = '#6B7280';
export const WARN_HEX = '#F4B8A4';
export const ERROR_HEX = '#E89999';
export const PALETTE = {
  header: chalk.hex('#9CA3AF'),
  detail: chalk.hex(DETAIL_HEX),
  error: chalk.hex(ERROR_HEX),
};

export const LABEL_WIDTH_CAP = 28;
