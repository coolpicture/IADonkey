import { app, globalShortcut, clipboard, desktopCapturer, screen, ClipboardItem } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { mainCtx } from './context';
import { diagnosticsService } from '../diagnosticsService';
import { notificationService } from '../notificationService';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export interface QuickCapInitData {
  screenshotUrl: string;
  width: number;
  height: number;
  scaleFactor: number;
  mode?: 'crop' | 'edit';
  editFilePath?: string;
}

export interface ScreenRulerInitData {
  width: number;
  height: number;
  color: string;
  defaultUnit: string;
}

let lastHotkeyToggle = 0;
let currentColorMasterHotkey = '';
let currentQuickCapHotkey = '';
let currentScreenRulerHotkey = '';
let currentEasyClipHotkey = '';
let currentPaletteMasterHotkey: string | null = null;

let currentCapturedScreenImage: Electron.NativeImage | null = null;
let currentCapturedBounds: { x: number; y: number; width: number; height: number; scaleFactor: number } | null = null;
let currentQuickCapInitData: QuickCapInitData | null = null;
let quickCapPreservedOpenSpotlight = false;
let currentScreenRulerInitData: ScreenRulerInitData | null = null;

export function getQuickCapInitData(): QuickCapInitData | null {
  return currentQuickCapInitData;
}

export function setQuickCapInitData(data: QuickCapInitData | null): void {
  currentQuickCapInitData = data;
}

export function getCapturedScreenState() {
  return {
    image: currentCapturedScreenImage,
    bounds: currentCapturedBounds,
  };
}

export function clearCapturedScreenState(): void {
  currentCapturedScreenImage = null;
  currentCapturedBounds = null;
  currentQuickCapInitData = null;
}

export function resetQuickCapPreservedSpotlight(): boolean {
  const prev = quickCapPreservedOpenSpotlight;
  quickCapPreservedOpenSpotlight = false;
  return prev;
}

export function getScreenRulerInitData(): ScreenRulerInitData | null {
  return currentScreenRulerInitData;
}

export function clearScreenRulerInitData(): void {
  currentScreenRulerInitData = null;
}

export function normalizeElectronAccelerator(rawHotkey: string): string {
  if (!rawHotkey || !rawHotkey.trim()) return '';
  const parts = rawHotkey
    .trim()
    .split('+')
    .map((p) => p.trim())
    .filter(Boolean);

  if (rawHotkey.trim().endsWith('++')) {
    parts.push('+');
  }

  const czToElectronKeyMap: Record<string, string> = {
    '~': '`',
    '°': '`',
    ';': '`',
    'ů': ';',
    'ú': '[',
    ')': ']',
    '§': "'",
    '¨': '\\',
    '´': '/',
    'ˇ': '/',
    'Dead': '/',
    '+': '1',
    'ě': '2',
    'š': '3',
    'č': '4',
    'ř': '5',
    'ž': '6',
    'ý': '7',
    'á': '8',
    'í': '9',
    'é': '0',
  };

  const normalized = parts.map((token) => {
    const lower = token.toLowerCase();
    if (lower === 'ctrl' || lower === 'control') return 'Ctrl';
    if (lower === 'alt' || lower === 'altgraph') return 'Alt';
    if (lower === 'shift') return 'Shift';
    if (lower === 'super' || lower === 'meta' || lower === 'cmd' || lower === 'command') return 'Super';
    if (czToElectronKeyMap[token] !== undefined) {
      return czToElectronKeyMap[token];
    }
    if (czToElectronKeyMap[lower] !== undefined) {
      return czToElectronKeyMap[lower];
    }
    return token;
  });

  return normalized.join('+');
}

export function registerGlobalHotkey(hotkey: string): void {
  try {
    if (mainCtx.currentHotkey) {
      globalShortcut.unregister(mainCtx.currentHotkey);
    }
    const cleanHotkey = normalizeElectronAccelerator(hotkey) || hotkey.trim();
    const registered = globalShortcut.register(cleanHotkey, () => {
      const now = Date.now();
      if (now - lastHotkeyToggle < 300) {
        return;
      }
      lastHotkeyToggle = now;

      diagnosticsService.logAction({
        type: 'shortcut',
        title: `Zkratka launcheru: ${cleanHotkey}`,
        details: 'Přepnutí zobrazení vyhledávacího okna Spotlight',
        status: 'info',
      });

      const win = mainCtx.windowManager.getMainWindow();
      if (win && win.isVisible() && now - mainCtx.windowManager.getLastShowTime() > 500) {
        mainCtx.windowManager.hideSpotlight();
      } else {
        mainCtx.windowManager.showSpotlight();
      }
    });

    if (!registered) {
      console.warn(`[Main] Failed to register global shortcut: ${cleanHotkey} (raw: ${hotkey})`);
    } else {
      mainCtx.currentHotkey = cleanHotkey;
      mainCtx.windowManager?.updateTrayTooltip(cleanHotkey);
      console.log(`[Main] Successfully registered shortcut: ${cleanHotkey}`);
    }
  } catch (err) {
    console.error(`[Main] Error registering shortcut ${hotkey}:`, err);
    diagnosticsService.recordCrash('Registrace globální zkratky launcheru', err, { hotkey });
  }
}

export function getColorPickerExePath(): string {
  const candidates = [
    path.join(process.resourcesPath, 'app.asar.unpacked', 'electron', 'assets', 'color-picker.exe'),
    path.join(process.resourcesPath, 'app.asar.unpacked', 'assets', 'color-picker.exe'),
    path.join(process.resourcesPath, 'electron', 'assets', 'color-picker.exe'),
    path.join(process.resourcesPath, 'assets', 'color-picker.exe'),
    path.join(process.resourcesPath, 'color-picker.exe'),
    path.join(app.getAppPath(), 'electron', 'assets', 'color-picker.exe'),
    path.join(app.getAppPath(), 'dist-electron', 'assets', 'color-picker.exe'),
    path.join(process.cwd(), 'electron', 'assets', 'color-picker.exe'),
    path.join(process.cwd(), 'dist-electron', 'assets', 'color-picker.exe'),
    path.join(__dirname, 'assets', 'color-picker.exe'),
    path.join(__dirname, '..', 'assets', 'color-picker.exe'),
    path.join(__dirname, '..', 'electron', 'assets', 'color-picker.exe'),
    path.join(__dirname, '..', '..', 'electron', 'assets', 'color-picker.exe'),
  ];

  for (const c of candidates) {
    if (fs.existsSync(c)) {
      if (c.includes('app.asar') && !c.includes('app.asar.unpacked')) {
        const unpackedAttempt = c.replace('app.asar', 'app.asar.unpacked');
        if (fs.existsSync(unpackedAttempt)) {
          console.log('[Main] Found unpacked color-picker.exe at:', unpackedAttempt);
          return unpackedAttempt;
        }

        try {
          const extractedDir = path.join(app.getPath('userData'), 'bin');
          if (!fs.existsSync(extractedDir)) {
            fs.mkdirSync(extractedDir, { recursive: true });
          }
          const extractedPath = path.join(extractedDir, 'color-picker.exe');
          const data = fs.readFileSync(c);
          fs.writeFileSync(extractedPath, data);
          console.log('[Main] Auto-extracted color-picker.exe from asar archive to:', extractedPath);
          return extractedPath;
        } catch (extractErr) {
          console.error('[Main] Failed to extract color-picker.exe from asar archive:', extractErr);
          diagnosticsService.recordCrash('Extrakce color-picker.exe z ASAR archivu', extractErr, { sourcePath: c });
        }
      } else {
        console.log('[Main] Found executable color-picker.exe at:', c);
        return c;
      }
    }
  }

  try {
    const extractedPath = path.join(app.getPath('userData'), 'bin', 'color-picker.exe');
    if (fs.existsSync(extractedPath)) {
      return extractedPath;
    }
  } catch {}

  console.warn('[Main] color-picker.exe not found in candidates, falling back to:', candidates[0]);
  return candidates[0];
}

export async function pickScreenColorNative(
  instant = false,
  options?: { noClipboard?: boolean; noSpotlight?: boolean; keepSpotlightVisible?: boolean }
): Promise<string | null> {
  const exePath = getColorPickerExePath();
  const windowManager = mainCtx.windowManager;
  const store = mainCtx.store;

  diagnosticsService.logAction({
    type: 'color-picker',
    title: 'Spuštění kapátka (ColorMaster)',
    details: `Cesta k exe: ${exePath}, režim: ${instant ? 'Okamžitý' : 'Lupa pod kurzorem'}${options?.noClipboard ? ' (bez schránky)' : ''}`,
    status: 'info',
  });

  if (!fs.existsSync(exePath)) {
    const notFoundErr = new Error(`Spustitelný soubor kapátka nebyl nalezen na cestě: ${exePath}`);
    console.error('[Main]', notFoundErr.message);
    diagnosticsService.recordCrash('Spuštění kapátka (soubor nenalezen)', notFoundErr, { exePath, instant });
    return null;
  }

  console.log('[Main] Launching color-picker.exe:', exePath, instant ? '--instant' : '(loupe mode)');

  const mainWin = windowManager ? windowManager.getMainWindow() : null;
  const isMainCurrentlyVisible = Boolean(mainWin && !mainWin.isDestroyed() && mainWin.isVisible());
  const preserveOpenSpotlight = Boolean(options?.keepSpotlightVisible && isMainCurrentlyVisible);
  const wasMainVisible = !options?.noSpotlight && !preserveOpenSpotlight && isMainCurrentlyVisible;
  if (preserveOpenSpotlight && windowManager) {
    windowManager.setSuppressSpotlightBlurHide(true);
  } else if (wasMainVisible && windowManager) {
    windowManager.hideSpotlight();
    await new Promise((r) => setTimeout(r, 100));
  }

  return new Promise((resolve) => {
    try {
      const targetWin = options?.noSpotlight
        ? windowManager
          ? windowManager.getPaletteBarWindow() || windowManager.getSettingsWindow()
          : null
        : windowManager
        ? windowManager.getMainWindow()
        : null;

      const nativeHwnd = targetWin && !targetWin.isDestroyed() ? targetWin.getNativeWindowHandle() : null;
      let hwndString = '0';
      if (nativeHwnd && nativeHwnd.length >= 4) {
        try {
          hwndString = nativeHwnd.length >= 8 ? nativeHwnd.readBigInt64LE(0).toString() : nativeHwnd.readInt32LE(0).toString();
        } catch {
          hwndString = '0';
        }
      }

      const args = instant ? ['--instant'] : [];
      if (hwndString !== '0') {
        args.push('--parent-hwnd', hwndString);
      }
      args.push('--parent-pid', process.pid.toString());

      const child = spawn(exePath, args, {
        windowsHide: false,
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      let stdoutData = '';
      let stderrData = '';
      child.stdout?.on('data', (data) => {
        stdoutData += data.toString();
      });
      child.stderr?.on('data', (data) => {
        stderrData += data.toString();
      });

      child.on('close', (code) => {
        if (windowManager) {
          windowManager.setSuppressSpotlightBlurHide(false);
        }
        if (stderrData.trim()) {
          console.warn('[Main] color-picker.exe stderr:', stderrData.trim());
        }
        const trimmed = stdoutData.trim();
        console.log('[Main] color-picker.exe closed with code:', code, 'stdout:', trimmed);
        const pickedColor =
          trimmed.startsWith('#') && (trimmed.length === 7 || trimmed.length === 9)
            ? trimmed.toUpperCase()
            : null;

        if (pickedColor) {
          const currentCfg = store ? store.getConfig() : null;
          const fmt = currentCfg?.donkeyTools?.colorMaster?.defaultFormat || 'hex';
          let formatted = pickedColor;
          const r = parseInt(pickedColor.slice(1, 3), 16);
          const g = parseInt(pickedColor.slice(3, 5), 16);
          const b = parseInt(pickedColor.slice(5, 7), 16);
          if (fmt === 'hex-no-hash') {
            formatted = pickedColor.replace('#', '');
          } else if (fmt === 'rgb') {
            formatted = `rgb(${r}, ${g}, ${b})`;
          } else if (fmt === 'rgba') {
            formatted = `rgba(${r}, ${g}, ${b}, 1)`;
          } else if (fmt === 'hsl') {
            const rN = r / 255;
            const gN = g / 255;
            const bN = b / 255;
            const max = Math.max(rN, gN, bN);
            const min = Math.min(rN, gN, bN);
            let h = 0;
            let s = 0;
            const l = (max + min) / 2;
            if (max !== min) {
              const d = max - min;
              s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
              switch (max) {
                case rN:
                  h = (gN - bN) / d + (gN < bN ? 6 : 0);
                  break;
                case gN:
                  h = (bN - rN) / d + 2;
                  break;
                case bN:
                  h = (rN - gN) / d + 4;
                  break;
              }
              h /= 6;
            }
            formatted = `hsl(${Math.round(h * 360)}, ${Math.round(s * 100)}%, ${Math.round(l * 100)}%)`;
          }
          if (!options?.noClipboard) {
            clipboard.writeText(formatted);
            console.log(`[Main] Picked color ${formatted} copied to clipboard`);

            diagnosticsService.logAction({
              type: 'color-picker',
              title: `Nabrání barvy: ${pickedColor}`,
              details: `Zkopírováno do schránky jako ${formatted}`,
              status: 'success',
            });

            notificationService.show({
              type: 'colorMaster',
              title: 'ColorMaster – Barva zkopírována',
              body: `Odstín ${formatted} byl zkopírován do schránky.`,
            });
          } else {
            diagnosticsService.logAction({
              type: 'color-picker',
              title: `Výběr barvy v nastavení: ${pickedColor}`,
              details: `Odstín ${formatted} aplikován bez kopírování do schránky`,
              status: 'info',
            });
          }

          if (!options?.noSpotlight && windowManager) {
            windowManager.showSpotlight();
            const win = windowManager.getMainWindow();
            if (win && !win.isDestroyed()) {
              if (win.isMinimized()) {
                win.restore();
              }
              win.show();
              win.setAlwaysOnTop(true);
              app.focus({ steal: true });
              win.focus();
              win.webContents.focus();
              win.webContents.send('color-picked-global', { color: pickedColor, formatted });
            }
          } else {
            const palBarWin = windowManager ? windowManager.getPaletteBarWindow() : null;
            if (palBarWin && !palBarWin.isDestroyed() && palBarWin.isVisible()) {
              palBarWin.setAlwaysOnTop(true, 'screen-saver');
              app.focus({ steal: true });
              palBarWin.focus();
              palBarWin.webContents.focus();
            } else {
              const settingsWin = windowManager ? windowManager.getSettingsWindow() : null;
              if (settingsWin && !settingsWin.isDestroyed() && settingsWin.isVisible()) {
                app.focus({ steal: true });
                settingsWin.focus();
              }
            }
          }
        } else {
          if (code !== 0 && code !== 1) {
            const exitErr = new Error(
              `color-picker.exe byl neočekávaně ukončen s kódem ${code}: ${stderrData.trim() || stdoutData.trim() || 'Bez výstupu'}`
            );
            diagnosticsService.recordCrash('Chyba běhu kapátka (color-picker.exe exit)', exitErr, {
              code,
              stderr: stderrData,
              stdout: stdoutData,
              exePath,
            });
          } else {
            diagnosticsService.logAction({
              type: 'color-picker',
              title: 'Kapátko zrušeno',
              details: 'Výběr barvy byl ukončen stiskem Escape nebo pravého tlačítka',
              status: 'info',
            });
          }

          if (preserveOpenSpotlight && windowManager) {
            const win = windowManager.getMainWindow();
            if (win && !win.isDestroyed() && win.isVisible()) {
              app.focus({ steal: true });
              win.focus();
              win.webContents.focus();
            }
          } else if (wasMainVisible && windowManager) {
            windowManager.showSpotlight();
            const win = windowManager.getMainWindow();
            if (win && !win.isDestroyed()) {
              if (win.isMinimized()) {
                win.restore();
              }
              win.show();
              win.setAlwaysOnTop(true);
              app.focus({ steal: true });
              win.focus();
              win.webContents.focus();
            }
          } else {
            const palBarWin = windowManager ? windowManager.getPaletteBarWindow() : null;
            if (palBarWin && !palBarWin.isDestroyed() && palBarWin.isVisible()) {
              palBarWin.setAlwaysOnTop(true, 'screen-saver');
              app.focus({ steal: true });
              palBarWin.focus();
              palBarWin.webContents.focus();
            } else {
              const settingsWin = windowManager ? windowManager.getSettingsWindow() : null;
              if (settingsWin && !settingsWin.isDestroyed() && settingsWin.isVisible()) {
                app.focus({ steal: true });
                settingsWin.focus();
              }
            }
          }
        }

        resolve(pickedColor);
      });

      child.on('error', (err) => {
        if (windowManager) {
          windowManager.setSuppressSpotlightBlurHide(false);
        }
        if (wasMainVisible && windowManager) {
          windowManager.showSpotlight();
        }
        console.error('[Main] Failed to execute color-picker.exe:', err);
        diagnosticsService.recordCrash('Selhání spuštění procesu kapátka (child process error)', err, { exePath, instant });
        resolve(null);
      });
    } catch (err) {
      if (windowManager) {
        windowManager.setSuppressSpotlightBlurHide(false);
      }
      if (wasMainVisible && windowManager) {
        windowManager.showSpotlight();
      }
      console.error('[Main] Error launching screen color picker:', err);
      diagnosticsService.recordCrash('Výjimka při vyvolání kapátka', err, { exePath, instant });
      resolve(null);
    }
  });
}

export function registerColorMasterHotkey(hotkey?: string): void {
  try {
    if (currentColorMasterHotkey) {
      globalShortcut.unregister(currentColorMasterHotkey);
      currentColorMasterHotkey = '';
    }
    const config = mainCtx.store ? mainCtx.store.getConfig() : null;
    const isEnabled = Boolean(config?.extensions?.donkeyTools && config?.donkeyTools?.colorMaster?.enabled === true);
    if (!isEnabled || !hotkey || !hotkey.trim()) {
      return;
    }
    const cleanHotkey = normalizeElectronAccelerator(hotkey) || hotkey.trim();
    const registered = globalShortcut.register(cleanHotkey, async () => {
      try {
        console.log('[Main] ColorMaster hotkey triggered, opening screen color picker...');
        diagnosticsService.logAction({
          type: 'shortcut',
          title: `Zkratka ColorMaster: ${cleanHotkey}`,
          details: 'Spuštění kapátka přes klávesovou zkratku',
          status: 'info',
        });
        await pickScreenColorNative(false, { keepSpotlightVisible: true });
      } catch (err) {
        console.error('[Main] Error in ColorMaster hotkey callback:', err);
        diagnosticsService.recordCrash('Volání kapátka z klávesové zkratky', err, { hotkey: cleanHotkey });
      }
    });
    if (!registered) {
      console.warn(`[Main] Failed to register ColorMaster shortcut: ${cleanHotkey}`);
    } else {
      currentColorMasterHotkey = cleanHotkey;
      console.log(`[Main] Successfully registered ColorMaster shortcut: ${cleanHotkey}`);
    }
  } catch (err) {
    console.error(`[Main] Error registering ColorMaster shortcut ${hotkey}:`, err);
    diagnosticsService.recordCrash('Registrace zkratky ColorMaster', err, { hotkey });
  }
}

export function registerQuickCapHotkey(hotkey?: string): void {
  try {
    if (currentQuickCapHotkey) {
      globalShortcut.unregister(currentQuickCapHotkey);
      currentQuickCapHotkey = '';
    }
    const config = mainCtx.store ? mainCtx.store.getConfig() : null;
    const quickCapCfg = config?.donkeyTools?.quickCap || config?.donkeyTools?.fastSnap;
    const isEnabled = Boolean(config?.extensions?.donkeyTools && quickCapCfg?.enabled === true);
    const targetHotkey = hotkey || quickCapCfg?.hotkey;
    if (!isEnabled || !targetHotkey || !targetHotkey.trim()) {
      return;
    }
    const cleanHotkey = normalizeElectronAccelerator(targetHotkey) || targetHotkey.trim();
    const registered = globalShortcut.register(cleanHotkey, async () => {
      try {
        console.log('[Main] QuickCap hotkey triggered');
        diagnosticsService.logAction({
          type: 'shortcut',
          title: `Zkratka QuickCap: ${cleanHotkey}`,
          details: 'Spuštění výstřižku přes klávesovou zkratku',
          status: 'info',
        });
        await startQuickCapProcess({ preserveSpotlight: true });
      } catch (err) {
        console.error('[Main] Error in QuickCap hotkey callback:', err);
        diagnosticsService.recordCrash('Volání QuickCap z klávesové zkratky', err, { hotkey: cleanHotkey });
      }
    });
    if (!registered) {
      console.warn(`[Main] Failed to register QuickCap shortcut: ${cleanHotkey}`);
    } else {
      currentQuickCapHotkey = cleanHotkey;
      console.log(`[Main] Successfully registered QuickCap shortcut: ${cleanHotkey}`);
    }
  } catch (err) {
    console.error(`[Main] Error registering QuickCap shortcut ${hotkey}:`, err);
    diagnosticsService.recordCrash('Registrace zkratky QuickCap', err, { hotkey });
  }
}

export function registerFastSnapHotkey(hotkey?: string): void {
  registerQuickCapHotkey(hotkey);
}

export function registerScreenRulerHotkey(hotkey?: string): void {
  try {
    if (currentScreenRulerHotkey) {
      globalShortcut.unregister(currentScreenRulerHotkey);
      currentScreenRulerHotkey = '';
    }
    const config = mainCtx.store ? mainCtx.store.getConfig() : null;
    const rulerCfg = config?.donkeyTools?.screenRuler;
    const isEnabled = Boolean(config?.extensions?.donkeyTools && rulerCfg?.enabled === true);
    const targetHotkey = hotkey || rulerCfg?.hotkey;
    if (!isEnabled || !targetHotkey || !targetHotkey.trim()) {
      return;
    }
    const cleanHotkey = normalizeElectronAccelerator(targetHotkey) || targetHotkey.trim();
    const registered = globalShortcut.register(cleanHotkey, async () => {
      try {
        console.log('[Main] ScreenRuler hotkey triggered');
        diagnosticsService.logAction({
          type: 'shortcut',
          title: `Zkratka ScreenRuler: ${cleanHotkey}`,
          details: 'Spuštění měřítka a pravítka přes klávesovou zkratku',
          status: 'info',
        });
        await startScreenRulerProcess({ preserveSpotlight: true });
      } catch (err) {
        console.error('[Main] Error in ScreenRuler hotkey callback:', err);
        diagnosticsService.recordCrash('Volání ScreenRuler z klávesové zkratky', err, { hotkey: cleanHotkey });
      }
    });
    if (!registered) {
      console.warn(`[Main] Failed to register ScreenRuler shortcut: ${cleanHotkey}`);
    } else {
      currentScreenRulerHotkey = cleanHotkey;
      console.log(`[Main] Successfully registered ScreenRuler shortcut: ${cleanHotkey}`);
    }
  } catch (err) {
    console.error(`[Main] Error registering ScreenRuler shortcut ${hotkey}:`, err);
    diagnosticsService.recordCrash('Registrace zkratky ScreenRuler', err, { hotkey });
  }
}

export function registerEasyClipHotkey(hotkey?: string): void {
  try {
    if (currentEasyClipHotkey) {
      globalShortcut.unregister(currentEasyClipHotkey);
      currentEasyClipHotkey = '';
    }
    const config = mainCtx.store ? mainCtx.store.getConfig() : null;
    const isEnabled = Boolean(config?.extensions?.donkeyTools && config?.donkeyTools?.easyClip?.enabled === true);
    const targetHotkey = hotkey || config?.donkeyTools?.easyClip?.hotkey;
    if (!isEnabled || !targetHotkey || !targetHotkey.trim()) {
      return;
    }
    const cleanHotkey = normalizeElectronAccelerator(targetHotkey) || targetHotkey.trim();
    const registered = globalShortcut.register(cleanHotkey, async () => {
      try {
        console.log('[Main] EasyClip hotkey triggered');
        diagnosticsService.logAction({
          type: 'shortcut',
          title: `Zkratka EasyClip: ${cleanHotkey}`,
          details: 'Spuštění historie schránky přes klávesovou zkratku',
          status: 'info',
        });
        mainCtx.windowManager.showSpotlightWithMode('easyclip');
      } catch (err) {
        console.error('[Main] Error in EasyClip hotkey callback:', err);
        diagnosticsService.recordCrash('Volání EasyClip z klávesové zkratky', err, { hotkey: cleanHotkey });
      }
    });
    if (!registered) {
      console.warn(`[Main] Failed to register EasyClip shortcut: ${cleanHotkey}`);
    } else {
      currentEasyClipHotkey = cleanHotkey;
      console.log(`[Main] Successfully registered EasyClip shortcut: ${cleanHotkey}`);
    }
  } catch (err) {
    console.error(`[Main] Error registering EasyClip shortcut ${hotkey}:`, err);
    diagnosticsService.recordCrash('Registrace zkratky EasyClip', err, { hotkey });
  }
}

export function registerPaletteMasterHotkey(hotkey?: string): void {
  if (currentPaletteMasterHotkey) {
    try {
      globalShortcut.unregister(currentPaletteMasterHotkey);
      currentPaletteMasterHotkey = null;
    } catch {}
  }
  const config = mainCtx.store?.getConfig();
  const isEnabled = Boolean(config?.extensions?.donkeyTools && config?.donkeyTools?.colorMaster?.enabled === true);
  if (!isEnabled) return;
  const targetHotkey = hotkey !== undefined ? hotkey : config?.donkeyTools?.colorMaster?.paletteHotkey;
  if (!targetHotkey || !targetHotkey.trim()) return;
  const cleanHotkey = normalizeElectronAccelerator(targetHotkey) || targetHotkey.trim();

  try {
    const registered = globalShortcut.register(cleanHotkey, async () => {
      try {
        diagnosticsService.logAction({
          type: 'shortcut',
          title: `Zkratka PaletteMaster: ${cleanHotkey}`,
          details: 'Spuštění správce palet přes klávesovou zkratku',
          status: 'info',
        });
        mainCtx.windowManager.showSpotlightWithMode('palette');
      } catch (err) {
        console.error('[Main] Error in PaletteMaster hotkey callback:', err);
        diagnosticsService.recordCrash('Volání PaletteMaster z klávesové zkratky', err, { hotkey: cleanHotkey });
      }
    });

    if (!registered) {
      console.warn(`[Main] Failed to register PaletteMaster shortcut: ${cleanHotkey}`);
    } else {
      currentPaletteMasterHotkey = cleanHotkey;
      console.log(`[Main] Successfully registered PaletteMaster shortcut: ${cleanHotkey}`);
    }
  } catch (err) {
    console.error(`[Main] Error registering PaletteMaster shortcut ${hotkey}:`, err);
    diagnosticsService.recordCrash('Registrace zkratky PaletteMaster', err, { hotkey });
  }
}

export function pauseAllGlobalHotkeys(): void {
  if (mainCtx.currentHotkey) {
    globalShortcut.unregister(mainCtx.currentHotkey);
    console.log(`[Main] Global hotkey paused for input recording: ${mainCtx.currentHotkey}`);
  }
  if (currentColorMasterHotkey) {
    globalShortcut.unregister(currentColorMasterHotkey);
    console.log(`[Main] ColorMaster hotkey paused for input recording: ${currentColorMasterHotkey}`);
  }
  if (currentQuickCapHotkey) {
    globalShortcut.unregister(currentQuickCapHotkey);
    console.log(`[Main] QuickCap hotkey paused for input recording: ${currentQuickCapHotkey}`);
  }
  if (currentScreenRulerHotkey) {
    globalShortcut.unregister(currentScreenRulerHotkey);
    console.log(`[Main] ScreenRuler hotkey paused for input recording: ${currentScreenRulerHotkey}`);
  }
  if (currentEasyClipHotkey) {
    globalShortcut.unregister(currentEasyClipHotkey);
    console.log(`[Main] EasyClip hotkey paused for input recording: ${currentEasyClipHotkey}`);
  }
  if (currentPaletteMasterHotkey) {
    globalShortcut.unregister(currentPaletteMasterHotkey);
    console.log(`[Main] PaletteMaster hotkey paused for input recording: ${currentPaletteMasterHotkey}`);
  }

  try {
    globalShortcut.unregister('Alt+Space');
    const intercepted = globalShortcut.register('Alt+Space', () => {
      console.log('[Main] Recording interceptor caught Alt+Space');
      const settingsWin = mainCtx.windowManager.getSettingsWindow();
      const mainWin = mainCtx.windowManager.getMainWindow();
      const targetWin =
        settingsWin && !settingsWin.isDestroyed() && settingsWin.isVisible()
          ? settingsWin
          : mainWin && !mainWin.isDestroyed() && mainWin.isVisible()
          ? mainWin
          : null;

      if (targetWin) {
        targetWin.webContents.send('injected-hotkey-event', {
          type: 'keydown',
          key: 'Space',
          code: 'Space',
          altKey: true,
          ctrlKey: false,
          shiftKey: false,
          metaKey: false,
        });
        setTimeout(() => {
          if (!targetWin.isDestroyed()) {
            targetWin.webContents.send('injected-hotkey-event', {
              type: 'keyup',
              key: 'Space',
              code: 'Space',
              altKey: true,
              ctrlKey: false,
              shiftKey: false,
              metaKey: false,
            });
          }
        }, 60);
      }
    });
    console.log(`[Main] Alt+Space OS-level interceptor registered: ${intercepted}`);
  } catch (err) {
    console.warn('[Main] Failed to register Alt+Space recording interceptor:', err);
  }
}

export function resumeAllGlobalHotkeys(): void {
  try {
    globalShortcut.unregister('Alt+Space');
  } catch {}

  const cfg = mainCtx.store.getConfig();
  const hotkey = cfg.hotkey || mainCtx.currentHotkey;
  if (hotkey) {
    registerGlobalHotkey(hotkey);
    console.log(`[Main] Global hotkey resumed: ${hotkey}`);
  }
  registerColorMasterHotkey(cfg.donkeyTools?.colorMaster?.hotkey);
  registerPaletteMasterHotkey(cfg.donkeyTools?.colorMaster?.paletteHotkey);
  registerQuickCapHotkey(cfg.donkeyTools?.quickCap?.hotkey || cfg.donkeyTools?.fastSnap?.hotkey);
  registerScreenRulerHotkey(cfg.donkeyTools?.screenRuler?.hotkey);
  registerEasyClipHotkey(cfg.donkeyTools?.easyClip?.hotkey);
}

export async function writeNativeImageToClipboard(nativeImg: Electron.NativeImage): Promise<void> {
  if (typeof (clipboard as any).writeImage === 'function') {
    (clipboard as any).writeImage(nativeImg);
    return;
  }
  try {
    const pngBuffer = nativeImg.toPNG();
    const ItemClass = typeof ClipboardItem !== 'undefined' ? ClipboardItem : (globalThis as any).ClipboardItem;
    if (ItemClass && typeof clipboard.write === 'function') {
      const blob = new Blob([new Uint8Array(pngBuffer)], { type: 'image/png' });
      const item = new ItemClass({ 'image/png': blob });
      await clipboard.write([item]);
      return;
    }
  } catch (err) {
    console.warn('[Main] ClipboardItem write failed, trying fallback:', err);
  }
  if (typeof (clipboard as any).write === 'function') {
    try {
      await (clipboard as any).write({ image: nativeImg });
      return;
    } catch (err) {
      console.error('[Main] clipboard.write fallback failed:', err);
    }
  }
}

export function getQuickCapSaveDirectory(): string {
  const config = mainCtx.store ? mainCtx.store.getConfig() : null;
  const configured = config?.donkeyTools?.quickCap?.saveDirectory || config?.donkeyTools?.fastSnap?.saveDirectory;
  if (configured && configured.trim()) {
    return configured.trim();
  }
  return path.join(app.getPath('pictures'), 'IADonkey Screenshots');
}

export async function startQuickCapProcess(options?: { preserveSpotlight?: boolean }): Promise<void> {
  const windowManager = mainCtx.windowManager;
  try {
    diagnosticsService.logAction({
      type: 'action',
      title: 'Spuštění QuickCap (Výstřižek obrazovky)',
      details: 'Příprava snímku a otevření výběrového okna',
      status: 'info',
    });

    const mainWin = windowManager ? windowManager.getMainWindow() : null;
    const isMainCurrentlyVisible = Boolean(mainWin && !mainWin.isDestroyed() && mainWin.isVisible());
    quickCapPreservedOpenSpotlight = Boolean(options?.preserveSpotlight && isMainCurrentlyVisible);

    if (windowManager) {
      windowManager.setSkipSpotlightRestoreOnCloneClose(true);
      windowManager.closeScreenRulerWindow();
      if (quickCapPreservedOpenSpotlight) {
        windowManager.setSuppressSpotlightBlurHide(true);
      } else {
        windowManager.hideImmediately();
      }
    }
    const settingsWin = windowManager ? windowManager.getSettingsWindow() : null;
    if (settingsWin && !settingsWin.isDestroyed() && settingsWin.isVisible()) {
      settingsWin.hide();
    }

    await new Promise((r) => setTimeout(r, 50));

    const cursorPoint = screen.getCursorScreenPoint();
    const targetDisplay = screen.getDisplayNearestPoint(cursorPoint) || screen.getPrimaryDisplay();
    const { bounds, scaleFactor } = targetDisplay;

    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: {
        width: Math.round(bounds.width * scaleFactor),
        height: Math.round(bounds.height * scaleFactor),
      },
    });

    let selectedSource = sources.find((s) => s.display_id === targetDisplay.id.toString());
    if (!selectedSource && sources.length > 0) {
      selectedSource = sources[0];
    }

    if (!selectedSource) {
      throw new Error('Nepodařilo se zachytit obrazovku (žádný zdroj screen).');
    }

    currentCapturedScreenImage = selectedSource.thumbnail;
    currentCapturedBounds = {
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      scaleFactor,
    };

    const dataUrl = currentCapturedScreenImage.toDataURL();
    currentQuickCapInitData = {
      screenshotUrl: dataUrl,
      width: bounds.width,
      height: bounds.height,
      scaleFactor,
    };

    windowManager.createSnipperWindow(bounds, dataUrl, scaleFactor);
  } catch (err: any) {
    if (windowManager) {
      windowManager.setSuppressSpotlightBlurHide(false);
    }
    quickCapPreservedOpenSpotlight = false;
    console.error('[Main] startQuickCapProcess error:', err);
    diagnosticsService.recordCrash('Spuštění QuickCap', err);
    diagnosticsService.logAction({
      type: 'error',
      title: 'Chyba při spuštění QuickCap',
      details: err?.message || String(err),
      status: 'error',
    });
  }
}

export async function startScreenRulerProcess(options?: { preserveSpotlight?: boolean }): Promise<void> {
  const windowManager = mainCtx.windowManager;
  try {
    diagnosticsService.logAction({
      type: 'action',
      title: 'Spuštění ScreenRuler (Měřítko a pravítko)',
      details: 'Otevření transparentního overlay okna pro měření',
      status: 'info',
    });

    const mainWin = windowManager ? windowManager.getMainWindow() : null;
    const isMainCurrentlyVisible = Boolean(mainWin && !mainWin.isDestroyed() && mainWin.isVisible());
    const preserveOpenSpotlight = Boolean(options?.preserveSpotlight && isMainCurrentlyVisible);

    if (windowManager) {
      windowManager.setSkipSpotlightRestoreOnCloneClose(true);
      windowManager.closeSnipperWindow();
      if (preserveOpenSpotlight) {
        windowManager.setSuppressSpotlightBlurHide(true);
      } else {
        windowManager.hideImmediately();
      }
    }
    const settingsWin = windowManager ? windowManager.getSettingsWindow() : null;
    if (settingsWin && !settingsWin.isDestroyed() && settingsWin.isVisible()) {
      settingsWin.hide();
    }

    await new Promise((r) => setTimeout(r, 40));

    const cursorPoint = screen.getCursorScreenPoint();
    const targetDisplay = screen.getDisplayNearestPoint(cursorPoint) || screen.getPrimaryDisplay();
    const { bounds } = targetDisplay;

    const config = mainCtx.store ? mainCtx.store.getConfig() : null;
    const rulerCfg = config?.donkeyTools?.screenRuler;
    const color = rulerCfg?.color || '#f43f5e';
    const defaultUnit = rulerCfg?.defaultUnit || 'px';

    currentScreenRulerInitData = {
      width: bounds.width,
      height: bounds.height,
      color,
      defaultUnit,
    };

    windowManager.openScreenRulerWindow(bounds, { color, defaultUnit });
  } catch (err: any) {
    if (windowManager) {
      windowManager.setSuppressSpotlightBlurHide(false);
    }
    console.error('[Main] startScreenRulerProcess error:', err);
    diagnosticsService.recordCrash('Spuštění ScreenRuler', err);
    diagnosticsService.logAction({
      type: 'error',
      title: 'Chyba při spuštění ScreenRuler',
      details: err?.message || String(err),
      status: 'error',
    });
  }
}
