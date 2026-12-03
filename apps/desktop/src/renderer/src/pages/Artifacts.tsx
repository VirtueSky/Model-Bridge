import { FolderOpen, ImageOff, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { EmptyState, PageHeader, QueryView, useConfirm, useErrorMessage } from '@/components/common';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { FieldError } from '@/components/ui/input';
import { fmtBytes, fmtDateTime } from '@/lib/format';
import { useIpcMutation, useIpcQuery } from '@/lib/hooks';
import type { ArtifactView } from '@shared/ipc';

function Preview({ a }: { a: ArtifactView }) {
  const { t } = useTranslation();
  const [broken, setBroken] = useState(false);
  if (broken)
    return (
      <div className="flex aspect-square items-center justify-center gap-2 bg-muted text-xs text-muted-foreground">
        <ImageOff className="size-4" /> {t('artifacts.missing')}
      </div>
    );
  // Served by main through mb-artifact:// (metadata lookup + containment check); never file://.
  return (
    <img
      src={a.previewUrl}
      alt={a.fileName}
      loading="lazy"
      className="aspect-square w-full bg-muted object-contain"
      onError={() => setBroken(true)}
    />
  );
}

export function ArtifactsPage() {
  const { t } = useTranslation();
  const list = useIpcQuery('artifacts:list', { limit: 200 });
  const del = useIpcMutation('artifacts:delete', ['artifacts:list']);
  const reveal = useIpcMutation('artifacts:reveal');
  const [confirm, dialog] = useConfirm();
  const message = useErrorMessage();
  return (
    <>
      {dialog}
      <PageHeader title={t('artifacts.title')} description={t('artifacts.description')} />
      {(del.error ?? reveal.error) && <FieldError>{message(del.error ?? reveal.error)}</FieldError>}
      <QueryView
        query={list}
        isEmpty={(d) => d.length === 0}
        empty={<EmptyState title={t('artifacts.empty')}>{t('artifacts.emptyHelp')}</EmptyState>}
      >
        {(items) => (
          <div className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-4">
            {items.map((a) => (
              <Card key={a.id} className="overflow-hidden" data-testid={`artifact-${a.id}`}>
                <Preview a={a} />
                <div className="flex flex-col gap-1 p-3 text-xs">
                  <p className="truncate font-mono" title={a.fileName}>
                    {a.fileName}
                  </p>
                  <p className="text-muted-foreground">
                    {fmtDateTime(a.createdAt)} · {fmtBytes(a.sizeBytes)}
                    {a.ownerName ? ` · ${a.ownerName}` : ''}
                  </p>
                  <div className="mt-1 flex gap-1">
                    <Button size="sm" variant="outline" onClick={() => reveal.mutate({ id: a.id })}>
                      <FolderOpen /> {t('artifacts.openFolder')}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={t('common.delete')}
                      onClick={async () => {
                        if (
                          await confirm({
                            title: t('artifacts.deleteTitle'),
                            description: t('artifacts.deleteBody', { name: a.fileName }),
                            confirmLabel: t('common.delete'),
                            destructive: true,
                          })
                        )
                          del.mutate({ id: a.id });
                      }}
                    >
                      <Trash2 />
                    </Button>
                  </div>
                </div>
              </Card>
            ))}
          </div>
        )}
      </QueryView>
    </>
  );
}
