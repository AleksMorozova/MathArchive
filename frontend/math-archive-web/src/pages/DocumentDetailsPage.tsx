import { TrainerFrame } from '../components/TrainerFrame';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import { DownloadFeedback, useDownloadFeedback } from '../components/DownloadFeedback';
import { Alert, Box, Breadcrumbs, Button, Chip, Container, Link as MuiLink, Stack, Typography } from '@mui/material';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import OpenInNewIcon from '@mui/icons-material/OpenInNew';
import { trackEvent } from '../api/analyticsApi';
import { buildApiUrl } from '../api/apiConfig';
import { Link, useLocation, useParams } from 'react-router-dom';
import { getApiErrorMessage, isApiError } from '../api/apiErrors';
import { authStorage } from '../api/authStorage';
import { downloadDocument, getDocumentFile } from '../api/documentsApi';
import { ErrorState, LoadingState } from '../components/StateView';
import { documentTypeLabels } from '../constants/documentTypes';
import { useDocument } from '../hooks/useDocuments';
import { fileExtension, formatDate, formatFileSize } from '../utils/format';
import { Seo } from '../seo/Seo';
import { getDocumentSeo } from '../seo/seoConfig';
import { useNoraOutlet } from '../components/nora/useNoraSearch';
import { materialMetadata } from '../components/nora/noraMaterials';

export function DocumentDetailsPage() {
  const { id } = useParams();
  const location = useLocation();
  const fromNoraHistory = location.state?.fromNoraHistory === true;
  const nora = useNoraOutlet();
  const backTo = location.state?.from ?? '/materials';
  const query = useDocument(id ?? '');
  const refetchDocument = query.refetch;
  const document = query.data;
  const setPreviewOpen = nora?.setPreviewOpen;
  const isTrainer = document?.documentType === 'InteractiveTrainer';
  const reportMaterial = nora?.reportMaterial;
  const isAdmin = authStorage.isAuthenticated();
  const canPreview = Boolean(document && (document.contentType === 'application/pdf' || document.contentType.startsWith('image/')));
  const [downloadError, setDownloadError] = useState('');
  const [previewUrl, setPreviewUrl] = useState('');
  const [previewError, setPreviewError] = useState('');
  const readerOpen = isTrainer || (canPreview && Boolean(previewUrl));
  useLayoutEffect(() => {
    if (!readerOpen) return;
    setPreviewOpen?.(true);
    return () => setPreviewOpen?.(false);
  }, [readerOpen, setPreviewOpen]);
  const [isDownloading, setIsDownloading] = useState(false);
  const downloadFeedback = useDownloadFeedback();
  const trackedPreview = useRef('');
  const viewed = useRef('');
  const [verifiedHistoryVisit, setVerifiedHistoryVisit] = useState<string | null>(null);

  useEffect(() => {
    if (!fromNoraHistory || !id) return;
    let active = true;
    // A history link can navigate to the same URL while its query is still mounted.
    void refetchDocument({ cancelRefetch: false }).then((result) => {
      if (active && result.isSuccess) setVerifiedHistoryVisit(location.key);
    });
    return () => { active = false; };
  }, [fromNoraHistory, id, location.key, refetchDocument]);

  const reportView = useCallback(() => {
    if (!document || query.isError || (fromNoraHistory && verifiedHistoryVisit !== location.key)) return;
    const key = `${location.key}:${document.id}`;
    if (viewed.current === key) return;
    viewed.current = key;
    reportMaterial?.({ action: 'view', material: materialMetadata(document) });
  }, [document, fromNoraHistory, location.key, query.isError, reportMaterial, verifiedHistoryVisit]);

  useEffect(() => {
    if (!isTrainer) reportView();
  }, [isTrainer, reportView]);

  const historyUnavailable = fromNoraHistory && query.isError && isApiError(query.error) &&
    [403, 404, 410].includes(query.error.status ?? 0);
  useEffect(() => {
    if (historyUnavailable && id) reportMaterial?.({ action: 'unavailable', documentId: id });
  }, [historyUnavailable, id, reportMaterial]);

  useEffect(() => {
    if (!document || !canPreview) {
      setPreviewUrl('');
      setPreviewError('');
      return;
    }

    let objectUrl = '';
    let isActive = true;
    setPreviewUrl('');
    setPreviewError('');

    const abortController = new AbortController();

    getDocumentFile(document.id, abortController.signal)
      .then((blob) => {
        if (!isActive) return;
        objectUrl = URL.createObjectURL(blob);
        setPreviewUrl(objectUrl);
        const openingKey = `${location.key}:${document.id}`;
        if (trackedPreview.current !== openingKey) {
          trackedPreview.current = openingKey;
          trackEvent('DocumentPreview', document.id);
        }
      })
      .catch((error) => {
        if (!isActive) return;
        setPreviewUrl('');
        setPreviewError(getApiErrorMessage(error, 'Не вдалося завантажити попередній перегляд.'));
      });

    return () => {
      isActive = false;
      abortController.abort();
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [canPreview, document, location.key]);

  if (query.isLoading) return <LoadingState />;
  if (historyUnavailable) return <Container maxWidth="lg" className="page-section">
    <ErrorState title="Цей матеріал більше недоступний." message="Запис можна прибрати у вкладці «Наші пригоди»."
      action={<Button component={Link} to="/materials">До матеріалів</Button>} />
  </Container>;
  if (query.isError) return <DocumentErrorState error={query.error} />;
  if (!document) return <ErrorState />;

  const handleDownload = async () => {
    if (isDownloading) return;
    nora?.reactToDownload();
    trackEvent('DocumentDownload', document.id);
    setDownloadError('');
    downloadFeedback.reset();
    setIsDownloading(true);
    try {
      await downloadDocument(document.id);
      downloadFeedback.confirm();
    } catch (error) {
      setDownloadError(getApiErrorMessage(error, 'Не вдалося завантажити файл.'));
    } finally {
      setIsDownloading(false);
    }
  };

  return (
    <Container maxWidth="lg" className="page-section material-detail-page">
      <Stack gap={3}>
        <Seo {...getDocumentSeo(document)} document={document} />
        <Breadcrumbs aria-label="Шлях до матеріалу" className="material-breadcrumbs">
          <MuiLink component={Link} to="/" underline="hover">Головна</MuiLink>
          <MuiLink component={Link} to={backTo} underline="hover">Матеріали</MuiLink>
        </Breadcrumbs>
        <Button component={Link} to={backTo} startIcon={<ArrowBackIcon />} sx={{ alignSelf: 'flex-start' }}>
          {document.documentType === 'InteractiveTrainer' ? 'Повернутися до матеріалів' : 'Назад до матеріалів'}
        </Button>
        <Box className="content-panel material-opening">
          <Stack gap={2}>
            <Typography component="h1" variant="h3">{document.title}</Typography>
            {document.documentType !== 'InteractiveTrainer' && (
              <Stack className="material-file-actions" direction="row" gap={1} flexWrap="wrap">
                <Button startIcon={<DownloadFeedback pending={isDownloading} completed={downloadFeedback.completed} />} variant="contained" onClick={handleDownload} disabled={isDownloading}>
                  Завантажити файл
                </Button>
                <Button component="a" href={buildApiUrl(`/api/documents/${document.id}/preview`)} target="_blank" rel="noopener noreferrer" startIcon={<OpenInNewIcon />} onClick={() => trackEvent('DocumentDownload', document.id)} onAuxClick={event => { if (event.button === 1) trackEvent('DocumentDownload', document.id); }}>
                  Відкрити документ
                </Button>
              </Stack>
            )}
            {downloadError && <Alert severity="error">{downloadError}</Alert>}
            {document.description && <Typography color="text.secondary">{document.description}</Typography>}
            <Stack direction="row" gap={1} flexWrap="wrap">
              <Chip label={document.documentType === 'InteractiveTrainer' ? `Класи: ${document.trainerGrades?.join(', ')}` : document.grade === null ? 'Загальний матеріал' : `Клас: ${document.grade}`} />
              <Chip label={`Тема: ${document.topic}`} />
              <Chip label={`Тип матеріалу: ${documentTypeLabels[document.documentType]}`} />
              {isAdmin && <Chip label={`Формат: ${fileExtension(document.originalFileName)}`} />}
              {isAdmin && <Chip label={`Розмір файлу: ${formatFileSize(document.fileSize)}`} />}
              <Chip label={`Дата додавання: ${formatDate(document.createdAt)}`} />
              {isAdmin && <Chip label={`Кількість завантажень: ${document.downloadCount}`} />}
            </Stack>
          </Stack>
        </Box>
        {document.documentType === 'InteractiveTrainer' && document.trainerPublished === false && <Alert severity="info">Чернетка. Тренажер стане доступним після публікації.</Alert>}
        {document.documentType === 'InteractiveTrainer' && document.trainerPublished !== false &&
          <TrainerFrame id={document.id} title={document.title} onReady={reportView} />}
        {previewError && <Alert severity="error">{previewError}</Alert>}
        {canPreview && previewUrl && (
          <Box className="preview-frame">
            {document.contentType === 'application/pdf' ? (
              <iframe title={document.title} src={previewUrl} />
            ) : (
              <img alt={document.title} src={previewUrl} />
            )}
          </Box>
        )}
      </Stack>
    </Container>
  );
}

function DocumentErrorState({ error }: { error: unknown }) {
  if (isApiError(error) && error.status === 404) {
    return (
      <Container maxWidth="md" className="page-section">
        <Box className="state-box">
          <Typography variant="h5">Матеріал не знайдено</Typography>
          <Typography color="text.secondary">Можливо, його було видалено або посилання є неправильним.</Typography>
        </Box>
      </Container>
    );
  }

  return <ErrorState message={getApiErrorMessage(error)} />;
}
