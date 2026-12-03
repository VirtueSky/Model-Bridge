import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { PageHeader, QueryView, useErrorMessage } from '@/components/common';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { FieldError } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { useIpcMutation, useIpcQuery } from '@/lib/hooks';

export function ToolsPage() {
  const { t } = useTranslation();
  const tools = useIpcQuery('tools:list');
  const toggle = useIpcMutation('tools:setEnabled', ['tools:list', 'settings:get']);
  const message = useErrorMessage();
  const [open, setOpen] = useState<string | null>(null);
  return (
    <>
      <PageHeader title={t('tools.title')} description={t('tools.description')} />
      {toggle.error && <FieldError>{message(toggle.error)}</FieldError>}
      <QueryView query={tools}>
        {(list) => (
          <div className="grid gap-3">
            {list.map((tool) => (
              <Card key={tool.name} data-testid={`tool-card-${tool.name}`}>
                <CardHeader className="flex-row items-start justify-between gap-4">
                  <div>
                    <CardTitle className="flex items-center gap-2 font-mono text-sm">
                      {tool.name}{' '}
                      {tool.paid ? (
                        <Badge variant="warning">{t('clients.paid')}</Badge>
                      ) : (
                        <Badge variant="secondary">{t('clients.free')}</Badge>
                      )}
                    </CardTitle>
                    <CardDescription className="mt-1.5">{tool.description}</CardDescription>
                  </div>
                  <Switch
                    checked={tool.enabled}
                    aria-label={t('tools.enableTool', { name: tool.name })}
                    onCheckedChange={(v) => toggle.mutate({ name: tool.name, enabled: v })}
                  />
                </CardHeader>
                <CardContent>
                  <Button
                    size="sm"
                    variant="link"
                    className="px-0"
                    aria-expanded={open === tool.name}
                    onClick={() => setOpen(open === tool.name ? null : tool.name)}
                  >
                    {open === tool.name ? t('tools.hideSchema') : t('tools.showSchema')}
                  </Button>
                  {open === tool.name && (
                    <pre className="mt-2 max-h-80 overflow-auto rounded bg-muted p-3 font-mono text-xs">
                      {JSON.stringify(tool.inputSchema, null, 2)}
                    </pre>
                  )}
                </CardContent>
              </Card>
            ))}
          </div>
        )}
      </QueryView>
    </>
  );
}
