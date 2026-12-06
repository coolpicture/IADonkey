import { shell } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { mainCtx } from './context';
import { diagnosticsService } from '../diagnosticsService';

function createCleanChildEnv(): NodeJS.ProcessEnv {
  const cleanEnv: NodeJS.ProcessEnv = { ...process.env };
  delete cleanEnv.ELECTRON_RUN_AS_NODE;
  delete cleanEnv.ELECTRON_NO_ATTACH_CONSOLE;
  delete cleanEnv.ELECTRON_NO_ASAR;
  delete cleanEnv.NODE_OPTIONS;
  return cleanEnv;
}

function normalizeTargetFolderPath(rawPath: string): string {
  const unquoted = rawPath.trim().replace(/^"+|"+$/g, '').trim();
  if (!unquoted) return '';
  const resolved = path.resolve(unquoted);
  const root = path.parse(resolved).root;
  if (resolved.length > root.length) {
    return resolved.replace(/[\\/]+$/, '');
  }
  return resolved;
}

export function detectDefaultVscodePath(): string | null {
  const localAppData = process.env.LOCALAPPDATA || '';
  const progFiles = process.env['ProgramFiles'] || 'C:\\Program Files';
  const progFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';

  const candidates = [
    path.join(localAppData, 'Programs', 'Microsoft VS Code', 'Code.exe'),
    path.join(progFiles, 'Microsoft VS Code', 'Code.exe'),
    path.join(progFilesX86, 'Microsoft VS Code', 'Code.exe'),
  ];

  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) {
      return candidate;
    }
  }

  // Check if 'code.cmd' is available in PATH and prefer adjacent Code.exe if present
  try {
    const check = spawnSync('where', ['code.cmd'], { windowsHide: true, encoding: 'utf-8' });
    if (check.status === 0 && check.stdout) {
      const firstLine = check.stdout.split(/\r?\n/)[0]?.trim();
      if (firstLine && fs.existsSync(firstLine)) {
        const siblingExe = path.resolve(path.dirname(firstLine), '..', 'Code.exe');
        if (fs.existsSync(siblingExe)) {
          return siblingExe;
        }
        return firstLine;
      }
    }
  } catch {}

  return null;
}

export async function openUrlInConfiguredBrowser(url: string): Promise<void> {
  const customBrowserPath = mainCtx.store?.getConfig()?.defaultBrowserPath?.trim();
  if (customBrowserPath && /^https?:\/\//i.test(url) && fs.existsSync(customBrowserPath)) {
    try {
      const child = spawn(customBrowserPath, [url], {
        detached: true,
        stdio: 'ignore',
        windowsHide: false,
      });
      child.unref();
      return;
    } catch (err) {
      console.warn('[Main] Failed to launch custom browser, falling back to default:', err);
    }
  }
  await shell.openExternal(url);
}

export function detectInstalledBrowsers(): Array<{ id: string; name: string; path: string }> {
  const localAppData = process.env.LOCALAPPDATA || '';
  const progFiles = process.env['ProgramFiles'] || 'C:\\Program Files';
  const progFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';

  const knownBrowsers: Array<{ id: string; name: string; paths: string[] }> = [
    {
      id: 'chrome',
      name: 'Google Chrome',
      paths: [
        path.join(progFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        path.join(progFilesX86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        path.join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      ],
    },
    {
      id: 'edge',
      name: 'Microsoft Edge',
      paths: [
        path.join(progFilesX86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        path.join(progFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        path.join(localAppData, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      ],
    },
    {
      id: 'brave',
      name: 'Brave Browser',
      paths: [
        path.join(progFiles, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
        path.join(progFilesX86, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
        path.join(localAppData, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
      ],
    },
    {
      id: 'firefox',
      name: 'Mozilla Firefox',
      paths: [
        path.join(progFiles, 'Mozilla Firefox', 'firefox.exe'),
        path.join(progFilesX86, 'Mozilla Firefox', 'firefox.exe'),
        path.join(localAppData, 'Mozilla Firefox', 'firefox.exe'),
      ],
    },
    {
      id: 'firefox-dev',
      name: 'Firefox Developer Edition',
      paths: [
        path.join(progFiles, 'Firefox Developer Edition', 'firefox.exe'),
        path.join(progFilesX86, 'Firefox Developer Edition', 'firefox.exe'),
        path.join(localAppData, 'Firefox Developer Edition', 'firefox.exe'),
      ],
    },
    {
      id: 'vivaldi',
      name: 'Vivaldi',
      paths: [
        path.join(localAppData, 'Vivaldi', 'Application', 'vivaldi.exe'),
        path.join(progFiles, 'Vivaldi', 'Application', 'vivaldi.exe'),
        path.join(progFilesX86, 'Vivaldi', 'Application', 'vivaldi.exe'),
      ],
    },
    {
      id: 'opera',
      name: 'Opera',
      paths: [
        path.join(localAppData, 'Programs', 'Opera', 'opera.exe'),
        path.join(localAppData, 'Programs', 'Opera', 'launcher.exe'),
        path.join(progFiles, 'Opera', 'opera.exe'),
        path.join(progFiles, 'Opera', 'launcher.exe'),
      ],
    },
    {
      id: 'opera-gx',
      name: 'Opera GX',
      paths: [
        path.join(localAppData, 'Programs', 'Opera GX', 'opera.exe'),
        path.join(localAppData, 'Programs', 'Opera GX', 'launcher.exe'),
        path.join(progFiles, 'Opera GX', 'opera.exe'),
        path.join(progFiles, 'Opera GX', 'launcher.exe'),
      ],
    },
    {
      id: 'zen',
      name: 'Zen Browser',
      paths: [
        path.join(progFiles, 'Zen Browser', 'zen.exe'),
        path.join(localAppData, 'Zen Browser', 'zen.exe'),
        path.join(localAppData, 'Programs', 'Zen Browser', 'zen.exe'),
      ],
    },
    {
      id: 'arc',
      name: 'Arc',
      paths: [
        path.join(localAppData, 'Arc', 'Application', 'Arc.exe'),
        path.join(progFiles, 'Arc', 'Application', 'Arc.exe'),
      ],
    },
    {
      id: 'thorium',
      name: 'Thorium',
      paths: [
        path.join(localAppData, 'Thorium', 'Application', 'thorium.exe'),
        path.join(progFiles, 'Thorium', 'Application', 'thorium.exe'),
      ],
    },
    {
      id: 'chromium',
      name: 'Chromium',
      paths: [
        path.join(localAppData, 'Chromium', 'Application', 'chrome.exe'),
        path.join(progFiles, 'Chromium', 'Application', 'chrome.exe'),
      ],
    },
    {
      id: 'librewolf',
      name: 'LibreWolf',
      paths: [
        path.join(progFiles, 'LibreWolf', 'librewolf.exe'),
        path.join(localAppData, 'Programs', 'LibreWolf', 'librewolf.exe'),
      ],
    },
    {
      id: 'waterfox',
      name: 'Waterfox',
      paths: [
        path.join(progFiles, 'Waterfox', 'waterfox.exe'),
      ],
    },
  ];

  const results: Array<{ id: string; name: string; path: string }> = [];
  const seenPaths = new Set<string>();

  const addBrowser = (id: string, name: string, rawPath: string) => {
    const cleaned = rawPath.trim().replace(/^"+|"+$/g, '');
    if (!cleaned || !fs.existsSync(cleaned)) return;
    const norm = path.normalize(cleaned).toLowerCase();
    if (seenPaths.has(norm)) return;
    seenPaths.add(norm);
    results.push({ id, name, path: path.normalize(cleaned) });
  };

  for (const b of knownBrowsers) {
    for (const candidate of b.paths) {
      if (candidate && fs.existsSync(candidate)) {
        addBrowser(b.id, b.name, candidate);
        break;
      }
    }
  }

  // Also inspect Windows StartMenuInternet registry keys for any other registered browsers
  const regRoots = [
    'HKCU\\SOFTWARE\\Clients\\StartMenuInternet',
    'HKLM\\SOFTWARE\\Clients\\StartMenuInternet',
    'HKLM\\SOFTWARE\\WOW6432Node\\Clients\\StartMenuInternet',
  ];

  for (const rootKey of regRoots) {
    try {
      const regCheck = spawnSync('reg', ['query', rootKey, '/s'], {
        windowsHide: true,
        encoding: 'utf-8',
        timeout: 2000,
      });
      if (regCheck.status === 0 && regCheck.stdout) {
        const blocks = regCheck.stdout.split(/\r?\n\r?\n/);
        for (const block of blocks) {
          if (!/\\shell\\open\\command/i.test(block)) continue;
          const exeMatch = block.match(/REG_SZ\s+(?:"([^"]+\.exe)"|([^\r\n]+\.exe))/i);
          const exePath = (exeMatch?.[1] || exeMatch?.[2] || '').trim();
          if (!exePath || /iexplore\.exe/i.test(exePath)) continue;
          const baseName = path.basename(exePath, '.exe');
          const friendlyName =
            /chrome/i.test(baseName)
              ? 'Google Chrome'
              : /msedge/i.test(baseName)
              ? 'Microsoft Edge'
              : /brave/i.test(baseName)
              ? 'Brave Browser'
              : /firefox/i.test(baseName)
              ? 'Mozilla Firefox'
              : /vivaldi/i.test(baseName)
              ? 'Vivaldi'
              : /opera/i.test(baseName)
              ? 'Opera'
              : /zen/i.test(baseName)
              ? 'Zen Browser'
              : /arc/i.test(baseName)
              ? 'Arc'
              : baseName.charAt(0).toUpperCase() + baseName.slice(1);
          addBrowser(baseName.toLowerCase(), friendlyName, exePath);
        }
      }
    } catch {
      // ignore registry query errors
    }
  }

  return results;
}

export async function openPathInVscode(folderPath: string): Promise<{ success: boolean; error?: string }> {
  try {
    const targetPath = normalizeTargetFolderPath(folderPath);
    if (!targetPath) {
      return { success: false, error: 'Chybí cesta ke složce.' };
    }

    if (!fs.existsSync(targetPath)) {
      const msg = `Cílová složka neexistuje na disku: ${targetPath}`;
      diagnosticsService.logAction({
        type: 'error',
        title: 'Otevření ve VS Code selhalo',
        details: msg,
        status: 'error',
      });
      return { success: false, error: msg };
    }

    const config = mainCtx.store.getConfig();
    let vscodeExe = config.vscode?.path?.trim().replace(/^"+|"+$/g, '');

    if (!vscodeExe || !fs.existsSync(vscodeExe)) {
      const detected = detectDefaultVscodePath();
      if (detected) {
        vscodeExe = detected;
      }
    }

    // Prefer direct GUI Code.exe over bin/code.cmd when pointing to standard VS Code install
    if (vscodeExe && /\.(cmd|bat)$/i.test(vscodeExe)) {
      const siblingGuiExe = path.resolve(path.dirname(vscodeExe), '..', 'Code.exe');
      if (fs.existsSync(siblingGuiExe)) {
        vscodeExe = siblingGuiExe;
      }
    }

    const cleanEnv = createCleanChildEnv();

    if (vscodeExe && fs.existsSync(vscodeExe)) {
      const isCmd = /\.(cmd|bat)$/i.test(vscodeExe);
      const child = isCmd
        ? spawn(
            process.env.ComSpec || 'cmd.exe',
            ['/d', '/s', '/c', `""${vscodeExe}" --new-window "${targetPath}""`],
            {
              windowsVerbatimArguments: true,
              detached: true,
              windowsHide: true,
              stdio: 'ignore',
              env: cleanEnv,
            }
          )
        : spawn(vscodeExe, ['--new-window', targetPath], {
            shell: false,
            detached: true,
            // windowsHide MUST be false for GUI Code.exe so Windows grants foreground window activation (SW_SHOWNORMAL)
            windowsHide: false,
            stdio: 'ignore',
            env: cleanEnv,
          });

      child.on('error', (spawnErr) => {
        console.error('[Main] VS Code spawn error:', spawnErr);
      });
      child.unref();

      diagnosticsService.logAction({
        type: 'action',
        title: 'Otevření složky ve VS Code',
        details: targetPath,
        status: 'success',
      });
      return { success: true };
    }

    // Fallback: invoke code via cmd.exe with safe verbatim quoting
    const child = spawn(
      process.env.ComSpec || 'cmd.exe',
      ['/d', '/s', '/c', `"code --new-window "${targetPath}""`],
      {
        windowsVerbatimArguments: true,
        detached: true,
        windowsHide: true,
        stdio: 'ignore',
        env: cleanEnv,
      }
    );
    child.unref();

    diagnosticsService.logAction({
      type: 'action',
      title: 'Otevření složky ve VS Code (PATH)',
      details: targetPath,
      status: 'success',
    });
    return { success: true };
  } catch (err: any) {
    diagnosticsService.logAction({
      type: 'error',
      title: 'Chyba při spouštění VS Code',
      details: err?.message || String(err),
      status: 'error',
    });
    return { success: false, error: err?.message || 'Nepodařilo se spustit VS Code.' };
  }
}

export function detectDefaultAndroidStudioPath(): string | null {
  const localAppData = process.env.LOCALAPPDATA || '';
  const progFiles = process.env['ProgramFiles'] || 'C:\\Program Files';
  const progFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';

  const candidates = [
    path.join(progFiles, 'Android', 'Android Studio', 'bin', 'studio64.exe'),
    path.join(localAppData, 'Programs', 'Android Studio', 'bin', 'studio64.exe'),
    path.join(progFilesX86, 'Android', 'Android Studio', 'bin', 'studio64.exe'),
    path.join(progFiles, 'Google', 'Android Studio', 'bin', 'studio64.exe'),
  ];

  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) {
      return candidate;
    }
  }

  // Check JetBrains Toolbox apps directory for Android Studio
  try {
    const toolboxDir = path.join(localAppData, 'JetBrains', 'Toolbox', 'apps', 'AndroidStudio', 'ch-0');
    if (fs.existsSync(toolboxDir)) {
      const versions = fs.readdirSync(toolboxDir);
      for (const ver of versions) {
        const candidate = path.join(toolboxDir, ver, 'bin', 'studio64.exe');
        if (fs.existsSync(candidate)) {
          return candidate;
        }
      }
    }
  } catch {}

  // Check if 'studio64.exe' or 'studio.bat' is available in PATH
  try {
    const checkExe = spawnSync('where', ['studio64.exe'], { windowsHide: true, encoding: 'utf-8' });
    if (checkExe.status === 0 && checkExe.stdout) {
      const firstLine = checkExe.stdout.split(/\r?\n/)[0]?.trim();
      if (firstLine && fs.existsSync(firstLine)) {
        return firstLine;
      }
    }
    const checkBat = spawnSync('where', ['studio.bat'], { windowsHide: true, encoding: 'utf-8' });
    if (checkBat.status === 0 && checkBat.stdout) {
      const firstLine = checkBat.stdout.split(/\r?\n/)[0]?.trim();
      if (firstLine && fs.existsSync(firstLine)) {
        return firstLine;
      }
    }
  } catch {}

  return null;
}

export async function openPathInAndroidStudio(folderPath: string): Promise<{ success: boolean; error?: string }> {
  try {
    const targetPath = normalizeTargetFolderPath(folderPath);
    if (!targetPath) {
      return { success: false, error: 'Chybí cesta ke složce.' };
    }

    const config = mainCtx.store.getConfig();
    let studioExe = config.androidStudio?.path?.trim().replace(/^"+|"+$/g, '');

    if (!studioExe || !fs.existsSync(studioExe)) {
      const detected = detectDefaultAndroidStudioPath();
      if (detected) {
        studioExe = detected;
      }
    }

    const cleanEnv = createCleanChildEnv();

    if (studioExe && fs.existsSync(studioExe)) {
      const isCmd = /\.(cmd|bat)$/i.test(studioExe);
      const child = isCmd
        ? spawn(
            process.env.ComSpec || 'cmd.exe',
            ['/d', '/s', '/c', `""${studioExe}" "${targetPath}""`],
            {
              windowsVerbatimArguments: true,
              detached: true,
              windowsHide: true,
              stdio: 'ignore',
              env: cleanEnv,
            }
          )
        : spawn(studioExe, [targetPath], {
            shell: false,
            detached: true,
            windowsHide: false,
            stdio: 'ignore',
            env: cleanEnv,
          });
      child.unref();
      return { success: true };
    }

    const child = spawn(
      process.env.ComSpec || 'cmd.exe',
      ['/d', '/s', '/c', `"studio64 "${targetPath}""`],
      {
        windowsVerbatimArguments: true,
        detached: true,
        windowsHide: true,
        stdio: 'ignore',
        env: cleanEnv,
      }
    );
    child.unref();
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Nepodařilo se spustit Android Studio.' };
  }
}

export function isAndroidProjectFolder(folderPath: string): boolean {
  if (!folderPath) return false;
  try {
    if (!fs.existsSync(folderPath)) return false;
    const markers = [
      path.join(folderPath, 'build.gradle'),
      path.join(folderPath, 'build.gradle.kts'),
      path.join(folderPath, 'settings.gradle'),
      path.join(folderPath, 'settings.gradle.kts'),
      path.join(folderPath, 'app', 'build.gradle'),
      path.join(folderPath, 'app', 'build.gradle.kts'),
      path.join(folderPath, 'app', 'src', 'main', 'AndroidManifest.xml'),
      path.join(folderPath, 'AndroidManifest.xml'),
    ];
    return markers.some((m) => fs.existsSync(m));
  } catch {
    return false;
  }
}
