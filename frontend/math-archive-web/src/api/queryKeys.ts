import type { DocumentFilters } from '../types/documents';

export const queryKeys = {
  noraSettings: ['nora', 'settings'] as const,
  documents: (filters: DocumentFilters) => ['documents', filters] as const,
  infiniteDocuments: (filters: DocumentFilters) => ['documents', 'infinite', filters] as const,
  document: (id: string) => ['document', id] as const,
  adminDocument: (id: string) => ['document', id, 'admin'] as const,
  trainer: (id: string) => ['document', id, 'trainer'] as const,
  documentOrder: (grade: number) => ['admin', 'document-order', grade] as const,
  topics: ['topics'] as const,
  adminTopics: ['topics', 'admin'] as const,
  documentActivationCounts: ['documents', 'activation-counts'] as const,
  storageAudit: ['admin', 'storage-audit'] as const,
  analytics: (from: string, to: string) => ['admin', 'analytics', from, to] as const
};
