import { StudentAccountControl } from "../components/testing/StudentAccountControl";
import MenuIcon from '@mui/icons-material/Menu';
import { AppBar, Box, Button, Container, Drawer, IconButton, Stack, Toolbar, Typography } from '@mui/material';
import { useEffect, useState } from 'react';
import { trackSiteVisit } from '../api/analyticsApi';
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import { ScrollProgress } from '../components/ScrollProgress';
import { ScrollToTop } from '../components/ScrollToTop';
import { MathBackground } from '../components/MathBackground';
import { AssistantSessionProvider, useAssistantSession } from '../components/assistant/AssistantSession';
import { AssistantWidget } from '../components/assistant/AssistantWidget';
import ChatBubbleOutlineIcon from '@mui/icons-material/ChatBubbleOutline';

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
  const { available } = useAssistantSession();
  useEffect(() => { trackSiteVisit(); }, []);
  const [open, setOpen] = useState(false);
  const location = useLocation();
  const mathBackgroundVariant = location.pathname === '/about' ? 'about' : 'default';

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
    <Box className="page-shell">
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
        <Outlet />
      </Box>
      <Box component="footer" className={`footer${available ? ' footer-with-assistant' : ''}`}>
        <Container maxWidth="lg">
          <Typography variant="body2">MathArchive · Навчальні матеріали з математики</Typography>
        </Container>
      </Box>
      <ScrollToTop />
      {!location.pathname.startsWith('/tests/') && <AssistantWidget />}
    </Box>
  );
}


