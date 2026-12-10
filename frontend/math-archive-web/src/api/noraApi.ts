import { queryOptions } from '@tanstack/react-query';
import type { Appearance } from '../components/nora/noraAppearance';
import { httpClient } from './httpClient';
import { queryKeys } from './queryKeys';

export type NoraSettings = {
  isEnabled: boolean;
  appearanceMode: 'automatic' | 'manual';
  selectedAppearance: Appearance;
  seasonalEffectsEnabled: boolean;
  behaviorMode: 'calm' | 'active';
  autonomousExploration: boolean;
  hoverReaction: boolean;
  searchReaction: boolean;
  downloadReaction: boolean;
  idleSleep: boolean;
  recentMaterialsHint: boolean;
};

type SavedNoraSettings = NoraSettings & { updatedAt: string | null };

export const defaultNoraSettings: NoraSettings = {
  isEnabled: true, appearanceMode: 'automatic', selectedAppearance: 'default', seasonalEffectsEnabled: true,
  behaviorMode: 'calm', autonomousExploration: true, hoverReaction: true, searchReaction: true,
  downloadReaction: true, idleSleep: true, recentMaterialsHint: false
};

export const fallbackNoraSettings: NoraSettings = {
  ...defaultNoraSettings, autonomousExploration: false, hoverReaction: false, searchReaction: false,
  downloadReaction: false, idleSleep: false, seasonalEffectsEnabled: false
};

export const noraSettingsQuery = queryOptions({
  queryKey: queryKeys.noraSettings,
  queryFn: async ({ signal }) => (await httpClient.get<SavedNoraSettings>('/api/nora/settings', { signal, timeout: 5000 })).data,
  staleTime: 60_000,
  retry: false
});

export async function saveNoraSettings(settings: NoraSettings) {
  const saved = (await httpClient.put<SavedNoraSettings>('/api/admin/nora/settings', settings)).data;
  if (!saved?.behaviorMode) throw new Error('Сервер ще не підтримує нові налаштування маскота.');
  return saved;
}
