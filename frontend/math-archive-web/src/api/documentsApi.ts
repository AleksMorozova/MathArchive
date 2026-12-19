import type { DocumentDto, DocumentFilters, PagedResult } from '../types/documents';
import { httpClient } from './httpClient';
import { saveBlob } from '../utils/saveBlob';

const generalGradeFilterValue = 'general';

function documentsPath(admin = false) {
  return admin ? '/api/admin/documents' : '/api/documents';
}

export async function getDocuments(filters: DocumentFilters, signal?: AbortSignal) {
  const response = await httpClient.get<PagedResult<DocumentDto>>(documentsPath(filters.admin), {
    signal,
    params: {
      isActive: filters.admin ? filters.isActive : undefined,
      search: filters.search || undefined,
      grade: filters.grade && filters.grade !== generalGradeFilterValue ? filters.grade : undefined,
      generalOnly: filters.grade === generalGradeFilterValue ? true : undefined,
      topic: filters.topic || undefined,
      documentType: filters.documentType || undefined,
      createdFrom: filters.createdFrom || undefined,
      createdTo: filters.createdTo || undefined,
      sort: filters.sort || undefined,
      page: filters.page,
      pageSize: filters.pageSize
    }
  });
  return response.data;
}

export async function getTopics(admin = false) {
  const response = await httpClient.get<string[]>(`${documentsPath(admin)}/topics`);
  return response.data;
}

export async function getDocument(id: string, admin = false) {
  const response = await httpClient.get<DocumentDto>(`${documentsPath(admin)}/${id}`);
  return response.data;
}

export async function getDocumentFile(id: string, signal?: AbortSignal, admin = false) {
  const response = await httpClient.get<Blob>(`${documentsPath(admin)}/${id}/preview`, {
    signal,
    responseType: 'blob'
  });

  return response.data;
}
export async function downloadDocument(id: string, admin = false) {
  const response = await httpClient.get<Blob>(`${documentsPath(admin)}/${id}/download`, {
    responseType: 'blob'
  });

  saveBlob(response.data, getDownloadFileName(response.headers['content-disposition']) ?? 'material');
}

export async function createDocument(formData: FormData, onUploadProgress?: (progress: number) => void) {
  const response = await httpClient.post<DocumentDto>('/api/admin/documents', formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
    onUploadProgress: (event) => {
      if (event.total && onUploadProgress) {
        onUploadProgress(Math.round((event.loaded / event.total) * 100));
      }
    }
  });
  return response.data;
}

export async function updateDocument(id: string, formData: FormData, onUploadProgress?: (progress: number) => void) {
  const response = await httpClient.put<DocumentDto>(`/api/admin/documents/${id}`, formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
    onUploadProgress: (event) => {
      if (event.total && onUploadProgress) {
        onUploadProgress(Math.round((event.loaded / event.total) * 100));
      }
    }
  });
  return response.data;
}

export async function setDocumentActivation(id: string, isActive: boolean) {
  await httpClient.patch(`/api/admin/documents/${id}/activation`, { isActive });
}

export async function getDocumentActivationCounts() {
  return (await httpClient.get<{ total: number; active: number; hidden: number }>('/api/admin/documents/activation-counts')).data;
}

export async function deleteDocument(id: string) {
  await httpClient.delete(`/api/admin/documents/${id}`);
}

export async function getDocumentOrder(grade: number) {
  const response = await httpClient.get<DocumentDto[]>(`/api/admin/classes/${grade}/documents/order`);
  return response.data;
}

export async function saveDocumentOrder(grade: number, documentIds: string[]) {
  const response = await httpClient.put<DocumentDto[]>(`/api/admin/classes/${grade}/documents/order`, { documentIds });
  return response.data;
}

function getDownloadFileName(contentDisposition: string | undefined) {
  if (!contentDisposition) {
    return undefined;
  }

  const encodedFileName = contentDisposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  if (encodedFileName) {
    return decodeURIComponent(encodedFileName.replace(/['"]/g, ''));
  }

  return contentDisposition.match(/filename="?([^";]+)"?/i)?.[1];
}

export async function getTrainerLimits() {
  return (await httpClient.get<{ maximumFileSize: number }>('/api/documents/trainer-limits')).data;
}
