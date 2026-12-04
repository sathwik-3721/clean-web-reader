import React, { useState, useRef, useEffect, useCallback } from 'react';
import axios from 'axios';
import {
  ArticleData,
  AppError,
  LibraryViewMode,
  LoadingStageInfo,
  ReaderPreferences,
  SavedArticle,
  TocHeading,
} from './types';
import { HomeView } from './components/HomeView';
import { ReaderToolbar } from './components/ReaderToolbar';
import { ArticleReader } from './components/ArticleReader';
import { TooltipProvider } from './components/Tooltip';
import {
  getSavedArticles,
  initSavedArticlesStore,
  saveArticleToDb,
  deleteSavedArticleFromDb,
  restoreSavedArticleInDb,
  updateArticleScrollProgress,
  updateArticleFlagsInDb,
  clearAllSavedArticlesFromDb,
  normalizeUrlForCache,
  getReaderPreferences,
  saveReaderPreferences,
  getLibraryViewMode,
  saveLibraryViewMode,
} from './utils/storage';
import { downloadArticleMarkdown } from './utils/markdownExport';
import { updateFaviconForTheme } from './utils/favicon';

export default function App() {
  const [preferences, setPreferences] = useState<ReaderPreferences>(() =>
    getReaderPreferences()
  );
  const [libraryViewMode, setLibraryViewMode] = useState<LibraryViewMode>(() =>
    getLibraryViewMode()
  );

  const [status, setStatus] = useState<'idle' | 'loading' | 'success' | 'error'>('idle');
  const [loadingStage, setLoadingStage] = useState<LoadingStageInfo | null>(null);
  const [appError, setAppError] = useState<AppError | null>(null);
  const [article, setArticle] = useState<ArticleData | null>(null);
  const [isFromCache, setIsFromCache] = useState<boolean>(false);

  // Reader interactive session state
  const [isFocusMode, setIsFocusMode] = useState<boolean>(false);
  const [isTocOpen, setIsTocOpen] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1280 : false
  );
  const [tocCount, setTocCount] = useState<number>(0);
  const [scrollPercent, setScrollPercent] = useState<number>(0);
  const [initialScrollPercent, setInitialScrollPercent] = useState<number>(0);
  const [showCompactTitle, setShowCompactTitle] = useState<boolean>(false);
  const [actionFeedback, setActionFeedback] = useState<string | null>(null);
  const [undoItem, setUndoItem] = useState<SavedArticle | null>(null);
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );

  // Saved articles (migrated & persisted in IndexedDB with synchronous localStorage seed)
  const [savedArticles, setSavedArticles] = useState<SavedArticle[]>(() =>
    getSavedArticles()
  );

  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const feedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scrollSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const undoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeFetchControllerRef = useRef<AbortController | null>(null);
  const latestScrollRef = useRef<{ key: string; percent: number } | null>(null);

  // Track browser online / offline status
  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  // Sync theme to document root (`data-theme` and `.dark` class) and persist preferences
  useEffect(() => {
    const root = document.documentElement;
    root.setAttribute('data-theme', preferences.theme);
    if (preferences.theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    saveReaderPreferences(preferences);
    updateFaviconForTheme(preferences.theme);
  }, [preferences]);

  const handleUpdatePreferences = useCallback((partial: Partial<ReaderPreferences>) => {
    setPreferences((prev) => ({ ...prev, ...partial }));
  }, []);

  const handleChangeLibraryViewMode = useCallback((mode: LibraryViewMode) => {
    setLibraryViewMode(mode);
    saveLibraryViewMode(mode);
  }, []);

  const showTransientFeedback = useCallback((message: string) => {
    setActionFeedback(message);
    if (feedbackTimerRef.current) clearTimeout(feedbackTimerRef.current);
    feedbackTimerRef.current = setTimeout(() => {
      setActionFeedback(null);
    }, 2200);
  }, []);

  // Reader keyboard shortcuts: `F` Focus Mode, `T` Table of Contents, `Escape` Exit Focus Mode
  useEffect(() => {
    if (status !== 'success' || !article) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isTyping =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);

      if (e.key === 'Escape' && isFocusMode) {
        setIsFocusMode(false);
        return;
      }

      if (!isTyping && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const key = e.key.toLowerCase();
        if (key === 'f') {
          e.preventDefault();
          setIsFocusMode((prev) => !prev);
        } else if (key === 't' && tocCount > 0) {
          e.preventDefault();
          setIsTocOpen((prev) => !prev);
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [status, article, isFocusMode, tocCount]);

  const openArticleView = useCallback(
    (data: ArticleData, cached: boolean, resumeScroll = 0) => {
      setArticle(data);
      setIsFromCache(cached);
      setStatus('success');
      setAppError(null);
      setLoadingStage(null);
      setIsFocusMode(false);
      setScrollPercent(resumeScroll > 2 ? resumeScroll : 0);
      setInitialScrollPercent(resumeScroll > 2 ? resumeScroll : 0);
      setShowCompactTitle(false);
      latestScrollRef.current = null;
      if (resumeScroll <= 2) {
        window.scrollTo({ top: 0, behavior: 'auto' });
      }
    },
    []
  );

  const fetchArticle = useCallback(
    async (
      url: string,
      forceNetwork = false,
      knownSavedArticles?: SavedArticle[]
    ) => {
      if (activeFetchControllerRef.current) {
        activeFetchControllerRef.current.abort();
        activeFetchControllerRef.current = null;
      }

      const pool = knownSavedArticles ?? savedArticles;
      const normalizedInput = normalizeUrlForCache(url);
      const cachedItem = !forceNetwork
        ? pool.find(
            (item) => item.url && normalizeUrlForCache(item.url) === normalizedInput
          )
        : null;

      if (cachedItem) {
        void saveArticleToDb(cachedItem).then(setSavedArticles);
        openArticleView(cachedItem, true, cachedItem.lastScrollPercent ?? 0);
        return;
      }

      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        setIsFromCache(false);
        setLoadingStage(null);
        setStatus('error');
        setAppError({
          title: "You're currently offline",
          message:
            'No internet connection detected. Articles saved in your library remain available offline.',
          type: 'network_error',
          suggestion:
            'Open a saved article from your library below, or reconnect to extract a new URL.',
          url,
        });
        return;
      }

      const controller = new AbortController();
      activeFetchControllerRef.current = controller;

      setIsFromCache(false);
      setStatus('loading');
      setAppError(null);

      setLoadingStage({
        stage: 'fetching',
        step: 2,
        totalSteps: 4,
        label: 'Fetching article',
        description: 'Connecting to host server and downloading web page',
      });

      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => {
        setLoadingStage((prev) => {
          if (!prev || prev.stage !== 'fetching') return prev;
          return {
            ...prev,
            description:
              'Direct server slow or restricting bots; querying public web archive mirror',
          };
        });
      }, 2200);

      try {
        const response = await axios.post(
          '/api/fetch-article',
          {
            url,
            forceRefresh: forceNetwork,
          },
          { signal: controller.signal }
        );

        if (controller.signal.aborted) return;
        if (timerRef.current) clearTimeout(timerRef.current);

        setLoadingStage({
          stage: 'rendering',
          step: 4,
          totalSteps: 4,
          label: 'Preparing reading view',
          description: 'Formatting editorial typography and saving an offline copy',
        });

        const updatedList = await saveArticleToDb(response.data);
        if (controller.signal.aborted) return;
        setSavedArticles(updatedList);
        openArticleView(response.data, false, 0);
      } catch (error: any) {
        if (axios.isCancel(error) || controller.signal.aborted) {
          return;
        }
        if (timerRef.current) clearTimeout(timerRef.current);
        console.error('Fetch article error:', error);
        setStatus('error');
        setLoadingStage(null);

        if (error.response?.data) {
          const data = error.response.data;
          setAppError({
            title: data.error || 'Extraction Failed',
            message: data.message || data.error || 'Could not fetch this article.',
            type: data.errorType || 'unknown',
            suggestion: data.suggestion,
            status: error.response.status,
            url,
          });
        } else if (error.code === 'ECONNABORTED' || error.message?.includes('timeout')) {
          setAppError({
            title: 'Request Timed Out',
            message: 'The request took too long to complete. The server may be unreachable.',
            type: 'timeout',
            suggestion: 'Please verify the website is online and try again in a few moments.',
            url,
          });
        } else {
          setAppError({
            title: 'Network Connection Issue',
            message: error.message || 'Unable to connect to the article extractor.',
            type: 'network_error',
            suggestion: 'Check your internet connection or try a different article address.',
            url,
          });
        }
      }
    },
    [savedArticles, openArticleView]
  );

  // Initialize IndexedDB store once on mount and support ?url= deep-link / bookmarklet entry
  useEffect(() => {
    let active = true;
    initSavedArticlesStore().then((articles) => {
      if (!active) return;
      setSavedArticles(articles);

      const params = new URLSearchParams(window.location.search);
      const deepUrl = params.get('url')?.trim();
      if (deepUrl) {
        const cleanUrl = `${window.location.pathname}${window.location.hash}`;
        window.history.replaceState({}, '', cleanUrl);
        void fetchArticle(deepUrl, false, articles);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  const handleSelectRecentArticle = (saved: SavedArticle) => {
    void saveArticleToDb(saved).then(setSavedArticles);
    openArticleView(saved, true, saved.lastScrollPercent ?? 0);
  };

  const handleDeleteRecentArticle = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const removed = savedArticles.find((item) => item.id === id) || null;
    setSavedArticles((prev) => prev.filter((item) => item.id !== id));
    void deleteSavedArticleFromDb(id).then(setSavedArticles);

    if (removed) {
      setUndoItem(removed);
      if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
      undoTimerRef.current = setTimeout(() => {
        setUndoItem(null);
      }, 5500);
    }
  };

  const handleUndoDelete = useCallback(() => {
    if (!undoItem) return;
    if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
    const toRestore = undoItem;
    setUndoItem(null);
    void restoreSavedArticleInDb(toRestore).then((restoredList) => {
      if (restoredList.length > 0) setSavedArticles(restoredList);
    });
  }, [undoItem]);

  const handleClearAllRecent = () => {
    if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
    setUndoItem(null);
    setSavedArticles([]);
    void clearAllSavedArticlesFromDb();
  };

  const handleToggleFavoriteArticle = useCallback(
    (id: string, e: React.MouseEvent) => {
      e.stopPropagation();
      const target = savedArticles.find((item) => item.id === id);
      if (!target) return;
      const nextFavorite = !target.isFavorite;
      setSavedArticles((prev) =>
        prev.map((item) => (item.id === id ? { ...item, isFavorite: nextFavorite } : item))
      );
      void updateArticleFlagsInDb(id, { isFavorite: nextFavorite }).then((list) => {
        if (list.length > 0) setSavedArticles(list);
      });
    },
    [savedArticles]
  );

  const handleToggleArchiveArticle = useCallback(
    (id: string, e: React.MouseEvent) => {
      e.stopPropagation();
      const target = savedArticles.find((item) => item.id === id);
      if (!target) return;
      const nextArchived = !target.isArchived;
      setSavedArticles((prev) =>
        prev.map((item) => (item.id === id ? { ...item, isArchived: nextArchived } : item))
      );
      void updateArticleFlagsInDb(id, { isArchived: nextArchived }).then((list) => {
        if (list.length > 0) setSavedArticles(list);
      });
    },
    [savedArticles]
  );

  const closeReader = () => {
    if (activeFetchControllerRef.current) {
      activeFetchControllerRef.current.abort();
      activeFetchControllerRef.current = null;
    }
    if (timerRef.current) clearTimeout(timerRef.current);
    if (scrollSaveTimerRef.current) clearTimeout(scrollSaveTimerRef.current);
    if (latestScrollRef.current) {
      const { key, percent } = latestScrollRef.current;
      latestScrollRef.current = null;
      void updateArticleScrollProgress(key, percent).then((list) => {
        if (list.length > 0) setSavedArticles(list);
      });
    }
    setArticle(null);
    setIsFromCache(false);
    setIsFocusMode(false);
    setInitialScrollPercent(0);
    setStatus('idle');
    setAppError(null);
    setLoadingStage(null);
    window.scrollTo({ top: 0, behavior: 'auto' });
  };

  const clearError = () => {
    setAppError(null);
    setStatus('idle');
  };

  const handleTocExtracted = useCallback((headings: TocHeading[]) => {
    setTocCount(headings.length);
  }, []);

  const handleScrollMetricsChange = useCallback(
    (percent: number, passedHeader: boolean) => {
      setScrollPercent(percent);
      setShowCompactTitle(passedHeader);
      const activeKey = article?.url || article?.title;
      if (!activeKey) return;
      latestScrollRef.current = { key: activeKey, percent };
      if (scrollSaveTimerRef.current) clearTimeout(scrollSaveTimerRef.current);
      scrollSaveTimerRef.current = setTimeout(() => {
        void updateArticleScrollProgress(activeKey, percent).then((list) => {
          if (list.length > 0) setSavedArticles(list);
        });
      }, 800);
    },
    [article]
  );

  // Quick Reader Actions: Copy Clean Text, Download Markdown, Share, Print
  const handleDownloadMarkdown = useCallback(() => {
    if (!article) return;
    try {
      downloadArticleMarkdown(article);
      showTransientFeedback('Downloaded Markdown');
    } catch {
      showTransientFeedback('Unable to export Markdown');
    }
  }, [article, showTransientFeedback]);
  const handleCopyCleanText = useCallback(async () => {
    if (!article) return;
    try {
      const parser = new DOMParser();
      const doc = parser.parseFromString(article.contentHtml || '', 'text/html');
      const bodyText = (doc.body.innerText || doc.body.textContent || '')
        .replace(/\n{3,}/g, '\n\n')
        .trim();

      const headerLines = [
        article.title,
        article.author ? `By ${article.author}` : '',
        article.url || '',
      ]
        .filter(Boolean)
        .join('\n');

      const fullPlainText = `${headerLines}\n\n${bodyText}`;
      await navigator.clipboard.writeText(fullPlainText);
      showTransientFeedback('Copied clean text');
    } catch {
      showTransientFeedback('Unable to copy text');
    }
  }, [article, showTransientFeedback]);

  const handleShareArticle = useCallback(async () => {
    if (!article) return;
    const shareUrl = article.url || window.location.href;

    if (navigator.share) {
      try {
        await navigator.share({
          title: article.title,
          url: shareUrl,
        });
        showTransientFeedback('Shared article');
        return;
      } catch (err: any) {
        if (err?.name === 'AbortError') return;
      }
    }

    try {
      await navigator.clipboard.writeText(shareUrl);
      showTransientFeedback('Link copied');
    } catch {
      showTransientFeedback('Unable to share link');
    }
  }, [article, showTransientFeedback]);

  const handlePrintArticle = useCallback(() => {
    window.print();
  }, []);

  return (
    <TooltipProvider>
      <div className="min-h-screen bg-canvas text-ink transition-colors duration-200">
      {status === 'success' && article ? (
        <>
          <ReaderToolbar
            articleTitle={article.title}
            articleUrl={article.url}
            preferences={preferences}
            onUpdatePreferences={handleUpdatePreferences}
            onClose={closeReader}
            isFromCache={isFromCache}
            onRefresh={article.url ? () => fetchArticle(article.url!, true) : undefined}
            isFocusMode={isFocusMode}
            onToggleFocusMode={() => setIsFocusMode((prev) => !prev)}
            isTocOpen={isTocOpen}
            onToggleToc={() => setIsTocOpen((prev) => !prev)}
            tocCount={tocCount}
            scrollPercent={scrollPercent}
            showCompactTitle={showCompactTitle}
            onCopyCleanText={handleCopyCleanText}
            onDownloadMarkdown={handleDownloadMarkdown}
            onShareArticle={handleShareArticle}
            onPrintArticle={handlePrintArticle}
            actionFeedback={actionFeedback}
          />
          <ArticleReader
            article={article}
            initialScrollPercent={initialScrollPercent}
            preferences={preferences}
            isFocusMode={isFocusMode}
            onExitFocusMode={() => setIsFocusMode(false)}
            isTocOpen={isTocOpen}
            onCloseToc={() => setIsTocOpen(false)}
            onTocExtracted={handleTocExtracted}
            onScrollMetricsChange={handleScrollMetricsChange}
            onBackToLibrary={closeReader}
            onCopyCleanText={handleCopyCleanText}
            onPrintArticle={handlePrintArticle}
            actionFeedback={actionFeedback}
          />
        </>
      ) : (
        <HomeView
          onSubmit={fetchArticle}
          isLoading={status === 'loading'}
          loadingStage={loadingStage}
          error={appError}
          onClearError={clearError}
          recentArticles={savedArticles}
          onSelectRecentArticle={handleSelectRecentArticle}
          onDeleteRecentArticle={handleDeleteRecentArticle}
          onToggleFavoriteRecentArticle={handleToggleFavoriteArticle}
          onToggleArchiveRecentArticle={handleToggleArchiveArticle}
          onClearAllRecent={handleClearAllRecent}
          isOnline={isOnline}
          preferences={preferences}
          onUpdatePreferences={handleUpdatePreferences}
          libraryViewMode={libraryViewMode}
          onChangeLibraryViewMode={handleChangeLibraryViewMode}
          undoTitle={undoItem?.title ?? null}
          onUndoDelete={handleUndoDelete}
        />
      )}
      </div>
    </TooltipProvider>
  );
}
