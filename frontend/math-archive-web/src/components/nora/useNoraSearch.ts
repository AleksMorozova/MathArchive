import { useEffect } from 'react';
import { useOutletContext } from 'react-router-dom';
import type { MaterialActivity } from './noraMaterials';

export type NoraSearch = {
  key: string;
  phase: 'loading' | 'found' | 'empty' | 'error';
  errorUpdateCount?: number;
};

export type NoraOutlet = {
  reportSearch: (search: NoraSearch | null) => void;
  setEmptySlot: (slot: HTMLDivElement | null) => void;
  setHomeSlot?: (slot: HTMLDivElement | null) => void;
  setPreviewOpen?: (open: boolean) => void;
  reactToDownload: () => void;
  reportMaterial?: (activity: MaterialActivity) => void;
};

export function useNoraOutlet() {
  return useOutletContext<NoraOutlet | null>();
}

export function useNoraSearch(key: string, phase: NoraSearch['phase'] | null, errorUpdateCount: number) {
  const report = useNoraOutlet()?.reportSearch;

  useEffect(() => {
    report?.(phase ? { key, phase, errorUpdateCount } : null);
  }, [key, phase, errorUpdateCount, report]);

  useEffect(() => () => report?.(null), [report]);
}
