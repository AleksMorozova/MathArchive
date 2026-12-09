import { Alert, Box, CircularProgress, Stack, Typography } from '@mui/material';
import type { ReactNode } from 'react';

export function LoadingState({ text = 'Завантажуємо матеріали…' }: { text?: string }) {
  return (
    <Stack alignItems="center" gap={2} sx={{ py: 8 }}>
      <CircularProgress />
      <Typography color="text.secondary">{text}</Typography>
    </Stack>
  );
}

export function EmptyState({ decorationRef }: { decorationRef?: (slot: HTMLDivElement | null) => void } = {}) {
  const symbol = <span className="empty-math" aria-hidden="true"><span>x</span><span> ⋯ </span><span>y</span></span>;
  return (
    <Box className="state-box">
      {decorationRef ? <div className="nora-empty-slot" ref={decorationRef}>{symbol}</div> : symbol}
      <Typography variant="h5">Матеріалів не знайдено</Typography>
      <Typography color="text.secondary">Спробуйте змінити параметри пошуку або очистити фільтри.</Typography>
    </Box>
  );
}

export function ErrorState({ title = 'Не вдалося завантажити матеріали', message = 'Спробуйте оновити сторінку.', action }: { title?: string; message?: string; action?: ReactNode }) {
  return (
    <Alert severity="error" action={action} sx={{ flexWrap: 'wrap', '& .MuiAlert-action': { mx: 0, alignItems: 'center' } }}>
      <strong>{title}</strong>
      <br />
      {message}
    </Alert>
  );
}
