import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Nora as Mascot } from './Nora';
import type { ComponentProps } from 'react';
import { defaultNoraSettings } from '../../api/noraApi';
import { useNoraMaterialHistory } from './useNoraMaterialHistory';
import type { NoraSearch } from './useNoraSearch';
import * as assets from './noraAnimations';

function Nora(props: Omit<ComponentProps<typeof Mascot>, 'history'>) {
  return <Mascot settings={{ ...defaultNoraSettings, appearanceMode: 'manual' }} {...props} history={useNoraMaterialHistory()} />;
}

function advance(ms: number) {
  act(() => vi.advanceTimersByTime(ms));
}

function state() {
  return screen.getByRole('button', { name: 'Відкрити меню маскота' }).closest<HTMLElement>('.nora');
}

function menu() { fireEvent.click(screen.getByRole('button', { name: 'Відкрити меню маскота' })); }
function pet() { menu(); fireEvent.click(screen.getByRole('menuitem', { name: 'Погладити' })); }

function setPointerMotion(matches: boolean) {
  vi.spyOn(window, 'matchMedia').mockImplementation((media) => ({
    matches: media.includes('reduce)') || media.includes('coarse') ? false : matches, media, onchange: null, addListener: vi.fn(), removeListener: vi.fn(),
    addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: vi.fn()
  }));
}

function pointer(target: Window | HTMLElement, event: string, pointerType = 'mouse', clientX = 0, clientY = 0) {
  fireEvent(target, Object.assign(new MouseEvent(event, { bubbles: true, clientX, clientY }), { pointerType }));
}

describe('Nora', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('opens a menu from the mascot and only plays the greeting after choosing to pet', () => {
    const { container } = render(<Nora search={null} />);
    menu();
    expect(state()).toHaveAttribute('data-state', 'idle');
    expect(screen.getByRole('menu')).toBeVisible();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Погладити' }));
    expect(screen.queryByRole('menu')).toBeNull();
    expect(container.querySelectorAll('.nora-heart')).toHaveLength(2);
    expect(container.querySelector('.nora-message')).toBeVisible();
    advance(2400);
    expect(state()).toHaveAttribute('data-state', 'idle');
  });
  it.each(['found', 'empty', 'error'] as const)('shows %s after a slow search and returns to idle', (phase) => {
    const { rerender } = render(<Nora search={{ key: 'algebra', phase: 'loading' }} />);
    advance(349);
    expect(state()).toHaveAttribute('data-state', 'idle');
    fireEvent.click(screen.getByRole('button', { name: 'Відкрити меню маскота' }));
    advance(1);
    expect(state()).toHaveAttribute('data-state', 'digging');
    rerender(<Nora search={{ key: 'algebra', phase }} />);
    expect(state()).toHaveAttribute('data-state', phase === 'error' ? 'idle' : phase);
    advance(2400);
    expect(state()).toHaveAttribute('data-state', 'idle');
  });

  it('keeps idle when a search settles before digging starts', () => {
    const { rerender } = render(<Nora search={{ key: 'algebra', phase: 'loading' }} />);
    advance(100);
    rerender(<Nora search={{ key: 'algebra', phase: 'found' }} />);
    advance(350);
    expect(state()).toHaveAttribute('data-state', 'idle');
  });

  it('plays a full digging cycle for a fast explicit result and cancels stale discovery', async () => {
    vi.spyOn(assets, 'loadNoraAnimation').mockResolvedValue(true);
    const intent = {};
    const { rerender } = render(<Nora search={{ key: 'first', phase: 'found', intent }} />);
    await act(async () => {});
    expect(state()).toHaveAttribute('data-animation', 'digging');
    advance(679);
    expect(state()).toHaveAttribute('data-animation', 'digging');
    advance(1);
    await act(async () => {});
    expect(state()).toHaveAttribute('data-animation', 'found');
    rerender(<Nora search={{ key: 'second', phase: 'empty', intent: {} }} />);
    await act(async () => {});
    expect(state()).toHaveAttribute('data-animation', 'curious');
    advance(1000);
    expect(state()).toHaveAttribute('data-animation', 'idle');
  });

  it('drops a cancelled search and ignores completion without a matching request', () => {
    const { rerender } = render(<Nora search={{ key: 'first', phase: 'loading' }} />);
    advance(300);
    rerender(<Nora search={null} />);
    advance(100);
    expect(state()).toHaveAttribute('data-state', 'idle');
    rerender(<Nora search={{ key: 'first', phase: 'found' }} />);
    expect(state()).toHaveAttribute('data-state', 'idle');
    rerender(<Nora search={{ key: 'second', phase: 'loading' }} />);
    advance(300);
    rerender(<Nora search={{ key: 'third', phase: 'loading' }} />);
    advance(50);
    expect(state()).toHaveAttribute('data-state', 'idle');
    advance(300);
    expect(state()).toHaveAttribute('data-state', 'digging');
    rerender(<Nora search={{ key: 'third', phase: 'empty' }} />);
    expect(state()).toHaveAttribute('data-state', 'empty');
  });

  it('does not replay an error restored by cancelling a retry', () => {
    const { rerender } = render(<Nora search={{ key: 'algebra', phase: 'loading', errorUpdateCount: 1 }} />);
    advance(350);
    expect(state()).toHaveAttribute('data-state', 'digging');
    rerender(<Nora search={{ key: 'algebra', phase: 'error', errorUpdateCount: 1 }} />);
    expect(state()).toHaveAttribute('data-state', 'idle');
  });

  it('wags once on entry and respects the hover cooldown without a greeting or heart', () => {
    setPointerMotion(true);
    render(<Nora search={null} />);
    const button = screen.getByRole('button', { name: 'Відкрити меню маскота' });
    pointer(button, 'pointerover');
    expect(state()).toHaveAttribute('data-state', 'curious');
    expect(state()?.querySelector('.nora-message, .nora-heart')).toBeNull();
    advance(780);
    expect(state()).toHaveAttribute('data-state', 'idle');
    pointer(button, 'pointerout');
    pointer(button, 'pointerover');
    expect(state()).toHaveAttribute('data-state', 'idle');
    advance(1020);
    expect(state()).toHaveAttribute('data-state', 'idle');
    pointer(button, 'pointerout');
    pointer(button, 'pointerover');
    expect(state()).toHaveAttribute('data-state', 'curious');
  });

  it('leans toward a nearby mouse and resets when it moves away', () => {
    setPointerMotion(true);
    render(<Nora search={null} />);
    const button = screen.getByRole('button', { name: 'Відкрити меню маскота' });
    vi.spyOn(button, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 100, 100, 100));
    pointer(window, 'pointermove', 'mouse', 230, 150);
    advance(20);
    expect(parseFloat(button.style.getPropertyValue('--nora-look'))).toBeGreaterThan(0);
    pointer(window, 'pointermove', 'mouse', 450, 150);
    advance(20);
    expect(button.style.getPropertyValue('--nora-look')).toBe('0.0deg');
  });

  it.each([['touch', true], ['mouse', false]] as const)('skips pointer behaviour for %s with motion support %s', (type, motion) => {
    setPointerMotion(motion);
    render(<Nora search={null} />);
    const button = screen.getByRole('button', { name: 'Відкрити меню маскота' });
    pointer(button, 'pointerover', type);
    pointer(window, 'pointermove', type, 50, 50);
    advance(20);
    expect(state()).toHaveAttribute('data-state', 'idle');
    expect(button.style.getPropertyValue('--nora-look')).toBe('');
    pet();
    expect(state()).toHaveAttribute('data-state', 'happy');
  });

  it('moves the same mascot between the empty state and the compact placement', () => {
    const slot = document.createElement('div');
    document.body.appendChild(slot);
    try {
      const { rerender } = render(<Nora scope="/materials" search={null} emptySlot={slot} />);
      expect(slot).toContainElement(state());
      expect(state()).toHaveAttribute('data-placement', 'inline-empty-state');
      const instance = state();
      expect(screen.getAllByRole('button', { name: 'Відкрити меню маскота' })).toHaveLength(1);
      rerender(<Nora scope="/materials" search={null} />);
      expect(slot).toBeEmptyDOMElement();
      expect(state()).toBe(instance);
      expect(state()).toHaveAttribute('data-placement', 'compact');
    } finally {
      slot.remove();
    }
  });

  it('shows the book for a download at initiation and keeps search above it in priority', () => {
    const { rerender } = render(<Nora search={null} />);
    pet();
    rerender(<Nora search={null} download={{}} />);
    expect(state()).toHaveAttribute('data-state', 'found');
    advance(2000);
    expect(state()).toHaveAttribute('data-state', 'idle');
    const search: NoraSearch = { key: 'algebra', phase: 'loading' };
    const download = {};
    rerender(<Nora search={search} download={download} />);
    advance(350);
    expect(state()).toHaveAttribute('data-state', 'digging');
    rerender(<Nora search={{ key: 'algebra', phase: 'error' }} download={download} />);
    expect(state()).toHaveAttribute('data-state', 'idle');
    advance(2400);
    expect(state()).toHaveAttribute('data-state', 'idle');
  });

  it('falls asleep, wakes on page input, and resets on navigation', async () => {
    vi.spyOn(assets, 'loadNoraAnimation').mockResolvedValue(true);
    const { rerender, unmount } = render(<Nora scope="/" search={null} />);
    advance(179_000);
    fireEvent.keyDown(window, { key: 'Tab' });
    advance(179_999);
    expect(state()).toHaveAttribute('data-state', 'idle');
    advance(1);
    expect(state()).toHaveAttribute('data-state', 'falling-asleep');
    await act(async () => {});
    advance(1200);
    expect(state()).toHaveAttribute('data-state', 'sleeping');
    expect(state()?.textContent).not.toContain('Zzz');
    pointer(window, 'pointerdown', 'touch');
    await act(async () => {});
    expect(state()).toHaveAttribute('data-state', 'waking');
    advance(900);
    expect(state()).toHaveAttribute('data-state', 'idle');
    fireEvent.click(screen.getByRole('button', { name: 'Відкрити меню маскота' }));
    rerender(<Nora scope="/about" search={null} />);
    expect(state()).toHaveAttribute('data-state', 'idle');
    advance(0);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('closes on Escape, click away, a preview, and navigation to another placement', () => {
    const home = document.createElement('div');
    const materials = document.createElement('div');
    document.body.append(home, materials);
    const { rerender, unmount } = render(<Nora homeSlot={home} search={null} />);
    try {
      expect(home).toContainElement(state());
      expect(state()).toHaveAttribute('data-placement', 'home-anchor');
      const trigger = screen.getByRole('button', { name: 'Відкрити меню маскота' });
      menu();
      expect(trigger).toHaveAttribute('aria-expanded', 'true');
      fireEvent.keyDown(screen.getByRole('menuitem', { name: 'Погладити' }), { key: 'Escape' });
      expect(trigger).toHaveFocus();
      menu();
      advance(0);
      fireEvent.click(document.body);
      expect(screen.queryByRole('menu')).toBeNull();
      menu();
      rerender(<Nora scope="/materials" homeSlot={materials} search={null} blocked />);
      expect(screen.queryByRole('menu')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Відкрити меню маскота' })).toBeNull();
      rerender(<Nora scope="/materials" homeSlot={materials} search={null} />);
      expect(home).toBeEmptyDOMElement();
      expect(materials).toContainElement(state());
      expect(state()).toHaveAttribute('data-placement', 'compact');
      expect(screen.getAllByRole('button', { name: 'Відкрити меню маскота' })).toHaveLength(1);
    } finally {
      unmount();
      home.remove();
      materials.remove();
    }
  });

  it('lets Nora rest temporarily and wakes her before playing a petting reaction', async () => {
    vi.spyOn(assets, 'loadNoraAnimation').mockResolvedValue(true);
    render(<Nora search={null} />);
    menu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Дати відпочити' }));
    expect(state()).toHaveAttribute('data-state', 'falling-asleep');
    await act(async () => {});
    advance(1200);
    expect(state()).toHaveAttribute('data-state', 'sleeping');
    menu();
    expect(screen.getByRole('menuitem', { name: 'Розбудити' })).toBeVisible();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Погладити' }));
    await act(async () => {});
    expect(state()).toHaveAttribute('data-state', 'waking');
    advance(900);
    await act(async () => {});
    expect(state()).toHaveAttribute('data-state', 'happy');
    expect(state()).toHaveAttribute('data-mode', 'calm');
  });

  it('uses the admin behaviour and disables automatic reactions independently', () => {
    setPointerMotion(true);
    const settings = { ...defaultNoraSettings, behaviorMode: 'active', autonomousExploration: false,
      hoverReaction: false, searchReaction: false, downloadReaction: false, idleSleep: false } as const;
    const { rerender } = render(<Nora search={null} settings={settings} />);
    expect(state()).toHaveAttribute('data-mode', 'active');
    pointer(screen.getByRole('button', { name: 'Відкрити меню маскота' }), 'pointerover');
    rerender(<Nora search={{ key: 'topic', phase: 'loading' }} settings={settings} download={{}} />);
    advance(180_000);
    expect(state()).toHaveAttribute('data-state', 'idle');
    rerender(<Nora search={{ key: 'topic', phase: 'found' }} settings={settings} />);
    expect(state()).toHaveAttribute('data-state', 'idle');
    menu();
    expect(screen.queryByRole('menuitem', { name: 'Налаштування' })).toBeNull();
    expect(screen.getAllByRole('menuitem')).toHaveLength(3);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Погладити' }));
    expect(state()).toHaveAttribute('data-state', 'happy');
  });
  it('pauses sprites on document visibility changes and cleans up listeners and timers', () => {
    let hidden = false;
    const timeouts = vi.spyOn(window, 'setTimeout');
    const clear = vi.spyOn(window, 'clearTimeout');
    vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden);
    const add = vi.spyOn(document, 'addEventListener');
    const remove = vi.spyOn(document, 'removeEventListener');
    const search: NoraSearch = { key: 'algebra', phase: 'loading' };
    const { unmount } = render(<Nora search={search} />);
    const listener = add.mock.calls.find(([event]) => event === 'visibilitychange')?.[1];
    hidden = true;
    fireEvent(document, new Event('visibilitychange'));
    expect(state()).toHaveAttribute('data-paused', 'true');
    const timers = timeouts.mock.results.filter((_, index) => [350, 180_000].includes(Number(timeouts.mock.calls[index][1])));
    expect(timers).toHaveLength(2);
    unmount();
    expect(remove).toHaveBeenCalledWith('visibilitychange', listener);
    for (const timer of timers) expect(clear).toHaveBeenCalledWith(timer.value);
  });
});
