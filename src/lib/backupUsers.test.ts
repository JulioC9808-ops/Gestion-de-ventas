import { describe, expect, it } from 'vitest';
import { stripLoginInformation, restoreBackupUsers } from './backupUsers';
import { buildCleanBackupPayload, parseBackupString } from './backupUtils';
import type { User, AppSettings } from '@/types';
const user: User = { id: 'u1', username: 'empleado', name: 'Empleado', role: 'employee', password: 'PRIVADO', passwordHint: 'PISTA PRIVADA', createdAt: '2026-12-25', salaryPercent: 5 };
describe('backups sin información de inicio de sesión', () => {
  it('conserva la identidad del usuario, sin contraseña ni pista', () => {
    const [saved] = stripLoginInformation([user]);
    expect(saved).toMatchObject({ id: 'u1', username: 'empleado', name: 'Empleado', role: 'employee', salaryPercent: 5 });
    expect(saved).not.toHaveProperty('password'); expect(saved).not.toHaveProperty('passwordHint');
  });
  it('el respaldo completo no incluye sesiones, credenciales o licencias', () => {
    const payload = buildCleanBackupPayload({ products: [], stock: [], movements: [], reports: [], users: [user], settings: { businessName: 'Prueba', license: 'LICENCIA PRIVADA', currentUser: user } as unknown as AppSettings });
    const json = JSON.stringify(payload);
    expect(payload.users).toHaveLength(1); expect(json).not.toContain('PRIVADO'); expect(json).not.toContain('PISTA PRIVADA'); expect(json).not.toContain('LICENCIA PRIVADA'); expect(json).not.toContain('currentUser');
  });
  it('al restaurar no cambia la contraseña existente del usuario', () => {
    expect(restoreBackupUsers(stripLoginInformation([user]), [user])[0].password).toBe('PRIVADO');
  });
  it('un usuario de otro dispositivo requiere establecer una contraseña', () => {
    expect(restoreBackupUsers(stripLoginInformation([user]), [])[0].password).toBe('');
  });
  it('también elimina credenciales de respaldos antiguos importados', () => {
    const parsed = parseBackupString(JSON.stringify({ users: [user], products: [], license: 'LICENCIA PRIVADA' }));
    expect(parsed.users[0]).not.toHaveProperty('password'); expect(parsed.users[0]).not.toHaveProperty('passwordHint');
  });
});