import { BrowserWindow, ipcMain, dialog } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import { mainCtx, getCombinedItems, resolveDefaultPath } from './context';
import {
  registerGlobalHotkey,
  registerColorMasterHotkey,
  registerPaletteMasterHotkey,
  registerQuickCapHotkey,
  registerScreenRulerHotkey,
  registerEasyClipHotkey,
  pauseAllGlobalHotkeys,
  resumeAllGlobalHotkeys,
} from './donkeyTools';
import { AppConfig } from '../../src/types';
import {
  loginToMagicGateDeployInteractive,
  fetchMagicGateDeployItems,
  logoutFromMagicGateDeploy,
  getMagicGateDeploySchema,
  reapplyMagicGateDeployInfoSchema,
} from '../magicGateDeployApi';
import { getActiveGitHubToken } from '../githubService';
import {
  fetchInstanceSectionRepos,
  runMultiRepoClone,
  downloadInstanceCmsContent,
  normalizeInstanceCmsPath,
  MagicGateSectionRepo,
  createGitAuthEnv,
  createGitOutputSanitizer,
  executeGitProcess,
} from '../magicGateService';
import { diagnosticsService } from '../diagnosticsService';
import { notificationService } from '../notificationService';
import { easyClipService } from '../easyClipService';
import { feedbackNotificationService } from '../feedbackNotificationService';

export function registerConfigAndSyncIpcHandlers(): void {
  ipcMain.handle('get-config', () => {
    return mainCtx.store.getConfig();
  });

  ipcMain.handle('save-config', (_event, newConfig: AppConfig) => {
    const store = mainCtx.store;
    const windowManager = mainCtx.windowManager;
    const syncManager = mainCtx.syncManager;
    const oldConfig = store.getConfig();
    store.saveConfig(newConfig);
    const savedConfig = store.getConfig();

    if (savedConfig.hotkey && savedConfig.hotkey !== oldConfig.hotkey) {
      registerGlobalHotkey(savedConfig.hotkey);
    }

    registerColorMasterHotkey(savedConfig.donkeyTools?.colorMaster?.hotkey);
    registerPaletteMasterHotkey(savedConfig.donkeyTools?.colorMaster?.paletteHotkey);
    registerQuickCapHotkey(savedConfig.donkeyTools?.quickCap?.hotkey || savedConfig.donkeyTools?.fastSnap?.hotkey);
    registerScreenRulerHotkey(savedConfig.donkeyTools?.screenRuler?.hotkey);
    registerEasyClipHotkey(savedConfig.donkeyTools?.easyClip?.hotkey);
    easyClipService.updateConfig(savedConfig);

    const magicPlanConfigChanged =
      savedConfig.magicplan?.userColumn !== oldConfig.magicplan?.userColumn ||
      JSON.stringify(savedConfig.magicplan?.userColumns || []) !== JSON.stringify(oldConfig.magicplan?.userColumns || []) ||
      JSON.stringify(savedConfig.magicplan?.urls || []) !== JSON.stringify(oldConfig.magicplan?.urls || []) ||
      savedConfig.magicplan?.url !== oldConfig.magicplan?.url;

    const magicPlanOtherChanged =
      savedConfig.extensions?.magicplan !== oldConfig.extensions?.magicplan ||
      savedConfig.magicplan?.enabled !== oldConfig.magicplan?.enabled ||
      savedConfig.magicplan?.pollIntervalMinutes !== oldConfig.magicplan?.pollIntervalMinutes ||
      savedConfig.magicplan?.worklogUrl !== oldConfig.magicplan?.worklogUrl ||
      savedConfig.magicplan?.unassignedColumn !== oldConfig.magicplan?.unassignedColumn;

    if (magicPlanConfigChanged) {
      mainCtx.magicPlanService?.onUserColumnChanged(
        savedConfig.magicplan?.userColumn,
        savedConfig.magicplan?.userColumns,
        savedConfig.magicplan?.urls
      );
    } else if (magicPlanOtherChanged) {
      mainCtx.magicPlanService?.restart();
    }

    windowManager?.updateTrayContextMenu(mainCtx.currentHotkey);

    if (savedConfig.searchInstalledApps !== oldConfig.searchInstalledApps) {
      const allItems = getCombinedItems();
      windowManager.getMainWindow()?.webContents.send('data-updated', allItems);
      windowManager.getSettingsWindow()?.webContents.send('data-updated', allItems);
    }

    const magicgateInfoSchemaChanged =
      JSON.stringify(savedConfig.magicgate?.apiInfoFields) !==
        JSON.stringify(oldConfig.magicgate?.apiInfoFields) ||
      savedConfig.extensions?.ssms !== oldConfig.extensions?.ssms ||
      savedConfig.magicgate?.enableFtp !== oldConfig.magicgate?.enableFtp;
    const magicgateChanged =
      savedConfig.magicgate?.sourceMode !== oldConfig.magicgate?.sourceMode ||
      savedConfig.magicgate?.xmlPath !== oldConfig.magicgate?.xmlPath ||
      savedConfig.magicgate?.apiBaseUrl !== oldConfig.magicgate?.apiBaseUrl ||
      savedConfig.magicgate?.apiAuthCookie !== oldConfig.magicgate?.apiAuthCookie ||
      savedConfig.extensions?.magicgate !== oldConfig.extensions?.magicgate;
    const oldGhToken = getActiveGitHubToken(oldConfig.github);
    const newGhToken = getActiveGitHubToken(savedConfig.github);
    const githubChanged =
      savedConfig.extensions?.github !== oldConfig.extensions?.github ||
      savedConfig.github?.authMode !== oldConfig.github?.authMode ||
      newGhToken !== oldGhToken ||
      savedConfig.github?.username !== oldConfig.github?.username ||
      savedConfig.github?.org !== oldConfig.github?.org ||
      savedConfig.github?.apiUrl !== oldConfig.github?.apiUrl;

    if (magicgateInfoSchemaChanged && !magicgateChanged && !githubChanged) {
      const rebuiltMgItems = reapplyMagicGateDeployInfoSchema(savedConfig.magicgate?.apiInfoFields);
      if (rebuiltMgItems) {
        const currentStored = store.getItems().filter((it) => it.sourceId !== 'magicgate-xml');
        if (savedConfig.extensions?.magicgate !== false && savedConfig.magicgate?.sourceMode === 'api') {
          store.saveItems([...currentStored, ...rebuiltMgItems]);
        }
        const allItems = getCombinedItems();
        windowManager.getMainWindow()?.webContents.send('data-updated', allItems);
        windowManager.getSettingsWindow()?.webContents.send('data-updated', allItems);
      } else {
        syncManager.syncAll().then(() => {
          const allItems = getCombinedItems();
          windowManager.getMainWindow()?.webContents.send('data-updated', allItems);
          windowManager.getSettingsWindow()?.webContents.send('data-updated', allItems);
        });
      }
    } else if (magicgateChanged || githubChanged) {
      syncManager.syncAll().then(() => {
        const allItems = getCombinedItems();
        const syncedConfig = store.getConfig();
        windowManager.getMainWindow()?.webContents.send('data-updated', allItems);
        windowManager.getSettingsWindow()?.webContents.send('data-updated', allItems);
        BrowserWindow.getAllWindows().forEach((win) => {
          if (!win.isDestroyed() && !win.webContents?.isDestroyed()) {
            win.webContents.send('config-updated', syncedConfig);
          }
        });
      });
    }

    if (savedConfig.feedback?.sharedFolder !== oldConfig.feedback?.sharedFolder) {
      feedbackNotificationService.restart();
    }

    notificationService.updateConfig(savedConfig);

    try {
      BrowserWindow.getAllWindows().forEach((win) => {
        if (!win.isDestroyed() && !win.webContents?.isDestroyed()) {
          win.webContents.send('config-updated', savedConfig);
        }
      });
    } catch (err) {
      console.error('Failed to broadcast config-updated:', err);
    }

    return true;
  });

  ipcMain.handle(
    'send-test-notification',
    (
      _event,
      payload?:
        | string
        | {
            type?: string;
            subType?: string;
            feedbackType?: 'bug' | 'idea' | 'other' | 'resolved';
            title?: string;
            body?: string;
            mpSituation?: number;
            isCritical?: boolean;
            taskType?: 'dev' | 'service';
          }
    ) => {
      const windowManager = mainCtx.windowManager;
      const store = mainCtx.store;
      if (typeof payload === 'object' && payload !== null) {
        const type = (payload.type as any) || 'test';
        const subType = payload.subType as any;
        const feedbackType = (payload as any).feedbackType;
        const title = payload.title || 'Testovací notifikace';
        const body = payload.body || 'Systémové notifikace fungují správně!';
        const mpSituation = payload.mpSituation;
        const isCritical = payload.isCritical;
        const taskType = payload.taskType as any;
        return notificationService.show({
          type,
          subType,
          feedbackType,
          title,
          body,
          isTest: true,
          mpSituation,
          isCritical,
          taskType,
          onClick: () => {
            if (type === 'error') {
              diagnosticsService.openCrashLogFolder();
            } else if (type === 'magicPlan') {
              windowManager.openMagicPlanWindow();
            } else if (type === 'feedback') {
              const currentCfg = store.getConfig();
              const effectiveMode = subType === 'dev' && currentCfg.developMode ? 'dev' : 'user';
              windowManager.openFeedbackWindow(effectiveMode);
            } else {
              windowManager.showSpotlight();
            }
          },
        });
      }

      if (payload === 'error') {
        return notificationService.show({
          type: 'error',
          title: 'Chyba aplikace (test)',
          body: 'Toto je simulovaná chybová notifikace pro ověření funkčnosti.',
          onClick: () => {
            diagnosticsService.openCrashLogFolder();
          },
        });
      }

      if (payload === 'quickCap') {
        return notificationService.show({
          type: 'quickCap',
          title: 'Snímek obrazovky (test)',
          body: 'Výstřižek QuickCap byl uložen do schránky a do složky.',
        });
      }

      if (payload === 'colorMaster') {
        return notificationService.show({
          type: 'colorMaster',
          title: 'Nabraná barva (test)',
          body: 'Barva #6366f1 (RGB: 99, 102, 241) byla zkopírována do schránky.',
        });
      }

      if (payload === 'screenRuler') {
        return notificationService.show({
          type: 'screenRuler',
          title: 'Pravítko na obrazovce (test)',
          body: 'Měření dokončeno: 420 × 280 px (poměr 3:2).',
        });
      }

      if (payload === 'syncComplete') {
        return notificationService.show({
          type: 'syncComplete',
          title: 'Synchronizace dokončena (test)',
          body: 'Data byla úspěšně stažena z MagicGate a MLog.',
        });
      }

      if (payload === 'update') {
        return notificationService.show({
          type: 'update',
          title: 'Dostupná aktualizace (test)',
          body: 'Je k dispozici nová verze aplikace IADonkey.',
        });
      }

      if (payload === 'clipboard') {
        return notificationService.show({
          type: 'clipboard',
          title: 'Zkopírováno do schránky (test)',
          body: 'Text byl úspěšně vložen do schránky Windows.',
        });
      }

      if (payload === 'feedback') {
        return notificationService.show({
          type: 'feedback',
          feedbackType: 'idea',
          title: 'Zpětná vazba a nápady (test)',
          body: 'Notifikace zpětné vazby fungují správně.',
          onClick: () => {
            const currentCfg = store.getConfig();
            const effectiveMode = currentCfg.developMode ? 'dev' : 'user';
            windowManager.openFeedbackWindow(effectiveMode);
          },
        });
      }

      return notificationService.show({
        type: 'test',
        title: 'Testovací notifikace',
        body: 'Systémové notifikace fungují správně! Budete dostávat upozornění o důležitých událostech.',
        onClick: () => {
          windowManager.showSpotlight();
        },
      });
    }
  );

  ipcMain.handle('open-settings-window', (_event, tab?: string) => {
    const existing = mainCtx.windowManager.getSettingsWindow();
    const wasOpen = Boolean(existing && !existing.isDestroyed());
    const win = mainCtx.windowManager.openSettingsWindow(tab);
    if (!wasOpen) {
      win.once('closed', () => {
        const cfg = mainCtx.store.getConfig();
        if (cfg.hotkey) {
          registerGlobalHotkey(cfg.hotkey);
        }
      });
    }
  });

  ipcMain.handle('open-git-clone-window', (_event, params: {
    repoName: string;
    repoUrl?: string;
    initialRecursive?: boolean;
    isInstanceMode?: boolean;
    adminUrl?: string;
  }) => {
    mainCtx.windowManager.openGitCloneWindow(params);
  });

  ipcMain.handle('magicgate-get-repos', async (_event, params: { adminUrl: string }) => {
    const config = mainCtx.store.getConfig();
    const username = config.magicgate?.username;
    const password = config.magicgate?.password;
    return fetchInstanceSectionRepos(params.adminUrl, username, password);
  });

  ipcMain.handle('magicgate-deploy-login', async (_event, params?: { baseUrl?: string }) => {
    const store = mainCtx.store;
    const windowManager = mainCtx.windowManager;
    const syncManager = mainCtx.syncManager;
    const config = store.getConfig();
    const baseUrl = (params?.baseUrl ?? config.magicgate?.apiBaseUrl ?? '').trim();
    if (!baseUrl) {
      return { ok: false, error: 'Zadejte nejprve URL adresu Deploy serveru.' };
    }
    const settingsWin = windowManager.getSettingsWindow();
    const res = await loginToMagicGateDeployInteractive(baseUrl, settingsWin);
    if (res.ok) {
      const latest = store.getConfig();
      const updatedCfg: AppConfig = {
        ...latest,
        magicgate: {
          ...latest.magicgate,
          sourceMode: 'api',
          apiBaseUrl: baseUrl,
          apiAuthCookie: res.cookie || latest.magicgate.apiAuthCookie,
          apiUserEmail: res.email || latest.magicgate.apiUserEmail,
          apiUserRole: res.role || latest.magicgate.apiUserRole,
          lastApiSyncAt: new Date().toISOString(),
          apiInstanceCount: res.instanceCount ?? latest.magicgate.apiInstanceCount,
          apiLastError: undefined,
        },
      };
      store.saveConfig(updatedCfg);
      if (syncManager) {
        await syncManager.syncAll();
        const allItems = getCombinedItems();
        windowManager.getMainWindow()?.webContents.send('data-updated', allItems);
        windowManager.getSettingsWindow()?.webContents.send('data-updated', allItems);
      }
      const finalCfg = store.getConfig();
      BrowserWindow.getAllWindows().forEach((win) => {
        if (!win.isDestroyed() && !win.webContents?.isDestroyed()) {
          win.webContents.send('config-updated', finalCfg);
        }
      });
    }
    return res;
  });

  ipcMain.handle('magicgate-deploy-test', async (_event, params?: { baseUrl?: string; cookie?: string }) => {
    const store = mainCtx.store;
    const windowManager = mainCtx.windowManager;
    const syncManager = mainCtx.syncManager;
    const config = store.getConfig();
    const baseUrl = (params?.baseUrl ?? config.magicgate?.apiBaseUrl ?? '').trim();
    if (!baseUrl) {
      return {
        ok: false,
        signedIn: false,
        error: 'Zadejte nejprve URL adresu Deploy serveru.',
      };
    }
    const cookie =
      params?.cookie && params.cookie.trim()
        ? params.cookie.trim()
        : config.magicgate?.apiAuthCookie;

    const fetchRes = await fetchMagicGateDeployItems(
      {
        ...config.magicgate,
        sourceMode: 'api',
        apiBaseUrl: baseUrl,
        apiAuthCookie: cookie,
      },
      { allowSilentReauth: true }
    );

    if (!fetchRes.ok) {
      return {
        ok: false,
        signedIn: false,
        error: fetchRes.error || 'Nejste přihlášeni (neplatná nebo expirovaná session cookie).',
      };
    }

    const latest = store.getConfig();
    store.saveConfig({
      ...latest,
      magicgate: {
        ...latest.magicgate,
        apiBaseUrl: baseUrl,
        apiAuthCookie: fetchRes.cookie || cookie || latest.magicgate.apiAuthCookie,
        apiUserEmail: fetchRes.email || latest.magicgate.apiUserEmail,
        apiUserRole: fetchRes.role || latest.magicgate.apiUserRole,
        lastApiSyncAt: new Date().toISOString(),
        apiInstanceCount: fetchRes.items.length,
        apiLastError: undefined,
      },
    });

    if (syncManager && latest.magicgate?.sourceMode === 'api') {
      await syncManager.syncAll();
      const allItems = getCombinedItems();
      windowManager.getMainWindow()?.webContents.send('data-updated', allItems);
      windowManager.getSettingsWindow()?.webContents.send('data-updated', allItems);
    }

    const finalCfg = store.getConfig();
    BrowserWindow.getAllWindows().forEach((win) => {
      if (!win.isDestroyed() && !win.webContents?.isDestroyed()) {
        win.webContents.send('config-updated', finalCfg);
      }
    });

    return {
      ok: true,
      signedIn: true,
      email: fetchRes.email || finalCfg.magicgate?.apiUserEmail,
      role: fetchRes.role || finalCfg.magicgate?.apiUserRole,
      instanceCount: fetchRes.items.length,
    };
  });

  ipcMain.handle('magicgate-deploy-logout', async (_event, params?: { baseUrl?: string }) => {
    const config = mainCtx.store.getConfig();
    const baseUrl = (params?.baseUrl ?? config.magicgate?.apiBaseUrl ?? '').trim();
    await logoutFromMagicGateDeploy(baseUrl);
    const updatedCfg = mainCtx.store.clearMagicGateDeployAuth();
    BrowserWindow.getAllWindows().forEach((win) => {
      if (!win.isDestroyed() && !win.webContents?.isDestroyed()) {
        win.webContents.send('config-updated', updatedCfg);
      }
    });
    return { ok: true };
  });

  ipcMain.handle('magicgate-deploy-get-schema', async (_event, params?: { forceRefresh?: boolean }) => {
    let schema = getMagicGateDeploySchema();
    if ((!schema.hasRawCache || params?.forceRefresh) && mainCtx.store.getConfig().magicgate?.apiBaseUrl) {
      try {
        const cfg = mainCtx.store.getConfig();
        const fetchRes = await fetchMagicGateDeployItems(
          {
            ...cfg.magicgate,
            sourceMode: 'api',
          },
          { allowSilentReauth: true }
        );
        if (fetchRes.ok) {
          schema = getMagicGateDeploySchema();
        }
      } catch {}
    }
    return schema;
  });

  ipcMain.handle('magicgate-clone-start', async (event, params: {
    repos: MagicGateSectionRepo[];
    targetDir: string;
    recursive?: boolean;
    rawJson?: string;
  }) => {
    const config = mainCtx.store ? mainCtx.store.getConfig() : null;
    if (config?.extensions?.github === false) {
      return {
        success: false,
        results: [],
        error: 'Rozšíření GitHub je v Nastavení vypnuté. Klonování repozitářů není povoleno.',
      };
    }
    const sender = event.sender;
    const githubToken = getActiveGitHubToken(config?.github);
    const res = await runMultiRepoClone({
      ...params,
      githubToken,
      onProgress: (data) => {
        if (!sender.isDestroyed()) {
          sender.send('magicgate-clone-progress', data);
        }
      },
    });
    diagnosticsService.logAction({
      type: 'action',
      title: res.success ? 'Klonování repozitářů instance (MagicGate)' : 'Chyba při klonování repozitářů instance (MagicGate)',
      details: `Počet repozitářů: ${params.repos?.length || 0} → ${params.targetDir}${res.error ? ` | Chyba: ${res.error}` : ''}`,
      status: res.success ? 'success' : 'error',
    });
    return res;
  });

  ipcMain.handle('open-cms-download-window', (_event, params: {
    instanceName: string;
    adminUrl: string;
    targetDir: string;
  }) => {
    mainCtx.windowManager.openCmsDownloadWindow(params);
  });

  ipcMain.handle('close-cms-download-window', (_event, restoreSpotlight: boolean = true) => {
    mainCtx.windowManager.setSkipSpotlightRestoreOnCmsDownloadClose(!restoreSpotlight);
    mainCtx.windowManager.closeCmsDownloadWindow();
  });

  ipcMain.handle('close-and-reset-spotlight', () => {
    mainCtx.windowManager.setSkipSpotlightRestoreOnCloneClose(true);
    mainCtx.windowManager.setSkipSpotlightRestoreOnCmsDownloadClose(true);
    mainCtx.windowManager.hideSpotlight();
    mainCtx.windowManager.getMainWindow()?.webContents.send('reset-spotlight');
    mainCtx.windowManager.closeGitCloneWindow();
    mainCtx.windowManager.closeCmsDownloadWindow();
  });

  ipcMain.handle('magicgate-download-cms-content', async (event, params: {
    adminUrl: string;
    instanceName?: string;
    targetDir?: string;
  }) => {
    const config = mainCtx.store.getConfig();
    const basePath = config.magicgate?.instanceSourceCodesPath;
    let targetDir = params.targetDir;
    if (!targetDir && basePath) {
      targetDir = normalizeInstanceCmsPath(basePath, params.instanceName || 'instance');
    }
    const username = config.magicgate?.username;
    const password = config.magicgate?.password;

    if (!targetDir || !targetDir.trim()) {
      const errMsg = 'Není nastavena cílová složka. Zkontrolujte v Nastavení -> Rozšíření -> MagicGate položku "Cesta ke zdrojovým kódům instance".';
      diagnosticsService.logAction({
        type: 'action',
        title: `Stažení CMSinFS zdrojáků (${params.instanceName || 'instance'}) selhalo`,
        details: errMsg,
        status: 'error',
      });
      return { success: false, error: errMsg };
    }

    const sender = event.sender;
    const result = await downloadInstanceCmsContent({
      adminUrl: params.adminUrl,
      targetDir,
      userName: username,
      password,
      instanceName: params.instanceName,
      onProgress: (data) => {
        if (!sender.isDestroyed()) {
          sender.send('magicgate-download-cms-progress', data);
        }
      },
    });

    if (result.success && result.targetPath) {
      diagnosticsService.logAction({
        type: 'action',
        title: `Staženy CMSinFS zdrojáky: ${params.instanceName || 'instance'}`,
        details: `Cíl: ${result.targetPath} (${result.fileCount ?? 0} souborů)`,
        status: 'info',
      });
    } else {
      const errMsg = result.error || 'Neznámá chyba při stahování CMSinFS zdrojáků.';
      diagnosticsService.logAction({
        type: 'action',
        title: `Chyba stahování CMSinFS zdrojáků: ${params.instanceName || 'instance'}`,
        details: errMsg,
        status: 'error',
      });
    }

    return result;
  });

  ipcMain.handle('pause-global-hotkey', () => {
    pauseAllGlobalHotkeys();
  });

  ipcMain.handle('resume-global-hotkey', () => {
    resumeAllGlobalHotkeys();
  });

  ipcMain.handle('get-items', () => {
    return getCombinedItems();
  });

  ipcMain.handle('get-material-icons', () => {
    return mainCtx.store.getMaterialIcons();
  });

  ipcMain.handle('download-material-icons', async () => {
    try {
      const url = 'https://fonts.google.com/metadata/icons?key=material_symbols&incomplete=true';
      const res = await fetch(url);
      if (!res.ok) {
        throw new Error(`Chyba serveru Google Fonts (${res.status} ${res.statusText})`);
      }
      const text = await res.text();
      const clean = text.replace(/^\)]}'\s*/, '');
      const data = JSON.parse(clean);

      if (!Array.isArray(data.icons)) {
        throw new Error('Neplatný formát metadat z Google Fonts');
      }

      function normalizeCategory(rawCat?: string): string {
        if (!rawCat) return 'Ostatní';
        const lower = rawCat.toLowerCase().trim();
        if (lower.includes('action')) return 'Akce';
        if (lower.includes('audio') || lower === 'av' || lower.includes('video')) return 'Zvuk a video';
        if (lower.includes('image') || lower.includes('photo')) return 'Obrázky';
        if (lower.includes('social')) return 'Sociální';
        if (lower.includes('device') || lower.includes('hardware') || lower.includes('android')) return 'Hardware a zařízení';
        if (lower.includes('map') || lower.includes('transit') || lower.includes('travel') || lower.includes('places')) return 'Mapy a cestování';
        if (lower.includes('communicat')) return 'Komunikace';
        if (lower.includes('home') || lower.includes('household')) return 'Domácnost';
        if (lower.includes('business') || lower.includes('payment')) return 'Obchod a finance';
        if (lower.includes('notif') || lower.includes('alert')) return 'Upozornění';
        if (lower.includes('text') || lower.includes('editor')) return 'Text a editor';
        if (lower.includes('file')) return 'Soubory';
        if (lower.includes('privacy') || lower.includes('security')) return 'Bezpečnost';
        if (lower.includes('navigat') || lower.includes('search')) return 'Navigace a hledání';
        if (lower.includes('activit')) return 'Aktivity';
        return 'Ostatní';
      }

      const symbolsOnly = data.icons.filter((item: any) => {
        const unsupported = Array.isArray(item.unsupported_families) ? item.unsupported_families : [];
        return !unsupported.includes('Material Symbols Outlined');
      });

      const iconMap = new Map<string, { name: string; category: string; tags: string[] }>();
      for (const item of symbolsOnly) {
        if (!item.name) continue;
        const name = String(item.name).trim().toLowerCase();
        const rawTags = Array.isArray(item.tags) ? item.tags : [];
        const cleanTags = rawTags
          .map((t: any) => String(t).trim().toLowerCase())
          .filter((t: string) => t.length > 0);

        if (!iconMap.has(name)) {
          iconMap.set(name, {
            name,
            category: normalizeCategory(item.categories?.[0]),
            tags: cleanTags,
          });
        } else {
          const existing = iconMap.get(name)!;
          existing.tags = Array.from(new Set([...existing.tags, ...cleanTags]));
        }
      }

      const simplified = Array.from(iconMap.values());
      mainCtx.store.saveMaterialIcons(simplified);

      const downloadedAt = new Date().toISOString();
      const currentConfig = mainCtx.store.getConfig();
      const updatedConfig = {
        ...currentConfig,
        iconsLastDownloadedAt: downloadedAt,
        iconsCount: simplified.length,
      };
      mainCtx.store.saveConfig(updatedConfig);

      mainCtx.windowManager.getMainWindow()?.webContents.send('config-updated', updatedConfig);
      mainCtx.windowManager.getSettingsWindow()?.webContents.send('config-updated', updatedConfig);
      mainCtx.windowManager.getMagicPlanWindow()?.webContents.send('config-updated', updatedConfig);

      return {
        success: true,
        count: simplified.length,
        downloadedAt,
      };
    } catch (err: any) {
      console.error('[Main] Failed to download material icons:', err);
      return {
        success: false,
        error: err?.message || 'Chyba při stahování ikon z Google Fonts.',
      };
    }
  });

  ipcMain.handle('sync-now', async () => {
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

    return allItems;
  });

  ipcMain.handle('inspect-source', async (_, source: any) => {
    return await mainCtx.syncManager.inspectSource(source);
  });

  ipcMain.handle('select-json-file', async (_event, defaultPath?: string) => {
    const win = mainCtx.windowManager.getSettingsWindow() || mainCtx.windowManager.getMainWindow();
    const resolvedPath = resolveDefaultPath(defaultPath, false);
    const result = await dialog.showOpenDialog(win || (undefined as any), {
      title: 'Vyberte JSON soubor s daty',
      defaultPath: resolvedPath,
      filters: [
        { name: 'JSON soubory (*.json)', extensions: ['json'] },
        { name: 'Všechny soubory', extensions: ['*'] },
      ],
      properties: ['openFile'],
    });

    if (!result.canceled && result.filePaths.length > 0) {
      return result.filePaths[0];
    }
    return null;
  });

  ipcMain.handle('select-xml-file', async (_event, defaultPath?: string) => {
    const win = mainCtx.windowManager.getSettingsWindow() || mainCtx.windowManager.getMainWindow();
    const resolvedPath = resolveDefaultPath(defaultPath, false);
    const result = await dialog.showOpenDialog(win || (undefined as any), {
      title: 'Vyberte MagicGate XML soubor konfigurace',
      defaultPath: resolvedPath,
      filters: [
        { name: 'XML soubory (*.xml)', extensions: ['xml'] },
        { name: 'Všechny soubory', extensions: ['*'] },
      ],
      properties: ['openFile'],
    });

    if (!result.canceled && result.filePaths.length > 0) {
      return result.filePaths[0];
    }
    return null;
  });

  ipcMain.handle('select-directory', async (_event, defaultPath?: string) => {
    const win =
      mainCtx.windowManager.getGitCloneWindow() ||
      mainCtx.windowManager.getSettingsWindow() ||
      mainCtx.windowManager.getMainWindow();
    const resolvedPath = resolveDefaultPath(defaultPath, true);
    const result = await dialog.showOpenDialog(win || (undefined as any), {
      title: 'Vyberte cílovou složku',
      defaultPath: resolvedPath,
      properties: ['openDirectory', 'createDirectory'],
    });

    if (!result.canceled && result.filePaths.length > 0) {
      return result.filePaths[0];
    }
    return null;
  });

  ipcMain.handle('run-git-clone', async (_event, data: { repoUrl: string; targetDir: string; recursive?: boolean }) => {
    const config = mainCtx.store ? mainCtx.store.getConfig() : null;
    if (config?.extensions?.github === false) {
      return {
        success: false,
        targetPath: '',
        error: 'Rozšíření GitHub je v Nastavení vypnuté. Klonování repozitářů není povoleno.',
      };
    }
    const { repoUrl, targetDir, recursive } = data;
    if (!repoUrl || !targetDir) {
      return { success: false, targetPath: '', error: 'Chybí URL repozitáře nebo cílová složka.' };
    }

    if (!/^(https?:\/\/|ssh:\/\/|git@)/i.test(repoUrl.trim())) {
      return { success: false, targetPath: '', error: 'Nepodporovaný protokol Git repozitáře.' };
    }

    const githubToken = getActiveGitHubToken(config?.github);
    const sanitizeOutput = createGitOutputSanitizer(githubToken);

    return new Promise(async (resolve) => {
      const cleanUrl = repoUrl.trim().replace(/\.git$/i, '');
      const parts = cleanUrl.split(/[/\\\\]/);
      const rawRepoName = parts[parts.length - 1] || 'repository';
      const repoName = path.basename(rawRepoName) || 'repository';
      const targetPath = path.join(targetDir, repoName);

      const { env: gitEnv, authArgs } = createGitAuthEnv(repoUrl, githubToken);
      const args = [...authArgs, 'clone', '--', repoUrl.trim(), targetPath];

      let stdout = '';

      const cloneRes = await executeGitProcess(args, {
        cwd: targetDir,
        env: gitEnv,
        onLog: (line) => {
          stdout += line;
        },
        sanitize: sanitizeOutput,
      });

      if (!cloneRes.success) {
        const combinedErr = cloneRes.output || cloneRes.error || 'Příkaz git clone selhal';
        const isAlreadyExists =
          /already exists and is not an empty directory/i.test(combinedErr) ||
          /již existuje a není prázdná/i.test(combinedErr);

        if (isAlreadyExists) {
          const gitmodulesPath = path.join(targetPath, '.gitmodules');
          if (recursive && fs.existsSync(gitmodulesPath)) {
            await executeGitProcess(['submodule', 'sync', '--recursive'], { cwd: targetPath, env: gitEnv, sanitize: sanitizeOutput });
            await executeGitProcess(['submodule', 'update', '--init', '--recursive'], { cwd: targetPath, env: gitEnv, sanitize: sanitizeOutput });
          }
          diagnosticsService.logAction({
            type: 'action',
            title: `Git Clone: Repozitář ${repoName} již existuje`,
            details: targetPath,
            status: 'info',
          });
          resolve({
            success: true,
            targetPath,
            alreadyExists: true,
            output: 'Repozitář již existuje v cílové složce.',
          });
          return;
        }

        diagnosticsService.logAction({
          type: 'error',
          title: `Git Clone selhal: ${repoName}`,
          details: sanitizeOutput(combinedErr),
          status: 'error',
        });
        resolve({
          success: false,
          targetPath,
          error: sanitizeOutput(combinedErr),
        });
        return;
      }

      const gitmodulesPath = path.join(targetPath, '.gitmodules');
      if (recursive && fs.existsSync(gitmodulesPath)) {
        await executeGitProcess(['submodule', 'sync', '--recursive'], {
          cwd: targetPath,
          env: gitEnv,
          onLog: (line) => {
            stdout += `\n[Submoduly] ${line}`;
          },
          sanitize: sanitizeOutput,
        });
        await executeGitProcess(['submodule', 'update', '--init', '--recursive'], {
          cwd: targetPath,
          env: gitEnv,
          onLog: (line) => {
            stdout += `\n[Submoduly] ${line}`;
          },
          sanitize: sanitizeOutput,
        });
      }

      diagnosticsService.logAction({
        type: 'action',
        title: `Git Clone dokončen: ${repoName}`,
        details: targetPath,
        status: 'success',
      });
      resolve({ success: true, targetPath, output: sanitizeOutput(stdout) });
    });
  });
}
