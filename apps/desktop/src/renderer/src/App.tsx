import {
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
import { useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { LoadingState } from '@/components/common';
import { DynamicIsland } from '@/components/dynamic-island';
import { Drop, PageIcon, TitleBar, type DropIcon } from '@/components/glass';
import { UpdateBanner } from '@/components/updates';
import { setLanguage } from '@/i18n';
import { useIpcQuery } from '@/lib/hooks';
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

const ICONS: Record<Route, DropIcon> = {
  overview: { icon: LayoutDashboard, hue: 255 },
  connections: { icon: Cable, hue: 195 },
  providers: { icon: KeyRound, hue: 75 },
  models: { icon: Boxes, hue: 300 },
  workspaces: { icon: FolderGit2, hue: 150 },
  clients: { icon: Users, hue: 230 },
  tools: { icon: Wrench, hue: 45 },
  usage: { icon: BarChart3, hue: 165 },
  artifacts: { icon: Images, hue: 345 },
  history: { icon: History, hue: 280 },
  settings: { icon: SettingsIcon, hue: 265 },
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

/** Window backdrop and title bar around every screen. */
function Shell({ island, children }: { island?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex h-full flex-col">
      <div className="backdrop" aria-hidden />
      <TitleBar>{island}</TitleBar>
      {children}
    </div>
  );
}

export function App() {
  const { t } = useTranslation();
  const prefs = useIpcQuery('prefs:get');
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

  if (!prefs.data || wizard === null) return <Shell><LoadingState /></Shell>;
  if (wizard)
    return (
      <Shell>
        <div className="min-h-0 flex-1 overflow-y-auto">
          <Wizard onDone={() => setWizard(false)} nav={nav} />
        </div>
      </Shell>
    );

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
    <Shell island={<DynamicIsland />}>
      <div className="flex min-h-0 flex-1 gap-1 px-2 pb-2">
        <aside className="glass flex w-56 shrink-0 flex-col overflow-y-auto rounded-3xl">
          <nav aria-label={t('nav.label')} className="p-2">
            <ul className="flex flex-col gap-0.5">
              {ROUTES.map((r) => (
                <li key={r}>
                  <button
                    type="button"
                    data-route={r}
                    aria-current={route === r ? 'page' : undefined}
                    onClick={() => setRoute(r)}
                    className={cn(
                      'group flex w-full items-center gap-2.5 rounded-2xl px-2.5 py-1.5 text-left text-sm transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring',
                      route === r
                        ? 'bg-accent font-medium text-accent-foreground shadow-[inset_0_1px_0_var(--glass-edge)]'
                        : 'text-muted-foreground',
                    )}
                  >
                    <Drop
                      {...ICONS[r]}
                      className="size-7 transition-[scale] duration-300 ease-out group-hover:scale-112"
                    />
                    {t(`nav.${r}`)}
                  </button>
                </li>
              ))}
            </ul>
          </nav>
        </aside>
        <main className="flex-1 overflow-y-auto rounded-3xl px-6 py-4" data-testid={`page-${route}`}>
          {route !== 'settings' && <UpdateBanner />}
          <PageIcon value={ICONS[route]}>
            <Page nav={nav} />
          </PageIcon>
        </main>
      </div>
    </Shell>
  );
}
