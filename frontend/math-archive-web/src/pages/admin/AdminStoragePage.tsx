import { Stack, Tab, Tabs } from '@mui/material';
import { useState } from 'react';
import { Seo } from '../../seo/Seo';
import { LocalReconciliationPage } from './LocalReconciliationPage';
import { StorageAuditPage } from './StorageAuditPage';

export function AdminStoragePage() {
  const [tab, setTab] = useState(0);
  const [openedReconciliation, setOpenedReconciliation] = useState(false);
  return <Stack gap={2}>
    {tab === 1 && <Seo title="Звірка з комп’ютером | MathArchive" description="Звірка матеріалів із локальною папкою." canonicalPath="/admin/storage" noIndex />}
    <Tabs value={tab} aria-label="Керування сховищем" onChange={(_, value: number) => {
      setTab(value);
      if (value === 1) setOpenedReconciliation(true);
    }}>
      <Tab label="Аудит сховища" id="storage-audit-tab" aria-controls="storage-audit-panel" />
      <Tab label="Звірка з комп’ютером" id="local-reconciliation-tab" aria-controls="local-reconciliation-panel" />
    </Tabs>
    <div role="tabpanel" id="storage-audit-panel" aria-labelledby="storage-audit-tab" hidden={tab !== 0}>
      {tab === 0 && <StorageAuditPage />}
    </div>
    <div role="tabpanel" id="local-reconciliation-panel" aria-labelledby="local-reconciliation-tab" hidden={tab !== 1}>
      {openedReconciliation && <LocalReconciliationPage />}
    </div>
  </Stack>;
}
