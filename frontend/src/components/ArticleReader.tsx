import React, { useState, useEffect, useRef, useMemo } from 'react';
import DOMPurify from 'dompurify';
import { motion, useScroll, useSpring } from 'motion/react';
import {
  ExternalLink,
  ArrowLeft,
  Copy,
  Printer,
  Minimize2,
  X,
  Check,
} from 'lucide-react';
import { ArticleData, ReaderPreferences, TocHeading } from '../types';
import { ARTICLE_SANITIZE_CONFIG } from '../utils/sanitizeConfig';
import { Tooltip } from './Tooltip';

interface ArticleReaderProps {
  article: ArticleData;
  initialScrollPercent?: number;
  preferences: ReaderPreferences;
  isFocusMode: boolean;
  onExitFocusMode: () => void;
  isTocOpen: boolean;
  onCloseToc: () => void;
  onTocExtracted: (headings: TocHeading[]) => void;
  onScrollMetricsChange: (percent: number, passedHeader: boolean) => void;
  onBackToLibrary: () => void;
  onCopyCleanText: () => void;
  onPrintArticle: () => void;
  actionFeedback: string | null;
}

const LINE_WIDTH_MAP: Record<ReaderPreferences['lineWidth'], string> = {
  compact: '56ch',
  standard: '68ch',
  wide: '78ch',
};

const LINE_SPACING_MAP: Record<ReaderPreferences['lineSpacing'], number> = {
  tight: 1.58,
  balanced: 1.78,
  relaxed: 1.96,
};

const FONT_FAMILY_MAP: Record<ReaderPreferences['fontPreset'], string> = {
  serif: 'var(--font-serif-body)',
  sans: 'var(--font-sans)',
  mono: 'var(--font-mono)',
};

function slugifyHeading(text: string, index: number): string {
  const base = text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .slice(0, 48);
  return `sec-${index}-${base || 'heading'}`;
}

export function ArticleReader({
  article,
  initialScrollPercent,
  preferences,
  isFocusMode,
  onExitFocusMode,
  isTocOpen,
  onCloseToc,
  onTocExtracted,
  onScrollMetricsChange,
  onBackToLibrary,
  onCopyCleanText,
  onPrintArticle,
  actionFeedback,
}: ArticleReaderProps) {
  const [isHeroLoading, setIsHeroLoading] = useState(Boolean(article.image));
  const [heroFailed, setHeroFailed] = useState(false);
  const [heroSrc, setHeroSrc] = useState(article.image);
  const [heroRetriedProxy, setHeroRetriedProxy] = useState(false);
  const [activeHeadingId, setActiveHeadingId] = useState<string>('');

  const heroImgRef = useRef<HTMLImageElement>(null);
  const headerRef = useRef<HTMLElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const restoredKeyRef = useRef<string | null>(null);

  // Sanitize HTML and deterministically assign anchor IDs to h1/h2/h3 headings in one DOM pass
  const { processedHtml, tocHeadings } = useMemo(() => {
    const rawHtml = article.contentHtml || '';
    if (!rawHtml) {
      return { processedHtml: '', tocHeadings: [] as TocHeading[] };
    }

    if (typeof document === 'undefined') {
      return {
        processedHtml: DOMPurify.sanitize(rawHtml, ARTICLE_SANITIZE_CONFIG),
        tocHeadings: [] as TocHeading[],
      };
    }

    try {
      const cleanBody = DOMPurify.sanitize(rawHtml, {
        ...ARTICLE_SANITIZE_CONFIG,
        RETURN_DOM: true,
      }) as HTMLElement;
      const headingEls = cleanBody.querySelectorAll('h1, h2, h3');
      const extracted: TocHeading[] = [];

      headingEls.forEach((el, idx) => {
        const text = (el.textContent || '').trim();
        if (!text || text.length < 2) return;
        const tag = el.tagName.toLowerCase();
        const level: 1 | 2 | 3 = tag === 'h1' ? 1 : tag === 'h2' ? 2 : 3;
        const id = slugifyHeading(text, idx);
        el.setAttribute('id', id);
        extracted.push({ id, text, level });
      });

      return {
        processedHtml: cleanBody.innerHTML,
        tocHeadings: extracted,
      };
    } catch {
      return {
        processedHtml: DOMPurify.sanitize(rawHtml, ARTICLE_SANITIZE_CONFIG),
        tocHeadings: [] as TocHeading[],
      };
    }
  }, [article.contentHtml]);

  // Report extracted headings upstream
  useEffect(() => {
    onTocExtracted(tocHeadings);
    if (tocHeadings.length > 0) {
      setActiveHeadingId(tocHeadings[0].id);
    } else {
      setActiveHeadingId('');
    }
  }, [tocHeadings, onTocExtracted]);

  // Sync hero image when article changes
  useEffect(() => {
    setHeroSrc(article.image);
    setIsHeroLoading(Boolean(article.image));
    setHeroFailed(false);
    setHeroRetriedProxy(false);

    if (heroImgRef.current && heroImgRef.current.complete) {
      if (heroImgRef.current.naturalWidth > 0) {
        setIsHeroLoading(false);
      } else {
        handleHeroError();
      }
    }
  }, [article.image]);

  // Track smooth spring scroll progress bar
  const { scrollYProgress } = useScroll();
  const scaleX = useSpring(scrollYProgress, {
    stiffness: 140,
    damping: 30,
    restDelta: 0.001,
  });

  // Restore reading position once when opening a previously saved article
  useEffect(() => {
    const articleKey = article.url || article.title;
    if (restoredKeyRef.current === articleKey) return;
    restoredKeyRef.current = articleKey;

    if (!initialScrollPercent || initialScrollPercent <= 2) return;
    const rafId = requestAnimationFrame(() => {
      const docHeight =
        document.documentElement.scrollHeight - document.documentElement.clientHeight;
      if (docHeight > 0) {
        const targetY = Math.round((Math.min(100, initialScrollPercent) / 100) * docHeight);
        window.scrollTo({ top: targetY, behavior: 'auto' });
      }
    });
    return () => cancelAnimationFrame(rafId);
  }, [article.url, article.title, initialScrollPercent, processedHtml]);

  // Track numeric scroll percentage and whether user scrolled past article title
  useEffect(() => {
    let rafId = 0;

    const updateScroll = () => {
      const scrollTop = window.scrollY || document.documentElement.scrollTop;
      const docHeight =
        document.documentElement.scrollHeight - document.documentElement.clientHeight;
      const percent =
        docHeight > 0 ? Math.min(100, Math.max(0, Math.round((scrollTop / docHeight) * 100))) : 0;

      const headerBottom = headerRef.current
        ? headerRef.current.getBoundingClientRect().bottom
        : 0;
      const passedHeader = headerBottom < 64;

      onScrollMetricsChange(percent, passedHeader);
    };

    const handleScroll = () => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(updateScroll);
    };

    updateScroll();
    window.addEventListener('scroll', handleScroll, { passive: true });
    window.addEventListener('resize', handleScroll, { passive: true });
    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener('scroll', handleScroll);
      window.removeEventListener('resize', handleScroll);
    };
  }, [onScrollMetricsChange, article.contentHtml]);

  // Track active heading for Table of Contents via IntersectionObserver
  useEffect(() => {
    if (!contentRef.current || tocHeadings.length === 0) return;

    const elements = tocHeadings
      .map((h) => document.getElementById(h.id))
      .filter((el): el is HTMLElement => Boolean(el));

    if (elements.length === 0) return;

    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((entry) => entry.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (visible.length > 0 && visible[0].target.id) {
          setActiveHeadingId(visible[0].target.id);
        }
      },
      {
        rootMargin: '-80px 0px -70% 0px',
        threshold: 0,
      }
    );

    elements.forEach((el) => observer.observe(el));
    return () => observer.disconnect();
  }, [tocHeadings, processedHtml]);

  // Handle hero image fallback to server proxy once, then hide gracefully
  const handleHeroError = () => {
    if (!heroRetriedProxy && article.image && !article.image.includes('/api/proxy-image')) {
      setHeroRetriedProxy(true);
      setHeroSrc(`/api/proxy-image?url=${encodeURIComponent(article.image)}`);
    } else {
      setIsHeroLoading(false);
      setHeroFailed(true);
    }
  };

  // Attach auto-proxy fallback to broken body images
  useEffect(() => {
    if (!contentRef.current) return;

    const images = contentRef.current.querySelectorAll<HTMLImageElement>('img');
    const cleanups: (() => void)[] = [];

    images.forEach((img) => {
      img.referrerPolicy = 'no-referrer';
      img.loading = 'lazy';

      const originalSrc = img.getAttribute('data-original-src') || img.src;

      const triggerProxyFallback = () => {
        const hasRetried = img.getAttribute('data-proxy-tried') === 'true';
        if (!hasRetried && originalSrc && !originalSrc.includes('/api/proxy-image')) {
          img.setAttribute('data-proxy-tried', 'true');
          img.setAttribute('data-original-src', originalSrc);
          img.src = `/api/proxy-image?url=${encodeURIComponent(originalSrc)}`;
        } else {
          img.style.display = 'none';
          const parentFigure = img.closest('figure');
          if (parentFigure) {
            parentFigure.style.display = 'none';
          }
        }
      };

      if (img.complete && (img.naturalWidth === 0 || !img.naturalHeight)) {
        triggerProxyFallback();
      }

      img.addEventListener('error', triggerProxyFallback);
      cleanups.push(() => img.removeEventListener('error', triggerProxyFallback));
    });

    return () => {
      cleanups.forEach((fn) => fn());
    };
  }, [processedHtml]);

  const handleJumpToHeading = (id: string, closeDrawerAfter = false) => {
    const target = document.getElementById(id);
    if (target) {
      target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      setActiveHeadingId(id);
    }
    if (closeDrawerAfter) {
      onCloseToc();
    }
  };

  const formattedDate = useMemo(() => {
    if (!article.publishedAt) return null;
    const d = new Date(article.publishedAt);
    if (Number.isNaN(d.getTime())) return null;
    return d.toLocaleDateString(undefined, {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    });
  }, [article.publishedAt]);

  const proseContainerStyle: React.CSSProperties = {
    maxWidth: LINE_WIDTH_MAP[preferences.lineWidth],
    fontSize: `${preferences.fontSize}px`,
    fontFamily: FONT_FAMILY_MAP[preferences.fontPreset],
    ['--reader-leading' as string]: LINE_SPACING_MAP[preferences.lineSpacing],
  };

  const showDesktopToc = isTocOpen && !isFocusMode && tocHeadings.length > 0;

  return (
    <>
      {/* Slim 2px Top Reading Progress Hairline */}
      <div
        role="progressbar"
        aria-label="Reading progress"
        className="no-print fixed top-0 left-0 right-0 z-[60] h-[2px] bg-hairline/40 pointer-events-none"
      >
        <motion.div
          style={{ scaleX }}
          className="h-full bg-accent origin-left"
        />
      </div>

      {/* Floating Exit Focus Mode Control */}
      {isFocusMode && (
        <div className="no-print fixed top-4 right-4 z-50">
          <Tooltip content="Exit focus mode" shortcut="Esc" side="bottom">
            <button
              type="button"
              onClick={onExitFocusMode}
              style={{ boxShadow: 'var(--shadow-subtle)' }}
              className="inline-flex items-center gap-2 h-9 px-3 rounded-lg bg-surface/90 backdrop-blur-md border border-hairline text-xs font-medium text-ink-secondary hover:text-ink transition-[opacity,color,transform] duration-200 opacity-75 hover:opacity-100 focus:opacity-100 active:scale-[0.97] cursor-pointer"
            >
              <Minimize2 size={13} />
              <span>Exit focus</span>
              <kbd className="hidden sm:inline font-mono text-[10px] text-ink-muted ml-0.5">
                Esc
              </kbd>
            </button>
          </Tooltip>
        </div>
      )}

      {/* Mobile & Tablet Slide-Over Table of Contents Drawer (< xl) */}
      {isTocOpen && !isFocusMode && tocHeadings.length > 0 && (
        <div className="no-print xl:hidden fixed inset-0 z-50 flex justify-end">
          <div
            onClick={onCloseToc}
            aria-hidden="true"
            className="fixed inset-0 bg-black/30 backdrop-blur-[1px]"
          />
          <aside
            role="dialog"
            aria-label="Table of contents"
            style={{ boxShadow: 'var(--shadow-popover)' }}
            className="relative z-10 w-80 max-w-[85vw] h-full bg-surface border-l border-hairline flex flex-col"
          >
            <div className="px-5 h-14 border-b border-hairline flex items-center justify-between">
              <span className="text-xs font-semibold text-ink">
                Contents ({tocHeadings.length})
              </span>
              <button
                type="button"
                onClick={onCloseToc}
                aria-label="Close table of contents"
                className="p-1.5 rounded-lg text-ink-muted hover:text-ink hover:bg-subtle transition-colors cursor-pointer"
              >
                <X size={16} />
              </button>
            </div>
            <nav className="flex-1 overflow-y-auto px-4 py-4 space-y-1">
              {tocHeadings.map((item) => {
                const isActive = activeHeadingId === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleJumpToHeading(item.id, true)}
                    className={`w-full text-left py-1.5 px-2.5 rounded-md text-xs leading-snug transition-colors cursor-pointer ${
                      item.level === 3 ? 'pl-6' : item.level === 2 ? 'pl-3.5' : 'pl-2.5'
                    } ${
                      isActive
                        ? 'bg-accent-soft text-accent font-medium'
                        : 'text-ink-secondary hover:text-ink hover:bg-subtle/60'
                    }`}
                  >
                    {item.text}
                  </button>
                );
              })}
            </nav>
          </aside>
        </div>
      )}

      {/* Main Reading Layout with Optional Desktop Margin TOC Rail */}
      <div className="max-w-7xl mx-auto px-5 sm:px-8 pt-10 pb-24 sm:pt-16 sm:pb-28">
        <div
          className={`flex justify-center items-start ${
            showDesktopToc ? 'xl:gap-12' : ''
          }`}
        >
          {/* Sticky Desktop Margin TOC Rail (xl+) */}
          {showDesktopToc && (
            <aside
              aria-label="Table of contents"
              className="no-print hidden xl:block w-56 shrink-0 sticky top-24 max-h-[calc(100vh-8rem)] overflow-y-auto pr-3"
            >
              <div className="text-xs font-medium text-ink-muted mb-3">On this page</div>
              <nav className="space-y-1 border-l border-hairline">
                {tocHeadings.map((item) => {
                  const isActive = activeHeadingId === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => handleJumpToHeading(item.id, false)}
                      className={`block w-full text-left py-1 text-xs leading-snug transition-colors cursor-pointer -ml-px border-l ${
                        item.level === 3
                          ? 'pl-5'
                          : item.level === 2
                          ? 'pl-3.5'
                          : 'pl-3'
                      } ${
                        isActive
                          ? 'border-accent text-accent font-medium'
                          : 'border-transparent text-ink-muted hover:text-ink hover:border-ink-muted'
                      }`}
                    >
                      <span className="line-clamp-2">{item.text}</span>
                    </button>
                  );
                })}
              </nav>
            </aside>
          )}

          {/* Centered Editorial Prose Column */}
          <article
            style={{ maxWidth: LINE_WIDTH_MAP[preferences.lineWidth] }}
            className="w-full min-w-0"
          >
            {/* Editorial Article Header */}
            <header ref={headerRef} className="mb-10 pb-8 border-b border-hairline">
              {/* Unboxed Metadata Line */}
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs sm:text-[13px] font-sans text-ink-muted mb-5">
                {article.sourceName && (
                  <span className="font-medium text-accent">{article.sourceName}</span>
                )}
                {article.sourceName && formattedDate && <span aria-hidden="true">·</span>}
                {formattedDate && <span>{formattedDate}</span>}
                {(article.sourceName || formattedDate) && article.readingTime && (
                  <span aria-hidden="true">·</span>
                )}
                {article.readingTime && (
                  <span className="tabular-nums">{article.readingTime} min read</span>
                )}
                {article.wordCount && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">
                      {article.wordCount.toLocaleString()} words
                    </span>
                  </>
                )}
              </div>

              {/* Balanced Editorial Headline */}
              <h1
                style={{ textWrap: 'balance' }}
                className="font-heading text-3xl sm:text-4xl md:text-[44px] font-medium leading-[1.15] tracking-tight text-ink mb-6"
              >
                {article.title}
              </h1>

              {/* Byline & Original Source Link */}
              <div className="flex flex-wrap items-center justify-between gap-4 text-sm font-sans">
                {article.author ? (
                  <p className="text-ink-secondary">
                    By <span className="font-medium text-ink">{article.author}</span>
                  </p>
                ) : (
                  <div />
                )}

                {article.url && (
                  <a
                    href={article.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="no-print inline-flex items-center gap-1.5 text-xs font-medium text-ink-secondary hover:text-accent transition-colors whitespace-nowrap"
                  >
                    <span>Original article</span>
                    <ExternalLink size={12} />
                  </a>
                )}
              </div>
            </header>

            {/* Hero Image (Zero-Broken-Image Resilient) */}
            {heroSrc && !heroFailed && (
              <figure className="mb-12 relative overflow-hidden rounded-xl border border-hairline bg-subtle">
                {isHeroLoading && (
                  <div className="w-full aspect-[16/9] bg-subtle" />
                )}
                <img
                  ref={heroImgRef}
                  src={heroSrc}
                  alt={article.title}
                  referrerPolicy="no-referrer"
                  loading="eager"
                  onLoad={() => setIsHeroLoading(false)}
                  onError={handleHeroError}
                  className={`w-full max-h-[65vh] object-cover transition-opacity duration-300 ${
                    isHeroLoading ? 'opacity-0 absolute inset-0' : 'opacity-100 block'
                  }`}
                />
              </figure>
            )}

            {/* Extracted Article Body */}
            {processedHtml ? (
              <div
                ref={contentRef}
                style={proseContainerStyle}
                className="reader-content"
                dangerouslySetInnerHTML={{ __html: processedHtml }}
              />
            ) : (
              <div className="rounded-xl border border-hairline bg-surface p-10 text-center text-sm text-ink-secondary">
                Content could not be cleanly extracted from this source.
              </div>
            )}

            {/* Quiet End-of-Article Footer */}
            <footer className="no-print mt-16 pt-8 border-t border-hairline flex flex-col sm:flex-row sm:items-center justify-between gap-4 text-xs font-sans">
              <button
                type="button"
                onClick={onBackToLibrary}
                className="inline-flex items-center gap-2 font-medium text-ink-secondary hover:text-ink transition-colors cursor-pointer self-start"
              >
                <ArrowLeft size={14} />
                <span>Back to Saved Library</span>
              </button>

              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={onCopyCleanText}
                  className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-hairline bg-surface text-ink-secondary hover:text-ink hover:bg-subtle/60 transition-colors cursor-pointer whitespace-nowrap"
                >
                  {actionFeedback === 'Copied clean text' ? (
                    <>
                      <Check size={13} className="text-accent" />
                      <span className="text-accent font-medium">Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy size={13} />
                      <span>Copy text</span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={onPrintArticle}
                  className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-hairline bg-surface text-ink-secondary hover:text-ink hover:bg-subtle/60 transition-colors cursor-pointer whitespace-nowrap"
                >
                  <Printer size={13} />
                  <span>Print</span>
                </button>

                {article.url && (
                  <a
                    href={article.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-hairline bg-surface text-ink-secondary hover:text-accent transition-colors whitespace-nowrap"
                  >
                    <span>Source</span>
                    <ExternalLink size={12} />
                  </a>
                )}
              </div>
            </footer>
          </article>
        </div>
      </div>
    </>
  );
}
