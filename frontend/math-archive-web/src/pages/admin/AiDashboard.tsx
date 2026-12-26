import { Box, Button, Paper, Stack, TextField, Tooltip, Typography } from '@mui/material';
import PaymentsOutlined from '@mui/icons-material/PaymentsOutlined';
import QueryStatsOutlined from '@mui/icons-material/QueryStatsOutlined';
import CheckCircleOutline from '@mui/icons-material/CheckCircleOutline';
import TimerOutlined from '@mui/icons-material/TimerOutlined';
import type { ReactNode } from 'react';

const integer = new Intl.NumberFormat('uk-UA');
const usd = new Intl.NumberFormat('uk-UA', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 8 });
export const count = (value: number) => integer.format(value);
export const money = (value: number | null) => value == null ? 'Не розраховано' : usd.format(value);
export const duration = (value: number | null) => value == null ? '—' : value >= 1000
  ? `${count(Math.round(value / 100) / 10)} с` : `${count(Math.round(value))} мс`;
export const successRate = (successful: number, total: number) => total ? `${count(Math.round(successful / total * 1000) / 10)} %` : '—';

export const panelStyle = { p: { xs: 2, sm: 2.5 }, borderRadius: '14px', minWidth: 0, boxShadow: 'none' };
export const analyticsGrid = {
  display: 'grid', gridTemplateColumns: { xs: 'minmax(0,1fr)', md: 'minmax(0,3fr) minmax(0,2fr)' }, gap: 2.5,
};

export function Dashboard({ title, description, children, maxWidth = 1480 }: { title: string; description: string; children: ReactNode; maxWidth?: number }) {
  return <Stack gap={2.5} sx={{ maxWidth, mx: 'auto', width: '100%', minWidth: 0 }}>
    <Box component="header">
      <Typography variant="h4" component="h1" sx={{ fontSize: { xs: 26, sm: 32 }, lineHeight: 1.18 }}>{title}</Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mt: 0.75 }}>{description}</Typography>
    </Box>
    {children}
  </Stack>;
}

export function DashboardSection({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return <Paper variant="outlined" sx={panelStyle}>
    <Stack gap={1.75}>
      <Box><Typography component="h2" variant="h6" sx={{ fontSize: 18, lineHeight: 1.35 }}>{title}</Typography>
        {description && <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>{description}</Typography>}</Box>
      {children}
    </Stack>
  </Paper>;
}

const metricIcons = [PaymentsOutlined, QueryStatsOutlined, CheckCircleOutline, TimerOutlined];
export function Metrics({ items, primary = false }: { items: ReadonlyArray<readonly [string, ReactNode, ReactNode?]>; primary?: boolean }) {
  return <Box sx={{ display: 'grid', gridTemplateColumns: primary
    ? { xs: 'minmax(0,1fr)', sm: 'repeat(2,minmax(0,1fr))', lg: 'repeat(4,minmax(0,1fr))' }
    : 'repeat(auto-fit,minmax(min(100%,132px),1fr))', gap: 1.5 }}>
    {items.map(([label, value, detail], index) => {
      const Icon = metricIcons[index % metricIcons.length];
      const currency = primary && typeof value === 'string' ? value.match(/^(.+?)\s+(USD)$/) : null;
      return <Box key={label} sx={{ minWidth: 0, ...(primary ? {
        bgcolor: 'background.paper', border: '1px solid', borderColor: 'divider', borderRadius: '14px', p: 2,
        borderTop: '3px solid', borderTopColor: index === 0 ? 'primary.main' : 'divider',
      } : { py: 0.5 }) }}>
        <Stack direction="row" alignItems="center" gap={0.75}>
          {primary && <Icon aria-hidden sx={{ color: index === 0 ? 'primary.dark' : 'text.secondary', fontSize: 19 }} />}
          <Typography variant="body2" color="text.secondary" sx={{ lineHeight: 1.35 }}>{label}</Typography>
        </Stack>
        <Typography component="p" sx={{ mt: 0.5, fontSize: primary ? 'clamp(28px, 2.1vw, 34px)' : 22, lineHeight: 1.22, fontWeight: 700, overflowWrap: 'anywhere', fontVariantNumeric: 'tabular-nums' }}>{currency ? <>{currency[1]} <Box component="span" sx={{ fontSize: '0.58em', whiteSpace: 'nowrap' }}>{currency[2]}</Box></> : typeof value === 'number' ? count(value) : value}</Typography>
        {detail && <Typography variant="caption" component="p" color="text.secondary" sx={{ mt: 0.75 }}>{detail}</Typography>}
      </Box>;
    })}
  </Box>;
}

export function DateControls({ from, to, onDate, onPreset, children, inline = false, utc = false }:  {
  from: string; to: string; onDate: (field: 'from' | 'to', value: string) => void; onPreset: (days: number) => void; children?: ReactNode; inline?: boolean; utc?: boolean;
}) {
  return <Box sx={{ display: 'grid', gap: 1, gridTemplateColumns: inline ? { xs: 'minmax(0,1fr)', lg: 'auto minmax(0,340px)' } : 'minmax(0,1fr)', alignItems: 'center' }}>
    <Stack direction="row" gap={0.5} flexWrap="wrap" alignItems="center">
      {([[1, 'Сьогодні'], [7, 'Останні 7 днів'], [30, 'Останні 30 днів']] as const).map(([days, label]) =>
        <Button key={days} size="small" onClick={() => onPreset(days)} sx={{ minHeight: 36, px: 1.15 }}>{label}</Button>)}
      {children}
    </Stack>
    <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(2,minmax(0,1fr))', gap: 1, maxWidth: 340 }}>
      <TextField size="small" type="date" label="Від" value={from} InputLabelProps={{ shrink: true }} onChange={e => onDate('from', e.target.value)} />
      <TextField size="small" type="date" label="До" value={to} InputLabelProps={{ shrink: true }} onChange={e => onDate('to', e.target.value)} />
    </Box>
    <Typography variant="caption" color="text.secondary" sx={{ gridColumn: '1 / -1' }}>
      {utc ? 'Календарні дні UTC · кінцевий день включено' : 'Дати фільтра · часовий пояс браузера'}
    </Typography>
  </Box>;
}

export type Datum = { label: string; value: number; color?: string };
const palette = ['#b74a19', '#2865a2', '#087f78', '#7752a6', '#526780', '#38734d'];
const colorFor = (row: Datum, index: number) => row.color ?? palette[index % palette.length];
const empty = <Typography variant="body2" color="text.secondary">За цей період даних немає.</Typography>;

export function Timeline({ title, rows, format = count, line = false }: { title: string; rows: Datum[]; format?: (n: number) => string; line?: boolean }) {
  const maximum = rows.reduce((high, row) => Math.max(high, row.value), 0);
  const height = (value: number) => maximum ? (value / maximum) * 94 : 0;
  const isDate = rows.every(row => /^\d{4}-\d{2}-\d{2}$/.test(row.label));
  const datePositions = isDate ? rows.map(row => Date.parse(row.label)) : [];
  const span = (datePositions.at(-1) ?? 0) - (datePositions[0] ?? 0);
  const useLine = line && rows.length > 1 && span > 0;
  const x = (index: number) => rows.length === 1 ? 50 : 3 + 94 * (useLine ? (datePositions[index] - datePositions[0]) / span : index / (rows.length - 1));
  const short = (label: string) => isDate ? `${label.slice(8, 10)}.${label.slice(5, 7)}` : label.replace(' UTC', '');
  return <DashboardSection title={title}>
    {!rows.length ? empty : rows.length === 1 || maximum === 0 ? <Stack gap={0.5} aria-label={`${rows[0].label}: ${format(rows[0].value)}`}>
      <Typography variant="h5" component="p">{format(rows[0].value)}</Typography>
      <Typography variant="body2" color="text.secondary">{rows.length === 1 ? `${rows[0].label} · один інтервал` : `Нульові значення в усіх інтервалах · ${count(rows.length)}`}</Typography>
    </Stack> : <Box sx={{ display: 'grid', gridTemplateColumns: 'auto minmax(0,1fr)', gap: 1, minWidth: 0 }}>
      <Stack justifyContent="space-between" sx={{ height: 142 }}>
        {[maximum, maximum / 2, 0].map((value, index) => <Typography variant="caption" key={index} color="text.secondary" sx={{ fontVariantNumeric: 'tabular-nums' }}>{format(value)}</Typography>)}
      </Stack>
      <Box sx={{ minWidth: 0, overflowX: 'auto', pb: 0.5 }}>
        <Box sx={{ minWidth: useLine ? 180 : Math.max(180, rows.length * 22) }}>
          <Box sx={{ position: 'relative', height: 142, borderBottom: '1px solid', borderColor: 'divider', backgroundImage: 'repeating-linear-gradient(to top, transparent 0, transparent calc(50% - 1px), #dce5ee 50%)' }}>
            {useLine && <Box component="svg" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true" sx={{ position: 'absolute', inset: 0, width: '100%', height: '100%', overflow: 'visible' }}>
              <polyline points={rows.map((row, i) => `${x(i)},${100 - height(row.value)}`).join(' ')} fill="none" stroke={palette[0]} strokeWidth={2.5} vectorEffect="non-scaling-stroke" />
            </Box>}
            {rows.map((row, i) => <Tooltip key={row.label} title={`${row.label} · ${format(row.value)}`}>
              <Box tabIndex={0} aria-label={`${row.label}: ${format(row.value)}`} sx={{ position: 'absolute', left: `${x(i)}%`, transform: 'translateX(-50%)',
                bottom: useLine ? `calc(${height(row.value)}% - 3px)` : 0,
                width: useLine ? 8 : `min(28px, ${72 / rows.length}%)`, height: useLine ? 8 : `max(2px, ${height(row.value)}%)`,
                bgcolor: useLine ? palette[0] : palette[1], borderRadius: useLine ? '50%' : '4px 4px 0 0',
                '&:focus-visible': { outline: '2px solid', outlineColor: 'text.primary', outlineOffset: 2 },
              }} />
            </Tooltip>)}
          </Box>
          <Stack direction="row" justifyContent="space-between" gap={1}>
            {[rows[0], ...(rows.length > 3 ? [rows[Math.floor(rows.length / 2)]] : []), rows[rows.length - 1]].map(row => <Typography key={row.label} variant="caption" color="text.secondary">{short(row.label)}</Typography>)}
          </Stack>
        </Box>
      </Box>
    </Box>}
  </DashboardSection>;
}

export function Comparison({ title, rows, format = count, children }: { title: string; rows: Datum[]; format?: (n: number) => string; children?: ReactNode }) {
  const maximum = rows.reduce((high, row) => Math.max(high, row.value), 0);
  return <DashboardSection title={title}>
    {children}
    {rows.length ? <Stack gap={1.1} sx={{ maxHeight: 320, overflowY: 'auto', pr: 0.5 }}>
      {rows.map((row, index) => <Tooltip key={row.label} title={`${row.label} · ${format(row.value)}`}>
        <Box tabIndex={0} aria-label={`${row.label}: ${format(row.value)}`}>
          <Stack direction="row" justifyContent="space-between" gap={1}><Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{row.label}</Typography><Typography variant="body2" sx={{ flexShrink: 0, fontWeight: 650 }}>{format(row.value)}</Typography></Stack>
          {rows.length > 1 && <Box sx={{ height: 15, mt: 0.25, bgcolor: '#edf2f7', borderRadius: '4px' }}>
            <Box sx={{ height: '100%', width: `${maximum ? row.value / maximum * 100 : 0}%`, bgcolor: colorFor(row, index), borderRadius: '4px' }} />
          </Box>}
        </Box>
      </Tooltip>)}
    </Stack> : empty}
  </DashboardSection>;
}

export function Distribution({ title, rows }: { title: string; rows: Datum[] }) {
  const total = rows.reduce((sum, row) => sum + row.value, 0);
  let end = 0;
  const stops = rows.flatMap((row, index) => {
    if (row.value <= 0 || total <= 0) return [];
    const start = end;
    end += row.value / total * 100;
    return [`${colorFor(row, index)} ${start}% ${end}%`];
  });
  return <DashboardSection title={title}>
    {!rows.length ? empty : <Stack direction={{ xs: 'column', sm: 'row' }} alignItems={{ xs: 'stretch', sm: 'center' }} gap={2}>
      {stops.length > 1 && <Box aria-hidden="true" sx={{ width: 'min(136px, 100%)', aspectRatio: '1', mx: 'auto', flexShrink: 0,
        borderRadius: '50%', background: `conic-gradient(${stops.length === 1 ? stops[0] + ', transparent 100%' : stops.join(',')})`,
        maskImage: 'radial-gradient(circle, transparent 54%, black 55%)' }} />}
      <Stack gap={0.75} sx={{ minWidth: 0, width: '100%', maxHeight: 250, overflowY: 'auto' }}>
        {rows.map((row, i) => <Tooltip key={row.label} title={`${row.label} · ${money(row.value)}${total ? ` · ${successRate(row.value, total)}` : ''}`}>
          <Stack tabIndex={0} direction="row" alignItems="baseline" gap={1}>
            <Box aria-hidden sx={{ width: 9, height: 9, flexShrink: 0, borderRadius: '2px', bgcolor: colorFor(row, i) }} />
            <Typography variant="body2" sx={{ minWidth: 0, overflowWrap: 'anywhere', flex: 1 }}>{row.label}</Typography>
            <Typography variant="caption" sx={{ flexShrink: 0, fontWeight: 650 }}>{money(row.value)}</Typography>
          </Stack>
        </Tooltip>)}
      </Stack>
    </Stack>}
  </DashboardSection>;
}

export function TokenMix({ input, output }: { input: number; output: number }) {
  const total = input + output;
  return <DashboardSection title="Склад токенів" description={`Усього ${count(total)} токенів`}>
    {total ? <Stack direction="row" sx={{ height: 24, overflow: 'hidden', borderRadius: '5px' }}>
      {([[input, 'Вхідні', palette[1]], [output, 'Вихідні', palette[2]]] as const).filter(([value]) => value > 0)
        .map(([value, label, color]) => <Tooltip key={label} title={`${label} · ${count(value)} токенів · ${successRate(value, total)}`}>
          <Box tabIndex={0} aria-label={`${label}: ${count(value)} токенів`} sx={{ width: `${value / total * 100}%`, bgcolor: color }} />
        </Tooltip>)}
    </Stack> : <Typography variant="body2" color="text.secondary">Токени за період відсутні.</Typography>}
    <Stack direction="row" flexWrap="wrap" gap={2}><Typography variant="body2" sx={{ color: palette[1] }}>Вхідні · {count(input)}</Typography>
      <Typography variant="body2" sx={{ color: palette[2] }}>Вихідні · {count(output)}</Typography></Stack>
  </DashboardSection>;
}
