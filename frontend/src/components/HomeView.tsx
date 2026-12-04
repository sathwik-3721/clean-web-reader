import React, { useState, useRef, useEffect } from 'react';
import {
  ArrowRight,
  ShieldAlert,
  Link2Off,
  FileQuestion,
  WifiOff,
  Clock,
  FileCode2,
  ServerCrash,
  AlertCircle,
  X,
  ClipboardPaste,
  BookmarkCheck,
  ArrowUpRight,
  Link as LinkIcon,
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import {
  AppError,
  LibraryViewMode,
  LoadingStageInfo,
  ReaderPreferences,
  SavedArticle,
} from '../types';
import { SavedLibrary } from './SavedLibrary';
import { normalizeUrlForCache } from '../utils/storage';
import { ReadInPeaceLogo } from './ReadInPeaceLogo';
import { AppearancePopover } from './AppearancePopover';
import { Tooltip } from './Tooltip';

interface HomeViewProps {
  onSubmit: (url: string) => void;
  isLoading: boolean;
  loadingStage: LoadingStageInfo | null;
  error: AppError | null;
  onClearError: () => void;
  recentArticles: SavedArticle[];
  onSelectRecentArticle: (article: SavedArticle) => void;
  onDeleteRecentArticle: (id: string, e: React.MouseEvent) => void;
  onToggleFavoriteRecentArticle: (id: string, e: React.MouseEvent) => void;
  onToggleArchiveRecentArticle: (id: string, e: React.MouseEvent) => void;
  onClearAllRecent: () => void;
  isOnline: boolean;
  preferences: ReaderPreferences;
  onUpdatePreferences: (partial: Partial<ReaderPreferences>) => void;
  libraryViewMode: LibraryViewMode;
  onChangeLibraryViewMode: (mode: LibraryViewMode) => void;
  undoTitle?: string | null;
  onUndoDelete?: () => void;
}

const CURATED_ESSAYS = [
  {
    source: 'Paul Graham',
    title: 'How to Do Great Work',
    summary: 'An enduring field guide to choosing ambitious problems and compounding curiosity.',
    url: 'https://paulgraham.com/greatwork.html',
  },
  {
    source: 'Substack',
    title: 'To Learn to Live in a Mundane Universe',
    summary: 'Freddie deBoer on meaning, attention, and finding wonder in ordinary life.',
    url: 'https://freddiedeboer.substack.com/p/to-learn-to-live-in-a-mundane-universe',
  },
  {
    source: 'Wikipedia',
    title: 'Typography',
    summary: 'The craft of arranging type to make written language legible, clear, and expressive.',
    url: 'https://en.wikipedia.org/wiki/Typography',
  },
  {
    source: 'Dev.to',
    title: 'Why You Still Need a Website Portfolio',
    summary: 'Why personal publishing and craftsmanship still stand apart in an era of rapid tooling.',
    url: 'https://dev.to/francistrdev/why-you-still-need-a-website-portfolio-even-though-everyone-can-vibe-code-it-e63',
  },
];

export function HomeView({
  onSubmit,
  isLoading,
  loadingStage,
  error,
  onClearError,
  recentArticles,
  onSelectRecentArticle,
  onDeleteRecentArticle,
  onToggleFavoriteRecentArticle,
  onToggleArchiveRecentArticle,
  onClearAllRecent,
  isOnline,
  preferences,
  onUpdatePreferences,
  libraryViewMode,
  onChangeLibraryViewMode,
  undoTitle,
  onUndoDelete,
}: HomeViewProps) {
  const [url, setUrl] = useState('');
  const [isFocused, setIsFocused] = useState(false);
  const [isShaking, setIsShaking] = useState(false);
  const [clipboardFeedback, setClipboardFeedback] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const aboutDialogRef = useRef<HTMLDialogElement>(null);

  const trimmedUrl = url.trim();
  const cachedMatch = trimmedUrl
    ? recentArticles.find(
        (item) =>
          item.url && normalizeUrlForCache(item.url) === normalizeUrlForCache(trimmedUrl)
      )
    : null;

  const triggerShake = () => {
    setIsShaking(false);
    requestAnimationFrame(() => {
      setIsShaking(true);
    });
  };

  useEffect(() => {
    if (error) {
      triggerShake();
    }
  }, [error]);

  // Press `/` anywhere outside form controls to focus the URL input
  useEffect(() => {
    const handleSlashFocus = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return;
      if (aboutDialogRef.current?.open) return;
      const target = e.target as HTMLElement | null;
      const isTyping =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);
      if (isTyping) return;
      e.preventDefault();
      inputRef.current?.focus();
    };
    window.addEventListener('keydown', handleSlashFocus);
    return () => window.removeEventListener('keydown', handleSlashFocus);
  }, []);

  // Fallback light-dismiss for browsers without <dialog closedby="any">
  useEffect(() => {
    const dialog = aboutDialogRef.current;
    if (!dialog || 'closedBy' in HTMLDialogElement.prototype) return;

    const isOutside = (e: PointerEvent) => {
      const rect = dialog.getBoundingClientRect();
      return (
        e.clientX < rect.left ||
        e.clientX > rect.right ||
        e.clientY < rect.top ||
        e.clientY > rect.bottom
      );
    };

    let pressedOutside = false;
    const handlePointerDown = (e: PointerEvent) => {
      pressedOutside = isOutside(e);
    };
    const handlePointerUp = (e: PointerEvent) => {
      if (pressedOutside && isOutside(e)) {
        dialog.close();
      }
    };

    dialog.addEventListener('pointerdown', handlePointerDown);
    dialog.addEventListener('pointerup', handlePointerUp);
    return () => {
      dialog.removeEventListener('pointerdown', handlePointerDown);
      dialog.removeEventListener('pointerup', handlePointerUp);
    };
  }, []);

  const openAboutDialog = () => {
    aboutDialogRef.current?.showModal();
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (isLoading) return;
    if (!trimmedUrl) {
      triggerShake();
      inputRef.current?.focus();
      return;
    }
    if (cachedMatch) {
      onSelectRecentArticle(cachedMatch);
    } else if (!isOnline) {
      triggerShake();
    } else {
      onSubmit(trimmedUrl);
    }
  };

  const handleSampleClick = (sampleUrl: string) => {
    setUrl(sampleUrl);
    if (error) {
      onClearError();
    }
    const sampleCached = recentArticles.find(
      (item) =>
        item.url && normalizeUrlForCache(item.url) === normalizeUrlForCache(sampleUrl)
    );
    if (sampleCached) {
      onSelectRecentArticle(sampleCached);
    } else if (isOnline) {
      onSubmit(sampleUrl);
    }
  };

  const handlePasteFromClipboard = async () => {
    try {
      if (navigator.clipboard && navigator.clipboard.readText) {
        const text = await navigator.clipboard.readText();
        if (text && text.trim()) {
          setUrl(text.trim());
          if (error) onClearError();
          inputRef.current?.focus();
          return;
        }
      }
      setClipboardFeedback('Clipboard is empty');
      setTimeout(() => setClipboardFeedback(null), 2000);
    } catch {
      inputRef.current?.focus();
      setClipboardFeedback('Press Ctrl+V / Cmd+V to paste');
      setTimeout(() => setClipboardFeedback(null), 2400);
    }
  };

  const getErrorIcon = (type: AppError['type']) => {
    const iconProps = { size: 16, strokeWidth: 1.5, className: 'shrink-0' };
    switch (type) {
      case 'invalid_url':
        return <Link2Off {...iconProps} />;
      case 'blocked':
        return <ShieldAlert {...iconProps} />;
      case 'not_found':
        return <FileQuestion {...iconProps} />;
      case 'timeout':
        return <Clock {...iconProps} />;
      case 'parse_error':
        return <FileCode2 {...iconProps} />;
      case 'server_error':
        return <ServerCrash {...iconProps} />;
      case 'network_error':
        return <WifiOff {...iconProps} />;
      default:
        return <AlertCircle {...iconProps} />;
    }
  };

  const getErrorCategoryLabel = (type: AppError['type']) => {
    switch (type) {
      case 'invalid_url':
        return 'Invalid Link';
      case 'blocked':
        return 'Access Protected';
      case 'not_found':
        return 'Not Found (404)';
      case 'timeout':
        return 'Request Timeout';
      case 'parse_error':
        return 'Parsing Issue';
      case 'server_error':
        return 'Server Error';
      case 'network_error':
        return 'Network Failure';
      default:
        return 'Extraction Error';
    }
  };

  const isSevereError = (type: AppError['type']) =>
    type === 'blocked' || type === 'server_error' || type === 'network_error';

  return (
    <div className="min-h-screen flex flex-col bg-canvas text-ink">
      {/* 3-ZONE TOP BAR CONTRACT */}
      <header
        style={{ backgroundColor: 'var(--bg-elevated-blur)' }}
        className="sticky top-0 z-40 w-full backdrop-blur-md border-b border-hairline"
      >
        <div className="max-w-5xl mx-auto px-6 h-16 flex items-center justify-between gap-8">
          {/* Zone 1: Brand wordmark + geometric mark */}
          <a
            href="#extract"
            onClick={(e) => {
              e.preventDefault();
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            className="inline-flex items-center whitespace-nowrap shrink-0 focus-visible:rounded-md"
          >
            <ReadInPeaceLogo size={26} variant="mark" showWordmark />
          </a>

          {/* Zone 2: Clean single-line text nav links */}
          <nav
            aria-label="Primary"
            className="hidden sm:flex items-center gap-7 text-sm font-medium text-ink-secondary"
          >
            <a
              href="#extract"
              className="hover:text-ink transition-colors whitespace-nowrap shrink-0"
            >
              Extract
            </a>
            <a
              href="#library"
              className="hover:text-ink transition-colors whitespace-nowrap shrink-0"
            >
              Library
            </a>
            <a
              href="#curated"
              className="hover:text-ink transition-colors whitespace-nowrap shrink-0"
            >
              Curated
            </a>
            <button
              type="button"
              onClick={openAboutDialog}
              className="hover:text-ink transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              About
            </button>
          </nav>

          {/* Zone 3: Single theme action */}
          <div className="flex items-center shrink-0">
            <AppearancePopover
              preferences={preferences}
              onUpdatePreferences={onUpdatePreferences}
              mode="theme-only"
            />
          </div>
        </div>
      </header>

      {/* MAIN EDITORIAL WORKSPACE */}
      <main id="extract" className="flex-1 w-full max-w-5xl mx-auto px-6 pt-14 pb-20 sm:pt-20 sm:pb-24">
        {/* HERO & URL EXTRACTOR */}
        <section className="max-w-3xl mx-auto text-center mb-16 sm:mb-20">
          <div className="flex justify-center mb-6">
            <ReadInPeaceLogo size={52} variant="boxed" animateEntrance />
          </div>

          <motion.h1
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.45, delay: 0.05, ease: [0.22, 1, 0.36, 1] }}
            style={{ textWrap: 'balance' }}
            className="font-heading text-4xl sm:text-5xl md:text-[56px] font-medium tracking-tight leading-[1.1] text-ink mb-4"
          >
            Read the web without the noise.
          </motion.h1>

          <motion.p
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.45, delay: 0.1, ease: [0.22, 1, 0.36, 1] }}
            className="text-base sm:text-lg text-ink-secondary max-w-xl mx-auto leading-relaxed mb-8"
          >
            Paste any article link to strip away ads, popups, and sidebars. Delivered in calm editorial typography and cached offline automatically.
          </motion.p>

          {/* Offline Mode Notice */}
          {!isOnline && (
            <div
              role="status"
              className="mb-5 inline-flex items-center gap-2 rounded-full border border-[color:var(--status-warn-border)] bg-[color:var(--status-warn-bg)] px-4 py-1.5 text-xs text-ink-secondary"
            >
              <WifiOff size={14} strokeWidth={1.5} style={{ color: 'var(--status-warn)' }} />
              <span>
                Offline mode — saved library articles are readable; new URL extraction requires a connection
              </span>
            </div>
          )}

          {/* Command-Style URL Extractor Form */}
          <motion.form
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.45, delay: 0.15, ease: [0.22, 1, 0.36, 1] }}
            onSubmit={handleSubmit}
            noValidate
            className="w-full text-left"
          >
            <div
              onAnimationEnd={() => setIsShaking(false)}
              style={{ boxShadow: isFocused ? 'var(--shadow-popover)' : 'var(--shadow-subtle)' }}
              className={`relative flex items-center rounded-2xl bg-surface border transition-[border-color,box-shadow] duration-150 ${
                isShaking ? 'animate-url-shake' : ''
              } ${
                error && !isFocused
                  ? 'border-[color:var(--status-danger-border)]'
                  : isFocused
                  ? 'border-accent ring-2 ring-accent/15'
                  : 'border-hairline hover:border-ink-muted/60'
              }`}
            >
              <LinkIcon
                size={16}
                strokeWidth={1.5}
                className="ml-4 text-ink-muted shrink-0 hidden sm:block"
                aria-hidden="true"
              />
              <input
                ref={inputRef}
                type="text"
                required
                aria-invalid={Boolean(error)}
                placeholder="Paste an article link"
                aria-label="Article URL"
                value={url}
                onChange={(e) => {
                  setUrl(e.target.value);
                  if (error) onClearError();
                }}
                onFocus={() => setIsFocused(true)}
                onBlur={() => setIsFocused(false)}
                disabled={isLoading}
                className="w-full h-14 pl-4 sm:pl-3 pr-2 text-sm sm:text-base bg-transparent text-ink placeholder:text-ink-muted/75 focus:outline-hidden font-sans"
              />

              {/* Clear or Paste affordance */}
              <div className="flex items-center gap-2 pr-2 shrink-0">
                {url && !isLoading ? (
                  <button
                    type="button"
                    onClick={() => {
                      setUrl('');
                      inputRef.current?.focus();
                    }}
                    aria-label="Clear URL"
                    className="p-2 rounded-lg text-ink-muted hover:text-ink hover:bg-subtle transition-colors cursor-pointer"
                  >
                    <X size={16} strokeWidth={1.5} />
                  </button>
                ) : !isLoading ? (
                  <Tooltip content="Paste link from clipboard">
                    <button
                      type="button"
                      onClick={handlePasteFromClipboard}
                      className="h-9 px-3 inline-flex items-center gap-2 rounded-lg text-xs font-medium text-ink-secondary hover:text-ink hover:bg-subtle transition-[color,background-color,transform] duration-150 active:scale-[0.97] cursor-pointer whitespace-nowrap"
                    >
                      <ClipboardPaste size={14} strokeWidth={1.5} />
                      <span className="hidden sm:inline">Paste</span>
                    </button>
                  </Tooltip>
                ) : null}

                <button
                  type="submit"
                  disabled={isLoading || !trimmedUrl || (!isOnline && !cachedMatch)}
                  className={`h-10 px-4 sm:px-5 rounded-lg text-sm font-medium inline-flex items-center justify-center gap-2 transition-colors duration-150 whitespace-nowrap shrink-0 cursor-pointer ${
                    isLoading || !trimmedUrl || (!isOnline && !cachedMatch)
                      ? 'bg-subtle text-ink-muted pointer-events-none'
                      : 'bg-accent text-accent-contrast hover:bg-accent-hover'
                  }`}
                >
                  {isLoading ? (
                    <span className="w-4 h-4 border-2 border-current border-t-transparent rounded-full animate-spin" />
                  ) : cachedMatch ? (
                    <>
                      <BookmarkCheck size={16} strokeWidth={1.5} />
                      <span>Open Cached</span>
                    </>
                  ) : !isOnline ? (
                    <>
                      <WifiOff size={15} strokeWidth={1.5} />
                      <span>Offline</span>
                    </>
                  ) : (
                    <>
                      <span>Extract</span>
                      <ArrowRight size={16} strokeWidth={1.5} />
                    </>
                  )}
                </button>
              </div>
            </div>

            {/* Quiet Unboxed Supported Platforms & Clipboard Hint */}
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 px-1 text-xs text-ink-muted">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span>Works with Substack</span>
                <span aria-hidden="true">·</span>
                <span>Medium</span>
                <span aria-hidden="true">·</span>
                <span>Dev.to</span>
                <span aria-hidden="true">·</span>
                <span>Wikipedia</span>
                <span aria-hidden="true">·</span>
                <span>News &amp; Blogs</span>
              </div>
              {clipboardFeedback && (
                <span className="text-accent font-medium">{clipboardFeedback}</span>
              )}
            </div>

            {/* Offline Cache Instant Hit Bar */}
            <AnimatePresence>
              {cachedMatch && !isLoading && (
                <motion.div
                  initial={{ opacity: 0, y: -6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
                  className="mt-3 flex items-center justify-between gap-3 px-4 py-3 rounded-lg bg-surface border border-hairline text-xs text-ink-secondary"
                >
                  <span className="flex items-center gap-2 truncate">
                    <BookmarkCheck size={14} strokeWidth={1.5} className="text-accent shrink-0" />
                    <span className="truncate">
                      Already saved offline: <strong className="font-medium text-ink">{cachedMatch.title}</strong>
                    </span>
                  </span>
                  <button
                    type="button"
                    onClick={() => onSelectRecentArticle(cachedMatch)}
                    className="font-medium text-accent hover:underline whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Read instantly
                  </button>
                </motion.div>
              )}
            </AnimatePresence>
          </motion.form>

          {/* INLINE 4-STEP EXTRACTION PROGRESS */}
          <AnimatePresence>
            {isLoading && loadingStage && (
              <motion.div
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -6 }}
                transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
                className="mt-6 rounded-xl bg-surface border border-hairline p-5 text-left"
              >
                <div className="flex items-center justify-between gap-4 mb-2">
                  <div className="flex items-center gap-2">
                    <span className="w-4 h-4 border-2 border-accent/25 border-t-accent rounded-full animate-spin shrink-0" />
                    <span className="text-sm font-medium text-ink">
                      {loadingStage.label}
                    </span>
                  </div>
                  <span className="text-xs font-mono tabular-nums text-ink-muted shrink-0">
                    Step {loadingStage.step} of {loadingStage.totalSteps}
                  </span>
                </div>

                <p className="text-xs sm:text-sm text-ink-secondary mb-3 pl-6">
                  {loadingStage.description}
                </p>

                <div className="w-full h-1 rounded-full bg-subtle overflow-hidden">
                  <motion.div
                    className="h-full bg-accent rounded-full"
                    initial={false}
                    animate={{
                      width: `${(loadingStage.step / loadingStage.totalSteps) * 100}%`,
                    }}
                    transition={{ duration: 0.35, ease: [0.22, 1, 0.36, 1] }}
                  />
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          {/* STRUCTURED CALM ERROR DIAGNOSTIC CARD */}
          <AnimatePresence>
            {error && !isLoading && (
              <motion.div
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -6 }}
                transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
                style={{
                  backgroundColor: isSevereError(error.type)
                    ? 'var(--status-danger-bg)'
                    : 'var(--status-warn-bg)',
                  borderColor: isSevereError(error.type)
                    ? 'var(--status-danger-border)'
                    : 'var(--status-warn-border)',
                }}
                className="mt-6 rounded-xl border p-5 text-left relative"
              >
                <button
                  type="button"
                  onClick={onClearError}
                  aria-label="Dismiss error"
                  className="absolute top-4 right-4 p-2 rounded-lg text-ink-muted hover:text-ink hover:bg-surface/60 transition-colors cursor-pointer"
                >
                  <X size={16} strokeWidth={1.5} />
                </button>

                <div className="flex items-start gap-3 pr-8">
                  <div
                    style={{
                      color: isSevereError(error.type)
                        ? 'var(--status-danger)'
                        : 'var(--status-warn)',
                    }}
                    className="mt-0.5"
                  >
                    {getErrorIcon(error.type)}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 text-xs font-medium mb-1">
                      <span
                        style={{
                          color: isSevereError(error.type)
                            ? 'var(--status-danger)'
                            : 'var(--status-warn)',
                        }}
                      >
                        {getErrorCategoryLabel(error.type)}
                      </span>
                      {error.status && (
                        <>
                          <span className="text-ink-muted" aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums text-ink-muted">
                            HTTP {error.status}
                          </span>
                        </>
                      )}
                    </div>
                    <h3 className="font-heading text-base font-medium text-ink mb-2">
                      {error.title}
                    </h3>
                    <p className="text-sm text-ink-secondary leading-relaxed mb-3">
                      {error.message}
                    </p>
                    {error.suggestion && (
                      <p className="text-xs text-ink-secondary bg-surface/80 border border-hairline rounded-lg px-4 py-3 mb-3">
                        <strong className="font-medium text-ink">Suggestion:</strong>{' '}
                        {error.suggestion}
                      </p>
                    )}

                    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs pt-1">
                      <span className="text-ink-muted">Try a verified essay:</span>
                      {CURATED_ESSAYS.slice(0, 3).map((sample) => (
                        <button
                          key={sample.url}
                          type="button"
                          onClick={() => handleSampleClick(sample.url)}
                          className="inline-flex items-center gap-1 font-medium text-accent hover:underline cursor-pointer whitespace-nowrap"
                        >
                          <span>{sample.source}</span>
                          <ArrowUpRight size={14} strokeWidth={1.5} />
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </section>

        {/* SEARCHABLE SAVED LIBRARY */}
        {!isLoading && (
          <SavedLibrary
            articles={recentArticles}
            viewMode={libraryViewMode}
            onChangeViewMode={onChangeLibraryViewMode}
            onSelectArticle={onSelectRecentArticle}
            onDeleteArticle={onDeleteRecentArticle}
            onToggleFavorite={onToggleFavoriteRecentArticle}
            onToggleArchive={onToggleArchiveRecentArticle}
            onClearAll={onClearAllRecent}
            undoTitle={undoTitle}
            onUndoDelete={onUndoDelete}
          />
        )}

        {/* CURATED ESSAYS EDITORIAL INDEX */}
        {!isLoading && (
          <section id="curated" className="w-full pt-12 mt-12 border-t border-hairline">
            <div className="flex flex-col sm:flex-row sm:items-baseline justify-between gap-2 mb-6">
              <h2 className="font-heading text-2xl font-medium text-ink">
                Curated Reading
              </h2>
              <span className="text-xs text-ink-muted">
                Verified long-form essays ready for instant extraction
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {CURATED_ESSAYS.map((essay, index) => {
                const isEssayCached = recentArticles.some(
                  (item) =>
                    item.url &&
                    normalizeUrlForCache(item.url) === normalizeUrlForCache(essay.url)
                );
                const essayDisabled = !isOnline && !isEssayCached;
                return (
                  <button
                    key={essay.url}
                    type="button"
                    disabled={essayDisabled}
                    onClick={() => handleSampleClick(essay.url)}
                    className={`group flex items-start justify-between gap-4 p-5 rounded-xl bg-surface border border-hairline transition-colors duration-150 text-left ${
                      essayDisabled
                        ? 'opacity-55 cursor-not-allowed'
                        : 'hover:border-ink-muted/60 cursor-pointer'
                    }`}
                  >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 text-xs text-ink-muted mb-2">
                      <span className="font-mono tabular-nums">
                        {String(index + 1).padStart(2, '0')}.
                      </span>
                      <span className="font-medium text-accent">{essay.source}</span>
                    </div>
                    <h3 className="font-heading font-medium text-base text-ink group-hover:text-accent transition-colors mb-1">
                      {essay.title}
                    </h3>
                    <p className="text-[13px] text-ink-secondary leading-relaxed line-clamp-2">
                      {essay.summary}
                    </p>
                  </div>
                  <ArrowUpRight
                    size={16}
                    strokeWidth={1.5}
                    className="text-ink-muted group-hover:text-accent shrink-0 mt-1 transition-colors"
                  />
                  </button>
                );
              })}
            </div>
          </section>
        )}
      </main>

      {/* QUIET EDITORIAL FOOTER */}
      <footer className="w-full border-t border-hairline">
        <div className="max-w-5xl mx-auto px-6 py-6 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-ink-muted">
          <div className="flex items-center gap-2">
            <ReadInPeaceLogo size={18} variant="mark" />
            <span>Read in Peace</span>
            <span aria-hidden="true">·</span>
            <span>Distraction-free web reading</span>
          </div>
          <div className="flex items-center gap-4">
            <button
              type="button"
              onClick={openAboutDialog}
              className="hover:text-ink transition-colors cursor-pointer"
            >
              About
            </button>
            <a
              href="#extract"
              onClick={(e) => {
                e.preventDefault();
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
              className="hover:text-ink transition-colors"
            >
              Back to top
            </a>
          </div>
        </div>
      </footer>

      {/* ABOUT MODAL DIALOG */}
      <dialog
        ref={aboutDialogRef}
        {...({ closedby: 'any' } as React.DialogHTMLAttributes<HTMLDialogElement>)}
        aria-labelledby="about-dialog-title"
        style={{ boxShadow: 'var(--shadow-popover)' }}
        className="m-auto w-[calc(100%-2rem)] max-w-md rounded-2xl bg-surface border border-hairline p-6 text-left text-ink"
      >
        <div className="flex items-start justify-between gap-4 mb-4">
          <div className="flex items-center gap-3">
            <ReadInPeaceLogo size={40} variant="boxed" />
            <div>
              <span className="block text-[11px] font-medium text-accent mb-0.5">
                About
              </span>
              <h1 id="about-dialog-title" className="font-heading text-lg font-semibold text-ink leading-tight">
                Read in Peace
              </h1>
            </div>
          </div>
          <form method="dialog">
            <button
              type="submit"
              aria-label="Close about dialog"
              className="p-1.5 rounded-lg text-ink-muted hover:text-ink hover:bg-subtle transition-colors cursor-pointer"
            >
              <X size={16} />
            </button>
          </form>
        </div>

        <p className="text-sm text-ink-secondary leading-relaxed mb-4">
          Our mission is to restore calm, focused reading across the open web. Read in Peace strips away intrusive ads, popups, and clutter so long-form writing can be experienced with editorial typography, tailored themes, and private offline access.
        </p>

        <div className="pt-3.5 border-t border-hairline flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-ink-muted">
          <span>Zero clutter</span>
          <span aria-hidden="true">·</span>
          <span>Editorial typography</span>
          <span aria-hidden="true">·</span>
          <span>Local-first offline shelf</span>
        </div>
      </dialog>
    </div>
  );
}
