import { app, BrowserWindow, globalShortcut, ipcMain, dialog, shell, clipboard } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import { mainCtx, resolveDefaultPath, stopMainTimersAndServices } from './context';
import {
  detectDefaultVscodePath,
  openPathInVscode,
  openUrlInConfiguredBrowser,
  detectInstalledBrowsers,
  detectDefaultAndroidStudioPath,
  openPathInAndroidStudio,
  isAndroidProjectFolder,
} from './externalTools';
import { AppConfig } from '../../src/types';
import { getMagicGateAutoLoginUrl } from '../magicGate';
import {
  testGitHubConnection,
  startGitHubDeviceFlow,
  pollGitHubDeviceToken,
  fetchGitHubOwners,
  createGitHubRepository,
  type CreateGitHubRepoParams,
} from '../githubService';
import { InstallerService } from '../installerService';
import { diagnosticsService } from '../diagnosticsService';
import { notificationService } from '../notificationService';
import { pasteService } from '../pasteService';
import { windowDragService } from '../windowDragService';
import {
  detectDefaultSsmsPath,
  fetchLocalDatabases,
  getCachedLocalDatabases,
  openQueryInSsms,
} from '../ssmsService';

export function registerSystemAndIdeIpcHandlers(): void {
  ipcMain.handle(
    'execute-action',
    async (
      _event,
      data: {
        action: string;
        location: string;
        settings?: string | null;
        autoPaste?: boolean;
        sourceId?: string;
        skipHide?: boolean;
        preserveSpotlight?: boolean;
      }
    ) => {
      const { action, location, settings, autoPaste, sourceId, skipHide, preserveSpotlight } = data;
      if (!location) return;

      diagnosticsService.logAction({
        type: 'action',
        title: `Provedení akce: ${action || 'open'}`,
        details: `Cíl: ${location}${settings ? ` (${settings})` : ''}`,
        status: 'info',
      });

      try {
        const trimmed = location.trim();
        const isLocalFileExt = /\.(exe|bat|cmd|ps1|msi|lnk|txt|pdf|doc|docx|xls|xlsx|png|jpg|jpeg|webp|gif|zip|json|xml|log)$/i.test(trimmed);
        const isUrl =
          /^https?:\/\//i.test(trimmed) ||
          (!isLocalFileExt && !fs.existsSync(trimmed) && /^(?:[a-zA-Z0-9-]+\.)+[a-zA-Z]{2,}(?:\/.*)?$/i.test(trimmed));

        if (action === 'paste' || action === 'copy') {
          clipboard.writeText(location);
          diagnosticsService.logAction({
            type: 'action',
            title: 'Zkopírováno do schránky',
            details: location,
            status: 'success',
          });
          const truncated = location.length > 80 ? `${location.slice(0, 80)}...` : location;
          notificationService.show({
            type: 'clipboard',
            title: 'Zkopírováno do schránky',
            body: `Text "${truncated}" byl úspěšně zkopírován do schránky.`,
          });
          if (!skipHide && !preserveSpotlight && sourceId !== 'source-manager') {
            mainCtx.windowManager.hideSpotlight();
          }
          if (autoPaste !== undefined ? autoPaste : sourceId === 'snippet' || action === 'paste') {
            const hwnd = mainCtx.windowManager.getMainWindowHandle();
            pasteService.simulatePaste(150, hwnd);
          }
          return;
        }

        if (action === 'open-paint') {
          try {
            const { spawn } = await import('node:child_process');
            const child = spawn('mspaint', [trimmed], { detached: true, stdio: 'ignore' });
            child.unref();
            diagnosticsService.logAction({
              type: 'action',
              title: 'Otevření výstřižku v aplikaci Malování',
              details: trimmed,
              status: 'success',
            });
          } catch (paintErr: any) {
            console.error('[Main] Failed to open in paint:', paintErr);
            diagnosticsService.recordCrash('Chyba při otevírání v Malování', paintErr, { filePath: trimmed });
          }
          if (!skipHide && !preserveSpotlight) {
            mainCtx.windowManager.hideSpotlight();
          }
          return;
        }

        if (action === 'show-in-folder') {
          try {
            shell.showItemInFolder(trimmed);
            diagnosticsService.logAction({
              type: 'action',
              title: 'Zobrazení souboru v Průzkumníku',
              details: trimmed,
              status: 'success',
            });
          } catch (folderErr: any) {
            console.error('[Main] Failed to show item in folder:', folderErr);
          }
          if (!skipHide && !preserveSpotlight) {
            mainCtx.windowManager.hideSpotlight();
          }
          return;
        }

        if (action === 'open' || !action) {
          if (isUrl) {
            let fullUrl = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;

            if (settings === 'magicgate' && mainCtx.store.getConfig().extensions?.magicgate !== false) {
              try {
                const config = mainCtx.store.getConfig();
                const autoLoginUrl = await getMagicGateAutoLoginUrl(fullUrl, config);
                fullUrl = autoLoginUrl;
              } catch (mgErr: any) {
                console.error('[Main] MagicGate login error, falling back to direct URL:', mgErr?.message || mgErr);
                diagnosticsService.recordCrash('MagicGate přihlašovací handshake', mgErr, { url: fullUrl });
              }
            }

            await openUrlInConfiguredBrowser(fullUrl);
            const redactedUrl = fullUrl.replace(/AuthenticationKey=[^&]+/gi, 'AuthenticationKey=[REDACTED]');
            diagnosticsService.logAction({
              type: 'action',
              title: 'Otevření webové adresy v prohlížeči',
              details: redactedUrl,
              status: 'success',
            });
          } else {
            const openErr = await shell.openPath(trimmed);
            if (openErr) {
              console.error(`[Main] openPath error: ${openErr}`);
              if (/^(https?:|mailto:|shell:)/i.test(trimmed)) {
                try {
                  await openUrlInConfiguredBrowser(trimmed);
                  diagnosticsService.logAction({
                    type: 'action',
                    title: 'Otevření cíle přes výchozí protokol',
                    details: trimmed,
                    status: 'success',
                  });
                } catch (extErr) {
                  diagnosticsService.recordCrash('Chyba při otevírání cesty/URL', extErr, { location: trimmed, openErr });
                }
              } else {
                diagnosticsService.recordCrash('Chyba při otevírání cesty na disku', new Error(openErr), { location: trimmed });
              }
            } else {
              diagnosticsService.logAction({
                type: 'action',
                title: 'Otevření souboru nebo složky na disku',
                details: trimmed,
                status: 'success',
              });
            }
          }
        }
      } catch (err) {
        console.error('[Main] Failed to execute action:', err);
        diagnosticsService.recordCrash(`Chyba při provádění akce ${action || 'open'}`, err, { action, location, settings });
      }
    }
  );

  ipcMain.handle('test-github-connection', async (_event, settings) => {
    return await testGitHubConnection(settings);
  });

  ipcMain.handle('github-oauth-start-device-flow', async (_event, params: { clientId: string; apiUrl?: string }) => {
    return await startGitHubDeviceFlow(params);
  });

  ipcMain.handle('github-oauth-poll-token', async (_event, params: { clientId: string; deviceCode: string; apiUrl?: string }) => {
    return await pollGitHubDeviceToken(params);
  });

  ipcMain.handle('github-get-owners', async () => {
    const config = mainCtx.store.getConfig();
    if (!config.extensions?.github) {
      return { ok: false, owners: [], error: 'Rozšíření GitHub je v Nastavení vypnuté.' };
    }
    return await fetchGitHubOwners(config.github);
  });

  ipcMain.handle('github-create-repo', async (_event, params: CreateGitHubRepoParams) => {
    const config = mainCtx.store.getConfig();
    if (!config.extensions?.github) {
      return { ok: false, error: 'Rozšíření GitHub je v Nastavení vypnuté.' };
    }

    const res = await createGitHubRepository(config.github, params);
    if (res.ok && res.repo) {
      diagnosticsService.logAction({
        type: 'action',
        title: `Vytvořen GitHub repozitář: ${res.repo.fullName}`,
        details: `Viditelnost: ${res.repo.private ? 'Private' : 'Public'} | URL: ${res.repo.htmlUrl}`,
        status: 'success',
      });

      if (res.item) {
        try {
          const currentItems = mainCtx.store.getItems();
          const filtered = currentItems.filter((it) => it.id !== res.item!.id && it.location !== res.item!.location);
          const updated = [res.item, ...filtered];
          mainCtx.store.saveItems(updated);
          mainCtx.windowManager.getMainWindow()?.webContents.send('items-updated', updated);
        } catch (err) {
          console.warn('[Main] Failed to inject new GitHub repo into cached items:', err);
        }
      }
    } else {
      diagnosticsService.logAction({
        type: 'error',
        title: `Chyba při vytváření GitHub repozitáře: ${params?.name || ''}`,
        details: res.error || 'Neznámá chyba',
        status: 'error',
      });
    }

    return res;
  });

  ipcMain.handle('source-save-item', async (_event, params: { sourceId: string; item: any; originalIndex?: number }) => {
    return await mainCtx.sourceManagerService.saveSourceItem(params);
  });

  ipcMain.handle('source-delete-item', async (_event, params: { sourceId: string; itemIndex?: number; itemName?: string }) => {
    return await mainCtx.sourceManagerService.deleteSourceItem(params);
  });

  ipcMain.handle('source-delete', async (_event, sourceId: string) => {
    return await mainCtx.sourceManagerService.deleteSource(sourceId);
  });

  ipcMain.handle('source-create', async (_event, source: any) => {
    return await mainCtx.sourceManagerService.createSource(source);
  });

  ipcMain.handle('open-external', async (_event, url: string) => {
    if (url) {
      const fullUrl = /^https?:\/\//i.test(url) ? url : `https://${url}`;
      await openUrlInConfiguredBrowser(fullUrl);
    }
  });

  ipcMain.handle('open-path', async (_event, filePath: string) => {
    if (filePath) {
      await shell.openPath(filePath);
    }
  });

  ipcMain.handle('hide-window', () => {
    mainCtx.windowManager.hideSpotlight();
  });

  ipcMain.handle('open-power-window', () => {
    mainCtx.windowManager.openPowerWindow();
  });

  ipcMain.handle('close-power-window', () => {
    mainCtx.windowManager.closePowerWindow();
  });

  ipcMain.handle('open-update-window', (_event, updateInfo?: any) => {
    mainCtx.windowManager.openUpdateWindow(updateInfo);
  });

  ipcMain.handle('close-update-window', () => {
    mainCtx.windowManager.closeUpdateWindow();
  });

  ipcMain.handle('resize-update-window', (_event, height: number) => {
    mainCtx.windowManager.resizeUpdateWindow(height);
  });

  ipcMain.handle('get-update-window-data', () => {
    return mainCtx.windowManager.getLastUpdateInfo();
  });

  ipcMain.handle('open-release-notes-window', () => {
    mainCtx.windowManager.openReleaseNotesWindow();
  });

  ipcMain.handle('close-release-notes-window', () => {
    mainCtx.windowManager.closeReleaseNotesWindow();
  });

  ipcMain.handle('restart-app', () => {
    mainCtx.windowManager.prepareForQuitOrRestart();
    globalShortcut.unregisterAll();
    app.relaunch();
    app.exit(0);
  });

  ipcMain.handle('quit-app', () => {
    mainCtx.windowManager.prepareForQuitOrRestart();
    globalShortcut.unregisterAll();
    app.quit();
  });

  ipcMain.handle('reset-and-hide-spotlight', () => {
    mainCtx.windowManager.setSkipSpotlightRestoreOnCloneClose(true);
    mainCtx.windowManager.setSkipSpotlightRestoreOnCmsDownloadClose(true);
    mainCtx.windowManager.resetAndHideSpotlight();
  });

  ipcMain.handle('check-update', async () => {
    const res = await mainCtx.updateChecker.checkForUpdates(true);
    const updatedCfg = mainCtx.store.getConfig();
    mainCtx.windowManager.getMainWindow()?.webContents.send('config-updated', updatedCfg);
    mainCtx.windowManager.getSettingsWindow()?.webContents.send('config-updated', updatedCfg);
    diagnosticsService.logAction({
      type: 'action',
      title: res.hasUpdate ? `Kontrola aktualizací: Nalezena nová verze v${res.latestVersion}` : 'Kontrola aktualizací: Aplikace je aktuální',
      details: `Aktuální: v${res.currentVersion}, nejnovější: v${res.latestVersion}`,
      status: res.hasUpdate ? 'success' : 'info',
    });
    return res;
  });

  ipcMain.handle('download-update', async (_event, downloadUrl: string) => {
    diagnosticsService.logAction({
      type: 'action',
      title: 'Stahování aktualizace zahájeno',
      details: downloadUrl,
      status: 'info',
    });
    const pathRes = await mainCtx.updateChecker.downloadUpdate(downloadUrl, (progress) => {
      mainCtx.windowManager.getMainWindow()?.webContents.send('update-download-progress', progress);
      mainCtx.windowManager.getSettingsWindow()?.webContents.send('update-download-progress', progress);
      mainCtx.windowManager.getUpdateWindow()?.webContents.send('update-download-progress', progress);
    });
    diagnosticsService.logAction({
      type: 'action',
      title: 'Aktualizace stažena a připravena k instalaci',
      details: pathRes,
      status: 'success',
    });
    return pathRes;
  });

  ipcMain.handle('install-update', (_event, filePath: string) => {
    diagnosticsService.logAction({
      type: 'action',
      title: 'Spuštěna instalace aktualizace a restart aplikace',
      details: filePath,
      status: 'info',
    });
    mainCtx.updateChecker.installAndRestart(filePath, () => {
      mainCtx.windowManager.prepareForQuitOrRestart();
      stopMainTimersAndServices();
    });
  });

  // Installer IPC handlers
  ipcMain.handle('installer-get-default-path', () => {
    return InstallerService.getDefaultInstallPath();
  });

  ipcMain.handle('installer-browse-folder', async (_event, defaultPath?: string) => {
    const win = BrowserWindow.getFocusedWindow();
    const result = await dialog.showOpenDialog(win || (undefined as any), {
      title: 'Vyberte cílovou složku pro instalaci IADonkey',
      defaultPath: defaultPath || InstallerService.getDefaultInstallPath(),
      properties: ['openDirectory', 'createDirectory'],
    });
    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }
    return result.filePaths[0];
  });

  ipcMain.handle('installer-perform-install', async (event, options) => {
    return await InstallerService.performInstall(options, (progress) => {
      if (!event.sender.isDestroyed()) {
        event.sender.send('installer-progress', progress);
      }
    });
  });

  ipcMain.handle('installer-launch-and-finish', (_event, targetDir: string, runNow: boolean) => {
    if (runNow) {
      InstallerService.launchInstalledAppAndExit(targetDir);
    } else {
      app.exit(0);
    }
  });

  ipcMain.handle('installer-perform-uninstall', () => {
    InstallerService.performUninstall();
  });

  ipcMain.handle('minimize-window', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    win?.minimize();
  });

  ipcMain.handle('maximize-window', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) return false;
    return windowDragService.handleMaximizeToggle(win);
  });

  ipcMain.handle('is-window-maximized', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    return win ? win.isMaximized() : false;
  });

  ipcMain.handle('close-window', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    win?.close();
  });

  // VS Code integration handlers
  ipcMain.handle('open-in-vscode', async (_event, folderPath: string) => {
    if (!folderPath) {
      return { success: false, error: 'Chybí cesta ke složce.' };
    }
    return await openPathInVscode(folderPath);
  });

  ipcMain.handle('select-vscode-path', async (_event, defaultPath?: string) => {
    const win = mainCtx.windowManager.getSettingsWindow() || mainCtx.windowManager.getMainWindow();
    const resolvedPath = resolveDefaultPath(defaultPath, false);
    const result = await dialog.showOpenDialog(win || (undefined as any), {
      title: 'Vyberte spustitelný soubor VS Code (Code.exe)',
      defaultPath: resolvedPath,
      properties: ['openFile'],
      filters: [
        { name: 'Spustitelné soubory (*.exe, *.cmd)', extensions: ['exe', 'cmd'] },
        { name: 'Všechny soubory', extensions: ['*'] },
      ],
    });
    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }
    return result.filePaths[0];
  });

  ipcMain.handle('detect-vscode-path', () => {
    return detectDefaultVscodePath();
  });

  ipcMain.handle('select-browser-path', async (_event, defaultPath?: string) => {
    const win = mainCtx.windowManager.getSettingsWindow() || mainCtx.windowManager.getMainWindow();
    const resolvedPath = resolveDefaultPath(defaultPath, false);
    const result = await dialog.showOpenDialog(win || (undefined as any), {
      title: 'Vyberte spustitelný soubor webového prohlížeče (*.exe)',
      defaultPath: resolvedPath,
      properties: ['openFile'],
      filters: [
        { name: 'Spustitelný soubor prohlížeče (*.exe)', extensions: ['exe'] },
        { name: 'Všechny soubory', extensions: ['*'] },
      ],
    });
    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }
    return result.filePaths[0];
  });

  ipcMain.handle('detect-browsers', () => {
    return detectInstalledBrowsers();
  });

  ipcMain.handle('open-in-android-studio', async (_event, folderPath: string) => {
    if (!folderPath) {
      return { success: false, error: 'Chybí cesta ke složce.' };
    }
    return await openPathInAndroidStudio(folderPath);
  });

  ipcMain.handle('select-android-studio-path', async (_event, defaultPath?: string) => {
    const win = mainCtx.windowManager.getSettingsWindow() || mainCtx.windowManager.getMainWindow();
    const resolvedPath = resolveDefaultPath(defaultPath, false);
    const result = await dialog.showOpenDialog(win || (undefined as any), {
      title: 'Vyberte spustitelný soubor Android Studio (studio64.exe)',
      defaultPath: resolvedPath,
      properties: ['openFile'],
      filters: [
        { name: 'Spustitelné soubory (*.exe, *.bat, *.cmd)', extensions: ['exe', 'bat', 'cmd'] },
        { name: 'Všechny soubory', extensions: ['*'] },
      ],
    });
    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }
    return result.filePaths[0];
  });

  ipcMain.handle('detect-android-studio-path', () => {
    return detectDefaultAndroidStudioPath();
  });

  ipcMain.handle('is-android-project', (_event, folderPath: string) => {
    return isAndroidProjectFolder(folderPath);
  });

  ipcMain.handle('select-ssms-path', async (_event, defaultPath?: string) => {
    const win = mainCtx.windowManager.getSettingsWindow() || mainCtx.windowManager.getMainWindow();
    const resolvedPath = resolveDefaultPath(defaultPath, false);
    const result = await dialog.showOpenDialog(win || (undefined as any), {
      title: 'Vyberte spustitelný soubor SQL Server Management Studio (Ssms.exe)',
      defaultPath: resolvedPath,
      properties: ['openFile'],
      filters: [
        { name: 'Spustitelný soubor SSMS (Ssms.exe)', extensions: ['exe'] },
        { name: 'Všechny soubory', extensions: ['*'] },
      ],
    });
    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }
    return result.filePaths[0];
  });

  ipcMain.handle('detect-ssms-path', () => {
    return detectDefaultSsmsPath();
  });

  ipcMain.handle('ssms-get-local-databases', async (_event, params?: { server?: string; forceRefresh?: boolean }) => {
    const config = mainCtx.store.getConfig();
    if (!config.extensions?.ssms || !config.ssms?.path?.trim()) {
      return { ok: false, databases: [], error: 'SSMS není aktivní' };
    }
    const targetServer = (params?.server || config.ssms?.localServer || 'localhost').trim();
    const force = Boolean(params?.forceRefresh);
    if (!force) {
      const cached = getCachedLocalDatabases(targetServer);
      if (cached.isFresh) {
        return { ok: true, databases: cached.databases };
      }
      if (cached.databases.length > 0) {
        fetchLocalDatabases(targetServer, true).catch(() => {});
        return { ok: true, databases: cached.databases };
      }
    }
    return await fetchLocalDatabases(targetServer, force);
  });

  ipcMain.handle(
    'ssms-open-query',
    async (
      _event,
      params: {
        server?: string;
        dbServer?: string;
        database: string;
        dbHost?: string;
        serverName?: string;
        instanceName?: string;
        isLocal?: boolean;
      }
    ) => {
      const config = mainCtx.store.getConfig();
      const effectiveServer = (params.dbServer || params.server || '').trim();
      const result = await openQueryInSsms(
        {
          ...params,
          dbServer: effectiveServer,
        },
        config
      );
      if (result.success && params.database) {
        const dbKey = params.database.trim();
        const prevRecent = Array.isArray(config.ssms?.recentDatabases)
          ? config.ssms!.recentDatabases!
          : [];
        const updatedRecent = [
          dbKey,
          ...prevRecent.filter((d) => d.toLowerCase() !== dbKey.toLowerCase()),
        ].slice(0, 15);
        const updatedConfig: AppConfig = {
          ...config,
          ssms: {
            ...config.ssms,
            recentDatabases: updatedRecent,
          },
        };
        mainCtx.store.saveConfig(updatedConfig);
        const freshCfg = mainCtx.store.getConfig();
        mainCtx.windowManager.getMainWindow()?.webContents.send('config-updated', freshCfg);
        mainCtx.windowManager.getSettingsWindow()?.webContents.send('config-updated', freshCfg);
      }
      return result;
    }
  );

  ipcMain.handle('get-existing-cloned-repos', (_event, baseDir?: string) => {
    const config = mainCtx.store.getConfig();
    const targetDir = baseDir?.trim() || config.github?.defaultCloneDir?.trim();
    if (!targetDir || !fs.existsSync(targetDir)) {
      return { repos: [], instanceSubRepos: {} };
    }
    try {
      const repoNames = new Set<string>();
      const instanceSubRepos: Record<string, Array<{ name: string; path: string }>> = {};

      const entries = fs.readdirSync(targetDir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isDirectory()) {
          const subPath = path.join(targetDir, entry.name);
          try {
            const subEntries = fs.readdirSync(subPath);
            if (subEntries.length > 0) {
              repoNames.add(entry.name.toLowerCase());
            }
          } catch {}
        }
      }

      const mgDir = path.join(targetDir, 'magicgate');
      if (fs.existsSync(mgDir)) {
        try {
          const mgStat = fs.statSync(mgDir);
          if (mgStat.isDirectory()) {
            const mgEntries = fs.readdirSync(mgDir, { withFileTypes: true });
            for (const mgEntry of mgEntries) {
              if (mgEntry.isDirectory()) {
                const mgSubPath = path.join(mgDir, mgEntry.name);
                try {
                  const subEntries = fs.readdirSync(mgSubPath);
                  if (subEntries.length > 0) {
                    const instKey = mgEntry.name.toLowerCase();
                    repoNames.add(`magicgate/${instKey}`);

                    const subList: Array<{ name: string; path: string }> = [];

                    const reposJsonPath = path.join(mgSubPath, 'repos.json');
                    if (fs.existsSync(reposJsonPath)) {
                      try {
                        const parsed = JSON.parse(fs.readFileSync(reposJsonPath, 'utf8'));
                        if (Array.isArray(parsed)) {
                          for (const r of parsed) {
                            if (r.targetSubdir) {
                              const sPath = path.join(mgSubPath, r.targetSubdir);
                              if (fs.existsSync(sPath) && fs.statSync(sPath).isDirectory()) {
                                subList.push({ name: r.targetSubdir, path: sPath });
                              }
                            }
                          }
                        }
                      } catch {}
                    }

                    if (subList.length === 0) {
                      const childEntries = fs.readdirSync(mgSubPath, { withFileTypes: true });
                      for (const child of childEntries) {
                        if (child.isDirectory() && !child.name.startsWith('.') && child.name !== 'node_modules') {
                          const childPath = path.join(mgSubPath, child.name);
                          const gitPath = path.join(childPath, '.git');
                          if (fs.existsSync(gitPath)) {
                            subList.push({ name: child.name, path: childPath });
                          }
                        }
                      }
                    }

                    if (subList.length > 0) {
                      instanceSubRepos[instKey] = subList;
                    }
                  }
                } catch {}
              }
            }
          }
        } catch {}
      }

      return {
        repos: Array.from(repoNames),
        instanceSubRepos,
      };
    } catch (err) {
      console.warn('[Main] Error reading existing cloned repos:', err);
      return { repos: [], instanceSubRepos: {} };
    }
  });

  ipcMain.handle('get-splash-status', () => {
    return mainCtx.windowManager ? mainCtx.windowManager.getLastSplashStatus() : { percent: 15, text: 'Inicializace aplikace...' };
  });

  ipcMain.handle('show-splash-screen', async () => {
    if (!mainCtx.windowManager) return;
    const version = app.getVersion() || '2.0.0';
    mainCtx.windowManager.createSplashWindow(version);
    await mainCtx.windowManager.whenSplashReady();

    const steps = [
      { percent: 15, text: 'Inicializace aplikace...' },
      { percent: 35, text: 'Načítání konfigurace a modulů...' },
      { percent: 60, text: 'Příprava vyhledávacího indexu...' },
      { percent: 85, text: 'Ověřování datových zdrojů...' },
      { percent: 100, text: 'Připraveno ke spuštění!' },
    ];
    for (const step of steps) {
      mainCtx.windowManager.updateSplashStatus(step.percent, step.text);
      await new Promise((r) => setTimeout(r, 600));
    }
    await new Promise((r) => setTimeout(r, 500));
    await mainCtx.windowManager.closeSplashWindow(200);
  });
}
