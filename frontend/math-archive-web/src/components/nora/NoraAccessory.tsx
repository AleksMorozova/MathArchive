import type { NoraPose } from './noraAnimations';
import type { Appearance } from './noraAppearance';
import './noraAppearance.css';

type Frame = readonly [headX: number, headY: number, neckX: number, neckY: number,
  collarAngle?: number, scale?: number];

// Pixel anchors measured in half-size cells. Neck angles follow the collar in side views.
const frames = {
  idle: [[68, 15, 68, 65], [67, 13, 67, 64], [66, 12, 67, 63], [68, 15, 68, 65], [69, 16, 69, 66], [69, 17, 69, 66]],
  happy: [[69, 15, 69, 65], [68, 14, 68, 65], [68, 13, 68, 64], [68, 13, 68, 64], [68, 14, 68, 65], [69, 14, 69, 65]],
  walking: [[84, 42, 76, 73, 31, .8], [84, 43, 76, 73, 30, .8], [85, 43, 77, 74, 30, .8], [86, 44, 78, 74, 32, .8], [86, 42, 78, 73, 31, .8], [86, 43, 78, 73, 32, .8], [85, 42, 77, 73, 31, .8], [86, 41, 78, 73, 31, .8]],
  running: [[87, 37, 83, 67, 22, .8], [87, 40, 81, 72, 26, .8], [88, 42, 83, 73, 41, .8], [91, 41, 85, 72, 39, .8], [91, 41, 85, 72, 39, .8], [89, 43, 83, 75, 32, .8], [89, 35, 84, 66, 20, .8], [89, 34, 85, 65, 17, .8]],
  sleeping: [[85, 81, 53, 98, -61, .75], [85, 81, 53, 98, -61, .75], [85, 81, 53, 98, -61, .75], [85, 81, 53, 98, -61, .75]],
  'falling-asleep': [[74, 42, 74, 79, 6, .8], [77, 50, 72, 83, 32, .8], [79, 58, 70, 92, 47, .75], [81, 71, 57, 100, -52, .7], [83, 73, 58, 101, -54, .7], [85, 74, 61, 102, -54, .7]],
  waking: [[89, 66, 55, 91, -46, .75], [87, 51, 76, 86, 37, .75], [87, 38, 81, 76, 22, .8], [84, 39, 82, 80, 14, .8], [77, 37, 77, 77, -2, .85], [72, 35, 72, 76, 0, .85]],
  digging: [[77, 61, 51, 86, -55, .8], [77, 58, 52, 83, -57, .8], [77, 60, 52, 85, -55, .8], [77, 61, 52, 87, -55, .8]],
  found: [[69, 42, 45, 68, -55, .8], [61, 10, 62, 64, 6, .83]],
  curious: [[63, 39, 63, 81, 6, .83], [64, 39, 62, 81, -9, .82], [62, 39, 62, 81, 0, .83], [55, 39, 55, 80, 0, .83]],
  turning: [[63, 27, 63, 72, 1, .85], [66, 27, 66, 69, 7, .85]],
  peeking: [[38, 45, 36, 82, 19, .7], [46, 47, 43, 87, 22, .72], [56, 48, 48, 91, 26, .78], [57, 49, 48, 94, 26, .78]]
} satisfies Record<Exclude<NoraPose, 'empty' | 'error'>, readonly Frame[]>;

const staticFrames: Record<string, number> = {
  found: 1, 'falling-asleep': 5, waking: 5, curious: 3, turning: 1, peeking: 3
};

function hat(appearance: Appearance) {
  if (appearance === 'winter') return '<path fill="#4d2632" d="M-24 6V-1h3v-7h4v-5h8v-3H7v3h8v4h5v7h4v9z"/><path fill="#843d50" d="M-19 2v-8h4v-5h8v-2H7v3h8v4h4v8z"/><path fill="#b66976" d="M-14-7h3v9h-3zm7-3h3V2h-3zm8 0h3V2H1zm8 3h3v9H9z"/><path fill="#e5bbab" d="M-21 1h42v8h-9v1H-13V9h-8z"/><path fill="#b37678" d="M-17 3h34v2h-34zm2 4h2v3h-2zm6 0h2v3h-2zm6 0h2v3h-2zm6 0h2v3H3zm6 0h2v3H9z"/><path fill="#7c4050" d="M-8-14v-6h3v-3H5v3h3v7z"/><path fill="#f3d0b6" d="M-6-15v-5h3v-2h6v2h3v5z"/>';
  if (appearance === 'christmas') return '<path fill="#60252c" d="M-25 8V1h3v-5h5v-5h6v-4h9v-5h11v-3h12v4h5v15h-9v-5h-3V4h8v5z"/><path fill="#b52f39" d="M-19 2v-5h5v-5h7v-4h9v-4h9v-3h9v4h4v11h-5v-6h-6v5h-3v7z"/><path fill="#e05253" d="M-15-3h5v-4h8v-4h9v-3h6v4H5v4h-8v4h-12z"/><path fill="#bc9478" d="M-24 2h45v7h-8v2h-25V9h-12z"/><path fill="#fff1d5" d="M-22 2h41v5h-9v2h-20V7h-12zM17-5h9v3h3v6h-3v2h-8V3h-3v-5h2z"/>';
  if (appearance === 'spring') return '<path fill="#5a7457" d="M-22 9V4h5V2h8v3h7V1h10v3h7v1h6v5h-8V8H3v2H-9V7h-7v2z"/><path fill="#f6b7bf" d="M-20 3h4V0h4v3h4v5h-4v3h-4V8h-4z"/><path fill="#ffe7ba" d="M-6 2h4v-3h5v3h3v5H3v3h-5V7h-4z"/><path fill="#c9b2e2" d="M8 4h4V1h4v3h4v5h-4v3h-4V9H8z"/><path fill="#aa6750" d="M-15 4h3v3h-3zm14 0h3v3h-3zm14 1h3v3h-3z"/>';
  return '';
}

function collar(appearance: Appearance, isResting: boolean) {
  if (appearance === 'spring') return '';
  if (appearance === 'summer') return '<path fill="#174e56" d="m-16-3 8 2h16l8-2v6l-4 4h-4v5H4v5H0v-3h-4v-3h-4V7h-4L-16 3z"/><path fill="#388c8b" d="m-14-2 8 3h12l8-3v5l-5 3-7 8H0l-10-8-4-3z"/><path fill="#ffe5a0" d="M-2 4h5v5h-5zM-9 3h3v2h-3zm16 1h3v2H7z"/>';
  if (appearance === 'christmas') return '<path fill="#254737" d="m-17-3 8 2h18l8-2v7l-8 3H-9l-8-3z"/><path fill="#648264" d="M-14 0l8 2H6l8-2v3L6 5H-6l-8-2z"/><path fill="#982b36" d="M-10 5h4V3h4v3h5V3h4v2h4v8H6v-2H3v5h-5v-5h-3v2h-5z"/><path fill="#e6ba70" d="M-2 6h5v5h-5z"/>';
  const winter = appearance === 'winter';
  const [edge, base, light] = winter ? ['#512b37', '#843e55', '#dda397'] : ['#66382b', '#b75a32', '#efac60'];
  const tail = isResting ? '' : `<path fill="${edge}" d="M7 4h9v17H5V7h2z"/><path fill="${base}" d="M8 5h6v14H7V8h1z"/><path fill="${light}" d="M8 10h6v2H8zm-1 6h7v2H7z"/>`;
  const leaf = winter || isResting ? '' : '<path fill="#eab34e" d="M-16 6h5v3h5v4h-2v3h-5v-4h-3z"/><path fill="#8f4c29" d="M-14 9h2v3h3v2h-2v-2h-3z"/>';
  return `${tail}<path fill="${edge}" d="m-17-4 8 3H9l8-3v8l-4 3H8v2H-8V7h-5l-4-3z"/><path fill="${base}" d="m-15-2 7 3H8l7-3v5l-8 4H-7l-8-4z"/><path fill="${light}" d="M-11 1h3v4h-3zm6 1h2v5h-2zm6 0h2v5H1zm6-1h2v5H7zm5-1h2v4h-2z"/>${leaf}`;
}

const sheets = new Map<string, string>();

function costumeSheet(appearance: Exclude<Appearance, 'default'>, pose: NoraPose, animated: boolean, staticFile: string) {
  const key = `${appearance}:${pose}:${animated ? 'strip' : staticFile}`;
  const cached = sheets.get(key);
  if (cached) return cached;
  const name = pose === 'empty' || pose === 'error' || (!animated && staticFile === 'idle-static.png') ? 'idle' : pose;
  const anchors: readonly Frame[] = animated ? frames[name] : [frames[name][staticFrames[name] ?? 0]];
  const isResting = name === 'sleeping' || name === 'digging';
  const art = anchors.map(([hx, hy, nx, ny, angle = 0, scale = 1], index) =>
    `<svg x="${index * 128}" y="-16" width="128" height="144" viewBox="0 -16 128 144" overflow="hidden">${name === 'peeking' ? '<clipPath id="peek' + index + '"><path d="M34 0h94v128H34z"/></clipPath>' : ''}<g${name === 'peeking' ? ' clip-path="url(#peek' + index + ')"' : ''}><g transform="translate(${hx} ${hy}) scale(${scale})">${hat(appearance)}</g><g transform="translate(${nx} ${ny}) rotate(${angle}) scale(${scale})">${collar(appearance, isResting)}</g></g></svg>`
  ).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${anchors.length * 256}" height="288" viewBox="0 -16 ${anchors.length * 128} 144" shape-rendering="crispEdges">${art}</svg>`;
  const url = `data:image/svg+xml,${encodeURIComponent(svg)}`;
  sheets.set(key, url);
  return url;
}

export function NoraAccessory({ appearance, pose, animated, staticFile }: {
  appearance: Appearance; pose: NoraPose; animated: boolean; staticFile: string;
}) {
  if (appearance === 'default') return null;
  return <>
    <img className="nora-costume" src={costumeSheet(appearance, pose, false, staticFile)} alt="" />
    {animated && <span className="nora-strip nora-costume-strip" style={{ backgroundImage: `url("${costumeSheet(appearance, pose, true, staticFile)}")` }} />}
  </>;
}

const effects = { winter: 'snow', christmas: 'sparkle', spring: 'petal', summer: 'sun', autumn: 'leaf' } as const;
export function NoraSeasonalEffect({ appearance, reducedMotion }: { appearance: Appearance; reducedMotion: boolean }) {
  if (appearance === 'default' || reducedMotion) return null;
  return <span className="nora-seasonal-effect" data-effect={effects[appearance]} aria-hidden="true" />;
}

