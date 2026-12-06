import { BrowserWindow, ipcMain, dialog, shell, clipboard, screen, nativeImage } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import { mainCtx } from './context';
import {
  pickScreenColorNative,
  startQuickCapProcess,
  getQuickCapInitData,
  setQuickCapInitData,
  getCapturedScreenState,
  clearCapturedScreenState,
  resetQuickCapPreservedSpotlight,
  writeNativeImageToClipboard,
  getQuickCapSaveDirectory,
  startScreenRulerProcess,
  getScreenRulerInitData,
  clearScreenRulerInitData,
} from './donkeyTools';
import { ActionLogEntry } from '../../src/types';
import { diagnosticsService } from '../diagnosticsService';
import { notificationService } from '../notificationService';
import { easyClipService } from '../easyClipService';
import { pasteService } from '../pasteService';
import { feedbackService } from '../feedbackService';
import { feedbackNotificationService } from '../feedbackNotificationService';

export function registerToolsAndFeedbackIpcHandlers(): void {
  ipcMain.handle('pick-screen-color', async (_event, options?: { noClipboard?: boolean; noSpotlight?: boolean }) => {
    try {
      return await pickScreenColorNative(false, options);
    } catch (err) {
      console.error('[Main] Error handling pick-screen-color IPC:', err);
      return null;
    }
  });

  // Diagnostics & Action Log IPC
  ipcMain.handle('get-action-logs', () => {
    return diagnosticsService.getActionLogs();
  });

  ipcMain.handle('clear-action-logs', () => {
    diagnosticsService.clearActionLogs();
  });

  ipcMain.handle('get-crash-logs', () => {
    return diagnosticsService.getCrashLogs();
  });

  ipcMain.handle('open-crash-log-folder', async () => {
    await diagnosticsService.openCrashLogFolder();
  });

  ipcMain.handle('clear-crash-logs', () => {
    diagnosticsService.clearCrashLogs();
  });

  ipcMain.handle('log-action', (_event, entry: Omit<ActionLogEntry, 'id' | 'timestamp'> & { timestamp?: string }) => {
    diagnosticsService.logAction(entry);
  });

  ipcMain.handle('export-crash-report', async (_event, fileName: string) => {
    return await diagnosticsService.exportCrashReport(fileName);
  });

  ipcMain.handle('record-crash', (_event, action: string, error: any, context?: any) => {
    return diagnosticsService.recordCrash(action, error, context);
  });

  ipcMain.handle('simulate-test-crash', () => {
    return diagnosticsService.recordCrash(
      'Simulovaný pád z vývojářského režimu (Test exception)',
      new Error('Testovací chyba vyvolaná vývojářem pro ověření generování a struktury crashlogu.'),
      { trigger: 'developer_tab_manual_test', environment: process.env.NODE_ENV || 'production' }
    );
  });

  ipcMain.handle('open-dev-tools', () => {
    const win = mainCtx.windowManager.getMainWindow();
    if (win) {
      if (win.webContents.isDevToolsOpened()) {
        win.webContents.closeDevTools();
      } else {
        win.webContents.openDevTools({ mode: 'detach' });
      }
    }
  });

  let currentTuneColorSource: 'spotlight' | 'palette' | 'dev' = 'spotlight';
  let currentTuneColorSlot: number | undefined = undefined;

  ipcMain.handle('open-tune-color-window', (_event, params: { initialColor: string; source?: 'spotlight' | 'palette' | 'dev'; slotIndex?: number }) => {
    currentTuneColorSource = params.source || 'spotlight';
    currentTuneColorSlot = params.slotIndex;
    mainCtx.windowManager.openTuneColorWindow(params);
  });

  ipcMain.handle('save-tune-color', (_event, color: string) => {
    const windowManager = mainCtx.windowManager;
    if (currentTuneColorSource === 'palette') {
      const barWin = windowManager.getPaletteBarWindow();
      if (barWin && !barWin.isDestroyed()) {
        barWin.webContents.send('tune-color-applied', { color, slotIndex: currentTuneColorSlot });
      }
      const detailWin = windowManager.getPaletteDetailWindow();
      if (detailWin && !detailWin.isDestroyed()) {
        detailWin.webContents.send('tune-color-applied', { color, slotIndex: currentTuneColorSlot });
      }
      windowManager.closeTuneColorWindow();
      return;
    }

    const win = windowManager.getMainWindow();
    if (win && !win.isDestroyed()) {
      win.webContents.send('tune-color-applied', { color });
    }
    const barWin = windowManager.getPaletteBarWindow();
    if (barWin && !barWin.isDestroyed()) {
      barWin.webContents.send('tune-color-applied', { color, slotIndex: currentTuneColorSlot });
    }
    const detailWin = windowManager.getPaletteDetailWindow();
    if (detailWin && !detailWin.isDestroyed()) {
      detailWin.webContents.send('tune-color-applied', { color, slotIndex: currentTuneColorSlot });
    }
    windowManager.closeTuneColorWindow();
    windowManager.showSpotlight();
  });

  ipcMain.handle('close-tune-color-window', () => {
    mainCtx.windowManager.closeTuneColorWindow();
    if (currentTuneColorSource === 'spotlight') {
      mainCtx.windowManager.resetAndHideSpotlight();
    }
  });

  // PaletteMaster IPC Handlers
  ipcMain.handle('get-palettes', () => {
    return mainCtx.store.getConfig().colorPalettes || [];
  });

  ipcMain.handle('save-palette', (_event, palette: any) => {
    const cfg = mainCtx.store.getConfig();
    const existing = cfg.colorPalettes || [];
    const idx = existing.findIndex((p: any) => p.id === palette.id);
    let updated: any[];
    if (idx >= 0) {
      updated = [...existing];
      updated[idx] = { ...palette, updatedAt: Date.now() };
    } else {
      updated = [
        ...existing,
        {
          ...palette,
          createdAt: palette.createdAt || Date.now(),
          updatedAt: Date.now(),
        },
      ];
    }
    const newConfig = { ...cfg, colorPalettes: updated };
    mainCtx.store.saveConfig(newConfig);
    BrowserWindow.getAllWindows().forEach((win) => {
      if (!win.isDestroyed()) {
        win.webContents.send('palettes-updated', updated);
      }
    });
    return updated;
  });

  ipcMain.handle('delete-palette', (_event, paletteId: string) => {
    const cfg = mainCtx.store.getConfig();
    const existing = cfg.colorPalettes || [];
    const updated = existing.filter((p: any) => p.id !== paletteId);
    const newConfig = { ...cfg, colorPalettes: updated };
    mainCtx.store.saveConfig(newConfig);
    BrowserWindow.getAllWindows().forEach((win) => {
      if (!win.isDestroyed()) {
        win.webContents.send('palettes-updated', updated);
      }
    });
    return updated;
  });

  ipcMain.handle(
    'open-palette-bar',
    (_event, params: { paletteId: string; paletteName: string; slotIndex?: number; autoPick?: boolean }) => {
      mainCtx.windowManager.hideSpotlight();
      mainCtx.windowManager.closePaletteDetailWindow();
      mainCtx.windowManager.openPaletteBarWindow(params.paletteId, params.paletteName, params.slotIndex, params.autoPick);
    }
  );

  ipcMain.handle('close-palette-bar', () => {
    mainCtx.windowManager.closePaletteBarWindow();
  });

  ipcMain.handle('open-palette-detail', (_event, params: { paletteId: string }) => {
    mainCtx.windowManager.closePaletteBarWindow();
    mainCtx.windowManager.openPaletteDetailWindow(params.paletteId);
  });

  ipcMain.handle('close-palette-detail', () => {
    mainCtx.windowManager.closePaletteDetailWindow();
  });

  // QuickCap (dříve FastSnap) IPC Handlers
  const handleQuickCapStart = async () => {
    await startQuickCapProcess();
  };
  ipcMain.handle('quickcap-start', handleQuickCapStart);
  ipcMain.handle('fastsnap-start', handleQuickCapStart);

  const handleQuickCapGetInitData = () => {
    return getQuickCapInitData();
  };
  ipcMain.handle('quickcap-get-init-data', handleQuickCapGetInitData);
  ipcMain.handle('fastsnap-get-init-data', handleQuickCapGetInitData);

  const handleQuickCapCancel = () => {
    resetQuickCapPreservedSpotlight();
    mainCtx.windowManager.closeSnipperWindow();
    clearCapturedScreenState();
  };
  ipcMain.handle('quickcap-cancel', handleQuickCapCancel);
  ipcMain.handle('fastsnap-cancel', handleQuickCapCancel);

  const handleQuickCapFinishCrop = async (
    _event: any,
    cropArea: { x: number; y: number; width: number; height: number; windowWidth?: number; windowHeight?: number }
  ) => {
    try {
      resetQuickCapPreservedSpotlight();
      mainCtx.windowManager.closeSnipperWindow();

      const { image: currentCapturedScreenImage, bounds: currentCapturedBounds } = getCapturedScreenState();
      if (!currentCapturedScreenImage) {
        throw new Error('Snímek obrazovky není k dispozici pro ořez.');
      }

      const imgSize = currentCapturedScreenImage.getSize();
      const winW = cropArea.windowWidth || currentCapturedBounds?.width || imgSize.width;
      const winH = cropArea.windowHeight || currentCapturedBounds?.height || imgSize.height;

      const scaleX = imgSize.width / winW;
      const scaleY = imgSize.height / winH;

      const cropRect = {
        x: Math.max(0, Math.min(imgSize.width - 1, Math.round(cropArea.x * scaleX))),
        y: Math.max(0, Math.min(imgSize.height - 1, Math.round(cropArea.y * scaleY))),
        width: Math.max(1, Math.min(imgSize.width - Math.round(cropArea.x * scaleX), Math.round(cropArea.width * scaleX))),
        height: Math.max(1, Math.min(imgSize.height - Math.round(cropArea.y * scaleY), Math.round(cropArea.height * scaleY))),
      };

      const croppedImage = currentCapturedScreenImage.crop(cropRect);
      clearCapturedScreenState();

      await writeNativeImageToClipboard(croppedImage);

      const saveDir = getQuickCapSaveDirectory();
      if (!fs.existsSync(saveDir)) {
        fs.mkdirSync(saveDir, { recursive: true });
      }

      const now = new Date();
      const pad = (n: number) => n.toString().padStart(2, '0');
      const timeStr = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}_${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`;
      let fileName = `QuickCap_${timeStr}.png`;
      let filePath = path.join(saveDir, fileName);

      let counter = 1;
      while (fs.existsSync(filePath)) {
        fileName = `QuickCap_${timeStr}_${counter}.png`;
        filePath = path.join(saveDir, fileName);
        counter++;
      }

      fs.writeFileSync(filePath, croppedImage.toPNG());
      const dataUrl = croppedImage.toDataURL();

      diagnosticsService.logAction({
        type: 'action',
        title: `QuickCap výstřižek uložen: ${fileName}`,
        details: `Rozměry: ${cropArea.width}×${cropArea.height} px (fyzicky ${cropRect.width}×${cropRect.height} px), zkopírováno do schránky a uloženo do: ${filePath}`,
        status: 'success',
      });

      notificationService.show({
        type: 'quickCap',
        title: 'QuickCap – Výstřižek uložen',
        body: `Snímek ${fileName} byl zkopírován do schránky. Kliknutím otevřete ve složce.`,
        onClick: () => {
          shell.showItemInFolder(filePath);
        },
      });

      if (mainCtx.windowManager) {
        mainCtx.windowManager.showSpotlight();
        const win = mainCtx.windowManager.getMainWindow();
        if (win && !win.isDestroyed()) {
          win.webContents.send('quickcap-captured-global', {
            filePath,
            fileName,
            dataUrl,
            width: cropRect.width,
            height: cropRect.height,
          });
        }
      }

      return { success: true, filePath };
    } catch (err: any) {
      console.error('[Main] quickcap-finish-crop error:', err);
      diagnosticsService.recordCrash('Uložení výstřižku QuickCap', err, { cropArea });
      diagnosticsService.logAction({
        type: 'error',
        title: 'Chyba při ukládání výstřižku QuickCap',
        details: err?.message || String(err),
        status: 'error',
      });
      return { success: false, error: err?.message || String(err) };
    }
  };
  ipcMain.handle('quickcap-finish-crop', handleQuickCapFinishCrop);
  ipcMain.handle('fastsnap-finish-crop', handleQuickCapFinishCrop);

  ipcMain.handle('quickcap-open-editor', async (_event: any, filePath: string) => {
    try {
      if (!filePath || !fs.existsSync(filePath)) {
        throw new Error('Soubor výstřižku nebyl nalezen.');
      }
      if (mainCtx.windowManager) {
        mainCtx.windowManager.hideSpotlight();
      }
      const img = nativeImage.createFromPath(filePath);
      if (!img || img.isEmpty()) {
        throw new Error('Nepodařilo se načíst obrázek výstřižku pro úpravu.');
      }
      const size = img.getSize();
      const dataUrl = img.toDataURL();
      const cursorPoint = screen.getCursorScreenPoint();
      const activeDisplay = screen.getDisplayNearestPoint(cursorPoint) || screen.getPrimaryDisplay();
      const bounds = activeDisplay.bounds;
      const scaleFactor = activeDisplay.scaleFactor || 1;

      setQuickCapInitData({
        screenshotUrl: dataUrl,
        width: size.width,
        height: size.height,
        scaleFactor,
        mode: 'edit',
        editFilePath: filePath,
      });

      mainCtx.windowManager.createSnipperWindow(bounds, dataUrl, scaleFactor, 'edit', filePath, size.width, size.height);
      diagnosticsService.logAction({
        type: 'window',
        title: `Otevřen editor výstřižku QuickCap: ${path.basename(filePath)}`,
        details: `Rozměry: ${size.width}×${size.height} px (${filePath})`,
        status: 'info',
      });
      return { success: true };
    } catch (err: any) {
      console.error('[Main] quickcap-open-editor error:', err);
      diagnosticsService.recordCrash('Otevření editoru výstřižku QuickCap', err, { filePath });
      return { success: false, error: err?.message || String(err) };
    }
  });

  ipcMain.handle('quickcap-save-edited', async (_event: any, payload: { filePath: string; dataUrl: string }) => {
    try {
      mainCtx.windowManager.closeSnipperWindow();
      setQuickCapInitData(null);

      const { filePath, dataUrl } = payload || {};
      if (!filePath || !dataUrl) {
        throw new Error('Chybí cesta k souboru nebo obrazová data.');
      }

      const editedImg = nativeImage.createFromDataURL(dataUrl);
      if (!editedImg || editedImg.isEmpty()) {
        throw new Error('Nepodařilo se zpracovat upravený obrázek.');
      }

      const pngBuf = editedImg.toPNG();

      const dir = path.dirname(filePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      fs.writeFileSync(filePath, pngBuf);

      if (easyClipService) {
        easyClipService.replaceLatestImage(editedImg, pngBuf, filePath);
      }

      await writeNativeImageToClipboard(editedImg);

      const fileName = path.basename(filePath);
      const size = editedImg.getSize();

      diagnosticsService.logAction({
        type: 'action',
        title: `QuickCap výstřižek upraven a uložen: ${fileName}`,
        details: `Rozměry: ${size.width}×${size.height} px, aktualizováno ve schránce i v souboru: ${filePath}`,
        status: 'success',
      });

      notificationService.show({
        type: 'quickCap',
        title: 'QuickCap – Výstřižek upraven',
        body: `Upravený snímek ${fileName} byl uložen do schránky i do složky.`,
        onClick: () => {
          shell.showItemInFolder(filePath);
        },
      });

      return { success: true, filePath };
    } catch (err: any) {
      console.error('[Main] quickcap-save-edited error:', err);
      diagnosticsService.recordCrash('Uložení upraveného výstřižku QuickCap', err);
      return { success: false, error: err?.message || String(err) };
    }
  });

  const handleQuickCapGetRecent = async () => {
    try {
      const saveDir = getQuickCapSaveDirectory();
      if (!fs.existsSync(saveDir)) {
        return [];
      }
      const files = fs.readdirSync(saveDir);
      const imageFiles: Array<{ name: string; path: string; createdAt: number; size: number }> = [];

      for (const file of files) {
        if (/\.(png|jpg|jpeg|webp)$/i.test(file)) {
          const fullPath = path.join(saveDir, file);
          try {
            const stat = fs.statSync(fullPath);
            imageFiles.push({
              name: file,
              path: fullPath,
              createdAt: stat.mtimeMs,
              size: stat.size,
            });
          } catch {}
        }
      }

      imageFiles.sort((a, b) => b.createdAt - a.createdAt);
      const recent10 = imageFiles.slice(0, 10);

      const itemsWithThumbnails = recent10.map((item) => {
        try {
          const img = nativeImage.createFromPath(item.path);
          const size = img.getSize();
          const thumb = img.resize({ height: 120 });
          return {
            ...item,
            width: size.width,
            height: size.height,
            dataUrl: thumb.toDataURL(),
          };
        } catch {
          return item;
        }
      });

      return itemsWithThumbnails;
    } catch (err) {
      console.error('[Main] quickcap-get-recent error:', err);
      return [];
    }
  };
  ipcMain.handle('quickcap-get-recent', handleQuickCapGetRecent);
  ipcMain.handle('fastsnap-get-recent', handleQuickCapGetRecent);

  const handleQuickCapCopyToClipboard = async (_event: any, filePath: string) => {
    try {
      if (!fs.existsSync(filePath)) {
        return { success: false, error: 'Soubor neexistuje' };
      }
      const img = nativeImage.createFromPath(filePath);
      await writeNativeImageToClipboard(img);
      const baseName = path.basename(filePath);
      diagnosticsService.logAction({
        type: 'action',
        title: 'Výstřižek zkopírován do schránky',
        details: baseName,
        status: 'success',
      });
      notificationService.show({
        type: 'clipboard',
        title: 'Zkopírováno do schránky',
        body: `Snímek "${baseName}" byl úspěšně zkopírován do schránky.`,
      });
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err?.message || String(err) };
    }
  };
  ipcMain.handle('quickcap-copy-to-clipboard', handleQuickCapCopyToClipboard);
  ipcMain.handle('fastsnap-copy-to-clipboard', handleQuickCapCopyToClipboard);

  const handleQuickCapDelete = async (_event: any, filePath: string) => {
    try {
      if (!filePath) return { success: false, error: 'Chybí cesta k souboru.' };
      const saveDir = path.resolve(getQuickCapSaveDirectory());
      const resolvedPath = path.resolve(filePath);
      if (
        !resolvedPath.startsWith(saveDir + path.sep) ||
        !/\.(png|jpg|jpeg|webp)$/i.test(resolvedPath)
      ) {
        return { success: false, error: 'Nepovolená cesta k souboru.' };
      }
      if (fs.existsSync(resolvedPath)) {
        fs.unlinkSync(resolvedPath);
        diagnosticsService.logAction({
          type: 'action',
          title: 'Výstřižek smazán',
          details: path.basename(resolvedPath),
          status: 'info',
        });
      }
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err?.message || String(err) };
    }
  };
  ipcMain.handle('quickcap-delete', handleQuickCapDelete);
  ipcMain.handle('fastsnap-delete', handleQuickCapDelete);

  const handleQuickCapShowInFolder = (_event: any, filePath: string) => {
    if (fs.existsSync(filePath)) {
      shell.showItemInFolder(filePath);
    } else {
      const dir = getQuickCapSaveDirectory();
      if (fs.existsSync(dir)) {
        shell.openPath(dir);
      }
    }
  };
  ipcMain.handle('quickcap-show-in-folder', handleQuickCapShowInFolder);
  ipcMain.handle('fastsnap-show-in-folder', handleQuickCapShowInFolder);

  const handleQuickCapChooseFolder = async () => {
    const res = await dialog.showOpenDialog({
      title: 'Vyberte složku pro ukládání výstřižků QuickCap',
      defaultPath: getQuickCapSaveDirectory(),
      properties: ['openDirectory', 'createDirectory'],
    });
    if (!res.canceled && res.filePaths.length > 0) {
      return res.filePaths[0];
    }
    return null;
  };
  ipcMain.handle('quickcap-choose-folder', handleQuickCapChooseFolder);
  ipcMain.handle('fastsnap-choose-folder', handleQuickCapChooseFolder);

  // ScreenRuler IPC Handlers
  ipcMain.handle('screenruler-start', async () => {
    await startScreenRulerProcess();
  });

  ipcMain.handle('screenruler-get-init-data', () => {
    return getScreenRulerInitData();
  });

  ipcMain.handle('screenruler-close', () => {
    mainCtx.windowManager.closeScreenRulerWindow();
    clearScreenRulerInitData();
  });

  ipcMain.handle('screenruler-copy', (_event, text: string) => {
    clipboard.writeText(text);
    diagnosticsService.logAction({
      type: 'action',
      title: 'ScreenRuler – Rozměry zkopírovány',
      details: text,
      status: 'success',
    });
    notificationService.show({
      type: 'clipboard',
      title: 'Zkopírováno do schránky',
      body: `Rozměry "${text}" byly úspěšně zkopírovány do schránky.`,
    });
  });

  ipcMain.handle('copy-to-clipboard', (_event, text: string, options?: { title?: string; body?: string }) => {
    clipboard.writeText(text);
    const title = options?.title || 'Zkopírováno do schránky';
    diagnosticsService.logAction({
      type: 'action',
      title,
      details: text,
      status: 'success',
    });
    const truncated = text.length > 80 ? `${text.slice(0, 80)}...` : text;
    const body = options?.body || `Hodnota "${truncated}" byla zkopírována do schránky.`;
    notificationService.show({
      type: 'clipboard',
      title,
      body,
    });
    return true;
  });

  // EasyClip IPC Handlers
  ipcMain.handle('easyclip-get-items', () => {
    return easyClipService.getItems();
  });

  ipcMain.handle('easyclip-copy-item', async (_event, id: string, paste: boolean = true) => {
    const success = await easyClipService.copyItem(id);
    if (success) {
      diagnosticsService.logAction({
        type: 'action',
        title: `EasyClip: ${paste ? 'Vložena' : 'Zkopírována'} položka ze schránky`,
        details: `ID: ${id}`,
        status: 'success',
      });
      mainCtx.windowManager.hideSpotlight();
      if (paste) {
        const hwnd = mainCtx.windowManager.getMainWindowHandle();
        pasteService.simulatePaste(150, hwnd);
      }
    }
    return success;
  });

  ipcMain.handle('easyclip-copy-multiple', async (_event, ids: string[], paste: boolean = true, separator: string = '\n') => {
    const success = await easyClipService.copyMultipleItems(ids, separator);
    if (success) {
      diagnosticsService.logAction({
        type: 'action',
        title: `EasyClip: ${paste ? 'Vloženo' : 'Zkopírováno'} více položek (${ids.length})`,
        status: 'success',
      });
      mainCtx.windowManager.hideSpotlight();
      if (paste) {
        const hwnd = mainCtx.windowManager.getMainWindowHandle();
        pasteService.simulatePaste(150, hwnd);
      }
    }
    return success;
  });

  ipcMain.handle('easyclip-delete-item', (_event, id: string) => {
    const res = easyClipService.deleteItem(id);
    if (res) {
      diagnosticsService.logAction({
        type: 'action',
        title: 'EasyClip: Smazána položka z historie',
        details: `ID: ${id}`,
        status: 'info',
      });
    }
    return res;
  });

  ipcMain.handle('easyclip-delete-multiple', (_event, ids: string[]) => {
    const res = easyClipService.deleteMultipleItems(ids);
    if (res) {
      diagnosticsService.logAction({
        type: 'action',
        title: `EasyClip: Smazáno ${ids.length} položek z historie`,
        status: 'info',
      });
    }
    return res;
  });

  ipcMain.handle('easyclip-clear-history', () => {
    easyClipService.clearHistory();
    diagnosticsService.logAction({
      type: 'action',
      title: 'EasyClip: Vyčištěna celá historie schránky',
      status: 'info',
    });
    return true;
  });

  ipcMain.handle('easyclip-open', () => {
    mainCtx.windowManager.showSpotlightWithMode('easyclip');
  });

  // MagicPlan IPC Handlers
  ipcMain.handle('magicplan-get-data', async () => {
    const cached = mainCtx.magicPlanService?.getCachedData();
    if (cached) return cached;
    if (mainCtx.magicPlanService?.isWindowOpen()) {
      return await mainCtx.magicPlanService.fetchAndDiff();
    }
    return null;
  });

  ipcMain.handle('magicplan-refresh', async () => {
    diagnosticsService.logAction({
      type: 'sync',
      title: 'MagicPlan: Ruční obnovení plánu',
      status: 'info',
    });
    return await mainCtx.magicPlanService?.manualRefresh();
  });

  ipcMain.handle('magicplan-fetch-persons', async (_event, urls?: string[]) => {
    diagnosticsService.logAction({
      type: 'sync',
      title: 'MagicPlan: Načtení dostupných osob z URL plánu',
      status: 'info',
    });
    return await mainCtx.magicPlanService?.fetchAvailablePersons(urls);
  });

  ipcMain.handle('magicplan-get-dev-logs', async () => {
    return mainCtx.magicPlanService?.getDevLogs();
  });

  ipcMain.handle('magicplan-clear-data', () => {
    mainCtx.magicPlanService?.clearData();
    diagnosticsService.logAction({
      type: 'action',
      title: 'MagicPlan: Lokální data plánu vymazána',
      status: 'info',
    });
    return true;
  });

  ipcMain.handle('open-magicplan-window', async (_event, options?: { filter?: string }) => {
    const filter = typeof options?.filter === 'string' && options.filter.trim() ? options.filter.trim() : undefined;
    diagnosticsService.logAction({
      type: 'window',
      title: 'Otevřeno okno MagicPlan',
      details: filter ? `Filtr: ${filter}` : undefined,
      status: 'info',
    });
    await mainCtx.windowManager.openMagicPlanWindow(filter);
    return true;
  });

  ipcMain.handle('close-magicplan-window', () => {
    mainCtx.windowManager.closeMagicPlanWindow();
  });

  ipcMain.handle('open-feedback-window', async (_event, mode?: 'user' | 'dev') => {
    const config = mainCtx.store.getConfig();
    const effectiveMode = mode === 'dev' && !config.developMode ? 'user' : mode || 'user';
    diagnosticsService.logAction({
      type: 'window',
      title: 'Otevřeno okno Zpětná vazba (Feedback)',
      details: `Režim: ${effectiveMode}`,
      status: 'info',
    });
    await mainCtx.windowManager.openFeedbackWindow(effectiveMode);
    return true;
  });

  ipcMain.handle('close-feedback-window', () => {
    mainCtx.windowManager.closeFeedbackWindow();
  });

  ipcMain.handle('feedback-list', async (_event, folderPath?: string) => {
    const config = mainCtx.store.getConfig();
    const targetFolder = folderPath || config.feedback?.sharedFolder;
    return await feedbackService.listFeedbacks(targetFolder);
  });

  ipcMain.handle('feedback-create', async (_event, params: { folderPath?: string; data: any; screenshotBase64?: string }) => {
    const config = mainCtx.store.getConfig();
    const targetFolder = params?.folderPath || config.feedback?.sharedFolder || feedbackService.getDefaultFolderPath();
    const author =
      params.data?.author?.trim() ||
      config.feedback?.authorName?.trim() ||
      (config as any).userName?.trim() ||
      undefined;
    const feedbackData = { ...params.data, author };
    const res = await feedbackService.createFeedback(targetFolder, feedbackData, params.screenshotBase64);
    if (res.success && res.item) {
      diagnosticsService.logAction({
        type: 'action',
        title: `Feedback: Odeslán nový podnět (${res.item.type})`,
        details: res.item.title,
        status: 'success',
      });
      feedbackNotificationService.onFeedbackCreated(res.item);
      mainCtx.windowManager.getFeedbackWindow()?.webContents.send('feedback-refresh');
    } else if (!res.success) {
      diagnosticsService.logAction({
        type: 'error',
        title: 'Feedback: Chyba při odesílání podnětu',
        details: res.error,
        status: 'error',
      });
    }
    return res;
  });

  ipcMain.handle('feedback-update', async (_event, params: { folderPath?: string; item: any; screenshotBase64?: string }) => {
    const config = mainCtx.store.getConfig();
    const targetFolder = params?.folderPath || config.feedback?.sharedFolder || feedbackService.getDefaultFolderPath();
    const res = await feedbackService.updateFeedback(targetFolder, params.item, params.screenshotBase64);
    if (res.success && res.item) {
      diagnosticsService.logAction({
        type: 'action',
        title: `Feedback: Aktualizován podnět (${res.item.status})`,
        details: res.item.title,
        status: 'info',
      });
      feedbackNotificationService.onFeedbackUpdated(res.item);
      mainCtx.windowManager.getFeedbackWindow()?.webContents.send('feedback-refresh');
    }
    return res;
  });

  ipcMain.handle('feedback-delete', async (_event, params: { folderPath?: string; feedbackId: string }) => {
    const config = mainCtx.store.getConfig();
    const targetFolder = params?.folderPath || config.feedback?.sharedFolder || feedbackService.getDefaultFolderPath();
    const res = await feedbackService.deleteFeedback(targetFolder, params.feedbackId);
    if (res.success) {
      feedbackNotificationService.onFeedbackDeleted(params.feedbackId);
      mainCtx.windowManager.getFeedbackWindow()?.webContents.send('feedback-refresh');
    }
    return res;
  });

  ipcMain.handle('feedback-get-screenshot', async (_event, params: { folderPath?: string; filename: string }) => {
    const config = mainCtx.store.getConfig();
    const targetFolder = params?.folderPath || config.feedback?.sharedFolder || feedbackService.getDefaultFolderPath();
    return await feedbackService.getScreenshot(targetFolder, params.filename);
  });

  ipcMain.handle('feedback-get-next-version', (_event, currentVer?: string) => {
    return feedbackService.getNextVersion(currentVer);
  });

  ipcMain.handle('feedback-select-folder', async () => {
    const win =
      mainCtx.windowManager.getFeedbackWindow() ||
      mainCtx.windowManager.getSettingsWindow() ||
      mainCtx.windowManager.getMainWindow();
    const res = await dialog.showOpenDialog(win || (undefined as any), {
      title: 'Vyberte složku pro sdílenou zpětnou vazbu',
      defaultPath: feedbackService.getDefaultFolderPath(),
      properties: ['openDirectory', 'createDirectory'],
    });
    if (!res.canceled && res.filePaths.length > 0) {
      return res.filePaths[0];
    }
    return null;
  });

  ipcMain.handle('feedback-get-clipboard-image', async () => {
    try {
      const img = (clipboard as any).readImage?.();
      if (img && !img.isEmpty()) {
        const size = img.getSize();
        if (size.width > 0 && size.height > 0) {
          return img.toDataURL();
        }
      }
    } catch {}

    try {
      if (typeof clipboard.read === 'function') {
        const rawItems = clipboard.read();
        const clipItems = rawItems instanceof Promise ? await rawItems : rawItems;
        if (Array.isArray(clipItems)) {
          for (const cItem of clipItems) {
            const types: string[] = cItem?.types || [];
            const imgType = types.find((t: string) => t.startsWith('image/'));
            if (imgType && typeof cItem.getType === 'function') {
              const blob = await cItem.getType(imgType);
              const anyBlob = blob as any;
              if (anyBlob && anyBlob.size > 0) {
                const arrBuf = await anyBlob.arrayBuffer();
                const buf = Buffer.from(arrBuf);
                const img = nativeImage.createFromBuffer(buf);
                if (img && !img.isEmpty()) {
                  return img.toDataURL();
                }
              }
            }
          }
        }
      }
    } catch {}

    try {
      const items = await easyClipService.getItems();
      const topItem = items && items[0];
      if (topItem && topItem.type === 'image' && topItem.filePath && fs.existsSync(topItem.filePath)) {
        if (Date.now() - topItem.timestamp < 60000) {
          const fileImg = nativeImage.createFromPath(topItem.filePath);
          if (fileImg && !fileImg.isEmpty()) {
            return fileImg.toDataURL();
          }
        }
      }
    } catch {}

    return null;
  });
}
