import { StudentAccountControl } from "../components/testing/StudentAccountControl";
import MenuIcon from '@mui/icons-material/Menu';
import { AppBar, Box, Button, Container, Drawer, IconButton, Stack, Toolbar, Typography } from '@mui/material';
import { useEffect, useMemo, useState } from 'react';
import { trackSiteVisit } from '../api/analyticsApi';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { ScrollProgress } from '../components/ScrollProgress';
import { ScrollToTop } from '../components/ScrollToTop';
import { MathBackground } from '../components/MathBackground';
import { AssistantSessionProvider, useAssistantSession, type AssistantDraft } from '../components/assistant/AssistantSession';
import { AssistantWidget } from '../components/assistant/AssistantWidget';
import ChatBubbleOutlineIcon from '@mui/icons-material/ChatBubbleOutline';
import { Nora } from '../components/nora/Nora';
import { useQuery } from '@tanstack/react-query';
import { defaultNoraSettings, fallbackNoraSettings, noraSettingsQuery } from '../api/noraApi';
import { clearObsoleteVisitorSettings } from '../components/nora/noraAppearance';
import { NoraNotebook } from '../components/nora/NoraNotebook';
import type { NoraOutlet, NoraSearch } from '../components/nora/useNoraSearch';
import type { MaterialMetadata } from '../components/nora/noraMaterials';
import { useNoraMaterialHistory } from '../components/nora/useNoraMaterialHistory';

const links = [
  { to: '/', label: 'Головна' },
  { to: '/materials', label: 'Матеріали' },
  { to: '/tests', label: 'Тести' },
  { to: '/about', label: 'Про сайт' }
];

export function PublicLayout() {
  return <AssistantSessionProvider><PublicLayoutContent /></AssistantSessionProvider>;
}
function PublicLayoutContent() {
  const { available, offerDraft, setProposal } = useAssistantSession();
  const [assistantOpen, setAssistantOpen] = useState(false);
  const [assistantFull, setAssistantFull] = useState(false);
  const [focusRequest, setFocusRequest] = useState(0);
  const [materialContext, setMaterialContext] = useState<{ key: string; material: MaterialMetadata } | null>(null);
  const navigate = useNavigate();
  useEffect(() => { trackSiteVisit(); }, []);
  const [open, setOpen] = useState(false);
  const [noraSearch, setNoraSearch] = useState<NoraSearch | null>(null);
  const [emptySlot, setEmptySlot] = useState<HTMLDivElement | null>(null);
  const [homeSlot, setHomeSlot] = useState<HTMLDivElement | null>(null);
  const [previewLocation, setPreviewLocation] = useState<string | null>(null);
  const [download, setDownload] = useState<{ locationKey: string } | null>(null);
  const [historyOpenKey, setHistoryOpenKey] = useState<string | null>(null);
  const history = useNoraMaterialHistory();
  const reportHistory = history.report;
  const location = useLocation();
  useEffect(() => { setDownload(null); setProposal(undefined); }, [location.key, setProposal]);
  const scope = location.pathname;
  const noraOutlet = useMemo<NoraOutlet>(() => ({
    reportSearch: setNoraSearch,
    setEmptySlot,
    setHomeSlot,
    setPreviewOpen: (visible) => setPreviewLocation(visible ? location.key : null),
    reportMaterial: (activity) => {
      reportHistory(activity);
      if (activity.action === 'view') setMaterialContext({ key: location.key, material: activity.material });
      else if (activity.action === 'unavailable') setMaterialContext(null);
    },
    reactToDownload: () => setDownload({ locationKey: location.key })
  }), [location.key, reportHistory]);
  const showNora = location.pathname !== '/assistant' && !/^\/admin(?:\/|$)/i.test(location.pathname);
  const noraConfig = useQuery({ ...noraSettingsQuery, enabled: showNora });
  const noraSettings = noraConfig.data ? { ...defaultNoraSettings, ...noraConfig.data } : fallbackNoraSettings;
  useEffect(clearObsoleteVisitorSettings, []);
  const mathBackgroundVariant = location.pathname === '/about' ? 'about' : 'default';

  const launchAssistant = (draft?: AssistantDraft) => {
    if (!available || scope === '/assistant' || scope.startsWith('/tests/')) return;
    offerDraft(draft);
    setAssistantOpen(true);
    setFocusRequest(value => value + 1);
  };
  const material = materialContext?.key === location.key ? materialContext.material : undefined;
  const filters = new URLSearchParams(location.search);
  const catalogGrade = filters.get('class') ?? filters.get('grade') ?? '';
  const catalogTopic = filters.get('topic')?.trim().slice(0, 150);
  const trainer = material?.documentType === 'InteractiveTrainer';
  const contextual = material ? {
    label: trainer ? 'Пояснити правило тренажера' : 'Пояснити цей матеріал',
    run: () => launchAssistant({
      question: trainer
        ? `Поясни правило для «${material.title}» і наведи інший приклад без готових відповідей тренажера.`
        : `Допоможи розібратися з матеріалом «${material.title}». Поясни правило і наведи простий приклад.`,
      grade: material.grade ? String(material.grade) : undefined,
      topic: material.topic?.slice(0, 150),
      material: { id: material.documentId, title: material.title },
    }),
  } : scope === '/materials' ? {
    label: 'Допоможи знайти матеріали',
    run: () => launchAssistant({
      question: catalogTopic ? `Знайди навчальні матеріали з теми «${catalogTopic}».` : 'Знайди навчальні матеріали з математики.',
      grade: /^[5-9]$|^1[01]$/.test(catalogGrade) ? catalogGrade : undefined,
      topic: catalogTopic,
    }),
  } : {
    label: 'Запитати AI-помічника',
    run: () => launchAssistant(),
  };
  const practiceFilters = scope === '/materials' ? new URLSearchParams(filters) : new URLSearchParams();
  if (material?.grade) practiceFilters.set('class', String(material.grade));
  if (material?.topic) practiceFilters.set('topic', material.topic);
  practiceFilters.set('type', 'trainers');
  const practice = `/materials?${practiceFilters}`;
  const educationHint = material ? 'Можемо розібратися з цією темою.' : scope === '/materials' ? 'Шукаєш потрібну тему?' : undefined;
  const education = scope.startsWith('/tests/') ? [] : [
    ...(available ? [contextual] : []),
    scope === '/' ? { label: 'Знайти матеріали', run: () => navigate('/materials') }
      : { label: 'Потренуватися', run: () => navigate(practice) },
  ];

  const navigation = (
    <Stack component="nav" aria-label="Основна навігація" direction={{ xs: 'column', sm: 'row' }} gap={1}>
      {links.map((link) => (
        <Button key={link.to} component={NavLink} to={link.to} onClick={() => setOpen(false)}>
          {link.label}
        </Button>
      ))}
    </Stack>
  );

  return (
    <Box className="page-shell" data-assistant-open={assistantOpen || undefined} data-assistant-full={assistantFull || undefined}>
      <a className="skip-to-content" href="#public-main" onClick={event => {
        const main = document.getElementById('public-main');
        if (!main) return;
        event.preventDefault();
        main.focus();
        main.scrollIntoView?.({ block: 'start' });
      }}>Перейти до вмісту</a>
      <AppBar position="sticky" elevation={0} color="inherit" className="public-header">
        <Container maxWidth="lg">
          <Toolbar disableGutters className="header-toolbar">
            <Stack component={Link} to="/" direction="row" alignItems="center" className="brand-link">
              <Box>
                <Typography variant="h6" color="text.primary">MathArchive</Typography>
                <Typography variant="caption" color="text.secondary" sx={{ display: { xs: "none", sm: "block" } }}>Навчальні матеріали з математики</Typography>
              </Box>
            </Stack>
            <Box className="desktop-nav">{navigation}</Box>
            <StudentAccountControl />
            <IconButton className="mobile-nav-button" aria-label="Відкрити меню" onClick={() => setOpen(true)}>
              <MenuIcon />
            </IconButton>
          </Toolbar>
        </Container>
        <ScrollProgress />
      </AppBar>
      <Drawer anchor="right" open={open} onClose={() => setOpen(false)} className="public-navigation-drawer">
        <Box sx={{ width: 260, p: 2 }}>
          {navigation}
          {available && <Button component={NavLink} to="/assistant" startIcon={<ChatBubbleOutlineIcon />} fullWidth onClick={() => setOpen(false)}>AI-помічник</Button>}
        </Box>
      </Drawer>
      <Box component="main" id="public-main" tabIndex={-1} className={`main-content public-main-content${location.pathname === '/' ? ' home-route' : ''}`}>
        <MathBackground variant={mathBackgroundVariant} />
        <Outlet context={noraOutlet} />
      </Box>
      <Box component="footer" className={`footer${available ? ' footer-with-assistant' : ''}`}>
        <Container maxWidth="lg" className="nora-footer" sx={{ display: 'flex' }}>
          <Typography variant="body2">MathArchive · Навчальні матеріали з математики</Typography>
          {showNora && !noraConfig.isPending && !noraSettings.isEnabled &&
            <Button size="small" onClick={() => setHistoryOpenKey(location.key)}>Історія переглядів</Button>}
          {showNora && !noraConfig.isPending && noraSettings.isEnabled && (
            <Nora education={education} educationHint={available ? educationHint : undefined} assistantUnavailable={!available} exploreFact={available ? launchAssistant : undefined} settings={noraSettings} scope={scope} navigationKey={location.key} quiet={scope === '/tests' || scope === '/about'}
              blocked={previewLocation === location.key}
              homeSlot={scope === '/' || scope === '/materials' ? homeSlot : null}
              history={history}
              search={scope === '/materials' ? noraSearch : null}
              emptySlot={scope === '/materials' ? emptySlot : null}
              download={download?.locationKey === location.key ? download : null} />
          )}
        </Container>
      </Box>
      {historyOpenKey === location.key && <NoraNotebook history={history} restoreFocus
        onClose={() => setHistoryOpenKey(null)} onNavigate={() => setHistoryOpenKey(null)} />}
      <ScrollToTop />
      {!location.pathname.startsWith('/tests/') && <AssistantWidget open={assistantOpen} setOpen={setAssistantOpen} focusRequest={focusRequest} onFull={setAssistantFull} />}
    </Box>
  );
}


