import { ArticleData, LibraryViewMode, ReaderPreferences, SavedArticle } from "../types";
import { normalizeUrlForCache } from "../../../shared/urlNormalize";

export { normalizeUrlForCache };

const STORAGE_KEY = "clean_web_reader_saved_articles_v1";
const IDB_NAME = "read_in_peace_db";
const IDB_VERSION = 1;
const IDB_STORE = "articles";
const PREFS_STORAGE_KEY = "read_in_peace_preferences_v1";
const VIEW_MODE_KEY = "read_in_peace_library_view_v1";
const MAX_SAVED_ARTICLES = 25;
const MAX_PLAIN_TEXT_CHARS = 200_000;

/**
 * Strip HTML markup into normalized plain text for offline full-text library search.
 */
export function extractPlainTextFromHtml(html: string): string {
  if (!html || typeof html !== "string") return "";
  const withoutIgnored = html
    .replace(/<(script|style|noscript)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<(?:br|hr)\s*\/?>/gi, " ")
    .replace(/<\/(?:p|div|li|h[1-6]|blockquote|tr|section|article)>/gi, " ")
    .replace(/<[^>]+>/g, " ");

  const decoded = withoutIgnored
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&mdash;/gi, "—")
    .replace(/&ndash;/gi, "–")
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = Number(dec);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : " ";
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : " ";
    });

  return decoded.replace(/\s+/g, " ").trim().slice(0, MAX_PLAIN_TEXT_CHARS);
}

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
    return parsed.filter(isValidSavedArticle);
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
  const existingList = getSavedArticles();
  const normalizedNew = normalizeUrlForCache(article.url);
  const existingMatch = existingList.find((item) =>
    isDuplicateArticle(item, article, article.url ? normalizedNew : "", normalizedNew)
  );
  const { savedItem } = buildSavedArticleItem(article, existingMatch);
  const remaining = existingList.filter((item) => !isDuplicateArticle(item, article, savedItem.id, normalizedNew));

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
 * Delete a specific article by its ID or URL.
 */
export function deleteSavedArticle(idOrUrl: string): SavedArticle[] {
  if (typeof window === "undefined" || !window.localStorage) return [];

  const list = getSavedArticles();
  const targetNorm = normalizeUrlForCache(idOrUrl);
  const updated = list.filter((item) => !matchesIdOrUrl(item, idOrUrl, targetNorm));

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

export function isValidSavedArticle(item: unknown): item is SavedArticle {
  if (!item || typeof item !== "object") return false;
  const candidate = item as Partial<SavedArticle>;
  if (typeof candidate.id !== "string" || !candidate.id.trim()) return false;
  if (typeof candidate.title !== "string" || !candidate.title.trim()) return false;
  if (typeof candidate.contentHtml !== "string" || !candidate.contentHtml.trim()) return false;
  if (candidate.author !== undefined && typeof candidate.author !== "string") return false;
  if (candidate.url !== undefined && typeof candidate.url !== "string") return false;
  if (candidate.image !== undefined && typeof candidate.image !== "string") return false;
  if (candidate.publishedAt !== undefined && typeof candidate.publishedAt !== "string") return false;
  if (candidate.lastScrollPercent !== undefined && typeof candidate.lastScrollPercent !== "number") return false;
  if (candidate.plainText !== undefined && typeof candidate.plainText !== "string") return false;
  if (candidate.isFavorite !== undefined && typeof candidate.isFavorite !== "boolean") return false;
  if (candidate.isArchived !== undefined && typeof candidate.isArchived !== "boolean") return false;
  return true;
}

function isDuplicateArticle(
  existing: SavedArticle,
  incoming: ArticleData,
  incomingId: string,
  normalizedNew: string
): boolean {
  if (incoming.url && existing.url) {
    return normalizeUrlForCache(existing.url) === normalizedNew;
  }
  return existing.id === incomingId || existing.title === incoming.title;
}

function matchesIdOrUrl(item: SavedArticle, idOrUrl: string, targetNorm: string): boolean {
  if (item.id === idOrUrl) return true;
  return Boolean(item.url && normalizeUrlForCache(item.url) === targetNorm);
}

function sortArticlesDesc(articles: SavedArticle[]): SavedArticle[] {
  return [...articles].sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
}

function buildSavedArticleItem(
  article: ArticleData & Partial<SavedArticle>,
  existingMatch?: SavedArticle
): {
  savedItem: SavedArticle;
  normalizedNew: string;
} {
  const normalizedNew = normalizeUrlForCache(article.url);
  const id = article.url
    ? normalizedNew
    : article.id || existingMatch?.id || `art_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const rawScroll = article.lastScrollPercent ?? existingMatch?.lastScrollPercent;
  const clampedScroll =
    typeof rawScroll === "number" && Number.isFinite(rawScroll)
      ? Math.min(100, Math.max(0, Math.round(rawScroll)))
      : undefined;
  const isFavorite = article.isFavorite ?? existingMatch?.isFavorite;
  const isArchived = article.isArchived ?? existingMatch?.isArchived;
  const plainText = extractPlainTextFromHtml(article.contentHtml);

  return {
    normalizedNew,
    savedItem: {
      ...article,
      id,
      savedAt: Date.now(),
      plainText,
      ...(clampedScroll !== undefined ? { lastScrollPercent: clampedScroll } : {}),
      ...(isFavorite !== undefined ? { isFavorite } : {}),
      ...(isArchived !== undefined ? { isArchived } : {})
    }
  };
}

function requestToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("IndexedDB request failed"));
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error("IndexedDB transaction failed"));
    tx.onabort = () => reject(tx.error || new Error("IndexedDB transaction aborted"));
  });
}

async function openArticlesDb(idbFactory?: IDBFactory): Promise<IDBDatabase | null> {
  const factory =
    idbFactory ?? (typeof window !== "undefined" && "indexedDB" in window ? window.indexedDB : undefined);
  if (!factory) return null;

  return new Promise((resolve) => {
    try {
      const req = factory.open(IDB_NAME, IDB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          const store = db.createObjectStore(IDB_STORE, { keyPath: "id" });
          store.createIndex("savedAt", "savedAt", { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => {
        console.warn("[Storage] Failed to open IndexedDB, falling back to localStorage:", req.error);
        resolve(null);
      };
      req.onblocked = () => {
        console.warn("[Storage] IndexedDB open blocked, falling back to localStorage.");
        resolve(null);
      };
    } catch (err) {
      console.warn("[Storage] IndexedDB unavailable, falling back to localStorage:", err);
      resolve(null);
    }
  });
}

async function readAllFromDb(db: IDBDatabase): Promise<SavedArticle[]> {
  const tx = db.transaction(IDB_STORE, "readonly");
  const store = tx.objectStore(IDB_STORE);
  const rawItems = await requestToPromise(store.getAll());
  const valid = Array.isArray(rawItems) ? rawItems.filter(isValidSavedArticle) : [];
  return sortArticlesDesc(valid);
}

/**
 * Initialize IndexedDB article storage and run one-time migration from legacy localStorage.
 */
export async function initSavedArticlesStore(idbFactory?: IDBFactory): Promise<SavedArticle[]> {
  const legacyArticles = getSavedArticles();
  const db = await openArticlesDb(idbFactory);
  if (!db) {
    return sortArticlesDesc(legacyArticles);
  }

  try {
    const existing = await readAllFromDb(db);

    if (legacyArticles.length > 0) {
      const existingKeys = new Set<string>();
      for (const item of existing) {
        existingKeys.add(item.id);
        if (item.url) existingKeys.add(normalizeUrlForCache(item.url));
      }

      const toMigrate = legacyArticles.filter((item) => {
        if (!isValidSavedArticle(item)) return false;
        if (existingKeys.has(item.id)) return false;
        if (item.url && existingKeys.has(normalizeUrlForCache(item.url))) return false;
        return true;
      });

      if (toMigrate.length > 0) {
        const tx = db.transaction(IDB_STORE, "readwrite");
        const store = tx.objectStore(IDB_STORE);
        for (const item of toMigrate) {
          store.put(item);
        }
        await txDone(tx);
      }

      clearAllSavedArticles();
    }

    return await readAllFromDb(db);
  } catch (err) {
    console.warn("[Storage] IndexedDB init/migration error, using localStorage fallback:", err);
    return sortArticlesDesc(legacyArticles);
  } finally {
    db.close();
  }
}

/**
 * Save or update an article in IndexedDB (with localStorage fallback) and return updated sorted list.
 */
export async function saveArticleToDb(
  article: ArticleData,
  idbFactory?: IDBFactory
): Promise<SavedArticle[]> {
  const db = await openArticlesDb(idbFactory);
  if (!db) {
    saveArticleToStorage(article);
    return sortArticlesDesc(getSavedArticles());
  }

  try {
    const existing = await readAllFromDb(db);
    const normalizedNew = normalizeUrlForCache(article.url);
    const existingMatch = existing.find((item) =>
      isDuplicateArticle(item, article, article.url ? normalizedNew : "", normalizedNew)
    );
    const { savedItem } = buildSavedArticleItem(article, existingMatch);
    const duplicateIds = existing
      .filter((item) => isDuplicateArticle(item, article, savedItem.id, normalizedNew))
      .map((item) => item.id)
      .filter((id) => id !== savedItem.id);

    const tx = db.transaction(IDB_STORE, "readwrite");
    const store = tx.objectStore(IDB_STORE);
    for (const dupId of duplicateIds) {
      store.delete(dupId);
    }
    store.put(savedItem);
    await txDone(tx);

    return await readAllFromDb(db);
  } catch (err) {
    console.warn("[Storage] Failed to save article to IndexedDB, falling back to localStorage:", err);
    saveArticleToStorage(article);
    return sortArticlesDesc(getSavedArticles());
  } finally {
    db.close();
  }
}

/**
 * Delete a specific saved article from IndexedDB (with localStorage fallback).
 */
export async function deleteSavedArticleFromDb(
  idOrUrl: string,
  idbFactory?: IDBFactory
): Promise<SavedArticle[]> {
  deleteSavedArticle(idOrUrl);
  const db = await openArticlesDb(idbFactory);
  if (!db) {
    return getSavedArticles();
  }

  try {
    const existing = await readAllFromDb(db);
    const targetNorm = normalizeUrlForCache(idOrUrl);
    const idsToDelete = existing
      .filter((item) => matchesIdOrUrl(item, idOrUrl, targetNorm))
      .map((item) => item.id);

    if (idsToDelete.length > 0) {
      const tx = db.transaction(IDB_STORE, "readwrite");
      const store = tx.objectStore(IDB_STORE);
      for (const id of idsToDelete) {
        store.delete(id);
      }
      await txDone(tx);
    }

    return await readAllFromDb(db);
  } catch (err) {
    console.warn("[Storage] Failed to delete article from IndexedDB:", err);
    return deleteSavedArticle(idOrUrl);
  } finally {
    db.close();
  }
}

/**
 * Clear all saved articles from IndexedDB and legacy localStorage.
 */
export async function clearAllSavedArticlesFromDb(idbFactory?: IDBFactory): Promise<void> {
  clearAllSavedArticles();
  const db = await openArticlesDb(idbFactory);
  if (!db) return;

  try {
    const tx = db.transaction(IDB_STORE, "readwrite");
    tx.objectStore(IDB_STORE).clear();
    await txDone(tx);
  } catch (err) {
    console.warn("[Storage] Failed to clear articles from IndexedDB:", err);
  } finally {
    db.close();
  }
}

async function patchSavedArticle(
  idOrUrl: string,
  updater: (match: SavedArticle) => SavedArticle,
  idbFactory?: IDBFactory
): Promise<SavedArticle[]> {
  if (!idOrUrl) return [];
  const targetNorm = normalizeUrlForCache(idOrUrl);

  const db = await openArticlesDb(idbFactory);
  if (!db) {
    const list = getSavedArticles();
    const idx = list.findIndex((item) => matchesIdOrUrl(item, idOrUrl, targetNorm));
    if (idx === -1) return sortArticlesDesc(list);
    list[idx] = updater(list[idx]);
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
    } catch {
      // ignore storage quota errors on metadata updates
    }
    return sortArticlesDesc(list);
  }

  try {
    const existing = await readAllFromDb(db);
    const match = existing.find((item) => matchesIdOrUrl(item, idOrUrl, targetNorm));
    if (!match) return existing;

    const updatedItem = updater(match);
    const tx = db.transaction(IDB_STORE, "readwrite");
    tx.objectStore(IDB_STORE).put(updatedItem);
    await txDone(tx);

    return await readAllFromDb(db);
  } catch (err) {
    console.warn("[Storage] Failed to update saved article metadata:", err);
    return [];
  } finally {
    db.close();
  }
}

/**
 * Update the reading scroll percentage (0-100) for a saved article without reordering savedAt.
 */
export async function updateArticleScrollProgress(
  idOrUrl: string,
  scrollPercent: number,
  idbFactory?: IDBFactory
): Promise<SavedArticle[]> {
  const clamped = Math.min(100, Math.max(0, Math.round(scrollPercent)));
  return patchSavedArticle(
    idOrUrl,
    (match) => ({ ...match, lastScrollPercent: clamped }),
    idbFactory
  );
}

/**
 * Update triage flags (`isFavorite`, `isArchived`) on a saved article without reordering savedAt.
 */
export async function updateArticleFlagsInDb(
  idOrUrl: string,
  flags: { isFavorite?: boolean; isArchived?: boolean },
  idbFactory?: IDBFactory
): Promise<SavedArticle[]> {
  return patchSavedArticle(
    idOrUrl,
    (match) => ({ ...match, ...flags }),
    idbFactory
  );
}

/**
 * Restore a previously deleted SavedArticle with its original id, savedAt, and scroll progress.
 */
export async function restoreSavedArticleInDb(
  saved: SavedArticle,
  idbFactory?: IDBFactory
): Promise<SavedArticle[]> {
  const db = await openArticlesDb(idbFactory);
  if (!db) {
    const current = getSavedArticles();
    const targetNorm = normalizeUrlForCache(saved.url);
    const filtered = current.filter((item) => !matchesIdOrUrl(item, saved.id, targetNorm));
    const restored = sortArticlesDesc([saved, ...filtered]).slice(0, MAX_SAVED_ARTICLES);
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(restored));
    } catch {
      // ignore fallback quota errors
    }
    return restored;
  }

  try {
    const tx = db.transaction(IDB_STORE, "readwrite");
    tx.objectStore(IDB_STORE).put(saved);
    await txDone(tx);
    return await readAllFromDb(db);
  } catch (err) {
    console.warn("[Storage] Failed to restore article to IndexedDB:", err);
    return [];
  } finally {
    db.close();
  }
}
