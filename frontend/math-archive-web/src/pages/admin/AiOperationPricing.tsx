import { Box, Typography } from '@mui/material';
import type { AiPricingSnapshot, AiTariffSnapshot, AiUsageItem } from '../../types/ai';
import { count, money } from './AiDashboard';

const dimensions: Record<string, string> = {
  Input: 'Стандартні вхідні', CachedInput: 'Кешовані вхідні', Output: 'Вихідні',
  EmbeddingInput: 'Вхідні для векторизації', TextInput: 'Вхідні текстові', TextOutput: 'Вихідні текстові',
  ImageInput: 'Вхідні зображення', ImageOutput: 'Вихідні зображення'
};
export const priceLabels: Record<string, string> = {
  Calculated: 'Розраховано', StandardRateEstimate: 'Оцінка за стандартним тарифом',
  MissingUsage: 'Немає повних даних про токени', MissingTariff: 'Немає тарифу',
  ModelMismatch: 'Невідома модель у відповіді', InvalidUsage: 'Несумісні дані про токени',
  UnsupportedUsage: 'Непідтримувані параметри тарифікації'
};

export function readPricing(row: AiUsageItem): AiPricingSnapshot | null {
  try { return row.pricingResultJson ? JSON.parse(row.pricingResultJson) as AiPricingSnapshot : null; }
  catch { return null; }
}

export function AiOperationPricing({ row }: { row: AiUsageItem }) {
  const snapshot = readPricing(row);
  if (!snapshot) return null;
  const { observed, result } = snapshot;
  const { tariff, lines, cacheSavingsUsd } = result;
  let reserved: AiTariffSnapshot | null = null;
  try { reserved = row.pricingQuoteJson ? JSON.parse(row.pricingQuoteJson).tariff : null; } catch { /* Older payload */ }
  const usage = observed.details;
  const counters = [
    ['Кешовані вхідні', usage?.cachedInput], ['Токени міркування (частина вихідних)', usage?.reasoning],
    ['Вхідні текстові', usage?.textInput], ['Вхідні зображення', usage?.imageInput],
    ['Вихідні текстові', usage?.textOutput], ['Вихідні зображення', usage?.imageOutput],
  ] as const;
  return <Box component="details">
    <Typography component="summary" variant="body2" sx={{ cursor: 'pointer' }}>
      Розрахунок · {priceLabels[result.status]} · {money(result.costUsd)}
    </Typography>
    <Typography variant="body2">Запитана модель: {row.model} · Модель у відповіді: {row.returnedModel ?? '—'}</Typography>
    {reserved && <Typography variant="body2">Тариф резервування: {reserved.model} · {reserved.version}</Typography>}
    {tariff && <Typography variant="body2">Застосований тариф: {tariff.model} · {tariff.version}
      {tariff.effectiveFrom && ` · від ${tariff.effectiveFrom}`}
      {tariff.effectiveTo && ` · до ${tariff.effectiveTo} (виключно)`}
    </Typography>}
    {counters.filter(([, value]) => value != null).map(([label, value]) => <Typography key={label} variant="body2">{label}: {count(value!)}</Typography>)}
    {lines.map(line => <Typography key={line.dimension} variant="body2">
      {dimensions[line.dimension]}: {count(line.tokens)} × {money(line.rate)} / 1 млн · {money(line.unroundedUsd)}
    </Typography>)}
    {cacheSavingsUsd != null && <Typography variant="body2">Розрахована економія від кешу: {money(cacheSavingsUsd)}</Typography>}
    {result.exceededReservation && <Typography variant="body2" color="warning.main">Розрахована сума перевищила резерв.</Typography>}
  </Box>;
}
