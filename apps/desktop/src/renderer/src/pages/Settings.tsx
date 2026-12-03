import { FolderOpen, Save } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { Nav } from '@/App';
import { CopyButton, PageHeader, QueryView, useConfirm, useErrorMessage } from '@/components/common';
import { UpdatesCard } from '@/components/updates';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { FieldError, Input, Label, Select } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { IpcError, call } from '@/lib/ipc';
import { useIpcMutation, useIpcQuery } from '@/lib/hooks';
import type { EditableSettings, Prefs } from '@shared/ipc';

/** Form fields use the CLI's setting keys so main validates them with the CLI's own rules. */
const NUMERIC: Array<{ key: string; get(s: EditableSettings): number; unit?: string }> = [
  { key: 'port', get: (s) => s.port },
  { key: 'timeout-text', get: (s) => s.timeoutsMs.text / 1000, unit: 's' },
  { key: 'timeout-image', get: (s) => s.timeoutsMs.image / 1000, unit: 's' },
  { key: 'timeout-review', get: (s) => s.timeoutsMs.review / 1000, unit: 's' },
  { key: 'max-concurrency', get: (s) => s.maxConcurrency },
  { key: 'provider-concurrency', get: (s) => s.perProviderConcurrency },
  { key: 'queue-size', get: (s) => s.queueSize },
  { key: 'rate-limit', get: (s) => s.rateLimitPerMinute },
  { key: 'retention-days', get: (s) => s.historyRetentionDays },
];

function Row({
  label,
  htmlFor,
  help,
  children,
}: {
  label: string;
  htmlFor?: string;
  help?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="grid items-center gap-1 sm:grid-cols-[16rem_1fr]">
      <div>
        <Label htmlFor={htmlFor}>{label}</Label>
        {help && <p className="text-xs text-muted-foreground">{help}</p>}
      </div>
      <div>{children}</div>
    </div>
  );
}

function PrefsCard({ prefs }: { prefs: Prefs }) {
  const { t } = useTranslation();
  const set = useIpcMutation('prefs:set', ['prefs:get']);
  const toggle = (
    key: 'launchAtLogin' | 'backgroundMode' | 'autoStartServer',
    label: string,
    help: string,
  ) => (
    <Row label={label} help={help}>
      <Switch checked={prefs[key]} aria-label={label} onCheckedChange={(v) => set.mutate({ [key]: v })} />
    </Row>
  );
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('settings.app')}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <Row label={t('settings.theme')} htmlFor="theme">
          <Select
            id="theme"
            className="max-w-56"
            value={prefs.theme}
            onChange={(e) => set.mutate({ theme: e.target.value as Prefs['theme'] })}
          >
            <option value="system">{t('settings.themes.system')}</option>
            <option value="light">{t('settings.themes.light')}</option>
            <option value="dark">{t('settings.themes.dark')}</option>
          </Select>
        </Row>
        <Row label={t('settings.language')} htmlFor="lang">
          <Select
            id="lang"
            className="max-w-56"
            value={prefs.language}
            onChange={(e) => set.mutate({ language: e.target.value as Prefs['language'] })}
          >
            <option value="vi">Tiếng Việt</option>
            <option value="en">English</option>
          </Select>
        </Row>
        {toggle('launchAtLogin', t('settings.launchAtLogin'), t('settings.launchAtLoginHelp'))}
        {toggle('backgroundMode', t('settings.backgroundMode'), t('settings.backgroundModeHelp'))}
        {toggle('autoStartServer', t('settings.autoStart'), t('settings.autoStartHelp'))}
      </CardContent>
    </Card>
  );
}

function ServerSettingsCard({ settings }: { settings: EditableSettings }) {
  const { t } = useTranslation();
  const [values, setValues] = useState<Record<string, string>>({});
  const [outputDir, setOutputDir] = useState(settings.outputDir ?? '');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saved, setSaved] = useState(false);
  const update = useIpcMutation('settings:update', ['settings:get', 'tools:list']);
  const restart = useIpcMutation('server:restart', ['server:status']);
  const [confirm, dialog] = useConfirm();
  const message = useErrorMessage();

  useEffect(() => {
    setValues(Object.fromEntries(NUMERIC.map((f) => [f.key, String(f.get(settings))])));
    setOutputDir(settings.outputDir ?? '');
  }, [settings]);

  const submit = async () => {
    setErrors({});
    setSaved(false);
    const patch: Record<string, string> = {};
    for (const f of NUMERIC)
      if (values[f.key] !== String(f.get(settings))) patch[f.key] = values[f.key] ?? '';
    if (outputDir && outputDir !== (settings.outputDir ?? '')) patch['output-dir'] = outputDir;
    if (!Object.keys(patch).length) return;
    try {
      const r = await update.mutateAsync({ patch });
      setSaved(true);
      if (
        r.restartRequired &&
        (await confirm({
          title: t('settings.restartTitle'),
          description: t('settings.restartBody'),
          confirmLabel: t('server.restart'),
        }))
      )
        restart.mutate(undefined);
    } catch (err) {
      if (err instanceof IpcError && err.fieldErrors) setErrors(err.fieldErrors);
    }
  };

  const storeContent = async (v: boolean) => {
    if (
      v &&
      !(await confirm({
        title: t('settings.storeContentTitle'),
        description: t('settings.storeContentWarning'),
        confirmLabel: t('settings.enable'),
      }))
    )
      return;
    await update.mutateAsync({ patch: { 'store-content': String(v) } }).catch(() => undefined);
  };

  return (
    <Card>
      {dialog}
      <CardHeader>
        <CardTitle>{t('settings.server')}</CardTitle>
        <CardDescription>{t('settings.serverHelp')}</CardDescription>
      </CardHeader>
      <CardContent>
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <Row label={t('settings.outputDir')} htmlFor="output-dir" help={t('settings.outputDirHelp')}>
            <div className="flex gap-2">
              <Input
                id="output-dir"
                value={outputDir}
                onChange={(e) => setOutputDir(e.target.value)}
                aria-invalid={Boolean(errors['output-dir'])}
              />
              <Button
                variant="outline"
                onClick={async () => {
                  const r = await call(
                    'dialog:pickDirectory',
                    outputDir ? { defaultPath: outputDir } : undefined,
                  );
                  if (r.path) setOutputDir(r.path);
                }}
              >
                <FolderOpen /> {t('settings.browse')}
              </Button>
            </div>
            <FieldError>{errors['output-dir']}</FieldError>
          </Row>
          {NUMERIC.map((f) => (
            <Row key={f.key} label={t(`settings.fields.${f.key}`)} htmlFor={`set-${f.key}`}>
              <div className="flex items-center gap-2">
                <Input
                  id={`set-${f.key}`}
                  data-testid={`setting-${f.key}`}
                  inputMode="numeric"
                  className="max-w-40"
                  value={values[f.key] ?? ''}
                  aria-invalid={Boolean(errors[f.key])}
                  aria-describedby={errors[f.key] ? `err-${f.key}` : undefined}
                  onChange={(e) => setValues({ ...values, [f.key]: e.target.value })}
                />
                {f.unit && <span className="text-sm text-muted-foreground">{f.unit}</span>}
              </div>
              <FieldError id={`err-${f.key}`}>{errors[f.key]}</FieldError>
            </Row>
          ))}
          <Row label={t('settings.storeContent')} help={t('settings.storeContentHelp')}>
            <Switch
              checked={settings.storeContent}
              aria-label={t('settings.storeContent')}
              onCheckedChange={(v) => void storeContent(v)}
            />
          </Row>
          {update.error && !(update.error instanceof IpcError && update.error.fieldErrors) && (
            <FieldError>{message(update.error)}</FieldError>
          )}
          {saved && (
            <p role="status" className="text-sm text-success">
              {t('settings.saved')}
            </p>
          )}
          <div>
            <Button type="submit" disabled={update.isPending} data-testid="settings-save">
              <Save /> {t('common.save')}
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

export function SettingsPage({ nav }: { nav: Nav }) {
  const { t } = useTranslation();
  const settings = useIpcQuery('settings:get');
  const prefs = useIpcQuery('prefs:get');
  const info = useIpcQuery('app:info');
  return (
    <>
      <PageHeader title={t('settings.title')} />
      <div className="flex flex-col gap-4">
        <QueryView query={prefs}>{(p) => <PrefsCard prefs={p} />}</QueryView>
        <UpdatesCard />
        <QueryView query={settings}>{(s) => <ServerSettingsCard settings={s} />}</QueryView>
        <QueryView query={info}>
          {(i) => (
            <Card>
              <CardHeader>
                <CardTitle>{t('settings.about')}</CardTitle>
              </CardHeader>
              <CardContent className="flex flex-col gap-3 text-sm">
                <p>
                  ModelBridge {i.version} · {i.platform}/{i.arch}
                </p>
                <p className="flex items-center gap-2">
                  {t('settings.dataDir')}: <code className="font-mono text-xs">{i.dataDir}</code>
                  <CopyButton text={i.dataDir} />
                </p>
                {i.cliPath ? (
                  <Alert variant="info">
                    {t('settings.cliHelp')} <code className="font-mono text-xs">{i.cliPath}</code>
                  </Alert>
                ) : (
                  <p className="text-xs text-muted-foreground">{t('settings.cliDev')}</p>
                )}
                <div className="flex flex-wrap gap-2">
                  <Button variant="outline" onClick={() => void window.modelbridge.invoke('app:openLogs')}>
                    {t('server.openLogs')}
                  </Button>
                  <Button variant="outline" onClick={() => nav.startWizard()}>
                    {t('settings.rerunWizard')}
                  </Button>
                </div>
              </CardContent>
            </Card>
          )}
        </QueryView>
      </div>
    </>
  );
}
