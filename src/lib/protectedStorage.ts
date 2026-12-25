/** Windows: cifrado por cuenta/equipo mediante Electron safeStorage. Nunca volver a texto plano si falla. */
export const protectedStorage = {
  getItem(key: string): string | null {
    const vault = window.desktopBridge?.licenseVault;
    if (!vault) return localStorage.getItem(key);
    const result = vault.read(key);
    if (!result.ok) throw new Error('No se pudo leer la licencia protegida');
    if (result.value !== null) {
      localStorage.removeItem(key);
      return result.value;
    }
    const legacy = localStorage.getItem(key);
    if (legacy !== null) {
      this.setItem(key, legacy);
      return legacy;
    }
    return null;
  },
  setItem(key: string, value: string) {
    const vault = window.desktopBridge?.licenseVault;
    if (!vault) { localStorage.setItem(key, value); return; }
    if (!vault.write(key, value).ok) throw new Error('No se pudo guardar la licencia protegida');
    localStorage.removeItem(key);
  },
  removeItem(key: string) {
    const vault = window.desktopBridge?.licenseVault;
    if (vault && !vault.remove(key).ok) throw new Error('No se pudo eliminar la licencia protegida');
    localStorage.removeItem(key);
  },
};