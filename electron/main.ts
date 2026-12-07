import { app, BrowserWindow, Menu, protocol, powerMonitor } from 'electron';
import { AppStore } from './store';
import { DataSyncManager } from './dataSync';
import { UpdateChecker } from './updater';
import { WindowManager } from './windowManager';
import { AppScanner } from './appScanner';
import { AppConfig } from '../src/types';
import { faviconService } from './faviconService';
import { InstallerService } from './installerService';
import { diagnosticsService } from './diagnosticsService';
import { notificationService } from './notificationService';
import { easyClipService } from './easyClipService';
import { MagicPlanService } from './magicPlanService';
import { windowDragService } from './windowDragService';
import { feedbackNotificationService } from './feedbackNotificationService';
import { SourceManagerService } from './sourceManagerService';
import { mainCtx, getCombinedItems, stopMainTimersAndServices } from './main/context';
import {
  registerGlobalHotkey,
  registerColorMasterHotkey,
  registerPaletteMasterHotkey,
  registerQuickCapHotkey,
  registerScreenRulerHotkey,
  registerEasyClipHotkey,
  pickScreenColorNative,
  startQuickCapProcess,
  startScreenRulerProcess,
} from './main/donkeyTools';
import { registerToolsAndFeedbackIpcHandlers } from './main/ipcToolsAndFeedback';
import { registerConfigAndSyncIpcHandlers } from './main/ipcConfigAndSync';
import { registerSystemAndIdeIpcHandlers } from './main/ipcSystemAndIde';

app.name = 'IADonkey';
if (process.platform === 'win32') {
  app.setAppUserModelId('com.iadonkey.launcher');
}

// Register file scheme as secure
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'file',
    privileges: {
      standard: true,
      secure: true,
      bypassCSP: true,
      allowServiceWorkers: true,
      supportFetchAPI: true,
      corsEnabled: true,
    },
  },
]);

// Enforce single instance lock
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
  process.exit(0);
}

process.on('unhandledRejection', (reason, promise) => {
  console.error('[Main] Unhandled Rejection at:', promise, 'reason:', reason);
  diagnosticsService.recordCrash('Neošetřené odmítnutí Promise (unhandledRejection)', reason, { promise: String(promise) });
});

process.on('uncaughtException', (error) => {
  console.error('[Main] Uncaught Exception:', error);
  diagnosticsService.recordCrash('Globální neošetřená výjimka (uncaughtException)', error);
});

function setupIpcHandlers(): void {
  registerToolsAndFeedbackIpcHandlers();
  registerConfigAndSyncIpcHandlers();
  registerSystemAndIdeIpcHandlers();
}

function hasAnySyncableSource(cfg: AppConfig): boolean {
  if (cfg.sources && cfg.sources.length > 0) return true;
  if (cfg.extensions?.magicgate !== false && (cfg.magicgate?.sourceMode === 'api' || cfg.magicgate?.xmlPath)) return true;
  if (cfg.extensions?.github !== false) return true;
  return false;
}

function startBackgroundTasks(): void {
  // 0. Initial scan of installed Windows applications
  mainCtx.appScanner
    .scanApps()
    .then(() => {
      const config = mainCtx.store.getConfig();
      if (config.searchInstalledApps !== false) {
        const allItems = getCombinedItems();
        mainCtx.windowManager.getMainWindow()?.webContents.send('data-updated', allItems);
        mainCtx.windowManager.getSettingsWindow()?.webContents.send('data-updated', allItems);
      }
      diagnosticsService.logAction({
        type: 'action',
        title: 'Indexace nainstalovaných aplikací dokončena',
        details: 'Skener Windows aplikací dokončil úvodní načtení zástupců',
        status: 'success',
      });
    })
    .catch((err) => {
      console.warn('[Main] AppScanner error on startup:', err);
      diagnosticsService.logAction({
        type: 'action',
        title: 'Chyba indexace nainstalovaných aplikací',
        details: err instanceof Error ? err.message : String(err),
        status: 'error',
      });
    });

  // 1. Silent sync interval
  const config = mainCtx.store.getConfig();
  const intervalMs = Math.max(5, config.autoSyncIntervalMinutes || 30) * 60 * 1000;

  // Initial sync after 600ms if any source or extension is active
  setTimeout(async () => {
    if (hasAnySyncableSource(mainCtx.store.getConfig())) {
      try {
        console.log('[Main] Running startup silent sync...');
        diagnosticsService.logAction({
          type: 'sync',
          title: 'Spuštěna startovní synchronizace na pozadí',
          details: 'Automatická synchronizace zdrojů, MagicGate a GitHubu po startu aplikace',
          status: 'info',
        });
        await mainCtx.syncManager.syncAll((progress) => {
          mainCtx.windowManager.getMainWindow()?.webContents.send('sync-progress', progress);
          mainCtx.windowManager.getSettingsWindow()?.webContents.send('sync-progress', progress);
        });
        const updatedConfig = mainCtx.store.getConfig();
        const allItems = getCombinedItems();
        BrowserWindow.getAllWindows().forEach((win) => {
          if (!win.isDestroyed() && !win.webContents?.isDestroyed()) {
            win.webContents.send('config-updated', updatedConfig);
          }
        });
        mainCtx.windowManager.getMainWindow()?.webContents.send('data-updated', allItems);
        mainCtx.windowManager.getSettingsWindow()?.webContents.send('data-updated', allItems);
      } catch (err) {
        console.error('[Main] Startup sync error:', err);
        diagnosticsService.recordCrash('Startovní synchronizace na pozadí (startup sync)', err);
      }
    }
  }, 600);

  mainCtx.syncIntervalTimer = setInterval(async () => {
    const currentCfg = mainCtx.store.getConfig();
    if (hasAnySyncableSource(currentCfg)) {
      try {
        console.log('[Main] Running scheduled background sync...');
        diagnosticsService.logAction({
          type: 'sync',
          title: 'Spuštěna periodická synchronizace na pozadí',
          details: `Interval: ${Math.max(5, currentCfg.autoSyncIntervalMinutes || 30)} min.`,
          status: 'info',
        });
        await mainCtx.syncManager.syncAll((progress) => {
          mainCtx.windowManager.getMainWindow()?.webContents.send('sync-progress', progress);
          mainCtx.windowManager.getSettingsWindow()?.webContents.send('sync-progress', progress);
        });
        const updatedConfig = mainCtx.store.getConfig();
        const allItems = getCombinedItems();
        BrowserWindow.getAllWindows().forEach((win) => {
          if (!win.isDestroyed() && !win.webContents?.isDestroyed()) {
            win.webContents.send('config-updated', updatedConfig);
          }
        });
        mainCtx.windowManager.getMainWindow()?.webContents.send('data-updated', allItems);
        mainCtx.windowManager.getSettingsWindow()?.webContents.send('data-updated', allItems);
      } catch (err) {
        console.error('[Main] Scheduled sync error:', err);
        diagnosticsService.recordCrash('Periodická synchronizace na pozadí (scheduled sync)', err);
      }
    }
  }, intervalMs);

  // 2. Periodic update check (run once at startup after 5s, every 10 min, and on PC unlock/resume)
  const checkUpdateSilently = async () => {
    if (mainCtx.isScreenLockedForUpdate) return;
    try {
      const updateInfo = await mainCtx.updateChecker.checkForUpdates(false);
      if (updateInfo.hasUpdate) {
        if (mainCtx.lastNotifiedUpdateVersion !== updateInfo.latestVersion) {
          mainCtx.lastNotifiedUpdateVersion = updateInfo.latestVersion;
          diagnosticsService.logAction({
            type: 'action',
            title: `Nalezena nová aktualizace na pozadí (v${updateInfo.latestVersion})`,
            details: `Aktuální verze: v${updateInfo.currentVersion} → Nová verze: v${updateInfo.latestVersion}`,
            status: 'info',
          });
          notificationService.show({
            type: 'update',
            title: `Nová verze v${updateInfo.latestVersion}`,
            body: `Byla nalezena nová aktualizace aplikace. Kliknutím zobrazíte podrobnosti.`,
            onClick: () => {
              mainCtx.windowManager.openUpdateWindow(updateInfo);
            },
          });
          mainCtx.windowManager.openUpdateWindow(updateInfo);
        }

        const win = mainCtx.windowManager.getMainWindow();
        if (win && !win.isDestroyed()) {
          win.webContents.send('update-available', updateInfo);
        }
        const settingsWin = mainCtx.windowManager.getSettingsWindow();
        if (settingsWin && !settingsWin.isDestroyed()) {
          settingsWin.webContents.send('update-available', updateInfo);
        }
        const updateWin = mainCtx.windowManager.getUpdateWindow();
        if (updateWin && !updateWin.isDestroyed()) {
          updateWin.webContents.send('update-window-data', updateInfo);
        }
      } else {
        mainCtx.lastNotifiedUpdateVersion = null;
      }
    } catch {
      // silent catch for background checks
    }
  };

  setTimeout(checkUpdateSilently, 5000);
  mainCtx.updateIntervalTimer = setInterval(checkUpdateSilently, 10 * 60 * 1000);

  try {
    powerMonitor.on('lock-screen', () => {
      mainCtx.isScreenLockedForUpdate = true;
    });
    powerMonitor.on('suspend', () => {
      mainCtx.isScreenLockedForUpdate = true;
    });
    powerMonitor.on('unlock-screen', () => {
      mainCtx.isScreenLockedForUpdate = false;
      setTimeout(checkUpdateSilently, 3000);
    });
    powerMonitor.on('resume', () => {
      mainCtx.isScreenLockedForUpdate = false;
      setTimeout(checkUpdateSilently, 3000);
    });
  } catch (err) {
    console.warn('[Main] Failed to register powerMonitor update listeners:', err);
  }
}

// App lifecycle
app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);
  mainCtx.store = new AppStore();
  mainCtx.syncManager = new DataSyncManager(mainCtx.store);
  mainCtx.updateChecker = new UpdateChecker(mainCtx.store);
  mainCtx.appScanner = new AppScanner();
  mainCtx.sourceManagerService = new SourceManagerService(mainCtx.store, mainCtx.syncManager, () => {
    const updatedConfig = mainCtx.store.getConfig();
    const allItems = getCombinedItems();
    mainCtx.windowManager.getMainWindow()?.webContents.send('config-updated', updatedConfig);
    mainCtx.windowManager.getSettingsWindow()?.webContents.send('config-updated', updatedConfig);
    mainCtx.windowManager.getMainWindow()?.webContents.send('data-updated', allItems);
    mainCtx.windowManager.getSettingsWindow()?.webContents.send('data-updated', allItems);
  });

  const initialConfig = mainCtx.store.getConfig();
  windowDragService.init();
  diagnosticsService.setOnCrashCallback((action, error) => {
    const errorMsg = error instanceof Error ? error.message : String(error?.message || error || 'Neznámá chyba');
    notificationService.show({
      type: 'error',
      title: 'Chyba aplikace',
      body: `Došlo k chybě při: ${action} (${errorMsg}). Záznam byl uložen do crashlogu.`,
      onClick: () => {
        diagnosticsService.openCrashLogFolder();
      },
    });
  });
  diagnosticsService.setOnActionLogCallback((logs) => {
    const settingsWin = mainCtx.windowManager?.getSettingsWindow();
    if (settingsWin && !settingsWin.isDestroyed() && !settingsWin.webContents.isDestroyed()) {
      settingsWin.webContents.send('action-logs-updated', logs);
    }
  });
  diagnosticsService.logAction({
    type: 'action',
    title: 'Aplikace IADonkey spuštěna',
    details: `Verze v${app.getVersion()} (${process.platform} ${process.arch})`,
    status: 'info',
  });
  mainCtx.currentHotkey = initialConfig.hotkey || 'Ctrl+Alt+Space';

  mainCtx.windowManager = new WindowManager(
    // onSyncRequest from Tray
    async () => {
      diagnosticsService.logAction({
        type: 'sync',
        title: 'Manuální synchronizace ze systémové lišty (Tray)',
        status: 'info',
      });
      await mainCtx.syncManager.syncAll((progress) => {
        mainCtx.windowManager.getMainWindow()?.webContents.send('sync-progress', progress);
        mainCtx.windowManager.getSettingsWindow()?.webContents.send('sync-progress', progress);
      });
      const updatedConfig = mainCtx.store.getConfig();
      const allItems = getCombinedItems();
      BrowserWindow.getAllWindows().forEach((win) => {
        if (!win.isDestroyed() && !win.webContents?.isDestroyed()) {
          win.webContents.send('config-updated', updatedConfig);
        }
      });
      mainCtx.windowManager.getMainWindow()?.webContents.send('data-updated', allItems);
      mainCtx.windowManager.getSettingsWindow()?.webContents.send('data-updated', allItems);

      notificationService.show({
        type: 'syncComplete',
        title: 'Synchronizace dokončena',
        body: `Úspěšně synchronizováno celkem ${allItems.length} položek.`,
        onClick: () => {
          mainCtx.windowManager.showSpotlight();
        },
      });
    },
    // onSettingsRequest from Tray
    () => {
      mainCtx.windowManager.getMainWindow()?.webContents.send('open-settings');
    },
    // getConfig callback
    () => mainCtx.store.getConfig(),
    // onQuickCapRequest from Tray
    () => {
      startQuickCapProcess().catch((err) => {
        console.error('[Main] Tray QuickCap error:', err);
      });
    },
    // onColorPickerRequest from Tray
    () => {
      pickScreenColorNative().catch((err) => {
        console.error('[Main] Tray ColorPicker error:', err);
      });
    },
    // onScreenRulerRequest from Tray
    () => {
      startScreenRulerProcess().catch((err) => {
        console.error('[Main] Tray ScreenRuler error:', err);
      });
    },
    // onEasyClipRequest from Tray
    () => {
      mainCtx.windowManager.showSpotlightWithMode('easyclip');
    }
  );

  setupIpcHandlers();

  if (process.argv.includes('--uninstall')) {
    mainCtx.windowManager.createUninstallerWindow();
    return;
  }

  if (InstallerService.isInstallerMode()) {
    mainCtx.windowManager.createInstallerWindow();
    return;
  }

  notificationService.init(initialConfig);

  const isSilentStart =
    process.argv.includes('--background') ||
    process.argv.includes('--hidden') ||
    process.argv.includes('--silent');

  if (!isSilentStart) {
    mainCtx.windowManager.createSplashWindow(app.getVersion() || '1.1.16');
  }

  const mainWindow = mainCtx.windowManager.createMainWindow();
  mainCtx.windowManager.createTray(mainCtx.currentHotkey);
  registerGlobalHotkey(mainCtx.currentHotkey);
  registerColorMasterHotkey(initialConfig.donkeyTools?.colorMaster?.hotkey);
  registerPaletteMasterHotkey(initialConfig.donkeyTools?.colorMaster?.paletteHotkey);
  registerQuickCapHotkey(initialConfig.donkeyTools?.quickCap?.hotkey || initialConfig.donkeyTools?.fastSnap?.hotkey);
  registerScreenRulerHotkey(initialConfig.donkeyTools?.screenRuler?.hotkey);
  registerEasyClipHotkey(initialConfig.donkeyTools?.easyClip?.hotkey);

  easyClipService.init(initialConfig, notificationService);
  easyClipService.setOnItemsUpdated((items) => {
    mainCtx.windowManager?.getMainWindow()?.webContents.send('easyclip-items-updated', items);
    mainCtx.windowManager?.getSettingsWindow()?.webContents.send('easyclip-items-updated', items);
  });

  mainCtx.magicPlanService = new MagicPlanService(mainCtx.store);
  mainCtx.windowManager.setOnMagicPlanWindowStateChanged((isOpen) => {
    mainCtx.magicPlanService?.setWindowOpen(isOpen);
  });
  try {
    powerMonitor.on('lock-screen', () => mainCtx.magicPlanService?.setScreenLocked(true));
    powerMonitor.on('unlock-screen', () => mainCtx.magicPlanService?.setScreenLocked(false));
    powerMonitor.on('suspend', () => mainCtx.magicPlanService?.setScreenLocked(true));
    powerMonitor.on('resume', () => mainCtx.magicPlanService?.setScreenLocked(false));
  } catch (err) {
    console.warn('[Main] Failed to register powerMonitor listeners:', err);
  }
  mainCtx.magicPlanService.start();

  feedbackNotificationService.init(mainCtx.store, mainCtx.windowManager);
  feedbackNotificationService.start();

  const launchDeferredTasks = () => {
    InstallerService.syncInstalledMetadata();
    startBackgroundTasks();
    faviconService
      .refreshFavicons((favicons) => {
        mainCtx.windowManager.getMainWindow()?.webContents.send('search-engine-favicons-updated', favicons);
        mainCtx.windowManager.getSettingsWindow()?.webContents.send('search-engine-favicons-updated', favicons);
      })
      .catch((err) => {
        console.warn('[Main] Favicon refresh error:', err);
      });
  };

  if (!isSilentStart) {
    await mainCtx.windowManager.whenSplashReady();
    const minSplashPromise = new Promise((resolve) => setTimeout(resolve, 5000));
    const mainWindowReadyPromise = new Promise<void>((resolve) => {
      if (!mainWindow) {
        resolve();
        return;
      }
      if (mainWindow.webContents.isLoading()) {
        mainWindow.webContents.once('did-finish-load', () => resolve());
      } else {
        resolve();
      }
    });

    Promise.all([minSplashPromise, mainWindowReadyPromise]).then(async () => {
      await mainCtx.windowManager.closeSplashWindow();
      mainCtx.windowManager.showSpotlight();
      setTimeout(() => launchDeferredTasks(), 500);
    });
  } else {
    launchDeferredTasks();
  }
});

app.on('second-instance', () => {
  mainCtx.windowManager?.showSpotlight();
});

app.on('will-quit', () => {
  stopMainTimersAndServices();
});

app.on('window-all-closed', () => {
  // Keep running in tray on Windows
});
