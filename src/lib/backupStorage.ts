import { Capacitor } from '@capacitor/core';
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem';

const ROOT = 'GEVEN/Backups';
const LATEST = `${ROOT}/backup.gvbak`;
const OLD = `${ROOT}/backup.old.gvbak`;
let queue: Promise<unknown> = Promise.resolve();

async function readAndroidFile(path: string) {
  try {
    await Filesystem.stat({ path, directory: Directory.Data });
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === 'OS-PLUG-FILE-0008' || /not exist|not found|ENOENT/i.test(String((error as Error).message))) return null;
    throw error;
  }
  const result = await Filesystem.readFile({ path, directory: Directory.Data, encoding: Encoding.UTF8 });
  return String(result.data);
}

export function hasNativeBackupStorage() {
  return !!window.desktopBridge?.backups || Capacitor.isNativePlatform();
}

/** Migración en las mismas rutas sin crear versiones ni alterar la fecha de los respaldos. */
export async function replaceStoredBackups(snapshot: { latest: string | null; old: string | null }) {
  if (window.desktopBridge?.backups) return window.desktopBridge.backups.replace(snapshot);
  for (const [path, key, content] of [[LATEST, 'gv_auto_backup_latest', snapshot.latest], [OLD, 'gv_auto_backup_old', snapshot.old]]) {
    if (content === null) continue;
    if (Capacitor.isNativePlatform()) {
      await Filesystem.writeFile({ path: `${path}.pending`, data: content, directory: Directory.Data, encoding: Encoding.UTF8, recursive: true });
      await Filesystem.rename({ from: `${path}.pending`, to: path, directory: Directory.Data });
    } else localStorage.setItem(key, content);
  }
  return readStoredBackups();
}

export async function readStoredBackups() {
  if (window.desktopBridge?.backups) return window.desktopBridge.backups.read();
  if (Capacitor.isNativePlatform()) return { latest: await readAndroidFile(LATEST), old: await readAndroidFile(OLD), directory: ROOT };
  return { latest: localStorage.getItem('gv_auto_backup_latest'), old: localStorage.getItem('gv_auto_backup_old'), directory: 'Almacenamiento del navegador' };
}

/** Cola única para que dos peticiones simultáneas no pierdan la copia anterior. */
export function writeStoredBackup(content: string) {
  const job = queue.catch(() => {}).then(async () => {
    if (window.desktopBridge?.backups) return window.desktopBridge.backups.write(content);
    if (Capacitor.isNativePlatform()) {
      const current = await readStoredBackups();
      const pending = `${ROOT}/backup.pending`;
      await Filesystem.writeFile({ path: pending, directory: Directory.Data, encoding: Encoding.UTF8, data: content, recursive: true });
      if (await readAndroidFile(pending) !== content) throw new Error('No se pudo verificar la copia');
      if (current.latest) await Filesystem.writeFile({ path: OLD, directory: Directory.Data, encoding: Encoding.UTF8, data: current.latest, recursive: true });
      await Filesystem.rename({ from: pending, to: LATEST, directory: Directory.Data });
      return readStoredBackups();
    }
    const latest = localStorage.getItem('gv_auto_backup_latest');
    if (latest) localStorage.setItem('gv_auto_backup_old', latest);
    localStorage.setItem('gv_auto_backup_latest', content);
    return readStoredBackups();
  });
  queue = job;
  return job;
}