export type ReadingTheme = "light" | "paper" | "dark";
export type FontPreset = "serif" | "sans" | "mono";
export type LineWidth = "compact" | "standard" | "wide";
export type LineSpacing = "tight" | "balanced" | "relaxed";
export type LibraryViewMode = "grid" | "list";
export type LibrarySortOption = "newest" | "shortest" | "title";
export type LibraryFilterTab = "queue" | "favorites" | "archived";

export interface ReaderPreferences {
  theme: ReadingTheme;
  fontPreset: FontPreset;
  fontSize: number;
  lineWidth: LineWidth;
  lineSpacing: LineSpacing;
}

export interface TocHeading {
  id: string;
  text: string;
  level: 1 | 2 | 3;
}

export interface ArticleData {
  title: string;
  author: string;
  image: string;
  publishedAt: string;
  contentHtml: string;
  url?: string;
  readingTime?: number;
  wordCount?: number;
  sourceName?: string;
}

export interface SavedArticle extends ArticleData {
  id: string;
  savedAt: number;
  lastScrollPercent?: number;
  plainText?: string;
  isFavorite?: boolean;
  isArchived?: boolean;
}

export type ErrorType =
  | "invalid_url"
  | "blocked"
  | "not_found"
  | "network_error"
  | "timeout"
  | "parse_error"
  | "server_error"
  | "unknown";

export interface AppError {
  title: string;
  message: string;
  type: ErrorType;
  suggestion?: string;
  status?: number;
  url?: string;
}

export type LoadingStage =
  | "idle"
  | "validating"
  | "fetching"
  | "parsing"
  | "rendering";

export interface LoadingStageInfo {
  stage: LoadingStage;
  step: number;
  totalSteps: number;
  label: string;
  description: string;
}
