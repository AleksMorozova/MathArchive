import { Alert, Stack, Typography } from '@mui/material';
import type { AiAccountingTotals } from '../../types/ai';
import { count, money } from './AiDashboard';

export function AiAccountingSummary({ totals }: { totals: AiAccountingTotals }) {
  const incomplete = totals.calculated < totals.attempts || totals.legacy > 0;
  return <Stack spacing={1}>
    <Typography>Розрахована вартість операцій: {money(totals.calculatedUsd)} · Утриманий резерв: {money(totals.heldReservationUsd)}</Typography>
    <Typography>Розраховано {count(totals.calculated)} із {count(totals.attempts)} спроб · Очікують завершення: {count(totals.pending)} · Невизначений результат: {count(totals.unresolved)}</Typography>
    <Typography>Без даних про токени: {count(totals.missingUsage)} · Без тарифу: {count(totals.unpriced)} · Історичні записи: {count(totals.legacy)}</Typography>
    {incomplete && <Alert severity="info">Розрахована сума неповна. Історичні оцінки та утримані резерви показано окремо.</Alert>}
  </Stack>;
}
