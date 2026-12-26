const fs = require('node:fs');
const path = require('node:path');

const LICENSE_KEYS = new Set(['license_state', 'license_key', 'employee_license', 'employee_license_last_seen']);

function createLicenseVault(directory, encryption) {
  function fileFor(key) {
    if (!LICENSE_KEYS.has(key)) throw new Error('Clave no permitida');
    if (!encryption.isEncryptionAvailable()) throw new Error('El cifrado de Windows no está disponible');
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    return path.join(directory, `${key}.bin`);
  }
  return {
    read(key) {
      const file = fileFor(key);
      return fs.existsSync(file) ? encryption.decryptString(fs.readFileSync(file)) : null;
    },
    write(key, value) {
      if (typeof value !== 'string' || value.length > 65536) throw new Error('Valor no permitido');
      const file = fileFor(key);
      fs.writeFileSync(`${file}.tmp`, encryption.encryptString(value), { mode: 0o600 });
      fs.renameSync(`${file}.tmp`, file);
    },
    remove(key) { fs.rmSync(fileFor(key), { force: true }); },
  };
}

function createBackupStore(directory) {
  const latest = path.join(directory, 'backup.gvbak');
  const old = path.join(directory, 'backup.old.gvbak');
  return {
    directory,
    read() {
      return {
        latest: fs.existsSync(latest) ? fs.readFileSync(latest, 'utf8') : null,
        old: fs.existsSync(old) ? fs.readFileSync(old, 'utf8') : null,
        directory,
      };
    },
    replace(snapshot) {
      fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
      for (const [file, content] of [[latest, snapshot.latest], [old, snapshot.old]]) {
        if (content === null) continue;
        if (typeof content !== 'string' || !content.startsWith('GV_SECURE_BACKUP_V2::')) throw new Error('Copia inválida');
        fs.writeFileSync(`${file}.pending`, content, { mode: 0o600 });
        fs.renameSync(`${file}.pending`, file);
      }
      return this.read();
    },
    write(content) {
      if (typeof content !== 'string' || !content.startsWith('GV_SECURE_BACKUP_V2::')) throw new Error('Copia inválida');
      fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
      const stage = path.join(directory, 'backup.pending');
      // Persistir y verificar la nueva copia ANTES de tocar las dos anteriores.
      const fd = fs.openSync(stage, 'w', 0o600);
      try { fs.writeFileSync(fd, content, 'utf8'); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      if (fs.readFileSync(stage, 'utf8') !== content) throw new Error('No se pudo verificar la copia');
      if (fs.existsSync(latest)) {
        fs.copyFileSync(latest, `${old}.pending`);
        fs.renameSync(`${old}.pending`, old);
      }
      fs.renameSync(stage, latest);
      return this.read();
    },
  };
}

function scrubError(value) {
  return String(value ?? '').slice(0, 16000)
    .replace(/(password|passwordHint|license_key|licenseCode|token|authorization|secret)(["']?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;]+)/gi, '$1$2[OCULTO]')
    .replace(/GVLIC-V1-[A-Z0-9-]+/gi, '[LICENCIA OCULTA]');
}

function crashReport(type, details, version, date = new Date()) {
  return `GEVEN ${version}\nFecha y hora: ${date.toLocaleString('es-ES', { hour12: false })}\nTipo: ${scrubError(type)}\n${scrubError(details)}\nReporte este error al +53 51616816 o en la página web del programa.`;
}

module.exports = { createLicenseVault, createBackupStore, crashReport, scrubError };