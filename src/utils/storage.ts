import { ArticleData, LibraryViewMode, ReaderPreferences, SavedArticle } from "../types";

const STORAGE_KEY = "clean_web_reader_saved_articles_v1";
const PREFS_STORAGE_KEY = "read_in_peace_preferences_v1";
const VIEW_MODE_KEY = "read_in_peace_library_view_v1";
const MAX_SAVED_ARTICLES = 25;

export const DEFAULT_READER_PREFERENCES: ReaderPreferences = {
  theme: "light",
  fontPreset: "serif",
  fontSize: 18,
  lineWidth: "standard",
  lineSpacing: "balanced",
};

/**
 * Retrieve saved reader preferences (theme, typography, layout comfort).
 */
export function getReaderPreferences(): ReaderPreferences {
  if (typeof window === "undefined" || !window.localStorage) {
    return DEFAULT_READER_PREFERENCES;
  }

  try {
    const raw = window.localStorage.getItem(PREFS_STORAGE_KEY);
    if (!raw) return DEFAULT_READER_PREFERENCES;
    const parsed = JSON.parse(raw);

    const theme =
      parsed?.theme === "light" || parsed?.theme === "paper" || parsed?.theme === "dark"
        ? parsed.theme
        : DEFAULT_READER_PREFERENCES.theme;

    const fontPreset =
      parsed?.fontPreset === "serif" || parsed?.fontPreset === "sans" || parsed?.fontPreset === "mono"
        ? parsed.fontPreset
        : DEFAULT_READER_PREFERENCES.fontPreset;

    const fontSize =
      typeof parsed?.fontSize === "number" && parsed.fontSize >= 14 && parsed.fontSize <= 26
        ? parsed.fontSize
        : DEFAULT_READER_PREFERENCES.fontSize;

    const lineWidth =
      parsed?.lineWidth === "compact" || parsed?.lineWidth === "standard" || parsed?.lineWidth === "wide"
        ? parsed.lineWidth
        : DEFAULT_READER_PREFERENCES.lineWidth;

    const lineSpacing =
      parsed?.lineSpacing === "tight" || parsed?.lineSpacing === "balanced" || parsed?.lineSpacing === "relaxed"
        ? parsed.lineSpacing
        : DEFAULT_READER_PREFERENCES.lineSpacing;

    return { theme, fontPreset, fontSize, lineWidth, lineSpacing };
  } catch {
    return DEFAULT_READER_PREFERENCES;
  }
}

/**
 * Persist reader preferences to localStorage.
 */
export function saveReaderPreferences(prefs: ReaderPreferences): void {
  if (typeof window === "undefined" || !window.localStorage) return;
  try {
    window.localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch (err) {
    console.warn("[Storage] Failed to save reader preferences:", err);
  }
}

/**
 * Retrieve saved library layout mode (grid or list).
 */
export function getLibraryViewMode(): LibraryViewMode {
  if (typeof window === "undefined" || !window.localStorage) return "grid";
  try {
    const raw = window.localStorage.getItem(VIEW_MODE_KEY);
    return raw === "list" ? "list" : "grid";
  } catch {
    return "grid";
  }
}

/**
 * Persist library layout mode.
 */
export function saveLibraryViewMode(mode: LibraryViewMode): void {
  if (typeof window === "undefined" || !window.localStorage) return;
  try {
    window.localStorage.setItem(VIEW_MODE_KEY, mode);
  } catch (err) {
    console.warn("[Storage] Failed to save library view mode:", err);
  }
}

/**
 * Normalizes a URL for comparison (removes trailing slashes, fragments, and common query trackers).
 */
export function normalizeUrlForCache(rawUrl?: string): string {
  if (!rawUrl || typeof rawUrl !== "string") return "";
  try {
    const parsed = new URL(rawUrl);
    const params = new URLSearchParams(parsed.search);
    const trackingParams = [
      "utm_source", "utm_medium", "utm_campaign", "utm_term",
      "utm_content", "ref", "source", "gi", "sk"
    ];
    trackingParams.forEach((p) => params.delete(p));

    const cleanSearch = params.toString() ? `?${params.toString()}` : "";
    let cleanPath = parsed.pathname.replace(/\/+$/, "");
    if (!cleanPath) cleanPath = "/";

    return `${parsed.protocol}//${parsed.host}${cleanPath}${cleanSearch}`.toLowerCase();
  } catch {
    return rawUrl.trim().replace(/\/+$/, "").toLowerCase();
  }
}

/**
 * Retrieve all saved articles from localStorage.
 */
export function getSavedArticles(): SavedArticle[] {
  if (typeof window === "undefined" || !window.localStorage) {
    return [];
  }

  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is SavedArticle => {
      return Boolean(item && typeof item === "object" && item.title && item.contentHtml);
    });
  } catch (err) {
    console.warn("[Storage] Failed to read articles from localStorage:", err);
    return [];
  }
}

/**
 * Save or update an article in localStorage.
 * Automatically places the most recently saved article at index 0.
 */
export function saveArticleToStorage(article: ArticleData): SavedArticle {
  const currentList = getSavedArticles();
  const normalizedNew = normalizeUrlForCache(article.url);
  const id = article.url ? normalizedNew : `art_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

  const savedItem: SavedArticle = {
    ...article,
    id,
    savedAt: Date.now()
  };

  const remaining = currentList.filter((item) => {
    if (article.url && item.url) {
      return normalizeUrlForCache(item.url) !== normalizedNew;
    }
    return item.id !== id && item.title !== article.title;
  });

  let updatedList = [savedItem, ...remaining].slice(0, MAX_SAVED_ARTICLES);

  let attempts = 0;
  while (attempts < 5 && updatedList.length > 0) {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(updatedList));
      break;
    } catch (quotaErr) {
      console.warn("[Storage] Storage quota reached, trimming oldest entry...", quotaErr);
      updatedList.pop();
      attempts++;
    }
  }

  return savedItem;
}

/**
 * Find a previously saved article by its URL.
 */
export function findSavedArticleByUrl(url: string): SavedArticle | null {
  if (!url) return null;
  const list = getSavedArticles();
  const target = normalizeUrlForCache(url);
  return list.find((item) => item.url && normalizeUrlForCache(item.url) === target) || null;
}

/**
 * Delete a specific article by its ID or URL.
 */
export function deleteSavedArticle(idOrUrl: string): SavedArticle[] {
  if (typeof window === "undefined" || !window.localStorage) return [];

  const list = getSavedArticles();
  const targetNorm = normalizeUrlForCache(idOrUrl);

  const updated = list.filter((item) => {
    if (item.id === idOrUrl) return false;
    if (item.url && normalizeUrlForCache(item.url) === targetNorm) return false;
    return true;
  });

  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(updated));
  } catch (err) {
    console.warn("[Storage] Failed to update localStorage after delete:", err);
  }

  return updated;
}

/**
 * Clear all saved articles from localStorage.
 */
export function clearAllSavedArticles(): void {
  if (typeof window === "undefined" || !window.localStorage) return;
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch (err) {
    console.warn("[Storage] Failed to clear articles from localStorage:", err);
  }
}
