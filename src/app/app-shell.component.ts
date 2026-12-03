import { CommonModule } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { environment } from '../environments/environment';
import { AfterViewInit, Component, HostListener, OnDestroy, inject } from '@angular/core';
import { firstValueFrom, filter, timeout } from 'rxjs';
import { NavigationEnd, Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { PortfolioSelectorComponent } from './shared/portfolio-selector/portfolio-selector.component';
import { MoneyInputComponent } from './shared/inputs/money-input.component';
import { RebalanceInputService } from './core/services/rebalance-input.service';
import { ApiService } from './core/api/api.service';
import { ActionConfirmationService } from './core/services/action-confirmation.service';
import { QuotationsUpdatedService } from './core/services/quotations-updated.service';
import { PortfolioSelectionService } from './core/services/portfolio-selection.service';
import { AdsenseSlotComponent } from './shared/components/adsense-slot.component';
import { AdRailComponent } from './shared/components/ad-rail.component';
import { TrendStrategyService } from './core/services/trend-strategy.service';

@Component({
  selector: 'app-shell',
  standalone: true,
  imports: [CommonModule, RouterOutlet, RouterLink, RouterLinkActive, PortfolioSelectorComponent, MoneyInputComponent, AdsenseSlotComponent, AdRailComponent],
  templateUrl: './app-shell.component.html',
  styleUrls: ['./app-shell.component.css']
})
export class AppShellComponent implements OnDestroy, AfterViewInit {
  constructor() {
    // Services are in-memory: after a browser refresh rebuild the user-scoped data.
    if (localStorage.getItem('investmentLabUsername') && localStorage.getItem('investmentLabRole') !== 'TUTORIAL') {
      this.portfolioSelection.loadPortfolios();
      void this.refreshMarketUniverseGenerationStatus();
    }
  }

  readonly trendStrategy = inject(TrendStrategyService);
  get isTrendFollowingPage(): boolean { return this.router.url.startsWith('/trend-following'); }
  rebalanceTargetLeft = 0;
  rebalanceTargetWidth = 280;
  private targetResizeObserver: ResizeObserver | null = null;
  private readonly interceptPortfolioNavigation = (event: MouseEvent): void => {
    if (!this.portfolioCreationOpen || this.confirmation.pending()) return;
    const anchor = (event.target as Element | null)?.closest?.('a[routerLink], a[href]') as HTMLAnchorElement | null;
    if (!anchor || !anchor.closest('.global-navbar, .app-feature-sidebar, .feature-sidebar, .app-feature-menu, .app-shell')) return;
    const target = anchor.getAttribute('href');
    if (!target || !target.startsWith('/') || target === this.router.url.split('?')[0]) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    this.pendingPortfolioDestination = target;
    this.askLeavePortfolio();
  };
  ngAfterViewInit(): void {
    document.addEventListener('click', this.interceptPortfolioNavigation, true);
    this.alignRebalanceSelector();
    // The rebalance action row is created only after route navigation.
    this.router.events.pipe(filter((event): event is NavigationEnd => event instanceof NavigationEnd))
      .subscribe(() => requestAnimationFrame(() => this.alignRebalanceSelector()));
    requestAnimationFrame(() => this.alignRebalanceSelector());
    if (typeof ResizeObserver !== 'undefined') {
      this.targetResizeObserver = new ResizeObserver(() => this.alignRebalanceSelector());
      const navbar = document.querySelector('.nav-links > app-portfolio-selector');
      const row = document.querySelector('.app-feature-action-row');
      if (navbar) this.targetResizeObserver.observe(navbar);
      if (row) this.targetResizeObserver.observe(row);
    }
  }
  @HostListener('window:resize')
  alignRebalanceSelector(): void {
    const navbar = document.querySelector('.nav-links > app-portfolio-selector .selector-trigger');
    const row = document.querySelector('.app-feature-action-row');
    if (!navbar || !row) return;
    this.rebalanceTargetLeft = navbar.getBoundingClientRect().left - row.getBoundingClientRect().left;
    this.rebalanceTargetWidth = navbar.getBoundingClientRect().width;
  }
  ngOnDestroy(): void {
    document.removeEventListener('click', this.interceptPortfolioNavigation, true);
    this.targetResizeObserver?.disconnect();
    this.stopMarketUniversePolling();
    this.stopYahooPricesProgress();
  }
  readonly featureRoutes = ['/laboratorio-portafogli','/portafogli','/monte-carlo','/ribilanciamento','/market-universe','/trend-following'];
  private readonly router = inject(Router);
  readonly rebalanceInputs = inject(RebalanceInputService);
  private readonly apiService = inject(ApiService);
  private readonly confirmation = inject(ActionConfirmationService);
  private readonly quotationsUpdated = inject(QuotationsUpdatedService);
  private readonly http = inject(HttpClient);
  isImportingYahooPrices = false;
  yahooPricesProgress = 0;
  private yahooPricesProgressTimer: ReturnType<typeof setInterval> | null = null;
  private yahooPricesFinishTimer: ReturnType<typeof setTimeout> | null = null;

  private stopYahooPricesProgress(): void {
    if (this.yahooPricesProgressTimer) clearInterval(this.yahooPricesProgressTimer);
    if (this.yahooPricesFinishTimer) clearTimeout(this.yahooPricesFinishTimer);
    this.yahooPricesProgressTimer = null;
    this.yahooPricesFinishTimer = null;
  }

  private beginYahooPricesProgress(): void {
    this.stopYahooPricesProgress();
    this.yahooPricesProgress = 1;
    const started = Date.now();
    this.yahooPricesProgressTimer = setInterval(() => {
      this.yahooPricesProgress = Math.min(80, Math.max(1, (Date.now() - started) / 20000 * 80));
    }, 100);
  }

  private endYahooPricesProgress(): void {
    this.stopYahooPricesProgress();
    this.yahooPricesProgress = 100;
    this.yahooPricesFinishTimer = setTimeout(() => {
      this.isImportingYahooPrices = false;
      this.yahooPricesProgress = 0;
      this.yahooPricesFinishTimer = null;
    }, 450);
  }

  async importYahooPrices(event: Event): Promise<void> {
    event.stopPropagation();
    if (!this.isAdmin || this.isImportingYahooPrices) return;
    this.confirmation.ask('Aggiornare tutte le quotazioni?', 'Aggiorna', () => this.executeYahooPricesUpdate());
  }

  private async executeYahooPricesUpdate(): Promise<void> {
    if (!this.isAdmin || this.isImportingYahooPrices) return;
    this.isImportingYahooPrices = true;
    this.beginYahooPricesProgress();
    try {
      const result = await firstValueFrom(this.http.post<any>(environment.apiUrl + '/yahoo-finance/update-quotations', {}));
      console.info('[Yahoo import]', result);
      if (result.success === false) throw new Error(result.error || 'Aggiornamento non riuscito');
      this.quotationsUpdated.publish();

    } catch (error: any) {
      console.error('[Yahoo import]', error);
      this.confirmation.notify('Importazione Yahoo non riuscita: ' + (error?.error?.error || error?.message || 'errore sconosciuto'), true);
    } finally {
      this.endYahooPricesProgress();
    }
  }

  private readonly portfolioSelection = inject(PortfolioSelectionService);

  get showFeatureSidebar(): boolean { return this.featureRoutes.some(path => this.router.url.startsWith(path)); }
  get isLaboratoryTutorial(): boolean { return this.router.url.split('?')[0] === '/laboratorio-portafogli'; }
  get isTutorial(): boolean { return localStorage.getItem('investmentLabRole') === 'TUTORIAL' && sessionStorage.getItem('investmentLabTutorial') === 'true'; }
  get isAdmin(): boolean { return this.loggedUsername !== '' && localStorage.getItem('investmentLabRole') === 'ADMIN'; }
  get loggedUsername(): string { return localStorage.getItem('investmentLabUsername')?.trim() || ''; }

  activeFeaturePage: any = null;
  onFeatureActivate(component: any): void {
    this.activePortfolioEditor = component;
    this.activeFeaturePage = component;
    this.pushMarketUniverseStatusToActivePage();
  }
  get featureActionLabel(): string {
    return this.isRegeneratingMarketUniverse
      ? 'Generazione Market Universe'
      : (this.activeFeaturePage?.headerActionLabel ?? '');
  }
  get featureActionIcon(): string {
    return this.isRegeneratingMarketUniverse
      ? 'autorenew'
      : (this.activeFeaturePage?.headerActionIcon ?? '');
  }
  get featureActionDisabled(): boolean {
    return this.isRegeneratingMarketUniverse || (this.activeFeaturePage?.headerActionDisabled ?? false);
  }
  get featureActionRunning(): boolean {
    return this.isRegeneratingMarketUniverse || (this.activeFeaturePage?.headerActionRunning ?? false);
  }
  get featureActionProgress(): number {
    return this.isRegeneratingMarketUniverse
      ? Math.max(1, this.marketUniverseGenerationProgress)
      : (this.activeFeaturePage?.headerActionProgress ?? 0);
  }
  get isRebalancePage(): boolean { return this.router.url.startsWith('/ribilanciamento'); }
  get isMonteCarloTutorial(): boolean { return this.router.url.startsWith('/monte-carlo'); }
  get isMonteCarloTutorialBeforeRun(): boolean { return this.isTutorial && this.isMonteCarloTutorial && sessionStorage.getItem('investmentLabTutorialMonteCarloStarted') !== 'true'; }
  private get isMonteCarloPage(): boolean { return this.router.url.startsWith('/monte-carlo'); }
  runFeatureAction(): void {
    if (this.isRegeneratingMarketUniverse) return;
    if (this.isTutorial && this.isMonteCarloTutorial) sessionStorage.setItem('investmentLabTutorialMonteCarloStarted', 'true');
    this.activeFeaturePage?.runHeaderAction?.();
  }
  get secondaryFeatureActionLabel(): string { return this.activeFeaturePage?.secondaryHeaderActionLabel ?? ''; }
  get secondaryFeatureActionIcon(): string { return this.activeFeaturePage?.secondaryHeaderActionIcon ?? ''; }
  get secondaryFeatureActionDisabled(): boolean { return this.activeFeaturePage?.secondaryHeaderActionDisabled ?? false; }
  get secondaryFeatureActionRunning(): boolean { return this.activeFeaturePage?.secondaryHeaderActionRunning ?? false; }
  runSecondaryFeatureAction(): void { this.activeFeaturePage?.runSecondaryHeaderAction?.(); }

  profileMenuOpen = false;
  hotfixRunning = false;
  hotfixText = '';
  hotfixCopyStatus = '';
  get showHotfixHome(): boolean { return this.isAdmin && this.router.url.split('?')[0] === '/home'; }

  async runHotfixDiagnosis(): Promise<void> {
    if (!this.isAdmin || this.hotfixRunning) return;
    this.hotfixRunning = true;
    this.hotfixCopyStatus = '';
    const base = environment.apiUrl + '/market-universe/v2';
    const report: any = { startedAt: new Date().toISOString(), polls: [] };
    const show = () => { this.hotfixText = JSON.stringify(report, null, 2); };
    const safeError = (e: any) => ({ status: e?.status, code: e?.error?.code,
      error: typeof e?.error?.error === 'object' ? e.error.error : String(e?.error?.error || e?.message || 'Unknown error').replace(/postgres(?:ql)?:\/\/[^\s]+/gi, '[redacted]').slice(0, 1000) });
    show();
    try {
      try { report.before = await firstValueFrom(this.http.get<any>(base + '/hotfix-report').pipe(timeout(45000))); }
      catch (e) { report.beforeError = safeError(e); }
      show();
      try {
        report.start = await firstValueFrom(this.http.post<any>(base + '/hotfix-generate', {}).pipe(timeout(45000)));
      } catch (e) { report.startError = safeError(e); return; }
      show();
      const runId = report.start?.data?.runId;
      if (!runId) return;
      const deadline = Date.now() + 20 * 60 * 1000;
      while (Date.now() < deadline) {
        try {
          const result = await firstValueFrom(this.http.get<any>(base + '/hotfix-report').pipe(timeout(45000)));
          report.latest = result;
          const run = result?.data?.checks?.runs?.find?.((r: any) => r.run_id === runId);
          const trace = result?.data?.trace;
          const sample = { at: new Date().toISOString(), status: run?.status, progress: run?.generation_progress, stage: trace?.runId === runId ? trace.stage : null };
          report.polls.push(sample);
          if (report.polls.length > 120) report.polls.shift();
          show();
          if (run?.status === 'ACTIVE' || run?.status === 'FAILED' || (trace?.runId === runId && ['completed','failed','failure-status-update-failed'].includes(trace.stage))) break;
        } catch (e) {
          report.polls.push({ at: new Date().toISOString(), error: safeError(e) });
          if (report.polls.length > 120) report.polls.shift();
          show();
        }
        await new Promise(resolve => setTimeout(resolve, 5000));
      }
      if (Date.now() >= deadline) report.note = 'Polling limit reached; generation may still be running.';
    } finally {
      report.finishedAt = new Date().toISOString();
      show();
      this.hotfixRunning = false;
      void this.refreshMarketUniverseGenerationStatus();
    }
  }

  async copyHotfixDiagnosis(): Promise<void> {
    try { await navigator.clipboard.writeText(this.hotfixText); this.hotfixCopyStatus = 'Copiato'; }
    catch { this.hotfixCopyStatus = 'Seleziona il testo e premi Ctrl+C'; }
  }

  isRegeneratingMarketUniverse = false;
  marketUniverseGenerationProgress = 0;
  private marketUniversePollTimeoutId: ReturnType<typeof setTimeout> | null = null;
  private marketUniversePolling = false;
  private pendingMarketUniverseRunId: string | null = null;

  private pushMarketUniverseStatusToActivePage(): void {
    this.activeFeaturePage?.setMarketUniverseGenerationStatus?.(
      this.isRegeneratingMarketUniverse,
      this.marketUniverseGenerationProgress
    );
  }

  private applyMarketUniverseGenerationStatus(response: any): boolean {
    const data = response?.data ?? response ?? {};
    const inProgress = data?.inProgress === true;
    if (!inProgress && this.pendingMarketUniverseRunId && data?.runId === this.pendingMarketUniverseRunId) {
      const success = data?.status === 'ACTIVE';
      this.confirmation.notify(success
        ? `Market Universe generato correttamente (${data?.assetCount ?? 0} ETF).`
        : `Generazione Market Universe non riuscita (stato: ${data?.status || 'sconosciuto'}).`, !success);
      this.pendingMarketUniverseRunId = null;
    }
    this.isRegeneratingMarketUniverse = inProgress;
    this.marketUniverseGenerationProgress = inProgress
      ? Math.max(0, Math.min(100, Number(data?.progressPercentage) || 0))
      : 0;
    this.pushMarketUniverseStatusToActivePage();
    return inProgress;
  }

  private stopMarketUniversePolling(): void {
    this.marketUniversePolling = false;
    if (this.marketUniversePollTimeoutId !== null) {
      clearTimeout(this.marketUniversePollTimeoutId);
      this.marketUniversePollTimeoutId = null;
    }
  }

  private async refreshMarketUniverseGenerationStatus(): Promise<void> {
    try {
      const response = await firstValueFrom(this.apiService.getMarketUniverseV2GenerationStatus());
      if (this.applyMarketUniverseGenerationStatus(response)) {
        this.startMarketUniversePolling();
      }
    } catch (error) {
      console.error('Errore lettura stato Market Universe', error);
    }
  }

  private startMarketUniversePolling(): void {
    if (this.marketUniversePolling) {
      return;
    }
    this.marketUniversePolling = true;

    const poll = async (): Promise<void> => {
      if (!this.marketUniversePolling) return;
      try {
        const response = await firstValueFrom(this.apiService.getMarketUniverseV2GenerationStatus());
        if (!this.applyMarketUniverseGenerationStatus(response)) {
          this.stopMarketUniversePolling();
          return;
        }
      } catch (error) {
        console.error('Errore polling Market Universe', error);
      }
      if (this.marketUniversePolling) {
        this.marketUniversePollTimeoutId = setTimeout(() => void poll(), 3000);
      }
    };

    this.marketUniversePollTimeoutId = setTimeout(() => void poll(), 3000);
  }

  private pendingPortfolioDestination = '/home';
  get portfolioCreationOpen(): boolean {
    return this.router.url.startsWith('/laboratorio-portafogli') && !!this.activePortfolioEditor?.showForm?.() && !this.activePortfolioEditor?.currentEditingPortfolioId?.();
  }
  private activePortfolioEditor: any = null;
  stayOnPortfolio(): void { this.pendingPortfolioDestination = '/home'; }
  confirmReturnHome(): void {
    this.activePortfolioEditor?.closeForm?.();
    const destination = this.pendingPortfolioDestination;
    this.pendingPortfolioDestination = '/home';
    void this.router.navigateByUrl(destination);
  }

  private askLeavePortfolio(): void {
    this.confirmation.pending.set({
      title: 'Vuoi abbandonare la creazione di un nuovo portafoglio?',
      confirmLabel: 'Rimani',
      cancelLabel: 'Torna alla home',
      action: () => this.stayOnPortfolio(),
      onCancel: () => this.confirmReturnHome()
    });
  }

  goHome(event: MouseEvent): void {
    if (this.portfolioCreationOpen) {
      event.preventDefault();
      this.pendingPortfolioDestination = '/home';
      this.askLeavePortfolio();
      return;
    }
    event.preventDefault();

    if (this.router.url === '/home') {
      window.location.reload();
      return;
    }

    void this.router.navigateByUrl('/home');
  }

  toggleProfileMenu(event: MouseEvent): void {
    event.stopPropagation();
    this.profileMenuOpen = !this.profileMenuOpen;
  }

  @HostListener('document:click')
  closeProfileMenu(): void {
    this.profileMenuOpen = false;
  }

  async regenerateMarketUniverse(event: MouseEvent): Promise<void> {
    event.stopPropagation();
    if (!this.isAdmin || this.isRegeneratingMarketUniverse) {
      return;
    }

    this.profileMenuOpen = false;
    this.confirmation.ask('Generare nuovamente il Market Universe?', 'Genera', () => this.executeMarketUniverseRegeneration());
  }

  private async executeMarketUniverseRegeneration(): Promise<void> {
    if (!this.isAdmin || this.isRegeneratingMarketUniverse) return;
    this.isRegeneratingMarketUniverse = true;
    this.marketUniverseGenerationProgress = 0;
    this.pushMarketUniverseStatusToActivePage();
    this.profileMenuOpen = false;

    try {
      // The regeneration endpoint acknowledges the background job immediately.
      // Keep the UI locked locally and start polling only after that acknowledgement,
      // when the GENERATING state is already persisted.
      const response = await firstValueFrom(this.apiService.regenerateMarketUniverseV2());
      const payload = response?.data ?? response;
      if (payload?.success === false) {
        throw new Error(payload?.error || 'Market Universe regeneration failed');
      }

      this.pendingMarketUniverseRunId = String(payload?.runId || '') || null;
      this.startMarketUniversePolling();
    } catch (error: any) {
      console.error('Errore nella rigenerazione del Market Universe', error);
      this.pendingMarketUniverseRunId = null;
      this.confirmation.notify('Generazione Market Universe non avviata: ' + (error?.error?.error || error?.message || 'errore sconosciuto'), true);
      this.stopMarketUniversePolling();
      this.isRegeneratingMarketUniverse = false;
      this.marketUniverseGenerationProgress = 0;
      this.pushMarketUniverseStatusToActivePage();
    }
  }

  logout(event: MouseEvent): void {
    event.stopPropagation();
    this.profileMenuOpen = false;

    this.portfolioSelection.resetForLogin();

    try {
      localStorage.removeItem('investmentLabUsername');
      localStorage.removeItem('investmentLabRole');
      sessionStorage.clear();
    } catch {}

    void this.router.navigateByUrl('/login');
  }
}
