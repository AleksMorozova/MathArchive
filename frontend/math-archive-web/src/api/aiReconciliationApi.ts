import { httpClient } from './httpClient';
import type {
  BillingEvidence, BillingImport, ImportPreview, ReconciliationDetail, ReconciliationFilter,
  ReconciliationQuery, ReconciliationRun, ReconciliationScope, ReviewCommand,
} from '../types/aiReconciliation';

const path = '/api/admin/ai-usage/reconciliation';

export async function getReconciliationScope(signal?: AbortSignal) {
  return (await httpClient.get<ReconciliationScope>(path + '/scope', { signal })).data;
}

export async function getBillingImports(params: ReconciliationFilter, signal?: AbortSignal) {
  return (await httpClient.get<BillingImport[]>(path + '/imports', { params, signal })).data;
}

export async function getBillingEvidence(id: string, signal?: AbortSignal) {
  return (await httpClient.get<BillingEvidence>(path + '/imports/' + id, { signal })).data;
}

export async function previewBillingImport(file: File) {
  const form = new FormData();
  form.append('file', file);
  return (await httpClient.post<ImportPreview>(path + '/imports/preview', form)).data;
}

export async function confirmBillingImport(file: File, preview: ImportPreview) {
  const form = new FormData();
  form.append('file', file);
  form.append('checksum', preview.checksum ?? '');
  form.append('sourceChecksum', preview.sourceChecksum ?? '');
  if (preview.currentRevisionId) form.append('currentRevisionId', preview.currentRevisionId);
  return (await httpClient.post<ImportPreview>(path + '/imports', form)).data;
}

export async function getReconciliationRuns(params: ReconciliationFilter, signal?: AbortSignal) {
  return (await httpClient.get<ReconciliationRun[]>(path + '/runs', { params, signal })).data;
}

export async function createReconciliationRun(query: ReconciliationQuery) {
  return (await httpClient.post<ReconciliationRun>(path + '/runs', query)).data;
}

export async function getReconciliationDetail(id: string, signal?: AbortSignal) {
  return (await httpClient.get<ReconciliationDetail>(path + '/runs/' + id, { signal })).data;
}

export async function reviewReconciliation(id: string, command: ReviewCommand) {
  return (await httpClient.post(path + '/runs/' + id + '/reviews', command)).data;
}

export async function downloadReconciliation(id: string) {
  const result = await httpClient.get<Blob>(path + '/runs/' + id + '/csv', { responseType: 'blob' });
  const url = URL.createObjectURL(result.data);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'matharchive-ai-reconciliation.csv';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

