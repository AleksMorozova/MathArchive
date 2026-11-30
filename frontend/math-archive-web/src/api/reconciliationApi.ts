import { saveBlob } from '../utils/saveBlob';
import { httpClient } from './httpClient';
import type { Comparison, FileReference, Grade, Material } from '../pages/admin/localReconciliation';

const path = '/api/admin/storage/reconciliation';

export async function compareLocalFiles(files: FileReference[], signal?: AbortSignal) {
  return (await httpClient.post<Comparison[]>(path + '/compare', files, { signal })).data;
}

export async function getReconciliationScope(grades: Grade[], signal: AbortSignal) {
  return (await httpClient.post<Material[]>(path + '/scope', grades, { signal })).data;
}

export async function downloadMissingArchive(ids: string[]) {
  const response = await httpClient.post<Blob>(path + '/archive', ids, { responseType: 'blob' });
  saveBlob(response.data, 'MathArchive-missing.zip');
}

export async function indexStoredFiles(after: string | null, signal: AbortSignal) {
  return (await httpClient.post<{ cursor: string | null; checked: number; indexed: number; failed: number }>(
    path + '/index', undefined, { params: { after }, signal }
  )).data;
}
