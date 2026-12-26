import React from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { buildCrashReport, persistCrash } from '@/lib/crashReport';

type Report = ReturnType<typeof buildCrashReport>;

export default class CrashBoundary extends React.Component<{ children: React.ReactNode }, { fatal: boolean; report: Report | null; copied: boolean }> {
  state = { fatal: false, report: null as Report | null, copied: false };
  static getDerivedStateFromError() { return { fatal: true }; }
  componentDidCatch(error: Error, info: React.ErrorInfo) {
    this.capture('Error de la interfaz', new Error(`${error.name}: ${error.message}\n${error.stack || ''}\n${info.componentStack || ''}`));
  }
  capture = (type: string, error: unknown) => {
    const report = buildCrashReport(type, error);
    persistCrash(report);
    this.setState({ report, copied: false });
    document.getElementById('boot-splash')?.remove();
  };
  handleError = (event: ErrorEvent) => this.capture('Error de ejecución', event.error || event.message);
  handleRejection = (event: PromiseRejectionEvent) => this.capture('Promesa no controlada', event.reason);
  componentDidMount() {
    window.addEventListener('error', this.handleError);
    window.addEventListener('unhandledrejection', this.handleRejection);
  }
  componentWillUnmount() {
    window.removeEventListener('error', this.handleError);
    window.removeEventListener('unhandledrejection', this.handleRejection);
  }
  copy = async () => {
    if (!this.state.report) return;
    try {
      await navigator.clipboard.writeText(this.state.report.text);
      this.setState({ copied: true });
    } catch {
      // Android WebView / file:// sin Clipboard API: copia local sin transmitir nada.
      const area = document.createElement('textarea');
      area.value = this.state.report.text;
      document.body.appendChild(area);
      area.select();
      const copied = document.execCommand('copy');
      area.remove();
      this.setState({ copied });
    }
  };
  render() {
    const { report, fatal, copied } = this.state;
    return <>
      {fatal ? <div className="min-h-screen flex flex-col items-center justify-center gap-4 p-6 bg-background text-foreground"><h1 className="text-xl font-semibold">GEVEN encontró un error</h1><Button onClick={() => window.location.reload()}>Reiniciar GEVEN</Button></div> : this.props.children}
      <Dialog open={!!report} onOpenChange={open => { if (!open) this.setState({ report: null }); }}>
        <DialogContent>
          <DialogHeader><DialogTitle>Error en GEVEN</DialogTitle><DialogDescription>Reporte este error al +53 51616816 o en la página web del programa.</DialogDescription></DialogHeader>
          {report && <><p className="font-semibold">{report.type}</p><p className="text-sm text-muted-foreground">{new Date(report.date).toLocaleString('es-ES', { hour12: false })}</p><pre className="max-h-60 overflow-y-auto whitespace-pre-wrap break-words rounded-md border bg-muted p-3 text-xs select-text">{report.details}</pre></>}
          <p role="status" className="text-sm">{copied ? 'Error copiado. Ya puedes pegarlo en WhatsApp.' : ''}</p>
          <DialogFooter><Button onClick={this.copy}>Copiar Error</Button><Button variant="outline" onClick={() => this.setState({ report: null })}>Cerrar</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </>;
  }
}