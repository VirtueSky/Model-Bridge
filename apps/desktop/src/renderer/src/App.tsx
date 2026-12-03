import {
  Activity,
  BarChart3,
  Boxes,
  Cable,
  FolderGit2,
  History,
  Images,
  KeyRound,
  LayoutDashboard,
  Settings as SettingsIcon,
  Users,
  Wrench,
} from 'lucide-react';
import { useEffect, useState, type ComponentType } from 'react';
import { useTranslation } from 'react-i18next';
import { LoadingState, ServerStateBadge } from '@/components/common';
import { UpdateBanner } from '@/components/updates';
import { setLanguage } from '@/i18n';
import { useIpcQuery, useServerStatus } from '@/lib/hooks';
import { cn } from '@/lib/utils';
import { ArtifactsPage } from '@/pages/Artifacts';
import { ClientsPage } from '@/pages/Clients';
import { ConnectionsPage } from '@/pages/Connections';
import { HistoryPage } from '@/pages/History';
import { ModelsPage } from '@/pages/Models';
import { OverviewPage } from '@/pages/Overview';
import { ProvidersPage } from '@/pages/Providers';
import { SettingsPage } from '@/pages/Settings';
import { ToolsPage } from '@/pages/Tools';
import { UsagePage } from '@/pages/Usage';
import { Wizard } from '@/pages/Wizard';
import { WorkspacesPage } from '@/pages/Workspaces';
import type { Prefs } from '@shared/ipc';

export const ROUTES = [
  'overview',
  'connections',
  'providers',
  'models',
  'workspaces',
  'clients',
  'tools',
  'usage',
  'artifacts',
  'history',
  'settings',
] as const;
export type Route = (typeof ROUTES)[number];

const ICONS: Record<Route, ComponentType<{ className?: string }>> = {
  overview: LayoutDashboard,
  connections: Cable,
  providers: KeyRound,
  models: Boxes,
  workspaces: FolderGit2,
  clients: Users,
  tools: Wrench,
  usage: BarChart3,
  artifacts: Images,
  history: History,
  settings: SettingsIcon,
};

export interface Nav {
  go(route: Route): void;
  startWizard(): void;
}

function useTheme(theme: Prefs['theme'] | undefined) {
  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () =>
      document.documentElement.classList.toggle(
        'dark',
        theme === 'dark' || (theme !== 'light' && media.matches),
      );
    apply();
    media.addEventListener('change', apply);
    return () => media.removeEventListener('change', apply);
  }, [theme]);
}

export function App() {
  const { t } = useTranslation();
  const prefs = useIpcQuery('prefs:get');
  const status = useServerStatus();
  const [route, setRoute] = useState<Route>('overview');
  const [wizard, setWizard] = useState<boolean | null>(null);

  useTheme(prefs.data?.theme);
  useEffect(() => {
    if (prefs.data) setLanguage(prefs.data.language);
  }, [prefs.data]);
  useEffect(() => {
    if (prefs.data && wizard === null) setWizard(!prefs.data.wizardCompleted);
  }, [prefs.data, wizard]);
  useEffect(
    () =>
      window.modelbridge.on('nav:goto', ({ route: r }) => {
        if ((ROUTES as readonly string[]).includes(r)) setRoute(r as Route);
      }),
    [],
  );

  const nav: Nav = { go: setRoute, startWizard: () => setWizard(true) };

  if (!prefs.data || wizard === null) return <LoadingState />;
  if (wizard) return <Wizard onDone={() => setWizard(false)} nav={nav} />;

  const Page = {
    overview: OverviewPage,
    connections: ConnectionsPage,
    providers: ProvidersPage,
    models: ModelsPage,
    workspaces: WorkspacesPage,
    clients: ClientsPage,
    tools: ToolsPage,
    usage: UsagePage,
    artifacts: ArtifactsPage,
    history: HistoryPage,
    settings: SettingsPage,
  }[route];

  return (
    <div className="flex h-full">
      <aside className="flex w-56 shrink-0 flex-col border-r bg-card">
        <div className="flex items-center gap-2 px-4 py-4">
          <Activity className="size-5 text-primary" aria-hidden />
          <span className="font-semibold">ModelBridge</span>
        </div>
        <nav aria-label={t('nav.label')} className="flex-1 px-2">
          <ul className="flex flex-col gap-0.5">
            {ROUTES.map((r) => {
              const Icon = ICONS[r];
              return (
                <li key={r}>
                  <button
                    type="button"
                    data-route={r}
                    aria-current={route === r ? 'page' : undefined}
                    onClick={() => setRoute(r)}
                    className={cn(
                      'flex w-full items-center gap-2.5 rounded-md px-3 py-2 text-left text-sm transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring',
                      route === r ? 'bg-accent font-medium text-accent-foreground' : 'text-muted-foreground',
                    )}
                  >
                    <Icon className="size-4" />
                    {t(`nav.${r}`)}
                  </button>
                </li>
              );
            })}
          </ul>
        </nav>
        <div className="border-t px-4 py-3 text-xs text-muted-foreground">
          <ServerStateBadge status={status} />
          {status?.endpoint && <p className="mt-1.5 truncate font-mono">{status.endpoint}</p>}
        </div>
      </aside>
      <main className="flex-1 overflow-y-auto px-8 py-6" data-testid={`page-${route}`}>
        {route !== 'settings' && <UpdateBanner />}
        <Page nav={nav} />
      </main>
    </div>
  );
}
