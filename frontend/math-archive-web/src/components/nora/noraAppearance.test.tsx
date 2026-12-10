import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultNoraSettings } from '../../api/noraApi';
import { Nora as Mascot } from './Nora';
import type { ComponentProps } from 'react';
import { useNoraMaterialHistory } from './useNoraMaterialHistory';
import { NoraSeasonalEffect } from './NoraAccessory';
import { NoraSprite } from './NoraSprite';
import { clearObsoleteVisitorSettings, resolveAppearance } from './noraAppearance';
import * as assets from './noraAnimations';

function Nora(props: Omit<ComponentProps<typeof Mascot>, 'history'>) {
  return <Mascot {...props} history={useNoraMaterialHistory()} />;
}

describe('Nora appearance', () => {
  afterEach(() => vi.restoreAllMocks());
  it.each([
    ['2026-11-30T21:59:59Z', 'autumn'], ['2026-11-30T22:00:00Z', 'winter'],
    ['2026-12-23T21:59:59Z', 'winter'], ['2026-12-23T22:00:00Z', 'christmas'],
    ['2027-01-07T21:59:59Z', 'christmas'], ['2027-01-07T22:00:00Z', 'winter'],
    ['2024-02-29T21:59:59Z', 'winter'], ['2024-02-29T22:00:00Z', 'spring'],
    ['2026-05-31T20:59:59Z', 'spring'], ['2026-05-31T21:00:00Z', 'summer'],
    ['2026-08-31T20:59:59Z', 'summer'], ['2026-08-31T21:00:00Z', 'autumn']
  ] as const)('resolves %s to %s in Kyiv', (instant, expected) => {
    expect(resolveAppearance('auto', new Date(instant))).toBe(expected);
  });

  it('uses the manual appearance during the festive period', () => {
    expect(resolveAppearance('spring', new Date('2026-12-25T12:00Z'))).toBe('spring');
  });

  it('clears only the outdated appearance preference and keeps public diary settings', () => {
    localStorage.setItem('mathArchiveNoraMode', 'calm');
    localStorage.setItem('mathArchiveNoraLearningSettings', '{"version":1,"enabled":true}');
    localStorage.setItem('mathArchiveNoraAppearance', 'autumn');
    clearObsoleteVisitorSettings();
    expect(localStorage.getItem('mathArchiveNoraAppearance')).toBeNull();
    const { container } = render(<MemoryRouter><Nora search={null} settings={{
      ...defaultNoraSettings, appearanceMode: 'manual', selectedAppearance: 'spring'
    }} /></MemoryRouter>);
    expect(container.querySelector('.nora')).toHaveAttribute('data-appearance', 'spring');
    fireEvent.click(screen.getByRole('button', { name: 'Відкрити меню маскота' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Наші пригоди' }));
    const diary = within(screen.getByRole('dialog', { name: 'Наші пригоди' }));
    expect(diary.queryByRole('combobox', { name: 'Зовнішній вигляд' })).toBeNull();
    expect(diary.getByRole('switch', { name: 'Записувати історію переглядів' })).toBeChecked();
    expect(localStorage.getItem('mathArchiveNoraMode')).toBeNull();
    expect(localStorage.getItem('mathArchiveNoraLearningSettings')).toBe('{"version":1,"enabled":true}');
  });

  it.each(assets.noraAnimationNames)('provides a reduced-motion costume for %s', (pose) => {
    vi.spyOn(assets, 'isNoraImageReady').mockReturnValue(true);
    const { container, rerender } = render(<NoraSprite appearance="winter" pose={pose} reducedMotion seasonalEffects={false} />);
    const costume = container.querySelector('.nora-costume');
    expect(costume?.getAttribute('src')).toMatch(/^data:image\/svg\+xml,/);
    expect(container.querySelector('[data-playing]')).toBeNull();
    expect(container.querySelector('.nora-snow-patch')).toBeNull();
    const winter = costume?.getAttribute('src');
    rerender(<NoraSprite appearance="christmas" pose={pose} reducedMotion />);
    expect(container.querySelector('.nora-costume')?.getAttribute('src')).not.toBe(winter);
  });

  it('keeps the costume but omits petting effects when motion is reduced', () => {
    vi.spyOn(assets, 'isNoraImageReady').mockReturnValue(true);
    const { container } = render(<>
      <NoraSprite appearance="winter" pose="idle" reducedMotion />
      <NoraSeasonalEffect appearance="winter" reducedMotion />
    </>);
    expect(container.querySelector('.nora-costume')).toBeInTheDocument();
    expect(container.querySelector('.nora-seasonal-effect')).toBeNull();
  });
});
