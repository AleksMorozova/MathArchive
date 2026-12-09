import type { DocumentDto, DocumentType } from '../../types/documents';
import { documentTypeLabels } from '../../constants/documentTypes';

export type MaterialMetadata = {
  documentId: string;
  title: string;
  grade?: number;
  trainerGrades?: number[];
  topic?: string;
  documentType: DocumentType;
};
export type MaterialEntry = MaterialMetadata & {
  lastViewedAt: number;
  unavailable?: boolean;
};
export const materialHistoryLimit = 30;
export const materialHistoryLifetime = 30 * 24 * 60 * 60 * 1000;

export function materialMetadata(document: DocumentDto): MaterialMetadata {
  const grade = document.grade ?? (document.trainerGrades?.length === 1 ? document.trainerGrades[0] : undefined);
  return { documentId: document.id, title: document.title, grade: grade ?? undefined,
    trainerGrades: document.documentType === 'InteractiveTrainer' && document.trainerGrades?.length
      ? document.trainerGrades : undefined,
    topic: document.topic || undefined, documentType: document.documentType };
}

export function materialUrl(documentId: string) {
  return `/materials/${encodeURIComponent(documentId)}`;
}

export function materialTime(entry: MaterialEntry) {
  return entry.lastViewedAt;
}

function validId(id: unknown): id is string {
  return typeof id === 'string' && /^[a-z\d_-]{1,128}$/i.test(id);
}

function validGrade(grade: unknown): grade is number {
  return typeof grade === 'number' && Number.isInteger(grade) && grade >= 5 && grade <= 11;
}

function date(value: unknown, now: number) {
  return typeof value === 'number' && Number.isFinite(value) && value > now - materialHistoryLifetime && value <= now && value > 0
    ? value : undefined;
}

function sorted(entries: MaterialEntry[]) {
  return entries.sort((a, b) => materialTime(b) - materialTime(a)).slice(0, materialHistoryLimit);
}

export function decodeMaterials(raw: string | null, now = Date.now()): MaterialEntry[] {
  try {
    const input = JSON.parse(raw ?? 'null');
    if (input?.version !== 1 || !Array.isArray(input.materials)) return [];
    const unique = new Map<string, MaterialEntry>();
    for (const entry of input.materials as Partial<MaterialEntry>[]) {
      if (!entry || !validId(entry.documentId) || typeof entry.title !== 'string' || !entry.title.trim()) continue;
      const lastViewedAt = date(entry.lastViewedAt, now);
      if (lastViewedAt === undefined) continue;
      const item: MaterialEntry = {
        documentId: entry.documentId, title: entry.title.trim().slice(0, 300),
        topic: typeof entry.topic === 'string' ? entry.topic.trim().slice(0, 200) : undefined,
        grade: validGrade(entry.grade) ? entry.grade : undefined,
        trainerGrades: Array.isArray(entry.trainerGrades) ? [...new Set(entry.trainerGrades.filter(validGrade))] : undefined,
        documentType: entry.documentType && Object.hasOwn(documentTypeLabels, entry.documentType) ? entry.documentType : 'Other',
        lastViewedAt, unavailable: entry.unavailable === true || undefined
      };
      const previous = unique.get(item.documentId);
      if (!previous || materialTime(previous) <= materialTime(item)) unique.set(item.documentId, item);
    }
    return sorted([...unique.values()]);
  } catch { return []; }
}

export function recordMaterial(entries: MaterialEntry[], material: MaterialMetadata, now: number) {
  if (!validId(material.documentId) || !material.title.trim()) return entries;
  const entry: MaterialEntry = {
    ...material, title: material.title.trim().slice(0, 300), topic: material.topic?.trim().slice(0, 200),
    lastViewedAt: now
  };
  return sorted([entry, ...entries.filter(({ documentId, lastViewedAt }) =>
    documentId !== entry.documentId && lastViewedAt > now - materialHistoryLifetime)]);
}


export type MaterialActivity =
  | { action: 'view'; material: MaterialMetadata }
  | { action: 'unavailable'; documentId: string };
