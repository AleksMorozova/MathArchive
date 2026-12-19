import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { getDocument, getDocuments, getTopics } from '../api/documentsApi';
import { queryKeys } from '../api/queryKeys';
import type { DocumentFilters } from '../types/documents';

export function useDocuments(filters: DocumentFilters, enabled = true) {
  return useQuery({
    queryKey: queryKeys.documents(filters),
    queryFn: ({ signal }) => getDocuments(filters, signal),
    enabled
  });
}

export function useInfiniteDocuments(filters: DocumentFilters) {
  return useInfiniteQuery({
    queryKey: queryKeys.infiniteDocuments(filters),
    initialPageParam: 1,
    queryFn: ({ pageParam, signal }) => getDocuments({ ...filters, page: pageParam }, signal),
    getNextPageParam: (lastPage) => (lastPage.page < lastPage.totalPages ? lastPage.page + 1 : undefined)
  });
}

export function useDocument(id: string, admin = false) {
  return useQuery({
    queryKey: admin ? queryKeys.adminDocument(id) : queryKeys.document(id),
    queryFn: () => admin ? getDocument(id, true) : getDocument(id),
    refetchOnMount: 'always',
    enabled: Boolean(id)
  });
}

export function useTopics(admin = false) {
  return useQuery({
    queryKey: admin ? queryKeys.adminTopics : queryKeys.topics,
    queryFn: () => admin ? getTopics(true) : getTopics()
  });
}
