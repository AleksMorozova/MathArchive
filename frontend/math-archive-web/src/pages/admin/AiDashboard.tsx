import { Box, Card, CardContent, LinearProgress, Stack, Typography } from '@mui/material';
import type { ReactNode } from 'react';

export const count = (value: number) => new Intl.NumberFormat('uk-UA').format(value);
export const money = (value: number | null) => value == null ? 'Не розраховано' :
  new Intl.NumberFormat('uk-UA', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 8 }).format(value);
export const duration = (value: number | null) => value == null ? '—' : value >= 1000
  ? `${count(Math.round(value / 100) / 10)} с` : `${count(Math.round(value))} мс`;
export const successRate = (successful: number, total: number) => total ? `${count(Math.round(successful / total * 1000) / 10)} %` : '—';

export function DashboardSection({ title, children }: { title: string; children: ReactNode }) {
  return <Card variant="outlined"><CardContent><Stack gap={2}>
    <Typography variant="h6" component="h2">{title}</Typography>{children}
  </Stack></CardContent></Card>;
}
export function Metrics({ items }: { items: ReadonlyArray<readonly [string, ReactNode]> }) {
  return <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%, 175px),1fr))', gap: 2 }}>
    {items.map(([label, value]) => <Card key={label} variant="outlined"><CardContent>
      <Typography variant="body2" color="text.secondary">{label}</Typography>
      <Typography variant="h5" component="p" sx={{ mt: 0.5, overflowWrap: 'anywhere', fontVariantNumeric: 'tabular-nums' }}>{typeof value === 'number' ? count(value) : value}</Typography>
    </CardContent></Card>)}
  </Box>;
}
export function MetricBars({ title, rows, format = count }: {
  title: string; rows: { label: string; value: number }[]; format?: (value: number) => string
}) {
  const maximum = Math.max(0, ...rows.map(row => row.value));
  return <DashboardSection title={title}>
    {!rows.length && <Typography color="text.secondary">За цей період даних немає.</Typography>}
    {rows.length > 0 && <Stack gap={1.25} sx={{ maxHeight: 300, overflowY: 'auto' }} tabIndex={0} aria-label={title}>
      {rows.map(row => <Box key={row.label}>
        <Stack direction="row" justifyContent="space-between" gap={1}>
          <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{row.label}</Typography>
          <Typography variant="body2" sx={{ flexShrink: 0 }}>{format(row.value)}</Typography>
        </Stack>
        <LinearProgress aria-hidden="true" variant="determinate" value={maximum ? (row.value / maximum) * 100 : 0} sx={{ height: 7, borderRadius: 2 }} />
      </Box>)}
    </Stack>}
  </DashboardSection>;
}
