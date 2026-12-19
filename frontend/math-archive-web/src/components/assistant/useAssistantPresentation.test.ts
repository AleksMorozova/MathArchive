import { afterEach, expect, it } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { clampAssistantSize, useAssistantPresentation } from './useAssistantPresentation';

afterEach(() => localStorage.clear());

it('clamps invalid sizes and keeps the window inside a changed viewport', () => {
  expect(clampAssistantSize(NaN, Infinity, 390, 600)).toEqual({ width: 358, height: 568 });
  expect(clampAssistantSize(900, 800, 768, 600)).toEqual({ width: 736, height: 568 });
  expect(clampAssistantSize(4, 6, 1440, 900)).toEqual({ width: 420, height: 420 });
});

it('restores the expanded size after full screen and on reopen', () => {
  localStorage.setItem('matharchive.assistant.window.v1', '{broken');
  const hook = renderHook(useAssistantPresentation);
  act(() => { hook.result.current.setMode('expanded'); hook.result.current.resize(640, 440); });
  act(() => hook.result.current.toggleFull());
  expect(hook.result.current.mode).toBe('full');
  act(() => hook.result.current.toggleFull());
  expect(hook.result.current.mode).toBe('expanded');
  expect(hook.result.current.size).toEqual({ width: 640, height: 440 });
  hook.unmount();
  expect(renderHook(useAssistantPresentation).result.current.size).toEqual({ width: 640, height: 440 });
});
