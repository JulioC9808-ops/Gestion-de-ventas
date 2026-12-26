import { afterEach, expect, it, vi } from 'vitest';
import { protectedStorage } from './protectedStorage';
afterEach(() => { delete window.desktopBridge; localStorage.clear(); });
it('migra licencia existente a cifrado y elimina el texto plano solo tras guardarla', () => {
  localStorage.setItem('license_state', 'licencia-prueba');
  const write = vi.fn(() => ({ ok: true }));
  window.desktopBridge = { licenseVault: { read: () => ({ ok: true, value: null }), write, remove: () => ({ ok: true }) } };
  expect(protectedStorage.getItem('license_state')).toBe('licencia-prueba');
  expect(write).toHaveBeenCalledWith('license_state', 'licencia-prueba');
  expect(localStorage.getItem('license_state')).toBeNull();
});
it('si falla el cifrado, conserva los datos originales y no acepta la licencia', () => {
  localStorage.setItem('license_state', 'licencia-prueba');
  window.desktopBridge = { licenseVault: { read: () => ({ ok: true, value: null }), write: () => ({ ok: false }), remove: () => ({ ok: true }) } };
  expect(() => protectedStorage.getItem('license_state')).toThrow();
  expect(localStorage.getItem('license_state')).toBe('licencia-prueba');
});