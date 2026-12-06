import path from 'node:path';
import fs from 'node:fs';
import { globalShortcut } from 'electron';
import { AppStore } from '../store';
import { DataSyncManager } from '../dataSync';
import { UpdateChecker } from '../updater';
import { WindowManager } from '../windowManager';
import { AppScanner } from '../appScanner';
import { SourceManagerService } from '../sourceManagerService';
import { MagicPlanService } from '../magicPlanService';
import { feedbackNotificationService } from '../feedbackNotificationService';
import { windowDragService } from '../windowDragService';
import { LauncherItem } from '../../src/types';

export interface MainContext {
  store: AppStore;
  syncManager: DataSyncManager;
  updateChecker: UpdateChecker;
  windowManager: WindowManager;
  appScanner: AppScanner;
  sourceManagerService: SourceManagerService;
  magicPlanService: MagicPlanService | null;
  currentHotkey: string;
  syncIntervalTimer: NodeJS.Timeout | null;
  updateIntervalTimer: NodeJS.Timeout | null;
  lastNotifiedUpdateVersion: string | null;
  isScreenLockedForUpdate: boolean;
}

export const mainCtx: MainContext = {
  store: undefined as unknown as AppStore,
  syncManager: undefined as unknown as DataSyncManager,
  updateChecker: undefined as unknown as UpdateChecker,
  windowManager: undefined as unknown as WindowManager,
  appScanner: undefined as unknown as AppScanner,
  sourceManagerService: undefined as unknown as SourceManagerService,
  magicPlanService: null,
  currentHotkey: 'Ctrl+Alt+Space',
  syncIntervalTimer: null,
  updateIntervalTimer: null,
  lastNotifiedUpdateVersion: null,
  isScreenLockedForUpdate: false,
};

export function getCombinedItems(): LauncherItem[] {
  const customItems = mainCtx.store ? mainCtx.store.getItems() : [];
  const config = mainCtx.store ? mainCtx.store.getConfig() : null;
  if (!config || config.searchInstalledApps !== false) {
    const apps = mainCtx.appScanner ? mainCtx.appScanner.getCachedApps() : [];
    return [...customItems, ...apps];
  }
  return customItems;
}

export function resolveDefaultPath(initialPath?: string, forDirectory: boolean = false): string | undefined {
  if (!initialPath || typeof initialPath !== 'string') return undefined;
  const trimmed = initialPath.trim();
  if (!trimmed) return undefined;

  try {
    if (fs.existsSync(trimmed)) {
      if (forDirectory) {
        const stat = fs.statSync(trimmed);
        return stat.isDirectory() ? trimmed : path.dirname(trimmed);
      }
      return trimmed;
    }
    const parent = path.dirname(trimmed);
    if (fs.existsSync(parent)) {
      return parent;
    }
  } catch {
    // ignore filesystem errors
  }
  return undefined;
}

export function stopMainTimersAndServices(): void {
  globalShortcut.unregisterAll();
  if (mainCtx.syncIntervalTimer) {
    clearInterval(mainCtx.syncIntervalTimer);
    mainCtx.syncIntervalTimer = null;
  }
  if (mainCtx.updateIntervalTimer) {
    clearInterval(mainCtx.updateIntervalTimer);
    mainCtx.updateIntervalTimer = null;
  }
  mainCtx.magicPlanService?.stop();
  feedbackNotificationService.stop();
  windowDragService.destroy();
}
