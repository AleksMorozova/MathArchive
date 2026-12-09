import { DownloadFeedback, useDownloadFeedback } from './DownloadFeedback';
import VisibilityIcon from '@mui/icons-material/Visibility';
import { Alert, Button, Card, CardContent, Chip, Stack, Typography } from '@mui/material';
import { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { getApiErrorMessage } from '../api/apiErrors';
import { downloadDocument } from '../api/documentsApi';
import { trackEvent } from '../api/analyticsApi';
import type { DocumentDto } from '../types/documents';
import { useNoraOutlet } from './nora/useNoraSearch';

export function DocumentCard({ document, ordinal, entranceIndex = 0 }: { document: DocumentDto; ordinal?: number; entranceIndex?: number }) {
  const location = useLocation();
  const nora = useNoraOutlet();
  const [downloadError, setDownloadError] = useState('');
  const [isDownloading, setIsDownloading] = useState(false);
  const downloadFeedback = useDownloadFeedback();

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
    <Card className="document-card" style={{ animationDelay: `${Math.min(entranceIndex % 12, 5) * 25}ms` }}>
      <CardContent className="document-card-content">
        <Stack className="document-card-body">
          <Stack direction="row" alignItems="flex-start" gap={1.5} className="document-card-heading">
            {ordinal !== undefined && <Chip label={`№ ${ordinal}`} size="small" color="primary" />}
            <Typography variant="h6" className="card-title">{document.title}</Typography>
          </Stack>
          <Stack direction="row" gap={0.75} flexWrap="wrap" className="document-tags">
            <Chip label={document.documentType === 'InteractiveTrainer' ? `${document.trainerGrades?.join(', ')} класи` : document.grade === null ? 'Загальний матеріал' : `${document.grade} клас`} size="small" />
            <Chip label={document.topic} size="small" />
          </Stack>
          {document.documentType === 'InteractiveTrainer' && document.description && <Typography color="text.secondary">{document.description}</Typography>}
          {downloadError && <Alert severity="error">{downloadError}</Alert>}
          <Stack direction="row" gap={1} className="card-actions">
            {document.documentType !== 'InteractiveTrainer' && <Button startIcon={<DownloadFeedback pending={isDownloading} completed={downloadFeedback.completed} />} variant="text" onClick={handleDownload} disabled={isDownloading}>
              Завантажити
            </Button>}
            <Button
              startIcon={<VisibilityIcon />}
              variant="text"
              component={Link}
              to={`/materials/${document.id}`}
              state={{ from: location.pathname + location.search }}
            >
              {document.documentType === 'InteractiveTrainer' ? 'Відкрити тренажер' : 'Переглянути'}
            </Button>
          </Stack>
        </Stack>
      </CardContent>
    </Card>
  );
}
