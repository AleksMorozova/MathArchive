import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { defaultNoraSettings, noraSettingsQuery } from '../../api/noraApi';
import { httpClient } from '../../api/httpClient';
import { AdminNoraPage } from './AdminNoraPage';
import * as noraAssets from '../../components/nora/noraAnimations';

afterEach(() => vi.restoreAllMocks());

it('previews a draft while disabled, cancels locally, and publishes only on save', async () => {
  vi.spyOn(noraAssets, 'isNoraImageReady').mockReturnValue(true);
  const initial = { ...defaultNoraSettings, isEnabled: false, appearanceMode: 'manual', updatedAt: null } as const;
  vi.spyOn(httpClient, 'get').mockResolvedValue({ data: initial });
  const put = vi.spyOn(httpClient, 'put').mockImplementation(async (_path, settings) => ({ data: settings }));
  const client = new QueryClient();
  render(<QueryClientProvider client={client}><AdminNoraPage /></QueryClientProvider>);
  const winter = await screen.findByRole('button', { name: /Зимовий образ/ });
  expect(screen.getByText('Маскот вимкнений')).toBeVisible();
  const preview = screen.getByRole('heading', { name: 'Поточний вигляд' }).parentElement!;
  fireEvent.click(winter);
  expect(within(preview).getByText('Зимовий образ')).toBeVisible();
  expect(preview.querySelector('.nora-costume')).toBeInTheDocument();
  expect(put).not.toHaveBeenCalled();
  expect(client.getQueryData(noraSettingsQuery.queryKey)).toEqual(initial);
  fireEvent.click(screen.getByRole('button', { name: 'Скасувати зміни' }));
  expect(within(preview).getByText('Класичний образ')).toBeVisible();
  fireEvent.click(winter);
  fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Режим поведінки' }));
  fireEvent.click(screen.getByRole('option', { name: 'Активний' }));
  fireEvent.click(screen.getByRole('switch', { name: 'Самостійні прогулянки' }));
  fireEvent.click(screen.getByRole('switch', { name: 'Реакція на завантаження' }));
  fireEvent.click(screen.getByRole('button', { name: 'Зберегти налаштування' }));
  expect(await screen.findByText('Налаштування маскота збережено.')).toBeVisible();
  expect(put).toHaveBeenCalledWith('/api/admin/nora/settings', expect.objectContaining({
    isEnabled: false, appearanceMode: 'manual', selectedAppearance: 'winter',
    behaviorMode: 'active', autonomousExploration: false, downloadReaction: false
  }));
  expect(client.getQueryData(noraSettingsQuery.queryKey)).toMatchObject({ selectedAppearance: 'winter' });
});

it('blocks editing when the API only supports the previous appearance configuration', async () => {
  vi.spyOn(httpClient, 'get').mockResolvedValue({ data: {
    isEnabled: true, appearanceMode: 'automatic', selectedAppearance: 'default', seasonalEffectsEnabled: true
  } });
  render(<QueryClientProvider client={new QueryClient()}><AdminNoraPage /></QueryClientProvider>);
  expect(await screen.findByText('Сервер ще не підтримує нові налаштування маскота')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Зберегти налаштування' })).toBeNull();
});
