const { autoUpdater } = require('electron-updater');
const { app, BrowserWindow, shell, ipcMain, safeStorage, dialog, clipboard } = require('electron');
const path = require('path');
const http = require('http');
const os = require('os');
const crypto = require('crypto');

const fs = require('fs');
const { createLicenseVault, createBackupStore, crashReport, scrubError } = require('./local-protection.cjs');

let mainWindow = null;
let syncServer = null;
let syncPayload = '';
let syncToken = '';

// Sistema de diagnóstico y registro seguro para depurar errores de carga en producción
const logDir = path.join(app.getPath('userData'), 'logs');
const logFile = path.join(logDir, 'app-runtime.log');

function logDiagnostic(level, message, details = '') {
  const timestamp = new Date().toISOString();
  const line = `[${timestamp}] [${level}] ${scrubError(message)} ${details ? scrubError(JSON.stringify(details)) : ''}\n`;
  try {
    if (!fs.existsSync(logDir)) {
      fs.mkdirSync(logDir, { recursive: true });
    }
    fs.appendFileSync(logFile, line);
  } catch {
    // Silencioso
  }
  if (level === 'ERROR' || level === 'FATAL') {
    console.error(`[${level}]`, scrubError(message), scrubError(JSON.stringify(details)));
  } else {
    console.log(`[${level}]`, scrubError(message), scrubError(JSON.stringify(details)));
  }
}

// Capturar excepciones globales del proceso principal
process.on('uncaughtException', (err) => {
  reportNativeCrash('Excepción del proceso principal', err?.stack || err?.message || String(err));
});

process.on('unhandledRejection', (reason) => {
  reportNativeCrash('Promesa no controlada', reason?.stack || reason?.message || String(reason));
});

const backupStore = createBackupStore(path.join(app.getPath('userData'), 'GEVEN', 'Backups'));
const licenseVault = createLicenseVault(path.join(app.getPath('userData'), 'GEVEN', 'Protected'), safeStorage);
let crashDialogOpen = false;
function recordCrash(type, details) {
  const now = new Date();
  const report = crashReport(type, details, app.getVersion(), now);
  const day = `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}-${String(now.getDate()).padStart(2,'0')}`;
  try {
    fs.mkdirSync(logDir, { recursive: true });
    fs.appendFileSync(path.join(logDir, `crash-${day}.log`), `${report}\n${'-'.repeat(50)}\n`, { mode: 0o600 });
  } catch { /* El aviso sigue funcionando aunque el disco no admita escrituras. */ }
  return report;
}
function reportNativeCrash(type, details) {
  const report = recordCrash(type, details);
  if (!app.isReady()) { app.once('ready', () => showCrashDialog(report)); return; }
  showCrashDialog(report);
}
async function showCrashDialog(report) {
  if (crashDialogOpen) return;
  crashDialogOpen = true;
  try {
    const result = await dialog.showMessageBox({ type: 'error', title: 'Error en GEVEN', message: 'Se produjo un error en GEVEN', detail: report, buttons: ['Copiar Error', 'Cerrar'], defaultId: 0, cancelId: 1, noLink: true });
    if (result.response === 0) clipboard.writeText(report);
  } finally { crashDialogOpen = false; }
}
function trustedSender(event) {
  if (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) throw new Error('Acceso no permitido');
  const url = new URL(event.senderFrame.url);
  if (url.protocol !== 'file:' || path.resolve(decodeURIComponent(url.pathname).replace(/^\/(?:([A-Za-z]):)/, '$1:')) !== path.resolve(loadedIndexHtml)) throw new Error('Origen no permitido');
}
let loadedIndexHtml = '';
for (const operation of ['read', 'write', 'remove']) {
  ipcMain.on(`license:${operation}`, (event, key, value) => {
    try { trustedSender(event); event.returnValue = { ok: true, value: licenseVault[operation](key, value) ?? null }; }
    catch { event.returnValue = { ok: false }; }
  });
}
ipcMain.handle('backups:read', event => { trustedSender(event); return backupStore.read(); });
ipcMain.handle('backups:write', (event, content) => { trustedSender(event); return backupStore.write(content); });
ipcMain.handle('backups:replace', (event, snapshot) => { trustedSender(event); return backupStore.replace(snapshot); });
ipcMain.handle('crash:record', (event, type, details) => { trustedSender(event); recordCrash(type, details); });

function localIpv4() {
  for (const addresses of Object.values(os.networkInterfaces())) {
    for (const address of addresses || []) {
      if (address.family === 'IPv4' && !address.internal) return address.address;
    }
  }
  return null;
}

function stopSyncServer() {
  if (syncServer) syncServer.close();
  syncServer = null;
  syncPayload = '';
  syncToken = '';
}

function createWindow() {
  logDiagnostic('INFO', 'Iniciando creación de ventana principal', { isPackaged: app.isPackaged, version: app.getVersion() });

  const appIconPath = path.join(__dirname, '..', 'resources', 'icon.ico');

  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: '#ffffff',
    show: false,
    paintWhenInitiallyHidden: true,
    autoHideMenuBar: true,
    frame: false,
    titleBarStyle: 'hidden',
    icon: fs.existsSync(appIconPath) ? appIconPath : undefined,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      preload: path.join(__dirname, 'preload.cjs'),
      devTools: false,
    },
  });

  // Capturar mensajes de consola del renderer y guardarlos en el log de diagnóstico
  mainWindow.webContents.on('console-message', (_event, level, message, line, sourceId) => {
    const levels = ['DEBUG', 'INFO', 'WARN', 'ERROR'];
    const lvl = levels[level] || 'RENDERER';
    logDiagnostic(lvl, `[Renderer] ${message}`, { sourceId, line });
  });

  mainWindow.webContents.on('did-fail-load', (_event, code, description, _url, isMainFrame) => {
    if (isMainFrame === false || code === -3) return;
    reportNativeCrash('Error de carga', `${code}: ${description}`);
  });
  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    reportNativeCrash('Crash de la interfaz', JSON.stringify(details));
  });
  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (input.key === 'F12' || ((input.control || input.meta) && input.shift && ['i', 'j', 'c'].includes(input.key.toLowerCase()))) event.preventDefault();
  });
  mainWindow.removeMenu();

  // Localizar index.html con comprobación de rutas alternativas
  let indexHtml = path.join(__dirname, '..', 'dist', 'index.html');
  if (!fs.existsSync(indexHtml)) {
    const altAppPath = path.join(app.getAppPath(), 'dist', 'index.html');
    if (fs.existsSync(altAppPath)) {
      indexHtml = altAppPath;
    }
  }
  logDiagnostic('INFO', 'Cargando index.html desde:', indexHtml);

  loadedIndexHtml = indexHtml;
  mainWindow.loadFile(indexHtml).catch((err) => {
    reportNativeCrash('Error al abrir GEVEN', err?.stack || err?.message || String(err));
  });

  mainWindow.once('ready-to-show', () => {
    logDiagnostic('INFO', 'Ventana principal lista para mostrarse (ready-to-show)');
    mainWindow?.show();
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://') || url.startsWith('mailto:')) {
      shell.openExternal(url);
      return { action: 'deny' };
    }
    return { action: 'allow' };
  });

  mainWindow.on('maximize', () => mainWindow?.webContents.send('window:maximized', true));
  mainWindow.on('unmaximize', () => mainWindow?.webContents.send('window:maximized', false));
  mainWindow.on('closed', () => { mainWindow = null; });
}

// IPC: controles de ventana
ipcMain.handle('window:minimize', () => mainWindow?.minimize());
ipcMain.handle('window:toggle-maximize', () => {
  if (!mainWindow) return false;
  if (mainWindow.isMaximized()) mainWindow.unmaximize();
  else mainWindow.maximize();
  return mainWindow.isMaximized();
});
ipcMain.handle('window:close', () => mainWindow?.close());
ipcMain.handle('window:is-maximized', () => !!mainWindow?.isMaximized());

// IPC: sincronización local
ipcMain.handle('sync:start', async (_event, payload) => {
  stopSyncServer();
  const ip = localIpv4();
  if (!ip) throw new Error('Conecta esta computadora a la misma red Wi-Fi del empleado.');
  syncPayload = String(payload || '');
  syncToken = crypto.randomUUID();

  syncServer = http.createServer((request, response) => {
    if (request.method !== 'GET' || request.url !== `/sync/${syncToken}`) {
      response.writeHead(404).end('Not found');
      return;
    }
    response.writeHead(200, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-store',
    });
    response.end(syncPayload);
  });

  await new Promise((resolve, reject) => {
    syncServer.once('error', reject);
    syncServer.listen(0, '0.0.0.0', resolve);
  });

  const address = syncServer.address();
  if (!address || typeof address === 'string') throw new Error('No se pudo abrir la transferencia local.');
  return `http://${ip}:${address.port}/sync/${syncToken}`;
});

ipcMain.handle('sync:stop', () => stopSyncServer());

// APP READY
app.whenReady().then(() => {
  createWindow();

  // CONFIGURAR AUTO-UPDATER
  autoUpdater.logger = console;
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.allowPrerelease = true; // Permite releases marcados como prerelease en GitHub
  autoUpdater.allowDowngrade = false;

  autoUpdater.setFeedURL({
    provider: 'github',
    owner: 'JulioC9808-ops',
    repo: 'Sistema-Updates',
    private: false
  });

  // EVENTOS DEL AUTO-UPDATER
  autoUpdater.on('checking-for-update', () => {
    console.log('[AutoUpdater] Comprobando actualizaciones en JulioC9808-ops/Sistema-Updates...');
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('update_checking');
    }
  });

  autoUpdater.on('update-available', (info) => {
    console.log('[AutoUpdater] Actualización disponible:', info?.version);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('update_available', info);
    }
  });

  autoUpdater.on('update-not-available', (info) => {
    console.log('[AutoUpdater] No hay actualizaciones disponibles:', info?.version);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('update_not_available', info);
    }
  });

  autoUpdater.on('download-progress', (progress) => {
    const percent = progress ? progress.percent : 0;
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('update_progress', percent);
    }
  });

  autoUpdater.on('update-downloaded', (info) => {
    console.log('[AutoUpdater] Actualización descargada exitosamente:', info?.version);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('update_downloaded', info);
    }
  });

  autoUpdater.on('error', (err) => {
    console.warn('[AutoUpdater] Aviso o error en comprobación:', err?.message || err);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('update_error', err?.message || String(err));
    }
  });

  // Comprobación inicial diferida para arranque rápido y no bloqueante
  setTimeout(() => {
    try {
      autoUpdater.checkForUpdates().catch((err) => {
        console.warn('[AutoUpdater] Comprobación inicial no completada:', err?.message || err);
      });
    } catch (e) {
      console.warn('[AutoUpdater] Error al comprobar actualización al inicio:', e);
    }
  }, 3500);
});

// IPC: comprobación manual de actualización
ipcMain.handle('update:check', async () => {
  try {
    const result = await autoUpdater.checkForUpdates();
    return {
      success: true,
      updateInfo: result?.updateInfo || null,
    };
  } catch (err) {
    console.warn('[AutoUpdater] Error en update:check IPC:', err?.message || err);
    return {
      success: false,
      error: err?.message || String(err),
    };
  }
});

// IPC: aplicar update desde el renderer
ipcMain.on('apply_update', () => {
  try {
    autoUpdater.quitAndInstall(false, true);
  } catch (err) {
    console.error('[AutoUpdater] Error ejecutando quitAndInstall:', err);
  }
});

app.on('window-all-closed', () => {
  stopSyncServer();
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
