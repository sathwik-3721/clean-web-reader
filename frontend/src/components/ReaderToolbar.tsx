import React, { useState, useRef, useEffect } from 'react';
import {
  ArrowLeft,
  List,
  Maximize2,
  Minimize2,
  Copy,
  Download,
  Share2,
  Printer,
  RotateCw,
  Check,
  MoreHorizontal,
} from 'lucide-react';
import { ReaderPreferences } from '../types';
import { ReadInPeaceLogo } from './ReadInPeaceLogo';
import { AppearancePopover } from './AppearancePopover';
import { Tooltip } from './Tooltip';

interface ReaderToolbarProps {
  articleTitle: string;
  articleUrl?: string;
  preferences: ReaderPreferences;
  onUpdatePreferences: (partial: Partial<ReaderPreferences>) => void;
  onClose: () => void;
  isFromCache?: boolean;
  onRefresh?: () => void;
  isFocusMode: boolean;
  onToggleFocusMode: () => void;
  isTocOpen: boolean;
  onToggleToc: () => void;
  tocCount: number;
  scrollPercent: number;
  showCompactTitle: boolean;
  onCopyCleanText: () => void;
  onDownloadMarkdown: () => void;
  onShareArticle: () => void;
  onPrintArticle: () => void;
  actionFeedback: string | null;
}

export function ReaderToolbar({
  articleTitle,
  articleUrl,
  preferences,
  onUpdatePreferences,
  onClose,
  isFromCache = false,
  onRefresh,
  isFocusMode,
  onToggleFocusMode,
  isTocOpen,
  onToggleToc,
  tocCount,
  scrollPercent,
  showCompactTitle,
  onCopyCleanText,
  onDownloadMarkdown,
  onShareArticle,
  onPrintArticle,
  actionFeedback,
}: ReaderToolbarProps) {
  const [actionsOpen, setActionsOpen] = useState(false);
  const actionsRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!actionsOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (actionsRef.current && !actionsRef.current.contains(e.target as Node)) {
        setActionsOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setActionsOpen(false);
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [actionsOpen]);

  return (
    <header
      style={{ backgroundColor: 'var(--bg-elevated-blur)' }}
      className={`no-print sticky top-0 z-40 w-full backdrop-blur-md border-b border-hairline transition-[transform,opacity] duration-200 ${
        isFocusMode
          ? '-translate-y-full opacity-0 pointer-events-none'
          : 'translate-y-0 opacity-100'
      }`}
    >
      <div className="max-w-6xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-4">
        {/* Left: Back to Library */}
        <div className="flex items-center gap-3 min-w-0 shrink-0">
          <Tooltip content="Return to saved library" side="bottom">
            <button
              type="button"
              onClick={onClose}
              className="inline-flex items-center gap-2 h-9 px-2.5 rounded-lg text-xs sm:text-sm font-medium text-ink-secondary hover:text-ink hover:bg-subtle transition-[color,background-color,transform] duration-150 active:scale-[0.97] cursor-pointer whitespace-nowrap shrink-0 group"
            >
              <ArrowLeft
                size={16}
                strokeWidth={1.5}
                className="group-hover:-translate-x-0.5 transition-transform shrink-0"
              />
              <ReadInPeaceLogo size={20} variant="mark" />
              <span className="hidden xs:inline">Library</span>
            </button>
          </Tooltip>
        </div>

        {/* Center: Quiet Scrolled Title + Progress + Offline State */}
        <div className="hidden md:flex items-center justify-center gap-2.5 min-w-0 flex-1 px-4">
          {actionFeedback ? (
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-accent">
              <Check size={13} strokeWidth={2.25} />
              <span>{actionFeedback}</span>
            </span>
          ) : (
            <div className="flex items-center gap-2 text-xs text-ink-muted min-w-0">
              {showCompactTitle && (
                <>
                  <span className="font-medium text-ink truncate max-w-[300px] lg:max-w-[420px]">
                    {articleTitle}
                  </span>
                  <span aria-hidden="true">·</span>
                </>
              )}
              <span className="font-mono tabular-nums shrink-0">{scrollPercent}%</span>
              <span aria-hidden="true">·</span>
              <span className="shrink-0">
                {isFromCache ? 'Offline copy' : 'Saved offline'}
              </span>
            </div>
          )}
        </div>

        {/* Right: Appearance, TOC, Quick Actions, Focus Mode */}
        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          {/* Mobile feedback toast indicator */}
          {actionFeedback && (
            <span className="md:hidden inline-flex items-center gap-1 text-[11px] font-medium text-accent mr-1 whitespace-nowrap">
              <Check size={12} />
              <span>{actionFeedback}</span>
            </span>
          )}

          {/* Appearance & Typography Popover */}
          <AppearancePopover
            preferences={preferences}
            onUpdatePreferences={onUpdatePreferences}
            mode="full"
          />

          {/* Table of Contents Toggle */}
          {tocCount > 0 && (
            <Tooltip content="Table of contents" shortcut="T" side="bottom">
              <button
                type="button"
                onClick={onToggleToc}
                aria-pressed={isTocOpen}
                aria-label="Toggle table of contents"
                className={`inline-flex items-center justify-center gap-1.5 h-9 px-2.5 sm:px-3 rounded-lg border text-xs font-medium transition-[color,background-color,border-color,transform] duration-150 active:scale-[0.97] whitespace-nowrap shrink-0 cursor-pointer ${
                  isTocOpen
                    ? 'bg-accent-soft border-accent/30 text-accent'
                    : 'bg-surface border-hairline text-ink-secondary hover:text-ink hover:bg-subtle/60'
                }`}
              >
                <List size={14} strokeWidth={1.5} />
                <span className="hidden lg:inline">Contents</span>
                <span className="text-[11px] font-mono tabular-nums opacity-75">
                  {tocCount}
                </span>
              </button>
            </Tooltip>
          )}

          {/* Quick Actions Dropdown (Copy Clean Text, Share, Print, Refresh) */}
          <div ref={actionsRef} className="relative">
            <Tooltip content="Article actions" side="bottom">
              <button
                type="button"
                onClick={() => setActionsOpen((prev) => !prev)}
                aria-expanded={actionsOpen}
                aria-haspopup="menu"
                aria-label="Article actions"
                className={`inline-flex items-center justify-center h-9 w-9 rounded-lg border transition-[color,background-color,border-color,transform] duration-150 active:scale-[0.97] shrink-0 cursor-pointer ${
                  actionsOpen
                    ? 'bg-subtle border-hairline text-ink'
                    : 'bg-surface border-hairline text-ink-secondary hover:text-ink hover:bg-subtle/60'
                }`}
              >
                <MoreHorizontal size={16} strokeWidth={1.5} />
              </button>
            </Tooltip>

            {actionsOpen && (
              <div
                role="menu"
                style={{ boxShadow: 'var(--shadow-popover)' }}
                className="absolute right-0 mt-2 w-52 rounded-xl bg-surface border border-hairline py-1.5 z-50 text-xs"
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    onCopyCleanText();
                    setActionsOpen(false);
                  }}
                  className="w-full px-4 py-2 flex items-center gap-2 text-ink hover:bg-subtle transition-colors text-left cursor-pointer"
                >
                  <Copy size={14} strokeWidth={1.5} className="text-ink-secondary shrink-0" />
                  <span>Copy clean text</span>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    onDownloadMarkdown();
                    setActionsOpen(false);
                  }}
                  className="w-full px-4 py-2 flex items-center gap-2 text-ink hover:bg-subtle transition-colors text-left cursor-pointer"
                >
                  <Download size={14} strokeWidth={1.5} className="text-ink-secondary shrink-0" />
                  <span>Download Markdown</span>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    onShareArticle();
                    setActionsOpen(false);
                  }}
                  className="w-full px-4 py-2 flex items-center gap-2 text-ink hover:bg-subtle transition-colors text-left cursor-pointer"
                >
                  <Share2 size={14} strokeWidth={1.5} className="text-ink-secondary shrink-0" />
                  <span>{articleUrl ? 'Share article link' : 'Copy title'}</span>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setActionsOpen(false);
                    onPrintArticle();
                  }}
                  className="w-full px-4 py-2 flex items-center gap-2 text-ink hover:bg-subtle transition-colors text-left cursor-pointer"
                >
                  <Printer size={14} strokeWidth={1.5} className="text-ink-secondary shrink-0" />
                  <span>Print view</span>
                </button>

                {onRefresh && (
                  <>
                    <div className="my-1 h-px bg-hairline" />
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setActionsOpen(false);
                        onRefresh();
                      }}
                      className="w-full px-4 py-2 flex items-center gap-2 text-ink hover:bg-subtle transition-colors text-left cursor-pointer"
                    >
                      <RotateCw size={14} strokeWidth={1.5} className="text-ink-secondary shrink-0" />
                      <span>Refresh from web</span>
                    </button>
                  </>
                )}
              </div>
            )}
          </div>

          {/* Focus Mode Toggle */}
          <Tooltip content={isFocusMode ? 'Exit focus mode' : 'Focus mode'} shortcut="F" side="bottom">
            <button
              type="button"
              onClick={onToggleFocusMode}
              aria-pressed={isFocusMode}
              aria-label="Enter distraction-free focus mode"
              className="inline-flex items-center justify-center h-9 w-9 rounded-lg border border-hairline bg-surface text-ink-secondary hover:text-ink hover:bg-subtle/60 transition-[color,background-color,transform] duration-150 active:scale-[0.97] shrink-0 cursor-pointer"
            >
              {isFocusMode ? <Minimize2 size={16} strokeWidth={1.5} /> : <Maximize2 size={16} strokeWidth={1.5} />}
            </button>
          </Tooltip>
        </div>
      </div>
    </header>
  );
}
