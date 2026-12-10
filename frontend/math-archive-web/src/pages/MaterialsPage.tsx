import { Box, Button, Container, Grid, Skeleton, Stack, Typography } from '@mui/material';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigationType, useSearchParams } from 'react-router-dom';
import { getApiErrorMessage } from '../api/apiErrors';
import { MathematicalScene } from '../components/MathematicalScene';
import { useMotionResults } from '../hooks/useMotionResults';
import { useMaterialLayout } from '../hooks/useMaterialLayout';
import { AnimatedCounter } from '../components/AnimatedCounter';
import { DocumentCard } from '../components/DocumentCard';
import { EmptyState, ErrorState } from '../components/StateView';
import { FiltersBar } from '../components/FiltersBar';
import { useNoraOutlet, useNoraSearch, type NoraSearch } from '../components/nora/useNoraSearch';
import { useInfiniteDocuments } from '../hooks/useDocuments';
import type { DocumentFilters } from '../types/documents';
import { Seo } from '../seo/Seo';
import { getMaterialsSeo } from '../seo/seoConfig';

import { schoolGrades } from '../constants/grades';

export function MaterialsPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const classFilter = searchParams.get('class') ?? searchParams.get('grade') ?? '';
  const topicFilter = searchParams.get('topic') ?? '';
  const trainerFilter = searchParams.get('type') === 'trainers';
  const [topicInput, setTopicInput] = useState(topicFilter);
  const navigationType = useNavigationType();
  const [searchIntent, setSearchIntent] = useState<{ query: string }>();
  const intent = navigationType !== 'POP' && searchIntent?.query === searchParams.toString() ? searchIntent : undefined;
  const filters = useMemo<DocumentFilters>(() => ({
    search: topicFilter,
    grade: classFilter,
    topic: '',
    documentType: trainerFilter ? 'InteractiveTrainer' : '',
    page: 1,
    pageSize: 12
  }), [classFilter, topicFilter, trainerFilter]);

  const documents = useInfiniteDocuments(filters);
  const nora = useNoraOutlet();
  const nextPageFailed = documents.isFetchNextPageError;
  let noraPhase: NoraSearch['phase'] | null = null;
  if ((intent || classFilter || topicFilter || trainerFilter) && topicInput.trim() === topicFilter && documents.fetchStatus !== 'paused') {
    if (documents.isFetching && !documents.data) noraPhase = 'loading';
    else if (documents.isError && !nextPageFailed) noraPhase = 'error';
    else if (documents.data) noraPhase = documents.data.pages[0]?.items.length ? 'found' : 'empty';
  }
  useNoraSearch(JSON.stringify([classFilter, topicFilter, trainerFilter]), noraPhase, documents.errorUpdateCount, intent);
  const animatedData = useMotionResults(documents.data);
  const visibleData = documents.isError ? documents.data : animatedData;
  const loadMoreRef = useRef<HTMLDivElement | null>(null);
  const loadedDocuments = useMemo(
    () => visibleData?.pages.flatMap((page) => page.items) ?? [],
    [visibleData]
  );
  const totalCount = visibleData?.pages[0]?.totalCount ?? 0;
  const materialGrid = useMaterialLayout(loadedDocuments);

  const updateFilters = (next: Partial<DocumentFilters>) => {
    const merged = { ...filters, ...next };
    const params = new URLSearchParams();
    if (merged.documentType === 'InteractiveTrainer') params.set('type', 'trainers');
    if (merged.grade) {
      params.set('class', String(merged.grade));
    }
    const topic = (next.topic ?? topicInput).trim();
    if (topic) {
      params.set('topic', topic);
    }
    if (params.toString() !== searchParams.toString()) {
      setSearchIntent({ query: params.toString() });
      setSearchParams(params);
    }
  };

  const clearFilters = () => {
    setTopicInput('');
    if (searchParams.size) {
      setSearchIntent({ query: '' });
      setSearchParams(new URLSearchParams());
    }
  };

  useEffect(() => {
    setTopicInput(topicFilter);
  }, [topicFilter]);

  useEffect(() => {
    const nextTopic = topicInput.trim();
    if (nextTopic === topicFilter) {
      return;
    }

    const timeoutId = window.setTimeout(() => {
      const params = new URLSearchParams();
      if (trainerFilter) params.set('type', 'trainers');
      if (filters.grade) {
        params.set('class', String(filters.grade));
      }
      if (nextTopic) {
        params.set('topic', nextTopic);
      }
      setSearchIntent({ query: params.toString() });
      setSearchParams(params);
    }, 400);

    return () => window.clearTimeout(timeoutId);
  }, [filters.grade, setSearchParams, topicInput, topicFilter, trainerFilter]);

  useEffect(() => {
    const node = loadMoreRef.current;
    if (!node || !documents.hasNextPage || nextPageFailed || visibleData !== documents.data) {
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (!documents.isFetching && !documents.isFetchingNextPage && entries.some((entry) => entry.isIntersecting)) {
          void documents.fetchNextPage({ cancelRefetch: false });
        }
      },
      { rootMargin: '360px 0px' }
    );

    observer.observe(node);

    return () => observer.disconnect();
  }, [visibleData, documents.data, documents.fetchNextPage, documents.hasNextPage, documents.isFetching, documents.isFetchingNextPage, nextPageFailed]);

  const retryButton = (nextPage: boolean) => (
    <Button disabled={documents.isFetching} onClick={() => {
      if (nextPage) void documents.fetchNextPage({ cancelRefetch: false });
      else void documents.refetch({ cancelRefetch: false });
    }}>Спробувати ще раз</Button>
  );

  return (
    <Container maxWidth="lg" className="page-section materials-page">
      <Stack gap={2.5}>
        <Seo {...getMaterialsSeo(classFilter, topicFilter)} />
        <Box className="materials-hero">
          <MathematicalScene grade={Number(classFilter) >= 5 && Number(classFilter) <= 11 ? Number(classFilter) : 9} />
          <Stack gap={1.25}>
            <Typography component="h1" variant="h3">Навчальні матеріали</Typography>
            <Typography color="text.secondary" className="materials-subtitle">
              Знайдіть контрольні, самостійні роботи та теоретичні матеріали.
            </Typography>
          </Stack>
          <Stack direction="row" gap={1} alignItems="center" flexWrap="wrap" sx={{ mb: 2 }}>
            <Button variant={!trainerFilter ? 'contained' : 'outlined'} onClick={() => updateFilters({ documentType: '' })}>Усі матеріали</Button>
            <Button variant={trainerFilter ? 'contained' : 'outlined'} onClick={() => updateFilters({ documentType: 'InteractiveTrainer' })}>Тренажери</Button>
            {nora?.setHomeSlot && <div ref={nora.setHomeSlot} className="nora-zone nora-materials-zone" />}
          </Stack>
          <FiltersBar
            filters={{ ...filters, topic: topicInput }}
            topics={[]}
            onChange={(next) => {
              if ('topic' in next) {
                setTopicInput(next.topic ?? '');
                return;
              }

              updateFilters({ ...next, page: 1 });
            }}
            onClear={clearFilters}
            showSearch={false}
            showGrade
            showTopic
            showDocumentType={false}
            gradeOptions={[...schoolGrades]}
            topicMode="text"
            compact
          />
        </Box>
        {documents.isLoading && !visibleData && (
          <Grid container spacing={2.25} alignItems="flex-start" className="materials-grid">
            {Array.from({ length: 6 }, (_, index) => (
              <Grid key={index} size={{ xs: 12, md: 6, lg: 4 }} sx={{ display: 'flex' }}>
                <MaterialCardSkeleton />
              </Grid>
            ))}
          </Grid>
        )}
        {documents.isError && !nextPageFailed && (
          <ErrorState message={getApiErrorMessage(documents.error, 'Перевірте підключення до інтернету й спробуйте ще раз.')} action={retryButton(false)} />
        )}
        {documents.isFetching && (documents.isLoading || documents.isFetchingNextPage || documents.isError) && (
          <Typography role="status" className="visually-hidden">Завантажуємо матеріали…</Typography>
        )}
        <Typography color="text.secondary" className="materials-count" sx={{ display: visibleData ? undefined : 'none' }}>
          Знайдено матеріалів: <AnimatedCounter value={visibleData ? totalCount : undefined} />
        </Typography>
        {visibleData && (
          <>
              <Grid ref={materialGrid} container spacing={2.25} alignItems="flex-start" className="materials-grid" aria-busy={!documents.isError && (documents.isLoading || visibleData !== documents.data)}>
                {loadedDocuments.map((document, index) => (
                  <Grid key={document.id} data-material-motion={document.id} style={{ viewTransitionName: index < 24 ? `material-${document.id}` : undefined }} size={{ xs: 12, md: 6, lg: 4 }} sx={{ display: 'flex' }}>
                    <DocumentCard entranceIndex={index} document={document} ordinal={classFilter && classFilter !== 'general' ? index + 1 : undefined} />
                  </Grid>
                ))}
                {documents.isFetchingNextPage && Array.from({ length: 3 }, (_, index) => (
                  <Grid key={`next-page-skeleton-${index}`} size={{ xs: 12, md: 6, lg: 4 }} sx={{ display: 'flex' }}>
                    <MaterialCardSkeleton />
                  </Grid>
                ))}
              </Grid>
            {loadedDocuments.length === 0 && (
              <EmptyState decorationRef={!documents.isError ? nora?.setEmptySlot : undefined} />
            )}
            {nextPageFailed && <ErrorState title="Не вдалося завантажити наступні матеріали" message="Уже завантажені матеріали доступні вище." action={retryButton(true)} />}
            <Box ref={loadMoreRef} sx={{ minHeight: 1 }} aria-hidden="true" />
            {!documents.hasNextPage && loadedDocuments.length > 0 && (
              <Typography color="text.secondary" textAlign="center">Усі матеріали завантажено</Typography>
            )}
          </>
        )}
      </Stack>
    </Container>
  );
}

function MaterialCardSkeleton() {
  return (
    <Box className="document-card material-card-skeleton" aria-label="Завантаження матеріалу">
      <Stack gap={2}>
        <Stack direction="row" gap={1.5} alignItems="flex-start">
          <Skeleton variant="rounded" width={34} height={34} />
          <Skeleton variant="text" width="72%" height={32} />
        </Stack>
        <Stack direction="row" gap={0.75}>
          <Skeleton variant="rounded" width={64} height={26} />
          <Skeleton variant="rounded" width={86} height={26} />
          <Skeleton variant="rounded" width={96} height={26} />
        </Stack>
        <Skeleton variant="rounded" width="100%" height={56} />
      </Stack>
    </Box>
  );
}
