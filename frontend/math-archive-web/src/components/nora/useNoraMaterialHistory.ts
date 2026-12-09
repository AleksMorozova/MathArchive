import { useCallback, useEffect, useRef, useState } from 'react';
import { decodeMaterials, materialHistoryLifetime, recordMaterial, type MaterialActivity, type MaterialEntry } from './noraMaterials';

const settingsKey = 'mathArchiveNoraLearningSettings';
const materialsKey = 'mathArchiveNoraMaterials';
const retiredDiaryTypes = new Set(['treasureFound', 'challengeCompleted', 'treasureRevisited']);

export function cleanRetiredNoraStorage() {
  try {
    for (const suffix of ['', 'Preview']) {
      localStorage.removeItem('mathArchiveNoraTreasures' + suffix);
      const legacyKey = 'mathArchiveNoraLearningHistory' + suffix;
      try {
        const diary = JSON.parse(localStorage.getItem(legacyKey) ?? 'null');
        if (diary?.version !== 1 || !Array.isArray(diary.events)) continue;
        const events = diary.events.filter((event: { type?: string } | null) => !retiredDiaryTypes.has(event?.type ?? ''));
        if (events.length !== diary.events.length) localStorage.setItem(legacyKey, JSON.stringify({ ...diary, events }));
      } catch { /* Leave unreadable legacy data alone. */ }
    }
  } catch { /* Storage is optional. */ }
  try {
    for (const suffix of ['', 'Preview']) {
      const key = 'mathArchiveNoraInvitationCount' + suffix;
      sessionStorage.removeItem(key);
      sessionStorage.removeItem(key + 'Until');
    }
  } catch { /* Storage is optional. */ }
}

function read(key: string) {
  try { return localStorage.getItem(key); } catch { return null; }
}
function write(key: string, value: unknown) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* Keep working in memory. */ }
}

function readEnabled() {
  try {
    const setting = JSON.parse(read(settingsKey) ?? 'null');
    return !(setting?.version === 1 && setting.enabled === false);
  } catch { return true; }
}

export function useNoraMaterialHistory() {
  const [enabled, setEnabled] = useState(readEnabled);
  const recording = useRef(enabled);
  const [materials, setMaterials] = useState(() => decodeMaterials(read(materialsKey)));
  const current = useRef(materials);

  useEffect(cleanRetiredNoraStorage, []);

  const save = useCallback((next: MaterialEntry[]) => {
    current.current = next;
    setMaterials(next);
    write(materialsKey, { version: 1, materials: next });
  }, []);

  useEffect(() => {
    const stored = read(materialsKey);
    if (stored !== null && stored !== JSON.stringify({ version: 1, materials: current.current })) {
      save(current.current);
    }
    const sync = (event: StorageEvent) => {
      if (event.storageArea !== window.localStorage) return;
      if (event.key === settingsKey || event.key === null) {
        recording.current = readEnabled();
        setEnabled(recording.current);
      }
      if (event.key === materialsKey || event.key === null) {
        current.current = decodeMaterials(read(materialsKey));
        setMaterials(current.current);
      }
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, [save]);

  useEffect(() => {
    const oldest = materials.at(-1);
    if (!oldest) return;
    let timer: number;
    const expire = () => {
      const now = Date.now();
      const recent = current.current.filter(({ lastViewedAt }) => lastViewedAt > now - materialHistoryLifetime);
      if (recent.length !== current.current.length) {
        save(recent);
      } else {
        timer = window.setTimeout(expire, Math.min(oldest.lastViewedAt + materialHistoryLifetime - now, 86_400_000));
      }
    };
    expire();
    return () => window.clearTimeout(timer);
  }, [materials, save]);

  const report = useCallback((activity: MaterialActivity) => {
    if (activity.action === 'unavailable') {
      if (current.current.some((entry) => entry.documentId === activity.documentId && !entry.unavailable)) {
        save(current.current.map((entry) =>
          entry.documentId === activity.documentId ? { ...entry, unavailable: true } : entry));
      }
    } else if (recording.current) {
      save(recordMaterial(current.current, activity.material, Date.now()));
    }
  }, [save]);

  return {
    enabled, materials, report,
    setEnabled: (value: boolean) => {
      recording.current = value;
      setEnabled(value);
      write(settingsKey, { version: 1, enabled: value });
    },
    remove: (id: string) => save(current.current.filter(({ documentId }) => documentId !== id)),
    clear: () => save([])
  };
}