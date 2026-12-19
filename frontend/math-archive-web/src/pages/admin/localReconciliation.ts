import { schoolGrades } from '../../constants/grades';
import { allowedExtensions, maxFileSize } from './documentForm';

export type Grade = typeof schoolGrades[number] | null;
export type Mapping = Grade | 'unknown' | 'exclude';
export type Scope = 'all' | 'single' | 'partial';
export type Status = 'matched' | 'missing' | 'updated' | 'otherGrade' | 'review' | 'unknown' | 'error' | 'websiteOnly';
export type Material = {
  id: string; title: string; fileName: string; size: number; grade: Grade;
  trainerGrades: number[]; hash: string | null; updatedAt: string; createdAt: string; topic: string; isActive?: boolean;
};
export type Comparison = {
  id: string; status: Status; identical: Material[]; sameName: Material[]; incomplete: boolean;
};
export type FileReference = { id: string; hash: string; fileName: string; size: number; grade: Grade; gradeUnknown?: boolean };
export type LocalFile = { id: string; file: File; folder: string; supported: boolean };
export type Result = {
  id: string; grade: Grade | 'unknown'; status: Status; local?: LocalFile; hash?: string;
  identical: Material[]; sameName: Material[]; duplicate?: boolean; incomplete?: boolean;
  website?: Material; error?: string;
};

export const statusLabels: Record<Status, string> = {
  matched: 'Збігається', missing: 'Немає на сайті', updated: 'Можливо, оновлено',
  otherGrade: 'Інший клас', review: 'Потребує перевірки', unknown: 'Клас не визначено',
  error: 'Помилка перевірки', websiteOnly: 'Немає на комп’ютері'
};
export const gradeLabel = (grade: Grade | 'unknown') => grade === 'unknown' ? statusLabels.unknown
  : grade === null ? 'Загальні матеріали' : grade + ' клас';

export function detectGrade(folder: string): Grade | 'unknown' {
  const candidates = new Set<Grade>();
  folder.split('/').forEach((name, depth) => {
    const normalized = name.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    if (/^(общее|общие|загальне|загальні|загальні матеріали|general|common)$/.test(normalized)) candidates.add(null);
    for (const match of normalized.matchAll(/(?:^| )(0?[5-9]|1[01])(?: (?:й|ий|th))? (?:клас|grade)(?= |$)|(?:^| )(?:клас|grade) (0?[5-9]|1[01])(?= |$)/g)) {
      candidates.add(Number(match[1] ?? match[2]) as Grade);
    }
    // Bare numbers are meaningful at the selected root or one level below it.
    if (depth <= 1 && candidates.size === 0 && /^(0?[5-9]|1[01])$/.test(normalized)) {
      candidates.add(Number(normalized) as Grade);
    }
  });
  return candidates.size === 1 ? [...candidates][0] : 'unknown';
}

export function ancestors(folder: string): string[] {
  if (!folder) return [''];
  const parts = folder.split('/');
  return parts.map((_, index) => parts.slice(0, index + 1).join('/'));
}

export function resolveGrade(folder: string, overrides: Record<string, Mapping>): Mapping {
  const values = ancestors(folder).filter(path => Object.hasOwn(overrides, path)).map(path => overrides[path]);
  return values.includes('exclude') ? 'exclude' : values.length ? values[values.length - 1] : detectGrade(folder);
}

export function isServiceFile(file: File) {
  return /^google(?:[0-9a-f]{8,}|x{8,})\.html$/i.test(file.name);
}

export function mapLocalFile(file: File, index: number, maximumTrainerSize: number): LocalFile {
  const path = file.webkitRelativePath || '';
  const extension = file.name.match(/\.([^.]+)$/)?.[1].toLowerCase();
  const supported = file.name.length <= 260 && !/[/\\:\x00-\x1F\x7F-\x9F]/.test(file.name)
    && file.size > 0 && (extension === 'html' ? file.size <= maximumTrainerSize
      : file.size <= maxFileSize && !!extension && allowedExtensions.includes(extension));
  return { id: index.toString(16).padStart(8, '0') + '-0000-4000-8000-000000000001', file,
    folder: path.split('/').slice(0, -1).join('/'), supported };
}

export function isInGrade(material: Material, grade: Grade) {
  return material.grade === grade || (grade !== null && material.trainerGrades.includes(grade));
}

export function websiteOnly(materials: Material[], grades: Grade[], localRows: Result[]): Result[] {
  const hashes = new Set(localRows.flatMap(row => row.hash ? [row.hash] : []));
  const candidates = new Set(localRows.flatMap(row => !row.identical.length && (row.status === 'updated' || row.status === 'review')
    ? row.sameName.filter(material => row.grade === 'unknown' || isInGrade(material, row.grade)).map(material => material.id) : []));
  return materials.flatMap(website => {
    if (website.hash && hashes.has(website.hash)) return [];
    const grade = grades.includes(website.grade) ? website.grade : grades.find(value => isInGrade(website, value));
    if (grade === undefined) return [];
    return [{
      id: website.id, website, grade, status: website.hash && !candidates.has(website.id) ? 'websiteOnly' : 'review',
      identical: [], sameName: [], incomplete: !website.hash,
      error: candidates.has(website.id) ? 'Є локальний файл із такою самою назвою.' : undefined
    }];
  });
}

export function createHasher(signal: AbortSignal) {
  const worker = new Worker(new URL('./reconciliationHash.worker.ts', import.meta.url), { type: 'module' });
  return {
    hash(file: File): Promise<string> {
      signal.throwIfAborted();
      return new Promise((resolve, reject) => {
        const finish = () => signal.removeEventListener('abort', abort);
        const abort = () => { finish(); worker.terminate(); reject(signal.reason); };
        signal.addEventListener('abort', abort, { once: true });
        worker.onmessage = (event: MessageEvent<{ hash?: string }>) => {
          finish();
          if (event.data.hash) resolve(event.data.hash);
          else reject(new Error('Не вдалося прочитати файл.'));
        };
        worker.onerror = () => { finish(); reject(new Error('Не вдалося обчислити SHA-256.')); };
        worker.postMessage(file);
      });
    },
    dispose() { worker.terminate(); }
  };
}
