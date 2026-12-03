import React, { useState, useRef, useEffect } from 'react';
import {
  Sun,
  BookOpen,
  Moon,
  Minus,
  Plus,
  RotateCcw,
  Check,
  SlidersHorizontal,
} from 'lucide-react';
import {
  FontPreset,
  LineSpacing,
  LineWidth,
  ReaderPreferences,
  ReadingTheme,
} from '../types';
import { DEFAULT_READER_PREFERENCES } from '../utils/storage';

interface AppearancePopoverProps {
  preferences: ReaderPreferences;
  onUpdatePreferences: (partial: Partial<ReaderPreferences>) => void;
  mode?: 'theme-only' | 'full';
  triggerLabel?: string;
}

const THEME_OPTIONS: {
  id: ReadingTheme;
  label: string;
  swatchBg: string;
  swatchBorder: string;
  swatchInk: string;
  icon: typeof Sun;
}[] = [
  {
    id: 'light',
    label: 'Light',
    swatchBg: '#FAFAFA',
    swatchBorder: '#E4E7EC',
    swatchInk: '#111318',
    icon: Sun,
  },
  {
    id: 'paper',
    label: 'Paper',
    swatchBg: '#F7F4EE',
    swatchBorder: '#DFD8CA',
    swatchInk: '#1C1917',
    icon: BookOpen,
  },
  {
    id: 'dark',
    label: 'Dark',
    swatchBg: '#0E1015',
    swatchBorder: '#262C3A',
    swatchInk: '#F1F3F7',
    icon: Moon,
  },
];

const FONT_OPTIONS: { id: FontPreset; label: string; sampleClass: string }[] = [
  { id: 'serif', label: 'Serif', sampleClass: 'font-[family-name:var(--font-serif-body)]' },
  { id: 'sans', label: 'Sans', sampleClass: 'font-sans' },
  { id: 'mono', label: 'Mono', sampleClass: 'font-mono' },
];

const WIDTH_OPTIONS: { id: LineWidth; label: string }[] = [
  { id: 'compact', label: 'Compact' },
  { id: 'standard', label: 'Standard' },
  { id: 'wide', label: 'Wide' },
];

const SPACING_OPTIONS: { id: LineSpacing; label: string }[] = [
  { id: 'tight', label: 'Tight' },
  { id: 'balanced', label: 'Balanced' },
  { id: 'relaxed', label: 'Relaxed' },
];

export function AppearancePopover({
  preferences = DEFAULT_READER_PREFERENCES,
  onUpdatePreferences,
  mode = 'full',
  triggerLabel,
}: AppearancePopoverProps) {
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isOpen) return;

    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsOpen(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen]);

  const activeThemeMeta =
    THEME_OPTIONS.find((t) => t.id === preferences.theme) || THEME_OPTIONS[0];
  const ActiveThemeIcon = activeThemeMeta.icon;

  const isModified =
    preferences.fontPreset !== DEFAULT_READER_PREFERENCES.fontPreset ||
    preferences.fontSize !== DEFAULT_READER_PREFERENCES.fontSize ||
    preferences.lineWidth !== DEFAULT_READER_PREFERENCES.lineWidth ||
    preferences.lineSpacing !== DEFAULT_READER_PREFERENCES.lineSpacing;

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setIsOpen((prev) => !prev)}
        aria-expanded={isOpen}
        aria-haspopup="dialog"
        aria-label={mode === 'theme-only' ? 'Switch reading theme' : 'Typography and appearance settings'}
        className={`inline-flex items-center justify-center gap-2 h-9 px-3 rounded-lg border text-xs font-medium transition-colors duration-150 whitespace-nowrap shrink-0 cursor-pointer ${
          isOpen
            ? 'bg-subtle border-hairline text-ink'
            : 'bg-surface border-hairline text-ink-secondary hover:text-ink hover:bg-subtle/60'
        }`}
      >
        {mode === 'theme-only' ? (
          <>
            <ActiveThemeIcon size={14} strokeWidth={1.75} className="shrink-0" />
            <span>{triggerLabel || activeThemeMeta.label}</span>
          </>
        ) : (
          <>
            <span className="font-[family-name:var(--font-serif-body)] text-[14px] font-semibold leading-none">
              Aa
            </span>
            <span className="hidden sm:inline">Appearance</span>
          </>
        )}
      </button>

      {isOpen && (
        <div
          role="dialog"
          aria-label="Appearance settings"
          style={{ boxShadow: 'var(--shadow-popover)' }}
          className={`absolute right-0 mt-2 z-50 rounded-xl bg-surface border border-hairline p-4 text-ink ${
            mode === 'theme-only' ? 'w-64' : 'w-80 sm:w-[336px]'
          }`}
        >
          {/* Theme Selector */}
          <div>
            <div className="flex items-center justify-between mb-2.5">
              <span className="text-xs font-medium text-ink-secondary">Reading Theme</span>
              {mode === 'full' && isModified && (
                <button
                  type="button"
                  onClick={() =>
                    onUpdatePreferences({
                      fontPreset: DEFAULT_READER_PREFERENCES.fontPreset,
                      fontSize: DEFAULT_READER_PREFERENCES.fontSize,
                      lineWidth: DEFAULT_READER_PREFERENCES.lineWidth,
                      lineSpacing: DEFAULT_READER_PREFERENCES.lineSpacing,
                    })
                  }
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-ink-muted hover:text-ink transition-colors cursor-pointer"
                >
                  <RotateCcw size={11} />
                  <span>Reset type</span>
                </button>
              )}
            </div>

            <div className="grid grid-cols-3 gap-2">
              {THEME_OPTIONS.map((option) => {
                const isSelected = preferences.theme === option.id;
                return (
                  <button
                    key={option.id}
                    type="button"
                    onClick={() => {
                      onUpdatePreferences({ theme: option.id });
                      if (mode === 'theme-only') {
                        setIsOpen(false);
                      }
                    }}
                    className={`flex flex-col items-center gap-1.5 py-2.5 px-2 rounded-lg border text-xs font-medium transition-all duration-150 cursor-pointer ${
                      isSelected
                        ? 'border-accent bg-accent-soft text-accent'
                        : 'border-hairline bg-canvas/40 text-ink-secondary hover:border-ink-muted hover:text-ink'
                    }`}
                  >
                    <span
                      style={{
                        backgroundColor: option.swatchBg,
                        borderColor: option.swatchBorder,
                        color: option.swatchInk,
                      }}
                      className="w-7 h-7 rounded-md border flex items-center justify-center text-[11px] font-semibold"
                    >
                      {isSelected ? <Check size={13} strokeWidth={2.25} /> : 'Aa'}
                    </span>
                    <span className="whitespace-nowrap">{option.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {mode === 'full' && (
            <>
              <div className="my-4 h-px bg-hairline" />

              {/* Font Preset */}
              <div className="mb-4">
                <span className="block text-xs font-medium text-ink-secondary mb-2">
                  Typeface
                </span>
                <div className="grid grid-cols-3 gap-1 p-1 rounded-lg bg-subtle border border-hairline/70">
                  {FONT_OPTIONS.map((font) => {
                    const active = preferences.fontPreset === font.id;
                    return (
                      <button
                        key={font.id}
                        type="button"
                        onClick={() => onUpdatePreferences({ fontPreset: font.id })}
                        className={`py-1.5 px-2 rounded-md text-xs font-medium transition-colors duration-150 cursor-pointer whitespace-nowrap ${
                          font.sampleClass
                        } ${
                          active
                            ? 'bg-surface text-ink shadow-2xs'
                            : 'text-ink-secondary hover:text-ink'
                        }`}
                      >
                        {font.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Font Size Stepper */}
              <div className="mb-4">
                <div className="flex items-center justify-between mb-2">
                  <span className="text-xs font-medium text-ink-secondary">Font Size</span>
                  <span className="text-xs font-mono tabular-nums text-ink-muted">
                    {preferences.fontSize}px
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      onUpdatePreferences({
                        fontSize: Math.max(14, preferences.fontSize - 1),
                      })
                    }
                    disabled={preferences.fontSize <= 14}
                    aria-label="Decrease font size"
                    className="h-9 flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg border border-hairline bg-canvas/50 text-ink-secondary hover:text-ink hover:bg-subtle disabled:opacity-40 disabled:pointer-events-none transition-colors cursor-pointer"
                  >
                    <Minus size={14} />
                    <span className="text-xs font-medium">Smaller</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      onUpdatePreferences({
                        fontSize: Math.min(26, preferences.fontSize + 1),
                      })
                    }
                    disabled={preferences.fontSize >= 26}
                    aria-label="Increase font size"
                    className="h-9 flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg border border-hairline bg-canvas/50 text-ink-secondary hover:text-ink hover:bg-subtle disabled:opacity-40 disabled:pointer-events-none transition-colors cursor-pointer"
                  >
                    <Plus size={14} />
                    <span className="text-xs font-medium">Larger</span>
                  </button>
                </div>
              </div>

              {/* Line Width (Measure) */}
              <div className="mb-4">
                <div className="flex items-center justify-between mb-2">
                  <span className="text-xs font-medium text-ink-secondary">Column Width</span>
                  <SlidersHorizontal size={12} className="text-ink-muted" />
                </div>
                <div className="grid grid-cols-3 gap-1 p-1 rounded-lg bg-subtle border border-hairline/70">
                  {WIDTH_OPTIONS.map((w) => {
                    const active = preferences.lineWidth === w.id;
                    return (
                      <button
                        key={w.id}
                        type="button"
                        onClick={() => onUpdatePreferences({ lineWidth: w.id })}
                        className={`py-1.5 px-2 rounded-md text-xs font-medium transition-colors duration-150 cursor-pointer whitespace-nowrap ${
                          active
                            ? 'bg-surface text-ink shadow-2xs'
                            : 'text-ink-secondary hover:text-ink'
                        }`}
                      >
                        {w.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Line Spacing (Leading) */}
              <div>
                <span className="block text-xs font-medium text-ink-secondary mb-2">
                  Line Spacing
                </span>
                <div className="grid grid-cols-3 gap-1 p-1 rounded-lg bg-subtle border border-hairline/70">
                  {SPACING_OPTIONS.map((sp) => {
                    const active = preferences.lineSpacing === sp.id;
                    return (
                      <button
                        key={sp.id}
                        type="button"
                        onClick={() => onUpdatePreferences({ lineSpacing: sp.id })}
                        className={`py-1.5 px-2 rounded-md text-xs font-medium transition-colors duration-150 cursor-pointer whitespace-nowrap ${
                          active
                            ? 'bg-surface text-ink shadow-2xs'
                            : 'text-ink-secondary hover:text-ink'
                        }`}
                      >
                        {sp.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
