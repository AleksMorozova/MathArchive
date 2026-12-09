import { act, fireEvent, render, renderHook, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it } from 'vitest';
import { NoraNotebook } from './NoraNotebook';
import { NoraDiary } from './NoraDiary';
import { decodeMaterials, materialHistoryLimit, materialHistoryLifetime, materialUrl, recordMaterial, type MaterialActivity, type MaterialMetadata } from './noraMaterials';
import { cleanRetiredNoraStorage, useNoraMaterialHistory } from './useNoraMaterialHistory';

const settingsKey = 'mathArchiveNoraLearningSettings';
const materialsKey = 'mathArchiveNoraMaterials';
const id = 'd6ab96fd-f97e-4bff-9f66-faf1ed433009';
const material: MaterialMetadata = { documentId: id, title: 'Квадратні рівняння: вправи', grade: 8,
  topic: 'Квадратні рівняння', documentType: 'Theory' };
const view: MaterialActivity = { action: 'view', material };
const now = Date.UTC(2026, 2, 14, 11);
const saved = () => recordMaterial([], material, Date.now());
const noop = () => {};

describe('Nora material history', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  it('deduplicates views, moves a reopened document to the top', () => {
    const second = recordMaterial([], material, now);
    const third = recordMaterial(second, { ...material, documentId: 'another' }, now + 1);
    const fourth = recordMaterial(third, { ...material, title: 'Оновлена назва' }, now + 5);
    expect(fourth.map((item) => item.documentId)).toEqual([id, 'another']);
    expect(fourth[0]).toMatchObject({ lastViewedAt: now + 5, title: 'Оновлена назва' });
  });

  it('limits and sorts stored history while ignoring malformed records', () => {
    const entries = Array.from({ length: 35 }, (_, index) => ({ ...material, documentId: 'item-' + index, lastViewedAt: now - index }));
    const decoded = decodeMaterials(JSON.stringify({ version: 1, materials: [
      ...entries.reverse(), { ...material, documentId: 'https://example.com', lastViewedAt: now },
      { ...material, lastViewedAt: 'unknown' }, { ...material, documentId: 'expired', lastViewedAt: now - materialHistoryLifetime }, { ...material, documentId: 'download-only', lastDownloadedAt: now }, null
    ] }), now);
    expect(decoded).toHaveLength(materialHistoryLimit);
    expect(decoded[0].documentId).toBe('item-0');
    expect(decoded.some(({ documentId }) => ['expired', 'download-only'].includes(documentId))).toBe(false);
    expect(decodeMaterials('broken')).toEqual([]);
  });

  it('automatically records views and persists them across mounts', () => {
    const first = renderHook(useNoraMaterialHistory);
    expect(first.result.current.enabled).toBe(true);
    act(() => first.result.current.report(view));
    first.unmount();
    const refreshed = renderHook(useNoraMaterialHistory);
    expect(refreshed.result.current.materials[0].title).toBe(material.title);
    expect(refreshed.result.current.materials).toHaveLength(1);
  });

  it('respects a stored opt-out and stops recording immediately after disabling history', () => {
    localStorage.setItem(settingsKey, '{"version":1,"enabled":false}');
    const { result } = renderHook(useNoraMaterialHistory);
    expect(result.current.enabled).toBe(false);
    act(() => result.current.report(view));
    expect(result.current.materials).toHaveLength(0);
    act(() => {
      result.current.setEnabled(true);
      result.current.report(view);
      result.current.setEnabled(false);
      result.current.report({ action: 'view', material: { ...material, documentId: 'other' } });
    });
    expect(result.current.materials.map((entry) => entry.documentId)).toEqual([id]);
  });
  it('removes retired keys and events while preserving material history, settings and unrelated keys', () => {
    const legacy = { version: 1, events: [{ type: 'treasureFound' }, { type: 'documentViewed' }] };
    localStorage.setItem('mathArchiveNoraLearningHistory', JSON.stringify(legacy));
    for (const key of ['mathArchiveNoraMode', 'mathArchiveNoraHidden', settingsKey, materialsKey, 'unrelated']) {
      localStorage.setItem(key, 'keep');
    }
    localStorage.setItem('mathArchiveNoraTreasures', 'old');
    localStorage.setItem('mathArchiveNoraTreasuresPreview', 'old');
    sessionStorage.setItem('mathArchiveNoraInvitationCountUntil', 'old');
    cleanRetiredNoraStorage();
    cleanRetiredNoraStorage();
    expect(localStorage.getItem('mathArchiveNoraTreasures')).toBeNull();
    expect(localStorage.getItem('mathArchiveNoraTreasuresPreview')).toBeNull();
    expect(sessionStorage.getItem('mathArchiveNoraInvitationCountUntil')).toBeNull();
    expect(JSON.parse(localStorage.getItem('mathArchiveNoraLearningHistory')!).events).toEqual([{ type: 'documentViewed' }]);
    for (const key of ['mathArchiveNoraMode', 'mathArchiveNoraHidden', settingsKey, materialsKey, 'unrelated']) {
      expect(localStorage.getItem(key)).toBe('keep');
    }
  });

  it('marks an unavailable document and lets the visitor remove it', () => {
    localStorage.setItem(materialsKey, JSON.stringify({ version: 1, materials: saved() }));
    const { result } = renderHook(useNoraMaterialHistory);
    act(() => result.current.report({ action: 'unavailable', documentId: id }));
    expect(result.current.materials[0].unavailable).toBe(true);
    render(<MemoryRouter><NoraDiary materials={result.current.materials} enabled={false} onNavigate={noop} onRemove={result.current.remove} /></MemoryRouter>);
    expect(screen.getByText('Цей матеріал більше недоступний.')).toBeVisible();
    expect(screen.queryByRole('link', { name: 'Відкрити знову' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Прибрати запис' }));
    expect(result.current.materials).toEqual([]);
  });

  it('uses the existing document route when reopening a material', () => {
    render(<MemoryRouter><Routes>
      <Route path="/" element={<NoraDiary materials={saved()} enabled onNavigate={noop} onRemove={noop} />} />
      <Route path={materialUrl(id)} element={<h1>{material.title}</h1>} />
    </Routes></MemoryRouter>);
    const link = screen.getByRole('link', { name: 'Відкрити знову' });
    expect(link).toHaveAttribute('href', materialUrl(id));
    fireEvent.click(link);
    expect(screen.getByRole('heading', { name: material.title })).toBeVisible();
  });

  it('opens the diary by default and clears history only after confirmation', () => {
    localStorage.setItem(settingsKey, '{"version":1,"enabled":true}');
    localStorage.setItem(materialsKey, JSON.stringify({ version: 1, materials: saved() }));
    function Notebook() {
      return <NoraNotebook history={useNoraMaterialHistory()} onClose={noop} onNavigate={noop} />;
    }
    render(<MemoryRouter><Notebook /></MemoryRouter>);
    const board = within(screen.getByRole('dialog', { name: 'Наші пригоди' }));
    expect(board.getByText(material.title)).toBeVisible();
    fireEvent.click(board.getByRole('button', { name: 'Очистити історію' }));
    fireEvent.click(board.getByRole('button', { name: 'Скасувати' }));
    expect(decodeMaterials(localStorage.getItem(materialsKey))).toHaveLength(1);
    fireEvent.click(board.getByRole('button', { name: 'Очистити історію' }));
    fireEvent.click(board.getByRole('button', { name: 'Очистити історію' }));
    expect(board.getByText('Наші пригоди тільки починаються!')).toBeVisible();
    expect(board.getByRole('link', { name: 'До навчальних матеріалів' })).toHaveAttribute('href', '/materials');
    expect(decodeMaterials(localStorage.getItem(materialsKey))).toEqual([]);
    expect(localStorage.getItem(settingsKey)).toBe('{"version":1,"enabled":true}');
  });
});
