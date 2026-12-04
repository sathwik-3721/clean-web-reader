import React, { useMemo, useState } from 'react';
import {
  Search,
  LayoutGrid,
  List,
  Trash2,
  ArrowUpRight,
  X,
  BookOpen,
  Star,
  Archive,
  ArchiveRestore,
  ArrowUpDown,
} from 'lucide-react';
import {
  LibraryFilterTab,
  LibrarySortOption,
  LibraryViewMode,
  SavedArticle,
} from '../types';
import { extractPlainTextFromHtml } from '../utils/storage';

interface SavedLibraryProps {
  articles: SavedArticle[];
  viewMode: LibraryViewMode;
  onChangeViewMode: (mode: LibraryViewMode) => void;
  onSelectArticle: (article: SavedArticle) => void;
  onDeleteArticle: (id: string, e: React.MouseEvent) => void;
  onToggleFavorite: (id: string, e: React.MouseEvent) => void;
  onToggleArchive: (id: string, e: React.MouseEvent) => void;
  onClearAll: () => void;
  undoTitle?: string | null;
  onUndoDelete?: () => void;
}

function formatRelativeTime(timestamp: number): string {
  const elapsed = Math.floor((Date.now() - timestamp) / 1000);
  if (elapsed < 60) return 'Just now';
  const minutes = Math.floor(elapsed / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(timestamp).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
  });
}

function extractSourceLabel(article: SavedArticle): string {
  if (article.sourceName && article.sourceName.trim()) {
    return article.sourceName.trim();
  }
  if (article.url) {
    try {
      return new URL(article.url).hostname.replace(/^www\./, '');
    } catch {
      return 'Web Article';
    }
  }
  return 'Web Article';
}

export function SavedLibrary({
  articles,
  viewMode,
  onChangeViewMode,
  onSelectArticle,
  onDeleteArticle,
  onToggleFavorite,
  onToggleArchive,
  onClearAll,
  undoTitle,
  onUndoDelete,
}: SavedLibraryProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedSource, setSelectedSource] = useState<string>('all');
  const [filterTab, setFilterTab] = useState<LibraryFilterTab>('queue');
  const [sortBy, setSortBy] = useState<LibrarySortOption>('newest');
  const [confirmClear, setConfirmClear] = useState(false);
  const [proxiedImages, setProxiedImages] = useState<Record<string, boolean>>({});
  const [brokenImages, setBrokenImages] = useState<Record<string, boolean>>({});

  const collectionCounts = useMemo(() => {
    let queue = 0;
    let favorites = 0;
    let archived = 0;
    articles.forEach((item) => {
      if (item.isFavorite) favorites++;
      if (item.isArchived) archived++;
      else queue++;
    });
    return { queue, favorites, archived };
  }, [articles]);

  const tabArticles = useMemo(() => {
    if (filterTab === 'favorites') {
      return articles.filter((item) => Boolean(item.isFavorite));
    }
    if (filterTab === 'archived') {
      return articles.filter((item) => Boolean(item.isArchived));
    }
    return articles.filter((item) => !item.isArchived);
  }, [articles, filterTab]);

  // Build unique list of publications for source filtering within active collection tab
  const uniqueSources = useMemo(() => {
    const counts = new Map<string, number>();
    tabArticles.forEach((item) => {
      const source = extractSourceLabel(item);
      counts.set(source, (counts.get(source) || 0) + 1);
    });
    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([name]) => name);
  }, [tabArticles]);

  // Reset source filter if the selected source was removed
  const activeSource =
    selectedSource === 'all' || uniqueSources.includes(selectedSource)
      ? selectedSource
      : 'all';

  const filteredArticles = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const matched = tabArticles.filter((item) => {
      const source = extractSourceLabel(item);
      if (activeSource !== 'all' && source !== activeSource) {
        return false;
      }
      if (!q) return true;
      const bodyText = item.plainText ?? extractPlainTextFromHtml(item.contentHtml);
      return (
        item.title.toLowerCase().includes(q) ||
        (item.author && item.author.toLowerCase().includes(q)) ||
        source.toLowerCase().includes(q) ||
        (item.url && item.url.toLowerCase().includes(q)) ||
        bodyText.toLowerCase().includes(q)
      );
    });

    return [...matched].sort((a, b) => {
      if (sortBy === 'shortest') {
        const timeA = a.readingTime ?? Number.MAX_SAFE_INTEGER;
        const timeB = b.readingTime ?? Number.MAX_SAFE_INTEGER;
        if (timeA !== timeB) return timeA - timeB;
        const wordsA = a.wordCount ?? Number.MAX_SAFE_INTEGER;
        const wordsB = b.wordCount ?? Number.MAX_SAFE_INTEGER;
        if (wordsA !== wordsB) return wordsA - wordsB;
      } else if (sortBy === 'title') {
        return a.title.localeCompare(b.title, undefined, { sensitivity: 'base' });
      }
      return (b.savedAt || 0) - (a.savedAt || 0);
    });
  }, [tabArticles, searchQuery, activeSource, sortBy]);

  const handleImageError = (id: string, imageUrl: string) => {
    if (!proxiedImages[id] && imageUrl && !imageUrl.includes('/api/proxy-image')) {
      setProxiedImages((prev) => ({ ...prev, [id]: true }));
    } else {
      setBrokenImages((prev) => ({ ...prev, [id]: true }));
    }
  };

  if (!articles || articles.length === 0) {
    return (
      <section id="library" className="w-full pt-12 border-t border-hairline">
        <div className="flex items-baseline justify-between mb-6">
          <h2 className="font-heading text-2xl font-medium text-ink">
            Saved Library
          </h2>
          <span className="text-xs text-ink-muted tabular-nums">0 articles offline</span>
        </div>
        <div className="rounded-xl border border-hairline bg-surface px-6 py-10 text-center">
          <div className="inline-flex items-center justify-center w-10 h-10 rounded-lg bg-subtle text-ink-secondary mb-3">
            <BookOpen size={16} strokeWidth={1.5} />
          </div>
          <p className="text-sm font-medium text-ink mb-1">Your offline reading shelf is empty</p>
          <p className="text-sm text-ink-secondary max-w-md mx-auto">
            Every article you extract is automatically saved locally so you can revisit and search it instantaneously without re-fetching.
          </p>
        </div>
        {undoTitle && onUndoDelete && (
          <div className="mt-4 flex items-center justify-between gap-3 rounded-xl border border-hairline bg-surface px-4 py-3 text-xs">
            <span className="text-ink-secondary truncate">
              Removed <strong className="font-medium text-ink">{undoTitle}</strong>
            </span>
            <button
              type="button"
              onClick={onUndoDelete}
              className="font-medium text-accent hover:underline whitespace-nowrap shrink-0 cursor-pointer"
            >
              Undo
            </button>
          </div>
        )}
      </section>
    );
  }

  return (
    <section id="library" className="w-full pt-12 border-t border-hairline">
      {/* Header Row */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 mb-6">
        <div>
          <div className="flex items-baseline gap-3">
            <h2 className="font-heading text-2xl font-medium text-ink">
              Saved Library
            </h2>
            <span className="text-xs text-ink-muted tabular-nums">
              {filteredArticles.length === articles.length
                ? `${articles.length} ${articles.length === 1 ? 'article' : 'articles'} offline`
                : `${filteredArticles.length} of ${articles.length} shown`}
            </span>
          </div>
        </div>

        {/* Controls: Search + View Mode + Safe Clear */}
        <div className="flex flex-wrap items-center gap-2">
          {/* Search Input */}
          <div className="relative flex-1 sm:flex-initial sm:w-60">
            <Search
              size={14}
              strokeWidth={1.5}
              className="absolute left-3 top-1/2 -translate-y-1/2 text-ink-muted pointer-events-none"
            />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search titles & full text"
              aria-label="Search saved articles"
              className="w-full h-9 pl-8 pr-7 text-xs rounded-lg bg-surface border border-hairline text-ink placeholder:text-ink-muted focus:border-accent focus:outline-none transition-colors"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="Clear search"
                className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-ink-muted hover:text-ink cursor-pointer"
              >
                <X size={14} strokeWidth={1.5} />
              </button>
            )}
          </div>

          {/* Sort Selector */}
          <div className="relative inline-flex items-center">
            <ArrowUpDown
              size={13}
              strokeWidth={1.5}
              className="absolute left-2.5 text-ink-muted pointer-events-none"
            />
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as LibrarySortOption)}
              aria-label="Sort saved articles"
              className="h-9 pl-7 pr-6 text-xs font-medium rounded-lg bg-surface border border-hairline text-ink focus:border-accent focus:outline-none transition-colors cursor-pointer appearance-none"
            >
              <option value="newest">Newest</option>
              <option value="shortest">Shortest read</option>
              <option value="title">Title A–Z</option>
            </select>
          </div>

          {/* Grid / List Segmented Toggle */}
          <div
            role="group"
            aria-label="Library layout"
            className="inline-flex items-center p-0.5 rounded-lg bg-subtle border border-hairline"
          >
            <button
              type="button"
              onClick={() => onChangeViewMode('grid')}
              aria-label="Grid view"
              aria-pressed={viewMode === 'grid'}
              className={`h-8 px-3 inline-flex items-center gap-2 rounded-md text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                viewMode === 'grid'
                  ? 'bg-surface text-ink shadow-2xs'
                  : 'text-ink-secondary hover:text-ink'
              }`}
            >
              <LayoutGrid size={14} strokeWidth={1.5} />
              <span className="hidden md:inline">Grid</span>
            </button>
            <button
              type="button"
              onClick={() => onChangeViewMode('list')}
              aria-label="List view"
              aria-pressed={viewMode === 'list'}
              className={`h-8 px-3 inline-flex items-center gap-2 rounded-md text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                viewMode === 'list'
                  ? 'bg-surface text-ink shadow-2xs'
                  : 'text-ink-secondary hover:text-ink'
              }`}
            >
              <List size={14} strokeWidth={1.5} />
              <span className="hidden md:inline">List</span>
            </button>
          </div>

          {/* Safe Two-Step Clear History */}
          {confirmClear ? (
            <div className="inline-flex items-center gap-2 h-9 px-3 rounded-lg border border-[color:var(--status-danger-border)] bg-[color:var(--status-danger-bg)] text-xs">
              <span className="text-[color:var(--status-danger)] font-medium whitespace-nowrap">
                Clear all?
              </span>
              <button
                type="button"
                onClick={() => {
                  onClearAll();
                  setConfirmClear(false);
                }}
                className="px-2 py-1 rounded font-medium text-[color:var(--status-danger)] hover:underline cursor-pointer whitespace-nowrap"
              >
                Confirm
              </button>
              <button
                type="button"
                onClick={() => setConfirmClear(false)}
                className="px-2 py-1 rounded text-ink-secondary hover:text-ink cursor-pointer whitespace-nowrap"
              >
                Cancel
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmClear(true)}
              className="h-9 px-3 inline-flex items-center gap-2 rounded-lg border border-transparent text-xs font-medium text-ink-muted hover:text-[color:var(--status-danger)] hover:bg-subtle transition-colors cursor-pointer whitespace-nowrap"
              title="Clear all saved articles"
            >
              <Trash2 size={14} strokeWidth={1.5} />
              <span className="hidden sm:inline">Clear</span>
            </button>
          )}
        </div>
      </div>

      {/* Library Collection Triage Tabs: Queue / Favorites / Archived */}
      <div
        role="tablist"
        aria-label="Library collections"
        className="flex items-center gap-1.5 overflow-x-auto pb-1 mb-3"
      >
        {(
          [
            { id: 'queue', label: 'Queue', count: collectionCounts.queue },
            { id: 'favorites', label: 'Favorites', count: collectionCounts.favorites },
            { id: 'archived', label: 'Archived', count: collectionCounts.archived },
          ] as const
        ).map((tab) => {
          const active = filterTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setFilterTab(tab.id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer inline-flex items-center gap-1.5 ${
                active
                  ? 'bg-accent text-accent-contrast'
                  : 'bg-subtle text-ink-secondary hover:text-ink'
              }`}
            >
              <span>{tab.label}</span>
              <span
                className={`tabular-nums text-[11px] ${
                  active ? 'text-accent-contrast/80' : 'text-ink-muted'
                }`}
              >
                {tab.count}
              </span>
            </button>
          );
        })}
      </div>

      {/* Interactive Publication Source Filter Tabs */}
      {uniqueSources.length > 1 && (
        <div
          role="tablist"
          aria-label="Filter by source"
          className="flex items-center gap-1.5 overflow-x-auto pb-1 mb-5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeSource === 'all'}
            onClick={() => setSelectedSource('all')}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeSource === 'all'
                ? 'bg-ink text-canvas'
                : 'bg-subtle text-ink-secondary hover:text-ink'
            }`}
          >
            All Sources
          </button>
          {uniqueSources.map((source) => {
            const active = activeSource === source;
            return (
              <button
                key={source}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setSelectedSource(source)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  active
                    ? 'bg-ink text-canvas'
                    : 'bg-subtle text-ink-secondary hover:text-ink'
                }`}
              >
                {source}
              </button>
            );
          })}
        </div>
      )}

      {/* Filtered Empty State */}
      {filteredArticles.length === 0 ? (
        <div className="rounded-xl border border-hairline bg-surface px-6 py-10 text-center">
          <p className="text-sm font-medium text-ink mb-1">
            {filterTab === 'favorites' && !searchQuery && activeSource === 'all'
              ? 'No favorited articles yet'
              : filterTab === 'archived' && !searchQuery && activeSource === 'all'
              ? 'No archived articles'
              : 'No matching articles found'}
          </p>
          <p className="text-xs text-ink-secondary mb-4">
            {filterTab === 'favorites' && !searchQuery && activeSource === 'all'
              ? 'Star any saved article card to keep quick access here.'
              : filterTab === 'archived' && !searchQuery && activeSource === 'all'
              ? 'Archived articles move out of your main queue while remaining searchable offline.'
              : 'Try another keyword or clear your active filters.'}
          </p>
          <button
            type="button"
            onClick={() => {
              setSearchQuery('');
              setSelectedSource('all');
              setFilterTab('queue');
            }}
            className="px-4 py-2 rounded-lg text-xs font-medium bg-subtle text-ink hover:bg-hairline transition-colors cursor-pointer"
          >
            {filterTab === 'queue' ? 'Reset filters' : 'Back to Queue'}
          </button>
        </div>
      ) : viewMode === 'grid' ? (
        /* GRID VIEW */
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          {filteredArticles.map((item) => {
            const source = extractSourceLabel(item);
            const hasImage = Boolean(item.image) && !brokenImages[item.id];

            return (
              <div
                key={item.id}
                onClick={() => onSelectArticle(item)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelectArticle(item);
                  }
                }}
                role="button"
                tabIndex={0}
                className="group flex flex-col justify-between rounded-xl bg-surface border border-hairline hover:border-ink-muted/60 transition-colors duration-150 cursor-pointer overflow-hidden text-left"
              >
                <div>
                  {/* Optional Clean Cover Strip */}
                  {hasImage && (
                    <div className="aspect-[16/9] w-full bg-subtle overflow-hidden border-b border-hairline">
                      <img
                        src={
                          proxiedImages[item.id]
                            ? `/api/proxy-image?url=${encodeURIComponent(item.image)}`
                            : item.image
                        }
                        alt=""
                        referrerPolicy="no-referrer"
                        loading="lazy"
                        onError={() => handleImageError(item.id, item.image)}
                        className="w-full h-full object-cover"
                      />
                    </div>
                  )}

                  <div className="p-5">
                    {/* Unboxed Metadata Line */}
                    <div className="flex items-center gap-2 text-xs text-ink-muted mb-2 truncate">
                      <span className="font-medium text-accent truncate">{source}</span>
                      <span aria-hidden="true">·</span>
                      <span className="shrink-0 tabular-nums">
                        {formatRelativeTime(item.savedAt)}
                      </span>
                    </div>

                    {/* Title */}
                    <h3 className="font-heading font-medium text-[17px] leading-snug text-ink group-hover:text-accent transition-colors line-clamp-2 mb-2">
                      {item.title}
                    </h3>

                    {/* Author */}
                    {item.author && (
                      <p className="text-xs text-ink-secondary line-clamp-1">
                        By {item.author}
                      </p>
                    )}
                  </div>
                </div>

                {/* Footer Row */}
                <div className="px-5 py-3 border-t border-hairline/70 flex items-center justify-between gap-2 text-xs text-ink-muted">
                  <div className="flex items-center gap-2 tabular-nums truncate">
                    {item.readingTime && <span>{item.readingTime} min read</span>}
                    {item.readingTime && item.wordCount && <span aria-hidden="true">·</span>}
                    {item.wordCount && <span>{item.wordCount.toLocaleString()} words</span>}
                    {typeof item.lastScrollPercent === 'number' &&
                      item.lastScrollPercent > 2 &&
                      item.lastScrollPercent < 98 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-accent">{item.lastScrollPercent}% read</span>
                        </>
                      )}
                  </div>

                  <div className="flex items-center gap-0.5 shrink-0">
                    <button
                      type="button"
                      onClick={(e) => onToggleFavorite(item.id, e)}
                      aria-label={item.isFavorite ? `Unfavorite ${item.title}` : `Favorite ${item.title}`}
                      aria-pressed={Boolean(item.isFavorite)}
                      title={item.isFavorite ? 'Remove from favorites' : 'Add to favorites'}
                      className={`p-1.5 rounded-md transition-[opacity,color,background-color] hover:bg-subtle cursor-pointer ${
                        item.isFavorite
                          ? 'text-accent opacity-100'
                          : 'text-ink-muted opacity-0 group-hover:opacity-100 focus:opacity-100 hover:text-accent'
                      }`}
                    >
                      <Star
                        size={14}
                        strokeWidth={1.5}
                        fill={item.isFavorite ? 'currentColor' : 'none'}
                      />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => onToggleArchive(item.id, e)}
                      aria-label={item.isArchived ? `Unarchive ${item.title}` : `Archive ${item.title}`}
                      title={item.isArchived ? 'Move back to queue' : 'Archive article'}
                      className="p-1.5 rounded-md text-ink-muted opacity-0 group-hover:opacity-100 focus:opacity-100 hover:text-ink hover:bg-subtle transition-[opacity,color,background-color] cursor-pointer"
                    >
                      {item.isArchived ? (
                        <ArchiveRestore size={14} strokeWidth={1.5} />
                      ) : (
                        <Archive size={14} strokeWidth={1.5} />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={(e) => onDeleteArticle(item.id, e)}
                      aria-label={`Remove ${item.title} from library`}
                      title="Remove from library"
                      className="p-1.5 rounded-md text-ink-muted opacity-0 group-hover:opacity-100 focus:opacity-100 hover:text-[color:var(--status-danger)] hover:bg-subtle transition-[opacity,color,background-color] cursor-pointer"
                    >
                      <Trash2 size={14} strokeWidth={1.5} />
                    </button>
                    <span
                      aria-hidden="true"
                      className="p-1 text-ink-muted group-hover:text-accent transition-colors"
                    >
                      <ArrowUpRight size={16} strokeWidth={1.5} />
                    </span>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        /* LIST VIEW */
        <div className="rounded-xl bg-surface border border-hairline divide-y divide-hairline overflow-hidden">
          {filteredArticles.map((item) => {
            const source = extractSourceLabel(item);
            return (
              <div
                key={item.id}
                onClick={() => onSelectArticle(item)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelectArticle(item);
                  }
                }}
                role="button"
                tabIndex={0}
                className="group flex items-center justify-between gap-4 px-5 py-4 hover:bg-subtle/50 transition-colors duration-150 cursor-pointer text-left"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-ink-muted mb-1">
                    <span className="font-medium text-accent">{source}</span>
                    {item.author && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="truncate max-w-[200px]">{item.author}</span>
                      </>
                    )}
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">{formatRelativeTime(item.savedAt)}</span>
                  </div>
                  <h3 className="font-heading font-medium text-base text-ink group-hover:text-accent transition-colors truncate">
                    {item.title}
                  </h3>
                </div>

                <div className="flex items-center gap-3 shrink-0">
                  <div className="hidden sm:flex items-center gap-2 text-xs text-ink-muted tabular-nums">
                    {typeof item.lastScrollPercent === 'number' &&
                      item.lastScrollPercent > 2 &&
                      item.lastScrollPercent < 98 && (
                        <>
                          <span className="text-accent">{item.lastScrollPercent}% read</span>
                          <span aria-hidden="true">·</span>
                        </>
                      )}
                    {item.readingTime && <span>{item.readingTime} min</span>}
                    {item.readingTime && item.wordCount && <span aria-hidden="true">·</span>}
                    {item.wordCount && <span>{item.wordCount.toLocaleString()} words</span>}
                  </div>
                  <button
                    type="button"
                    onClick={(e) => onToggleFavorite(item.id, e)}
                    aria-label={item.isFavorite ? `Unfavorite ${item.title}` : `Favorite ${item.title}`}
                    aria-pressed={Boolean(item.isFavorite)}
                    title={item.isFavorite ? 'Remove from favorites' : 'Add to favorites'}
                    className={`p-1.5 rounded-md transition-[opacity,color,background-color] hover:bg-subtle cursor-pointer ${
                      item.isFavorite
                        ? 'text-accent opacity-100'
                        : 'text-ink-muted opacity-0 group-hover:opacity-100 focus:opacity-100 hover:text-accent'
                    }`}
                  >
                    <Star
                      size={14}
                      strokeWidth={1.5}
                      fill={item.isFavorite ? 'currentColor' : 'none'}
                    />
                  </button>
                  <button
                    type="button"
                    onClick={(e) => onToggleArchive(item.id, e)}
                    aria-label={item.isArchived ? `Unarchive ${item.title}` : `Archive ${item.title}`}
                    title={item.isArchived ? 'Move back to queue' : 'Archive article'}
                    className="p-1.5 rounded-md text-ink-muted opacity-0 group-hover:opacity-100 focus:opacity-100 hover:text-ink hover:bg-subtle transition-[opacity,color,background-color] cursor-pointer"
                  >
                    {item.isArchived ? (
                      <ArchiveRestore size={14} strokeWidth={1.5} />
                    ) : (
                      <Archive size={14} strokeWidth={1.5} />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={(e) => onDeleteArticle(item.id, e)}
                    aria-label={`Remove ${item.title} from library`}
                    title="Remove from library"
                    className="p-1.5 rounded-md text-ink-muted opacity-0 group-hover:opacity-100 focus:opacity-100 hover:text-[color:var(--status-danger)] hover:bg-subtle transition-[opacity,color,background-color] cursor-pointer"
                  >
                    <Trash2 size={14} strokeWidth={1.5} />
                  </button>
                  <ArrowUpRight
                    size={16}
                    strokeWidth={1.5}
                    className="text-ink-muted group-hover:text-accent transition-colors"
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}

      {undoTitle && onUndoDelete && (
        <div
          style={{ boxShadow: 'var(--shadow-popover)' }}
          className="fixed bottom-5 right-5 z-50 max-w-sm flex items-center gap-3 rounded-xl border border-hairline bg-surface px-4 py-3 text-xs"
        >
          <span className="text-ink-secondary truncate">
            Removed <strong className="font-medium text-ink">{undoTitle}</strong>
          </span>
          <button
            type="button"
            onClick={onUndoDelete}
            className="font-medium text-accent hover:underline whitespace-nowrap shrink-0 cursor-pointer"
          >
            Undo
          </button>
        </div>
      )}
    </section>
  );
}
