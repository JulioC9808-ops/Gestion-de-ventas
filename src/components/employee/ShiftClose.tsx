import React, { useState, useMemo, useEffect } from 'react';
import HelpTip from '@/components/HelpTip';
import { useData } from '@/contexts/DataContext';
import { useAuth } from '@/contexts/AuthContext';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { toast } from 'sonner';
import type { SaleItem, Transfer, VipSale, ShiftReport } from '@/types';
import { Check, Plus, Printer, LogOut, Pencil, ArrowLeft, Package, Coffee, UtensilsCrossed, Sandwich, QrCode } from 'lucide-react';
import AnimatedTrash from '@/components/ui/animated-trash';
import { playTrashSound, playShiftCloseSound } from '@/lib/soundUtils';
import { isMobileDevice } from '@/lib/platform';
import { getPendingShift, setPendingShift, clearPendingShift } from '@/lib/syncStore';
import { startShiftShare, stopShiftShare } from '@/lib/syncTransport';
import QrDisplay from '@/components/QrDisplay';
import QrScannerModal from '@/components/QrScannerModal';
import { triggerHaptic } from '@/lib/haptics';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { safeRandomId } from '@/lib/utils';
import { useReceiptModal } from '@/lib/receiptModalStore';
import {
  getHavanaNow,
  detectShiftType,
  detectSmartShift,
  getSessionLoginTime,
  getClosedShiftsForDate,
  isShiftAlreadyClosedToday,
  getShiftInfo,
  formatHavanaTime,
  formatHavanaDate,
  formatClosureSummary,
  type ShiftType,
} from '@/lib/havanaTime';

const DENOMINATIONS = [20000, 10000, 5000, 2000, 1000, 500, 200, 100, 50, 20, 10, 5, 3, 1];

export default function ShiftClose() {
  const { products, getStockQuantity, reduceStock, addReport, settings, users, reports } = useData();
  const { currentUser, logout } = useAuth();
  const { openReceipt } = useReceiptModal();
  const [step, setStep] = useState<1 | 2 | 3 | 'sync'>(1);
  const [isClosing, setIsClosing] = useState(false);
  const [scanAckOpen, setScanAckOpen] = useState(false);
  const [shareCode, setShareCode] = useState<string | null>(null);
  const [shareError, setShareError] = useState<string | null>(null);
  const [shareAttempt, setShareAttempt] = useState(0);
  const [shareWithPc, setShareWithPc] = useState(false);
  const mobile = isMobileDevice();

  // If a pending shift exists for this user, jump straight to sync screen
  useEffect(() => {
    if (!mobile || !currentUser) return;
    const pending = getPendingShift();
    if (pending && pending.employeeId === currentUser.id) {
      const stored = reports.find(r => r.id === pending.reportId);
      if (stored && !stored.synced) {
        setFinalReport(stored);
        setStep('sync');
      } else if (stored?.synced) {
        clearPendingShift();
      }
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentUser?.id, mobile]);

  // Get fresh user data from DataContext to pick up salary changes
  const freshUser = users.find(u => u.id === currentUser?.id);
  const salaryByPercent = !!settings.salaryByPercentEnabled;
  const salaryPercent = freshUser?.salaryPercent ?? settings.defaultSalaryPercent ?? currentUser?.salaryPercent ?? 2;

  // Step 1: remaining quantities
  const stockProducts = useMemo(() =>
    products.filter(p => getStockQuantity(p.id) > 0).map(p => ({
      ...p,
      stockQty: getStockQuantity(p.id),
    })), [products, getStockQuantity]);

  const [remaining, setRemaining] = useState<Record<string, string>>({});

  // Step 2: payment breakdown
  const [bills, setBills] = useState<Record<number, number>>(() =>
    Object.fromEntries(DENOMINATIONS.map(d => [d, 0]))
  );
  const [transfers, setTransfers] = useState<Transfer[]>([]);
  const [newTransfer, setNewTransfer] = useState({ amount: '', code: '' });
  const [editingTransfer, setEditingTransfer] = useState<string | null>(null);
  const [editTransferData, setEditTransferData] = useState({ amount: '', code: '' });
  const [vipSales, setVipSales] = useState<VipSale[]>([]);
  const [newVip, setNewVip] = useState({ concept: '', amount: '' });

  // Step 3: final report
  const [finalReport, setFinalReport] = useState<ShiftReport | null>(null);
  const [confirmShiftDialogOpen, setConfirmShiftDialogOpen] = useState(false);
  const [candidateShift, setCandidateShift] = useState<ShiftType>('morning');
  const closedShiftsToday = useMemo(() => getClosedShiftsForDate(reports, getHavanaNow()), [reports]);
  const [selectedShift, setSelectedShift] = useState<ShiftType>(() =>
    detectSmartShift({ loginTime: getSessionLoginTime(), existingDayReports: reports })
  );

  // Recalcular turno inteligente al montar o cuando cambian los reportes
  useEffect(() => {
    const smart = detectSmartShift({ loginTime: getSessionLoginTime(), existingDayReports: reports });
    setSelectedShift(smart);
    setCandidateShift(smart);
  }, [reports]);

  // Calculate sold items
  const saleItems: SaleItem[] = useMemo(() =>
    stockProducts.map(p => {
      const rem = Number(remaining[p.id]) || 0;
      const sold = Math.max(0, p.stockQty - rem);
      return {
        productId: p.id,
        productName: p.name,
        price: p.price,
        quantitySold: sold,
        subtotal: sold * p.price,
      };
    }).filter(item => item.quantitySold > 0), [stockProducts, remaining]);

  const totalSold = saleItems.reduce((s, i) => s + i.subtotal, 0);
  const salaryAmount = salaryByPercent ? totalSold * (salaryPercent / 100) : 0;
  const cashTotal = Object.entries(bills).reduce((s, [denom, count]) => s + Number(denom) * count, 0);
  const transferTotal = transfers.reduce((s, t) => s + t.amount, 0);
  const vipTotal = vipSales.reduce((s, v) => s + v.amount, 0);
  const totalDeclared = cashTotal + transferTotal + vipTotal;
  const difference = totalDeclared - totalSold;
  const isBalanced = Math.abs(difference) < 0.01;

  const addTransfer = () => {
    if (!newTransfer.amount) return;
    setTransfers(prev => [...prev, { id: safeRandomId(), amount: Number(newTransfer.amount), code: newTransfer.code || '' }]);
    setNewTransfer({ amount: '', code: '' });
  };

  const saveEditTransfer = (id: string) => {
    setTransfers(prev => prev.map(t => t.id === id ? { ...t, amount: Number(editTransferData.amount), code: editTransferData.code } : t));
    setEditingTransfer(null);
  };

  const addVip = () => {
    if (!newVip.amount || !newVip.concept) return;
    setVipSales(prev => [...prev, { id: safeRandomId(), concept: newVip.concept, amount: Number(newVip.amount) }]);
    setNewVip({ concept: '', amount: '' });
  };

  const buildReport = (shiftToUse: ShiftType = selectedShift): ShiftReport => {
    const havanaNow = getHavanaNow();
    const employee = freshUser?.name || currentUser?.name || 'Empleado';
    return {
      id: safeRandomId(),
      employeeId: freshUser?.id || currentUser?.id || '',
      employeeName: employee,
      date: havanaNow.toISOString(),
      shift: shiftToUse,
      closedAt: havanaNow.toISOString(),
      closedTimeFormatted: formatHavanaTime(havanaNow),
      closedBy: employee,
      items: saleItems,
      cashTotal,
      cashBreakdown: bills,
      transfers,
      vipSales,
      totalSold,
      salary: salaryAmount,
      salaryPercent: salaryByPercent ? salaryPercent : 0,
      status: isBalanced ? 'balanced' : difference > 0 ? 'surplus' : 'deficit',
      difference,
    };
  };

  const isAdmin = currentUser?.role === 'admin';

  const handleFinalize = () => {
    if (saleItems.length === 0 || totalSold <= 0) {
      toast.error('No puedes cerrar un turno sin ventas. Registra al menos un producto vendido.');
      return;
    }
    const report = buildReport(selectedShift);
    setFinalReport(report);
    setStep(3);
  };

  const handleGoBack = () => {
    setFinalReport(null);
    setStep(2);
  };

  const handleSelectShiftInFinalReview = (newShift: ShiftType) => {
    triggerHaptic('selection');
    setSelectedShift(newShift);
    setCandidateShift(newShift);
    if (finalReport) {
      setFinalReport({
        ...finalReport,
        shift: newShift,
      });
    }
  };

  const handleCloseAndLogout = () => {
    if (isClosing) return;

    const currentShift = getShiftInfo(finalReport?.shift || selectedShift).key;

    // Validación humana y profesional contra turnos duplicados en el mismo día
    if (isShiftAlreadyClosedToday(currentShift, reports, getHavanaNow())) {
      const shiftInfo = getShiftInfo(currentShift);
      const confirmOverride = window.confirm(
        `Aviso: El ${shiftInfo.label} ya tiene un cierre registrado hoy en esta jornada.\n\n¿Deseas registrar este nuevo cierre como ${shiftInfo.label} de todos modos?`
      );
      if (!confirmOverride) {
        toast.info('Por favor selecciona otro turno disponible antes de cerrar.');
        return;
      }
    }

    setIsClosing(true);
    const baseReport: ShiftReport = {
      ...(finalReport ?? buildReport(currentShift)),
      shift: currentShift,
    };
    saleItems.forEach(item => reduceStock(item.productId, item.quantitySold));

    const h = new Date().getHours();
    const period = h >= 5 && h < 12 ? 'morning' : h >= 12 && h < 19 ? 'afternoon' : 'night';
    playShiftCloseSound(period);

    if (mobile) {
      // En móvil: guardar como pendiente y mostrar pantalla de sincronización
      const pendingReport: ShiftReport = { ...baseReport, synced: false };
      addReport(pendingReport);
      setPendingShift({ reportId: pendingReport.id, employeeId: pendingReport.employeeId });
      setFinalReport(pendingReport);
      setStep('sync');
      setIsClosing(false);
      toast.success('Turno guardado. Sincroniza con el Admin para cerrar sesión.');
      return;
    }

    // PC / Electron / Admin: flujo directo con confirmación de turno
    addReport({ ...baseReport, synced: true });
    toast.success(`Turno (${getShiftInfo(currentShift).label}) cerrado exitosamente. ¡Hasta pronto!`);
    logout();
  };

  // Levanta el servidor Wi‑Fi (o genera el QR directo) mientras se muestra la pantalla de sincronización
  useEffect(() => {
    if (step !== 'sync' || !finalReport) return;
    let active = true;
    setShareCode(null);
    setShareError(null);
    stopShiftShare().then(() => active ? startShiftShare(finalReport, shareWithPc) : null)
      .then(code => { if (active) setShareCode(code); else if (code) void stopShiftShare(); })
      .catch(err => { if (active) setShareError(err instanceof Error ? err.message : 'No se pudo iniciar la sincronización.'); });
    return () => {
      active = false;
      stopShiftShare();
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, finalReport?.id, shareAttempt, shareWithPc]);

  const handleAckScan = (text: string) => {
    setScanAckOpen(false);
    if (!finalReport) return;
    if (!text.startsWith('ACK:')) {
      toast.error('Este QR no es una confirmación válida.');
      return;
    }
    const id = text.slice(4);
    if (id !== finalReport.id) {
      toast.error('La confirmación no corresponde a este turno.');
      return;
    }
    const h = new Date().getHours();
    const period = h >= 5 && h < 12 ? 'morning' : h >= 12 && h < 19 ? 'afternoon' : 'night';
    playShiftCloseSound(period);
    addReport({ ...finalReport, synced: true });
    clearPendingShift();
    stopShiftShare();
    toast.success('Turno sincronizado. Cerrando sesión…');
    setTimeout(() => logout(), 600);
  };

  if (step === 'sync' && finalReport) {
    return (
      <div className="max-w-xl mx-auto">
        <div className="glass-card p-6 animate-fade-in-up text-center space-y-4">
          <div className="w-16 h-16 rounded-full bg-primary/10 flex items-center justify-center mx-auto">
            <QrCode className="w-8 h-8 text-primary" />
          </div>
          <h1 className="text-xl font-display font-bold">Sincroniza tu turno</h1>
          <p className="text-sm text-muted-foreground">
            Muéstrale este QR al Admin: entre teléfonos Android se conectan por Wi‑Fi Direct, sin punto de acceso manual.
            Si el Admin usa PC, conecta ambos a la misma red Wi‑Fi.
            Cuando él te muestre su QR de confirmación, escanéalo aquí para poder cerrar sesión.
          </p>

          <label className="flex items-center justify-center gap-2 text-sm">
            <input type="checkbox" checked={shareWithPc} onChange={e => setShareWithPc(e.target.checked)} />
            El Admin usa PC (misma red Wi-Fi)
          </label>

          <div className="flex justify-center bg-white p-4 rounded-lg min-h-[280px] items-center">
            {shareCode ? (
              <QrDisplay data={shareCode} size={260} />
            ) : shareError ? (
              <p className="text-sm text-destructive px-4">{shareError}</p>
            ) : (
              <p className="text-sm text-muted-foreground">Preparando código…</p>
            )}
          </div>

          {shareError && (
            <Button variant="outline" className="w-full" onClick={() => setShareAttempt(n => n + 1)}>
              Reintentar conexión
            </Button>
          )}

          <div className="bg-warning/10 border border-warning/30 rounded-lg p-3 text-xs text-warning text-left">
            ⚠️ <strong>Importante:</strong> Si no sincronizas este turno con el Admin,
            no podrás cerrar sesión. Tus ventas ya quedaron guardadas en este dispositivo.
          </div>

          <Button className="w-full" onClick={() => setScanAckOpen(true)}>
            <QrCode className="w-4 h-4 mr-2" />
            Escanear confirmación del Admin
          </Button>
        </div>

        <QrScannerModal
          open={scanAckOpen}
          onClose={() => setScanAckOpen(false)}
          onScan={handleAckScan}
          title="Escanear confirmación"
          hint="Apunta al QR que te muestra el Admin después de recibir tu turno."
        />
      </div>
    );
  }

  if (step === 3 && finalReport) {
    const shiftInfo = getShiftInfo(finalReport.shift);
    const closureSummary = formatClosureSummary(finalReport.employeeName, finalReport.closedAt || finalReport.date);
    const closureDate = formatHavanaDate(finalReport.closedAt || finalReport.date);
    const closureTime = formatHavanaTime(finalReport.closedAt || finalReport.date);

    return (
      <div className="max-w-2xl mx-auto">
        <div className="glass-card p-8 animate-fade-in-up">
          <div className="text-center mb-6">
            <div className="w-16 h-16 rounded-full bg-success/10 flex items-center justify-center mx-auto mb-3">
              <Check className="w-8 h-8 text-success" />
            </div>
            <h1 className="text-2xl font-display font-bold">Revisión Final del Turno</h1>
            
            <div className="mt-2 flex flex-col items-center gap-1.5">
              <div className="flex items-center gap-2 flex-wrap justify-center">
                <span className={`inline-flex items-center gap-1 px-3 py-1 rounded-full text-xs font-bold border ${shiftInfo.badgeClass}`}>
                  <span>{shiftInfo.icon}</span>
                  <span>{shiftInfo.label}</span>
                </span>
                <span className="text-xs text-muted-foreground font-mono">
                  {closureDate} • {closureTime} (Hora La Habana)
                </span>
              </div>
              <p className="text-sm font-semibold text-foreground mt-1">
                {closureSummary}
              </p>
            </div>

            {/* Selector interactivo de turno en la última pestaña antes de cerrar sesión */}
            <div className="mt-4 p-3 rounded-2xl bg-muted/40 border border-border flex flex-col items-center gap-2 max-w-lg mx-auto">
              <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                Verifica o selecciona el turno que se cierra:
              </span>
              <div className="flex items-center gap-1.5 p-1 rounded-xl bg-background/90 border border-border shadow-xs flex-wrap justify-center">
                <button
                  type="button"
                  onClick={() => handleSelectShiftInFinalReview('morning')}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                    finalReport.shift === 'morning'
                      ? 'bg-amber-500 text-white shadow-xs'
                      : closedShiftsToday.morning
                      ? 'text-muted-foreground/60 line-through opacity-70 hover:opacity-100 hover:bg-muted'
                      : 'text-muted-foreground hover:text-foreground hover:bg-muted'
                  }`}
                  title={closedShiftsToday.morning ? 'Turno Mañana (Ya cerrado hoy)' : 'Turno Mañana (06:00 AM – 02:00 PM)'}
                >
                  <span>🌅</span>
                  <span>Mañana</span>
                  {closedShiftsToday.morning && <span className="text-[10px] ml-0.5 no-underline">✓</span>}
                </button>
                <button
                  type="button"
                  onClick={() => handleSelectShiftInFinalReview('afternoon')}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                    finalReport.shift === 'afternoon'
                      ? 'bg-orange-500 text-white shadow-xs'
                      : closedShiftsToday.afternoon
                      ? 'text-muted-foreground/60 line-through opacity-70 hover:opacity-100 hover:bg-muted'
                      : 'text-muted-foreground hover:text-foreground hover:bg-muted'
                  }`}
                  title={closedShiftsToday.afternoon ? 'Turno Tarde (Ya cerrado hoy)' : 'Turno Tarde (02:00 PM – 11:00 PM)'}
                >
                  <span>☀️</span>
                  <span>Tarde</span>
                  {closedShiftsToday.afternoon && <span className="text-[10px] ml-0.5 no-underline">✓</span>}
                </button>
                <button
                  type="button"
                  onClick={() => handleSelectShiftInFinalReview('night')}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                    finalReport.shift === 'night'
                      ? 'bg-indigo-600 text-white shadow-xs'
                      : closedShiftsToday.night
                      ? 'text-muted-foreground/60 line-through opacity-70 hover:opacity-100 hover:bg-muted'
                      : 'text-muted-foreground hover:text-foreground hover:bg-muted'
                  }`}
                  title={closedShiftsToday.night ? 'Turno Nocturno (Ya cerrado hoy)' : 'Turno Nocturno (11:00 PM – 06:00 AM)'}
                >
                  <span>🌙</span>
                  <span>Nocturno</span>
                  {closedShiftsToday.night && <span className="text-[10px] ml-0.5 no-underline">✓</span>}
                </button>
              </div>
            </div>
          </div>

          <div className={`grid ${salaryByPercent ? 'grid-cols-2' : 'grid-cols-1'} gap-4 mb-6`}>
            <div className="stat-card text-center">
              <p className="text-sm text-muted-foreground">Total Vendido</p>
              <p className="text-2xl font-bold font-display">${finalReport.totalSold.toLocaleString()}</p>
            </div>
            {salaryByPercent && (
              <div className="stat-card text-center">
                <p className="text-sm text-muted-foreground">Salario ({finalReport.salaryPercent}%)</p>
                <p className="text-2xl font-bold font-display text-success">${finalReport.salary.toFixed(2)}</p>
              </div>
            )}
          </div>

          <div className="space-y-4">
            <div>
              <h3 className="font-display font-bold mb-2">📋 Productos Vendidos</h3>
              <table className="data-table text-sm">
                <thead><tr><th>Producto</th><th>Cant.</th><th>Precio</th><th>Subtotal</th></tr></thead>
                <tbody>
                  {finalReport.items.map(item => (
                    <tr key={item.productId}>
                      <td>{item.productName}</td>
                      <td>{item.quantitySold}</td>
                      <td>${item.price}</td>
                      <td>${item.subtotal.toLocaleString()}</td>
                    </tr>
                  ))}
                  <tr className="font-bold border-t-2 border-border">
                    <td colSpan={3}>Total Liquidación Productos</td>
                    <td>${finalReport.totalSold.toLocaleString()}</td>
                  </tr>
                </tbody>
              </table>
            </div>

            <div>
              <h3 className="font-display font-bold mb-2">💰 Desglose de Pagos</h3>
              
              {/* Cash breakdown */}
              <div className="mb-2">
                <p className="text-sm font-medium mb-1">💵 Efectivo:</p>
                <div className="grid grid-cols-5 gap-1 text-xs ml-4 mb-1">
                  {Object.entries(finalReport.cashBreakdown).filter(([_, count]) => count > 0).map(([denom, count]) => (
                    <span key={denom} className="bg-secondary/50 rounded px-2 py-1 text-center">${denom} × {count}</span>
                  ))}
                </div>
                <p className="text-sm font-bold ml-4">Subtotal: ${finalReport.cashTotal.toLocaleString()}</p>
              </div>

              {finalReport.transfers.length > 0 && (
                <div className="mb-2">
                  <p className="text-sm font-medium">💳 Transferencias:</p>
                  {finalReport.transfers.map(t => (
                    <p key={t.id} className="text-sm ml-4">• ${t.amount}{t.code ? ` — ID: ${t.code}` : ''}</p>
                  ))}
                  <p className="text-sm font-bold ml-4">Subtotal: ${transferTotal.toLocaleString()}</p>
                </div>
              )}
              {finalReport.vipSales.length > 0 && (
                <div className="mb-2">
                  <p className="text-sm font-medium">👑 VIP:</p>
                  {finalReport.vipSales.map(v => (
                    <p key={v.id} className="text-sm ml-4">• {v.concept} — ${v.amount}</p>
                  ))}
                  <p className="text-sm font-bold ml-4">Subtotal: ${vipTotal.toLocaleString()}</p>
                </div>
              )}

              <div className="border-t-2 border-border pt-2 mt-2">
                <p className="text-base font-bold">Total General: ${finalReport.totalSold.toLocaleString()}</p>
              </div>
            </div>

            <div className={`p-3 rounded-lg text-sm font-medium ${
              finalReport.status === 'balanced' ? 'bg-success/10 text-success' :
              finalReport.status === 'surplus' ? 'bg-warning/10 text-warning' :
              'bg-destructive/10 text-destructive'
            }`}>
              {finalReport.status === 'balanced' ? '✅ Todo cuadrado' :
               finalReport.status === 'surplus' ? `⬆️ Sobrante: $${finalReport.difference.toFixed(2)}` :
               `⬇️ Faltante: $${Math.abs(finalReport.difference).toFixed(2)}`}
            </div>
          </div>

          <div className="bg-warning/10 border border-warning/30 rounded-lg p-3 mt-6 text-center">
            <p className="text-sm font-medium text-warning">⚠️ Revise bien todos los datos. El reporte solo se guardará cuando confirme y cierre la sesión.</p>
          </div>

          <div className="flex flex-col sm:flex-row gap-3 mt-4">
            <Button variant="outline" onClick={handleGoBack}>
              <ArrowLeft className="w-4 h-4 mr-2" />
              Volver a Corregir
            </Button>
            <Button variant="outline" onClick={() => window.print()}>
              <Printer className="w-4 h-4 mr-2" />
              Imprimir
            </Button>
            <Button className="flex-1" onClick={handleCloseAndLogout} disabled={isClosing}>
              <LogOut className="w-4 h-4 mr-2" />
              {isClosing ? 'Guardando...' : 'Confirmar y Cerrar Sesión'}
            </Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div>
      <div className="page-header flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <h1 className="page-title">Cierre de Turno</h1>
          <HelpTip>Registra lo que queda de cada producto para calcular lo vendido, luego desglosa los pagos recibidos. El turno solo se cierra si los montos cuadran.</HelpTip>
        </div>
        <div className="flex items-center gap-3 flex-wrap">
          <Button
            type="button"
            onClick={openReceipt}
            variant="outline"
            className="border-primary/40 bg-primary/5 hover:bg-primary hover:text-primary-foreground text-foreground text-xs sm:text-sm font-semibold h-9 shrink-0 shadow-xs"
          >
            <Printer className="w-4 h-4 mr-1.5" />
            Crear Comprobante (Opcional)
          </Button>
          <div className="step-indicator">
            <div className={`step-dot ${step === 1 ? 'active' : (typeof step === 'number' && step > 1) ? 'completed' : 'pending'}`}>1</div>
            <div className="w-8 h-0.5 bg-border" />
            <div className={`step-dot ${step === 2 ? 'active' : (typeof step === 'number' && step > 2) ? 'completed' : 'pending'}`}>2</div>
          </div>
        </div>
      </div>

      {step === 1 && (
        <div className="glass-card p-6 animate-fade-in-up">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 mb-4 border-b border-border">
            <div>
              <h2 className="text-lg font-display font-bold">Paso 1: Rebajar Productos</h2>
              <p className="text-xs text-muted-foreground mt-0.5">
                Hora oficial de La Habana: <strong className="text-primary font-mono">{formatHavanaTime(getHavanaNow())}</strong> • {formatHavanaDate(getHavanaNow())}
              </p>
            </div>

            {/* Selector de Turno Automático con opción manual */}
            <div className="flex items-center gap-1.5 p-1 rounded-xl bg-muted/60 border border-border shrink-0">
              <button
                type="button"
                onClick={() => {
                  triggerHaptic('selection');
                  if (closedShiftsToday.morning) {
                    toast.info('El Turno Mañana ya fue cerrado hoy en esta jornada.');
                  }
                  setSelectedShift('morning');
                }}
                className={`flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold transition-all ${
                  selectedShift === 'morning'
                    ? 'bg-amber-500 text-white shadow-xs'
                    : closedShiftsToday.morning
                    ? 'text-muted-foreground/60 line-through opacity-70 hover:opacity-100 hover:bg-muted'
                    : 'text-muted-foreground hover:text-foreground hover:bg-muted'
                }`}
                title={closedShiftsToday.morning ? 'Turno Mañana (Ya cerrado hoy)' : 'Turno Mañana (06:00 AM – 02:00 PM)'}
              >
                <span>🌅</span>
                <span>Mañana</span>
                {closedShiftsToday.morning && <span className="text-[10px] ml-0.5 no-underline">✓</span>}
              </button>
              <button
                type="button"
                onClick={() => {
                  triggerHaptic('selection');
                  if (closedShiftsToday.afternoon) {
                    toast.info('El Turno Tarde ya fue cerrado hoy en esta jornada.');
                  }
                  setSelectedShift('afternoon');
                }}
                className={`flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold transition-all ${
                  selectedShift === 'afternoon'
                    ? 'bg-orange-500 text-white shadow-xs'
                    : closedShiftsToday.afternoon
                    ? 'text-muted-foreground/60 line-through opacity-70 hover:opacity-100 hover:bg-muted'
                    : 'text-muted-foreground hover:text-foreground hover:bg-muted'
                }`}
                title={closedShiftsToday.afternoon ? 'Turno Tarde (Ya cerrado hoy)' : 'Turno Tarde (02:00 PM – 11:00 PM)'}
              >
                <span>☀️</span>
                <span>Tarde</span>
                {closedShiftsToday.afternoon && <span className="text-[10px] ml-0.5 no-underline">✓</span>}
              </button>
              <button
                type="button"
                onClick={() => {
                  triggerHaptic('selection');
                  if (closedShiftsToday.night) {
                    toast.info('El Turno Nocturno ya fue cerrado hoy en esta jornada.');
                  }
                  setSelectedShift('night');
                }}
                className={`flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold transition-all ${
                  selectedShift === 'night'
                    ? 'bg-indigo-600 text-white shadow-xs'
                    : closedShiftsToday.night
                    ? 'text-muted-foreground/60 line-through opacity-70 hover:opacity-100 hover:bg-muted'
                    : 'text-muted-foreground hover:text-foreground hover:bg-muted'
                }`}
                title={closedShiftsToday.night ? 'Turno Nocturno (Ya cerrado hoy)' : 'Turno Nocturno (11:00 PM – 06:00 AM)'}
              >
                <span>🌙</span>
                <span>Nocturno</span>
                {closedShiftsToday.night && <span className="text-[10px] ml-0.5 no-underline">✓</span>}
              </button>
            </div>
          </div>

          <p className="text-sm text-muted-foreground mb-4">Ingresa la cantidad que <strong>entregas/queda</strong> de cada producto. Stock - Entregado = Total Vendido.</p>

          <table className="data-table">
            <thead>
              <tr><th>Producto</th><th>Stock Inicial</th><th>Entregas</th><th>Vendidos</th><th>Subtotal</th></tr>
            </thead>
            <tbody>
              {stockProducts.map(p => {
                const rem = Number(remaining[p.id]) || 0;
                const sold = Math.max(0, p.stockQty - rem);
                return (
                  <tr key={p.id}>
                    <td className="font-medium">
                      <div className="flex items-center gap-2">
                        {p.category?.toLowerCase().includes('bebida') ? <Coffee className="w-4 h-4 text-muted-foreground" /> :
                         p.category?.toLowerCase().includes('alimento') ? <UtensilsCrossed className="w-4 h-4 text-muted-foreground" /> :
                         p.category?.toLowerCase().includes('panadería') || p.category?.toLowerCase().includes('panaderia') ? <Sandwich className="w-4 h-4 text-muted-foreground" /> :
                         <Package className="w-4 h-4 text-muted-foreground" />}
                        {p.name}
                      </div>
                    </td>
                    <td>{p.stockQty}</td>
                    <td>
                      <Input
                        type="number"
                        min="0"
                        max={p.stockQty}
                        value={remaining[p.id] || ''}
                        onChange={e => setRemaining(prev => ({ ...prev, [p.id]: e.target.value }))}
                        className="w-20"
                        placeholder="0"
                      />
                    </td>
                    <td className="font-semibold">{sold}</td>
                    <td className="font-semibold">${(sold * p.price).toLocaleString()}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div className="flex items-center justify-between mt-6">
            <p className="text-lg font-bold font-display">Total Vendido: <span className="text-primary">${totalSold.toLocaleString()}</span></p>
            <Button onClick={() => setStep(2)}>Continuar →</Button>
          </div>
        </div>
      )}

      {step === 2 && (
        <div className="glass-card p-6 animate-fade-in-up">
          {/* Salary & Total at top */}
          <div className="bg-primary/5 border border-primary/20 rounded-lg p-4 mb-6">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm text-muted-foreground">Total Vendido</p>
                <p className="text-xl font-bold font-display">${totalSold.toLocaleString()}</p>
              </div>
              {salaryByPercent && (
                <div className="text-right">
                  <p className="text-sm text-muted-foreground">Tu Salario ({salaryPercent}%)</p>
                  <p className="text-xl font-bold font-display text-success">${salaryAmount.toFixed(2)}</p>
                </div>
              )}
            </div>
          </div>

          <h2 className="text-lg font-display font-bold mb-4">Paso 2: Desglose de Pagos</h2>

          {/* Cash */}
          <div className="mb-6">
            <h3 className="font-semibold mb-3">💵 Efectivo</h3>
            <div className="grid grid-cols-5 gap-2">
              {DENOMINATIONS.map(d => (
                <div key={d} className="text-center">
                  <label className="text-xs text-muted-foreground">${d}</label>
                  <Input
                    type="number"
                    min="0"
                    value={bills[d] || ''}
                    onChange={e => setBills(prev => ({ ...prev, [d]: Number(e.target.value) || 0 }))}
                    className="text-center"
                    placeholder="0"
                  />
                </div>
              ))}
            </div>
            <p className="text-sm mt-2 font-medium">Subtotal Efectivo: <span className="text-primary">${cashTotal.toLocaleString()}</span></p>
          </div>

          {/* Transfers */}
          <div className="mb-6">
            <div className="flex items-center justify-between mb-3">
              <h3 className="font-semibold">💳 Transferencias</h3>
            </div>
            <div className="flex gap-2 mb-2">
              <Input placeholder="Monto *" type="number" value={newTransfer.amount} onChange={e => setNewTransfer(prev => ({ ...prev, amount: e.target.value }))} className="w-28" />
              <Input placeholder="ID (opcional)" value={newTransfer.code} onChange={e => setNewTransfer(prev => ({ ...prev, code: e.target.value }))} />
              <Button size="sm" onClick={addTransfer}><Plus className="w-4 h-4" /></Button>
            </div>
            {transfers.map(t => (
              <div key={t.id} className="flex items-center justify-between bg-secondary/50 rounded-lg px-3 py-2 mb-1">
                {editingTransfer === t.id ? (
                  <div className="flex gap-2 flex-1 mr-2">
                    <Input type="number" value={editTransferData.amount} onChange={e => setEditTransferData(prev => ({ ...prev, amount: e.target.value }))} className="w-24" />
                    <Input value={editTransferData.code} onChange={e => setEditTransferData(prev => ({ ...prev, code: e.target.value }))} placeholder="ID (opcional)" />
                    <Button size="sm" variant="outline" onClick={() => saveEditTransfer(t.id)}>
                      <Check className="w-3 h-3" />
                    </Button>
                  </div>
                ) : (
                  <>
                    <span className="text-sm">${t.amount}{t.code ? ` — ID: ${t.code}` : ''}</span>
                    <div className="flex gap-1">
                      <Button variant="ghost" size="sm" onClick={() => { setEditingTransfer(t.id); setEditTransferData({ amount: String(t.amount), code: t.code }); }} title="Editar transferencia">
                        <Pencil className="w-3 h-3" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          playTrashSound();
                          setTransfers(prev => prev.filter(x => x.id !== t.id));
                        }}
                        className="group hover:bg-destructive/10"
                        title="Eliminar transferencia"
                      >
                        <AnimatedTrash className="w-3.5 h-3.5 text-destructive" />
                      </Button>
                    </div>
                  </>
                )}
              </div>
            ))}
            <p className="text-sm font-medium">Subtotal Transferencias: <span className="text-primary">${transferTotal.toLocaleString()}</span></p>
          </div>

          {/* VIP */}
          <div className="mb-6">
            <h3 className="font-semibold mb-3">👑 VIP</h3>
            <div className="flex gap-2 mb-2">
              <Input placeholder="Nombre del Cliente" value={newVip.concept} onChange={e => setNewVip(prev => ({ ...prev, concept: e.target.value }))} />
              <Input placeholder="Monto" type="number" value={newVip.amount} onChange={e => setNewVip(prev => ({ ...prev, amount: e.target.value }))} className="w-28" />
              <Button size="sm" onClick={addVip}><Plus className="w-4 h-4" /></Button>
            </div>
            {vipSales.map(v => (
              <div key={v.id} className="flex items-center justify-between bg-secondary/50 rounded-lg px-3 py-2 mb-1">
                <span className="text-sm">{v.concept} — <span className="font-medium">${v.amount}</span></span>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    playTrashSound();
                    setVipSales(prev => prev.filter(x => x.id !== v.id));
                  }}
                  className="group hover:bg-destructive/10"
                  title="Eliminar registro VIP"
                >
                  <AnimatedTrash className="w-3.5 h-3.5 text-destructive" />
                </Button>
              </div>
            ))}
            <p className="text-sm font-medium">Subtotal VIP: <span className="text-primary">${vipTotal.toLocaleString()}</span></p>
          </div>

          {/* Totals summary */}
          <div className="bg-muted/50 rounded-lg p-4 mb-4">
            <p className="text-sm">Total Productos Vendidos: <span className="font-bold">${totalSold.toLocaleString()}</span></p>
          </div>

          {/* Verification */}
          <div className={`p-4 rounded-xl border-2 mb-6 ${isBalanced ? 'border-success bg-success/5' : 'border-destructive bg-destructive/5'}`}>
            <div className="grid grid-cols-3 gap-4 text-center">
              <div>
                <p className="text-xs text-muted-foreground">Total Vendido</p>
                <p className="text-xl font-bold">${totalSold.toLocaleString()}</p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">Total Declarado</p>
                <p className="text-xl font-bold">${totalDeclared.toLocaleString()}</p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">Diferencia</p>
                <p className={`text-xl font-bold ${isBalanced ? 'text-success' : 'text-destructive'}`}>
                  {isBalanced ? '✅ $0' : `${difference > 0 ? '+' : ''}$${difference.toFixed(2)}`}
                </p>
              </div>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row gap-3 mt-4">
            <Button variant="outline" onClick={() => setStep(1)}>← Volver</Button>
            <Button className="flex-1" disabled={!isBalanced} onClick={handleFinalize}>
              {isBalanced ? 'Revisar Cierre ✅' : 'Diferencia detectada ❌'}
            </Button>
          </div>
        </div>
      )}

    </div>
  );
}
