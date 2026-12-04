import { ReadingTheme } from '../types';

const THEME_FAVICON_COLORS: Record<
  ReadingTheme,
  { surface: string; border: string; ink: string; accent: string }
> = {
  light: {
    surface: '#FFFFFF',
    border: '#E4E7EC',
    ink: '#111318',
    accent: '#1E3A8A',
  },
  paper: {
    surface: '#FDFBF7',
    border: '#DFD8CA',
    ink: '#1C1917',
    accent: '#7C3F1D',
  },
  dark: {
    surface: '#161922',
    border: '#262C3A',
    ink: '#F1F3F7',
    accent: '#60A5FA',
  },
};

/**
 * Generates an inline SVG favicon matching ReadInPeaceLogo's boxed variant
 * and updates the document's icon link to reflect the active reading theme.
 */
export function updateFaviconForTheme(theme: ReadingTheme): void {
  if (typeof document === 'undefined') return;

  const palette = THEME_FAVICON_COLORS[theme] || THEME_FAVICON_COLORS.light;
  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 36 36" fill="none">`,
    `<rect x="1" y="1" width="34" height="34" rx="9" fill="${palette.surface}" stroke="${palette.border}" stroke-width="1.25"/>`,
    `<path d="M8.5 11.25C8.5 10.2835 9.2835 9.5 10.25 9.5H14.5C16.1569 9.5 17.5 10.8431 17.5 12.5V26.25C16.52 25.32 15.22 24.75 13.8 24.75H10.25C9.2835 24.75 8.5 23.9665 8.5 23V11.25Z" fill="${palette.ink}"/>`,
    `<path d="M27.5 11.25C27.5 10.2835 26.7165 9.5 25.75 9.5H21.5C19.8431 9.5 18.5 10.8431 18.5 12.5V26.25C19.48 25.32 20.78 24.75 22.2 24.75H25.75C26.7165 24.75 27.5 23.9665 27.5 23V11.25Z" fill="${palette.accent}"/>`,
    `<path d="M22.25 9.5H24.75V16L23.5 14.9L22.25 16V9.5Z" fill="${palette.surface}" fill-opacity="0.88"/>`,
    `</svg>`,
  ].join('');

  const href = `data:image/svg+xml,${encodeURIComponent(svg)}`;
  const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (link) {
    link.href = href;
  }
}
