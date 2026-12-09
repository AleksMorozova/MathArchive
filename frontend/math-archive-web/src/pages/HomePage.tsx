import ArrowForwardIcon from '@mui/icons-material/ArrowForward';
import ArchitectureOutlinedIcon from '@mui/icons-material/ArchitectureOutlined';
import CalculateOutlinedIcon from '@mui/icons-material/CalculateOutlined';
import FunctionsOutlinedIcon from '@mui/icons-material/FunctionsOutlined';
import MenuBookOutlinedIcon from '@mui/icons-material/MenuBookOutlined';
import QueryStatsOutlinedIcon from '@mui/icons-material/QueryStatsOutlined';
import SquareFootOutlinedIcon from '@mui/icons-material/SquareFootOutlined';
import StarBorderOutlinedIcon from '@mui/icons-material/StarBorderOutlined';
import ViewInArOutlinedIcon from '@mui/icons-material/ViewInArOutlined';
import { Box, Button, Container, Stack, Typography } from '@mui/material';
import { useNoraOutlet } from '../components/nora/useNoraSearch';
import { useState } from 'react';
import { MathematicalScene } from '../components/MathematicalScene';
import { useSectionReveal } from '../hooks/useSectionReveal';
import { Link } from 'react-router-dom';
import { Seo } from '../seo/Seo';
import { homeSeo } from '../seo/seoConfig';

const classLinks = [
  { label: '5 клас', to: '/materials?class=5', icon: <MenuBookOutlinedIcon fontSize="small" /> },
  { label: '6 клас', to: '/materials?class=6', icon: <ViewInArOutlinedIcon fontSize="small" /> },
  { label: '7 клас', to: '/materials?class=7', icon: <ArchitectureOutlinedIcon fontSize="small" /> },
  { label: '8 клас', to: '/materials?class=8', icon: <SquareFootOutlinedIcon fontSize="small" /> },
  { label: '9 клас', to: '/materials?class=9', icon: <QueryStatsOutlinedIcon fontSize="small" /> },
  { label: '10 клас', to: '/materials?class=10', icon: <FunctionsOutlinedIcon fontSize="small" /> },
  { label: '11 клас', to: '/materials?class=11', icon: <CalculateOutlinedIcon fontSize="small" /> },
  { label: 'Загальні матеріали', to: '/materials?class=general', icon: <StarBorderOutlinedIcon fontSize="small" /> }
];

export function HomePage() {
  const [sceneGrade, setSceneGrade] = useState(9);
  const classSection = useSectionReveal();
  const nora = useNoraOutlet();
  return (
    <Container maxWidth="lg" className="home-page">
      <Seo {...homeSeo} />
      <Box className="hero">
        <MathematicalScene grade={sceneGrade} />
        <Stack gap={3} className="hero-copy">
          <Box className="teacher-introduction">
            <Typography variant="h1">Морозова Тетяна<br />Володимирівна</Typography>
            <Typography component="p" variant="h5" className="teacher-experience">
              Вчитель математики{' '}<br />з понад 30-річним досвідом
            </Typography>
            <Box className="school-identity">
              <Box
                component="img"
                src="/images/lyceum-23-logo.png"
                alt=""
                className="school-logo"
              />
              <Box className="school-identity-copy">
                <Typography component="p" className="school-name">
                  Ліцей №23 «Соборний»
                </Typography>
                <Typography component="p" className="school-authority">
                  Дніпровської міської ради
                </Typography>
              </Box>
            </Box>
          </Box>
          <Box className="hero-materials-summary">
            <Typography component="h2" variant="h5">Навчальні матеріали з математики</Typography>
            <Typography color="text.secondary">
              Формули, контрольні та самостійні роботи, пам’ятки й методичні матеріали для учнів і вчителів.
            </Typography>
          </Box>
          <Button component={Link} to="/materials" variant="contained" size="large" endIcon={<ArrowForwardIcon />} className="home-cta">
            Переглянути матеріали
          </Button>
        </Stack>
          <Box ref={classSection} className="class-navigation-card" aria-label="Навігація за класом">
          <Box className="class-link-grid">
            {classLinks.map((item) => (
              <Box key={item.to} component={Link} to={item.to} className="class-link-tile"
                onPointerEnter={() => setSceneGrade(Number(new URLSearchParams(item.to.split("?")[1]).get("class")) || 9)} onFocus={() => setSceneGrade(Number(new URLSearchParams(item.to.split("?")[1]).get("class")) || 9)}>
                {item.icon}
                <Typography variant="h6">{item.label}</Typography>
              </Box>
            ))}
          </Box>
          {nora?.setHomeSlot && <div ref={nora.setHomeSlot} className="nora-zone nora-home-zone" />}
        </Box>
      </Box>
    </Container>
  );
}
