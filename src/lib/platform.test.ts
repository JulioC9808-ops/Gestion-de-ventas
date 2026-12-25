import { afterEach, expect, it, vi } from 'vitest';
import { isMobileDevice } from './platform';
afterEach(() => { delete window.Capacitor; vi.restoreAllMocks(); });
it('PC sigue siendo PC con ventana estrecha y mantiene sus tres opciones', () => {
  vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(631);
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Windows Electron');
  expect(isMobileDevice()).toBe(false);
});
it('Android nativo solo ofrece navegación lateral incluso con pantalla amplia', () => {
  window.Capacitor = { isNativePlatform: () => true } as typeof window.Capacitor;
  vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(1280);
  expect(isMobileDevice()).toBe(true);
});
