/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { db } from './db';

export type HapticStyle = 'light' | 'medium' | 'heavy' | 'success' | 'warning' | 'error';

let hapticsEnabled = true;

// Load initial setting from db.meta
if (typeof window !== 'undefined') {
  db.meta.get('haptics').then((row) => {
    if (row && typeof row.value === 'boolean') {
      hapticsEnabled = row.value;
    }
  }).catch(() => {});
}

export function setHapticsEnabled(enabled: boolean) {
  hapticsEnabled = enabled;
  if (typeof window !== 'undefined') {
    db.meta.put({ key: 'haptics', value: enabled }).catch(() => {});
  }
}

export function getHapticsEnabled(): boolean {
  return hapticsEnabled;
}

interface CapacitorHapticsPlugin {
  impact?: (options: { style: 'LIGHT' | 'MEDIUM' | 'HEAVY' }) => Promise<void>;
  notification?: (options: { type: 'SUCCESS' | 'WARNING' | 'ERROR' }) => Promise<void>;
}

interface CapacitorWindow extends Window {
  Capacitor?: {
    isNativePlatform?: () => boolean;
    Plugins?: {
      Haptics?: CapacitorHapticsPlugin;
    };
  };
}

export async function haptic(style: HapticStyle = 'light') {
  if (!hapticsEnabled || typeof window === 'undefined') return;

  try {
    // 1. Try Capacitor Haptics runtime bridge if running natively (no bundler import)
    const cap = (window as CapacitorWindow).Capacitor;
    if (cap?.isNativePlatform?.() && cap.Plugins?.Haptics) {
      const haptics = cap.Plugins.Haptics;
      if (style === 'success' || style === 'warning' || style === 'error') {
        const typeMap: Record<'success' | 'warning' | 'error', 'SUCCESS' | 'WARNING' | 'ERROR'> = {
          success: 'SUCCESS',
          warning: 'WARNING',
          error: 'ERROR',
        };
        await haptics.notification?.({ type: typeMap[style] });
      } else {
        const impactMap: Record<'light' | 'medium' | 'heavy', 'LIGHT' | 'MEDIUM' | 'HEAVY'> = {
          light: 'LIGHT',
          medium: 'MEDIUM',
          heavy: 'HEAVY',
        };
        await haptics.impact?.({ style: impactMap[style] });
      }
      return;
    }

    // 2. Fallback to standard Web Vibration API
    if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
      const patterns: Record<HapticStyle, number | number[]> = {
        light: 10,
        medium: 20,
        heavy: 35,
        success: [10, 30, 15],
        warning: [20, 40, 20],
        error: [35, 50, 35, 50, 35],
      };
      navigator.vibrate(patterns[style]);
    }
  } catch {
    // Silently ignore haptic failures
  }
}
