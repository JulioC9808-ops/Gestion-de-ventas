// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
const require = createRequire(import.meta.url);
const { createBackupStore, createLicenseVault, crashReport } = require('../../electron/local-protection.cjs');
const dirs: string[] = [];
function directory() { const dir = mkdtempSync(join(tmpdir(), 'geven-test-')); dirs.push(dir); return dir; }
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const backup = (name: string) => `GV_SECURE_BACKUP_V2::checksum::${name}`;

describe('dos archivos de respaldo', () => {
  it('la primera copia crea solo backup.gvbak', () => {
    const dir = directory(); createBackupStore(dir).write(backup('1'));
    expect(readdirSync(dir)).toEqual(['backup.gvbak']);
  });
  it('la segunda copia conserva la primera como old', () => {
    const store = createBackupStore(directory()); store.write(backup('1')); store.write(backup('2'));
    expect(store.read()).toMatchObject({ latest: backup('2'), old: backup('1') });
  });
  it('la tercera elimina la más antigua y solo mantiene dos archivos', () => {
    const dir = directory(); const store = createBackupStore(dir);
    for (const value of ['1', '2', '3', '4']) store.write(backup(value));
    expect(store.read()).toMatchObject({ latest: backup('4'), old: backup('3') });
    expect(readdirSync(dir).sort()).toEqual(['backup.gvbak', 'backup.old.gvbak']);
  });
  it('una copia rechazada no modifica las dos existentes', () => {
    const store = createBackupStore(directory()); store.write(backup('1')); store.write(backup('2'));
    expect(() => store.write('incorrecto')).toThrow();
    expect(store.read()).toMatchObject({ latest: backup('2'), old: backup('1') });
  });
  it('busca las mismas copias al volver a abrir el programa', () => {
    const dir = directory(); createBackupStore(dir).write(backup('1'));
    expect(createBackupStore(dir).read().latest).toBe(backup('1'));
  });
  it('migra las dos copias sin cambiar su orden', () => {
    const store = createBackupStore(directory());
    store.replace({ latest: backup('reciente'), old: backup('anterior') });
    expect(store.read()).toMatchObject({ latest: backup('reciente'), old: backup('anterior') });
  });
});

function encryption(key = randomBytes(32)) {
  return {
    isEncryptionAvailable: () => true,
    encryptString(value: string) {
      const iv = randomBytes(12); const cipher = createCipheriv('aes-256-gcm', key, iv);
      const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), encrypted]);
    },
    decryptString(data: Buffer) {
      const cipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
      cipher.setAuthTag(data.subarray(12, 28));
      return Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString('utf8');
    },
  };
}
describe('almacenamiento de licencia', () => {
  it('almacena cifrado y recupera con la misma clave del sistema', () => {
    const dir = directory(); const vault = createLicenseVault(dir, encryption());
    vault.write('license_state', 'LICENCIA-DE-PRUEBA');
    expect(readFileSync(join(dir, 'license_state.bin')).includes(Buffer.from('LICENCIA-DE-PRUEBA'))).toBe(false);
    expect(vault.read('license_state')).toBe('LICENCIA-DE-PRUEBA');
  });
  it('no descifra con la identidad de otro sistema', () => {
    const dir = directory(); createLicenseVault(dir, encryption()).write('license_state', 'prueba');
    expect(() => createLicenseVault(dir, encryption()).read('license_state')).toThrow();
  });
  it('rechaza claves y rutas arbitrarias', () => {
    const vault = createLicenseVault(directory(), encryption());
    expect(() => vault.write('../otro', 'prueba')).toThrow();
  });
  it('no vuelve a texto plano cuando falta el cifrado', () => {
    const dir = directory(); const vault = createLicenseVault(dir, { isEncryptionAvailable: () => false });
    expect(() => vault.write('license_state', 'prueba')).toThrow();
    expect(readdirSync(dir)).toEqual([]);
  });
  it('un archivo manipulado no se acepta', () => {
    const dir = directory(); const vault = createLicenseVault(dir, encryption());
    vault.write('license_state', 'prueba'); writeFileSync(join(dir, 'license_state.bin'), 'corrupto');
    expect(() => vault.read('license_state')).toThrow();
  });
});
it('reporte de crash con fecha, hora, contacto y sin credenciales', () => {
  const report = crashReport('Error de carga', 'password=PRIVADO token=PRIVADO', '1', new Date('2026-12-25T22:30:00Z'));
  expect(report).toContain('Fecha y hora:'); expect(report).toContain('22:30:00');
  expect(report).toContain('+53 51616816'); expect(report).not.toContain('PRIVADO');
});