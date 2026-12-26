import { expect, it } from 'vitest';
import { buildCrashReport, persistCrash } from './crashReport';
it('muestra tipo de crash, fecha y hora, contacto y oculta contraseñas', () => {
  const report = buildCrashReport('Error de ejecución', new Error('password=PRIVADO'), new Date('2026-12-25T22:30:00Z'));
  expect(report.text).toContain('Error de ejecución'); expect(report.text).toContain('Fecha y hora:'); expect(report.text).toContain('+53 51616816'); expect(report.text).not.toContain('PRIVADO');
});
it('conserva el historial de crashes en orden con fecha y hora', () => {
  localStorage.removeItem('geven_crash_history');
  persistCrash(buildCrashReport('Primero', '1', new Date('2026-12-25T22:30:00Z')));
  persistCrash(buildCrashReport('Segundo', '2', new Date('2026-12-25T22:31:00Z')));
  const records = JSON.parse(localStorage.getItem('geven_crash_history')!);
  expect(records.map((record: { type: string }) => record.type)).toEqual(['Primero', 'Segundo']);
  expect(records[1].date).toBe('2026-12-25T22:31:00.000Z');
});