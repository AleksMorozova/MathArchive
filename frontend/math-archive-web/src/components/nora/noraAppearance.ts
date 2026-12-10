import { useEffect, useState } from 'react';

export const appearances = {
  default: { label: 'Класичний образ', description: 'Шоколадна шерсть і знайомий нашийник.' },
  winter: { label: 'Зимовий образ', description: 'Бордова в’язана шапка й теплий шарф.' },
  christmas: { label: 'Святковий образ', description: 'Червоний ковпак із кремовою облямівкою та святковий бант.' },
  spring: { label: 'Весняний образ', description: 'Віночок із ніжних пастельних квітів.' },
  summer: { label: 'Літній образ', description: 'Бірюзова бандана із сонячним візерунком.' },
  autumn: { label: 'Осінній образ', description: 'Теплий гірчичний шарф і золотаве листя.' }
} as const;

export type Appearance = keyof typeof appearances;
export type AppearancePreference = 'auto' | Appearance;
export const appearanceOptions = ['auto', ...Object.keys(appearances)] as AppearancePreference[];
export const appearanceLabel = (option: AppearancePreference) => option === 'auto' ? 'Автоматично за сезоном' : appearances[option].label;

const kyivClock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Kyiv',
  year: 'numeric', month: 'numeric', day: 'numeric',
  hour: 'numeric', minute: 'numeric', second: 'numeric', hourCycle: 'h23'
});

function kyivParts(date: Date) {
  const values = Object.fromEntries(kyivClock.formatToParts(date).map(({ type, value }) => [type, Number(value)]));
  return [values.year, values.month, values.day, values.hour, values.minute, values.second] as const;
}

function kyivWallTime(date: Date) {
  const [year, month, day, hour, minute, second] = kyivParts(date);
  return Date.UTC(year, month - 1, day, hour, minute, second);
}

export function resolveAppearance(preference: AppearancePreference, date: Date): Appearance {
  if (preference !== 'auto') return preference;
  const [, month, day] = kyivParts(date);
  if ((month === 12 && day >= 24) || (month === 1 && day <= 7)) return 'christmas';
  if (month === 12 || month <= 2) return 'winter';
  if (month <= 5) return 'spring';
  return month <= 8 ? 'summer' : 'autumn';
}

export function useKyivDate() {
  const [date, setDate] = useState(() => new Date());
  useEffect(() => {
    let timeout: number;
    function refresh() {
      window.clearTimeout(timeout);
      const now = new Date();
      setDate(now);
      const [year, month, day] = kyivParts(now);
      const midnight = Date.UTC(year, month - 1, day + 1);
      const guess = new Date(midnight - 3 * 60 * 60 * 1000);
      const offset = kyivWallTime(guess) - guess.getTime();
      timeout = window.setTimeout(refresh, midnight - offset - now.getTime() + 50);
    }
    refresh();
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearTimeout(timeout);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);
  return date;
}

export function clearObsoleteVisitorSettings() {
  try {
    for (const key of ['mathArchiveNoraAppearance', 'mathArchiveNoraMode', 'mathArchiveNoraHidden']) {
      localStorage.removeItem(key);
    }
  } catch { /* Storage is optional. */ }
}
