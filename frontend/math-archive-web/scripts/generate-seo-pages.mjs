import { readFile, writeFile } from 'node:fs/promises';
import { loadEnv } from 'vite';

const siteUrl = 'https://morozovamath.com';
const environment = loadEnv('production', process.cwd(), '');
const configuredApiBaseUrl = process.env.VITE_API_BASE_URL || environment.VITE_API_BASE_URL;
const googleSiteVerification = (process.env.VITE_GOOGLE_SITE_VERIFICATION || environment.VITE_GOOGLE_SITE_VERIFICATION || '').trim();
if (!configuredApiBaseUrl?.trim()) {
  throw new Error('VITE_API_BASE_URL must be configured for SEO generation.');
}
const apiBaseUrl = configuredApiBaseUrl.trim().replace(/\/+$/, '');
let parsedApiBaseUrl;
try {
  parsedApiBaseUrl = new URL(apiBaseUrl);
} catch {
  throw new Error('VITE_API_BASE_URL must be a valid absolute URL.');
}
if (parsedApiBaseUrl.protocol !== 'http:' && parsedApiBaseUrl.protocol !== 'https:') {
  throw new Error('VITE_API_BASE_URL must use HTTP or HTTPS.');
}
const outputDirectory = new URL('../dist/', import.meta.url);
const template = (await readFile(new URL('index.html', outputDirectory), 'utf8'))
  .replace(/<!-- seo-snapshot:start -->[\s\S]*?<!-- seo-snapshot:end -->/, '')
  .replace(/\s*<meta name="google-site-verification" content="[^"]*" \/>/g, '')
  .replace(/\s*<script type="application\/ld\+json" data-seo-structured-data>[\s\S]*?<\/script>/g, '');

const homeMetadata = {
  title: 'Навчальні матеріали з математики | Морозова Тетяна',
  description: 'Формули, контрольні, самостійні роботи та навчальні матеріали з математики для учнів 5–11 класів від досвідченого вчителя.',
  canonicalPath: '/'
};

const materialsMetadata = {
  title: 'Навчальні матеріали з математики для 5–11 класів',
  description: 'Добірка матеріалів з математики для 5–11 класів: теорія, формули, самостійні та контрольні роботи.',
  canonicalPath: '/materials'
};

const aboutMetadata = {
  title: 'Про вчителя математики Тетяну Морозову',
  description: 'Про педагогічний досвід Тетяни Морозової та добірку навчальних матеріалів з математики для учнів, батьків і вчителів.',
  canonicalPath: '/about'
};

const author = {
  name: 'Морозова Тетяна Володимирівна',
  jobTitle: 'Учитель математики',
  workplace: 'Ліцей №23 «Соборний» ДМР'
};

await renderPage('index.html', homeMetadata, `
  <h1>Морозова Тетяна Володимирівна</h1>
  <p><strong>Вчитель математики з понад 30-річним досвідом</strong></p>
  <p>Ліцей №23 «Соборний» ДМР</p>
  <h2>Навчальні матеріали з математики</h2>
  <p>Формули, контрольні та самостійні роботи, пам’ятки й методичні матеріали для учнів і вчителів.</p>
  <p><a href="/materials">Переглянути всі матеріали</a></p>
  <h2>Матеріали за класами</h2>
  <ul>${[5, 6, 7, 8, 9, 10, 11].map((grade) => `<li><a href="/materials?class=${grade}">${grade} клас</a></li>`).join('')}<li><a href="/materials?class=general">Загальні матеріали</a></li></ul>
`);

await renderPage('materials.html', materialsMetadata, `
  <h1>Навчальні матеріали</h1>
  <p>Знайдіть контрольні, самостійні роботи та теоретичні матеріали з математики.</p>
`);

await renderPage('about.html', aboutMetadata, `
  <h1>Про вчителя</h1>
  <h2>Морозова Тетяна Володимирівна</h2>
  <p>Учитель математики з понад 30-річним педагогічним стажем у Дніпровському полімовному ліцеї №23 «Соборний».</p>
  <p>Матеріали створені та відібрані на основі багаторічного досвіду роботи з учнями й орієнтовані на практичне використання під час уроків та самостійного навчання.</p>
  <h2>Про MathArchive</h2>
  <p>Це зібрання конспектів, формул, самостійних і контрольних робіт, презентацій та карток із завданнями з математики.</p>
`);

console.log('Generated SEO snapshots for 3 public pages.');

async function renderPage(fileName, metadata, content) {
  const canonicalUrl = new URL(metadata.canonicalPath, siteUrl).toString();
  const structuredData = createStructuredData(metadata, canonicalUrl);
  const verificationTag = googleSiteVerification
    ? `    <meta name="google-site-verification" content="${escapeAttribute(googleSiteVerification)}" />\n`
    : '';
  const page = template
    .replace(/<title>.*?<\/title>/, `<title>${escapeHtml(metadata.title)}</title>`)
    .replace(/<meta name="description" content="[^"]*" \/>/, `<meta name="description" content="${escapeAttribute(metadata.description)}" />`)
    .replace(/<link rel="canonical" href="[^"]*" \/>/, `<link rel="canonical" href="${canonicalUrl}" />`)
    .replace(/<meta property="og:title" content="[^"]*" \/>/, `<meta property="og:title" content="${escapeAttribute(metadata.title)}" />`)
    .replace(/<meta property="og:description" content="[^"]*" \/>/, `<meta property="og:description" content="${escapeAttribute(metadata.description)}" />`)
    .replace(/<meta property="og:url" content="[^"]*" \/>/, `<meta property="og:url" content="${canonicalUrl}" />`)
    .replace(/<meta property="og:type" content="[^"]*" \/>/, `<meta property="og:type" content="${metadata.type || 'website'}" />`)
    .replace(/<meta name="twitter:title" content="[^"]*" \/>/, `<meta name="twitter:title" content="${escapeAttribute(metadata.title)}" />`)
    .replace(/<meta name="twitter:description" content="[^"]*" \/>/, `<meta name="twitter:description" content="${escapeAttribute(metadata.description)}" />`)
    .replace('</head>', `${verificationTag}    <script type="application/ld+json" data-seo-structured-data>${escapeJsonForHtml(structuredData)}</script>\n  </head>`)
    .replace('<div id="root"></div>', `<div id="root"><!-- seo-snapshot:start -->${renderShell(content)}<!-- seo-snapshot:end --></div>`);

  await writeFile(new URL(fileName.replaceAll('\\', '/'), outputDirectory), page, 'utf8');
}

function createStructuredData(metadata, canonicalUrl) {
  const personId = `${siteUrl}/about#teacher`;
  const person = {
    '@type': 'Person',
    '@id': personId,
    name: author.name,
    jobTitle: author.jobTitle,
    worksFor: { '@type': 'EducationalOrganization', name: author.workplace }
  };
  const graph = [person, { '@type': 'WebPage', '@id': canonicalUrl, name: metadata.title, description: metadata.description, url: canonicalUrl }];
  return { '@context': 'https://schema.org', '@graph': graph };
}

function escapeJsonForHtml(value) {
  return JSON.stringify(value).replaceAll('<', '\\u003c');
}

function renderShell(content) {
  return `<div class="seo-snapshot">
    <header><a href="/">Математика з Тетяною Морозовою</a><nav aria-label="Основна навігація"><a href="/">Головна</a> <a href="/materials">Матеріали</a> <a href="/about">Про сайт</a></nav></header>
    <main>${content}</main>
    <footer>Навчальні матеріали з математики</footer>
  </div>`;
}

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function escapeAttribute(value) {
  return escapeHtml(value).replaceAll('\n', ' ');
}
