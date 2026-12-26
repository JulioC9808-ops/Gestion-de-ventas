import type { User } from '@/types';

export type BackupUser = Pick<User, 'id' | 'username' | 'name' | 'role' | 'createdAt' | 'salaryPercent' | 'avatarUrl'>;

export function stripLoginInformation(users: User[]): BackupUser[] {
  return users.map(({ id, username, name, role, createdAt, salaryPercent, avatarUrl }) => ({ id, username, name, role, createdAt, salaryPercent, avatarUrl }));
}

/** Restaurar identidades no cambia credenciales existentes ni inventa contraseñas nuevas. */
export function restoreBackupUsers(incoming: BackupUser[], local: User[]): User[] {
  return incoming.map(user => {
    const existing = local.find(item => item.id === user.id && item.username === user.username);
    return { ...user, password: existing?.password || '', passwordHint: existing?.passwordHint || null };
  });
}