import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';

interface TooltipContextValue {
  activeTooltipId: string | null;
  openTooltip: (id: string) => { instant: boolean };
  closeTooltip: (id: string) => void;
}

const WARM_GROUP_WINDOW_MS = 450;
const INITIAL_DELAY_MS = 350;
const CLOSE_GRACE_MS = 85;

const TooltipContext = createContext<TooltipContextValue>({
  activeTooltipId: null,
  openTooltip: () => ({ instant: false }),
  closeTooltip: () => {},
});

export function TooltipProvider({ children }: { children: React.ReactNode }) {
  const [activeTooltipId, setActiveTooltipId] = useState<string | null>(null);
  const lastClosedAtRef = useRef<number>(0);

  const openTooltip = useCallback(
    (id: string) => {
      const now = Date.now();
      const wasRecentlyOpen =
        activeTooltipId !== null || now - lastClosedAtRef.current < WARM_GROUP_WINDOW_MS;
      setActiveTooltipId(id);
      return { instant: wasRecentlyOpen };
    },
    [activeTooltipId]
  );

  const closeTooltip = useCallback((id: string) => {
    setActiveTooltipId((prev) => {
      if (prev === id) {
        lastClosedAtRef.current = Date.now();
        return null;
      }
      return prev;
    });
  }, []);

  return (
    <TooltipContext.Provider value={{ activeTooltipId, openTooltip, closeTooltip }}>
      {children}
    </TooltipContext.Provider>
  );
}

interface TooltipProps {
  content: string;
  shortcut?: string;
  side?: 'top' | 'bottom';
  children: React.ReactElement<Record<string, any>>;
}

interface TooltipPosition {
  top: number;
  left: number;
  resolvedSide: 'top' | 'bottom';
}

export function Tooltip({
  content,
  shortcut,
  side = 'top',
  children,
}: TooltipProps) {
  const tooltipId = useId();
  const { activeTooltipId, openTooltip, closeTooltip } = useContext(TooltipContext);
  const isOpen = activeTooltipId === tooltipId;

  const [rendered, setRendered] = useState(false);
  const [mountedOpen, setMountedOpen] = useState(false);
  const [isInstant, setIsInstant] = useState(false);
  const [position, setPosition] = useState<TooltipPosition>({
    top: 0,
    left: 0,
    resolvedSide: side,
  });

  const triggerElRef = useRef<HTMLElement | null>(null);
  const openTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const unmountTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearPendingTimers = useCallback(() => {
    if (openTimerRef.current) {
      clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    if (unmountTimerRef.current) {
      clearTimeout(unmountTimerRef.current);
      unmountTimerRef.current = null;
    }
  }, []);

  const updateCoordinates = useCallback(() => {
    const el = triggerElRef.current;
    if (!el || typeof window === 'undefined') return;
    const rect = el.getBoundingClientRect();
    const gap = 8;
    let resolvedSide: 'top' | 'bottom' = side;
    if (side === 'top' && rect.top < 46) {
      resolvedSide = 'bottom';
    } else if (side === 'bottom' && window.innerHeight - rect.bottom < 46) {
      resolvedSide = 'top';
    }

    const top = resolvedSide === 'top' ? rect.top - gap : rect.bottom + gap;
    const centerX = rect.left + rect.width / 2;
    const clampedLeft = Math.max(16, Math.min(window.innerWidth - 16, centerX));

    setPosition({ top, left: clampedLeft, resolvedSide });
  }, [side]);

  const showNow = useCallback(() => {
    clearPendingTimers();
    updateCoordinates();
    const { instant } = openTooltip(tooltipId);
    setIsInstant(instant);
    setRendered(true);
    if (instant) {
      setMountedOpen(true);
    } else {
      requestAnimationFrame(() => {
        setMountedOpen(true);
      });
    }
  }, [clearPendingTimers, openTooltip, tooltipId, updateCoordinates]);

  const scheduleOpen = useCallback(
    (immediate = false) => {
      clearPendingTimers();
      if (immediate) {
        showNow();
        return;
      }
      openTimerRef.current = setTimeout(() => {
        showNow();
      }, INITIAL_DELAY_MS);
    },
    [clearPendingTimers, showNow]
  );

  const scheduleClose = useCallback(() => {
    if (openTimerRef.current) {
      clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
    if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
    closeTimerRef.current = setTimeout(() => {
      closeTooltip(tooltipId);
    }, CLOSE_GRACE_MS);
  }, [closeTooltip, tooltipId]);

  const dismissImmediately = useCallback(() => {
    clearPendingTimers();
    closeTooltip(tooltipId);
  }, [clearPendingTimers, closeTooltip, tooltipId]);

  useEffect(() => {
    if (!isOpen) {
      setMountedOpen(false);
      if (rendered) {
        unmountTimerRef.current = setTimeout(() => {
          setRendered(false);
        }, 120);
      }
      return;
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        dismissImmediately();
      }
    };
    const handleScrollOrResize = () => {
      updateCoordinates();
    };
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('scroll', handleScrollOrResize, { passive: true, capture: true });
    window.addEventListener('resize', handleScrollOrResize, { passive: true });
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('scroll', handleScrollOrResize, true);
      window.removeEventListener('resize', handleScrollOrResize);
    };
  }, [isOpen, rendered, dismissImmediately, updateCoordinates]);

  useEffect(() => () => clearPendingTimers(), [clearPendingTimers]);

  // Avoid duplicate ARIA descriptions when tooltip repeats existing aria-label
  const childAriaLabel =
    typeof children.props['aria-label'] === 'string'
      ? children.props['aria-label'].trim().toLowerCase()
      : '';
  const shouldLinkDescribedBy =
    Boolean(shortcut) ||
    !childAriaLabel ||
    content.trim().toLowerCase() !== childAriaLabel;

  const canHoverPointer = () =>
    typeof window !== 'undefined' &&
    window.matchMedia?.('(hover: hover) and (pointer: fine)').matches !== false;

  const handleMouseEnter = (e: React.MouseEvent<HTMLElement>) => {
    children.props.onMouseEnter?.(e);
    if (!canHoverPointer()) return;
    triggerElRef.current = e.currentTarget;
    scheduleOpen(activeTooltipId !== null);
  };

  const handleMouseLeave = (e: React.MouseEvent<HTMLElement>) => {
    children.props.onMouseLeave?.(e);
    scheduleClose();
  };

  const handleFocus = (e: React.FocusEvent<HTMLElement>) => {
    children.props.onFocus?.(e);
    const isKeyboardFocus = e.currentTarget.matches?.(':focus-visible') ?? true;
    if (!isKeyboardFocus) return;
    triggerElRef.current = e.currentTarget;
    scheduleOpen(true);
  };

  const handleBlur = (e: React.FocusEvent<HTMLElement>) => {
    children.props.onBlur?.(e);
    dismissImmediately();
  };

  const handleClick = (e: React.MouseEvent<HTMLElement>) => {
    dismissImmediately();
    children.props.onClick?.(e);
  };

  const enhancedChild = React.cloneElement(children, {
    onMouseEnter: handleMouseEnter,
    onMouseLeave: handleMouseLeave,
    onFocus: handleFocus,
    onBlur: handleBlur,
    onClick: handleClick,
    ...(shouldLinkDescribedBy && isOpen ? { 'aria-describedby': tooltipId } : {}),
  });

  const translateStyle =
    position.resolvedSide === 'top'
      ? 'translate(-50%, -100%)'
      : 'translate(-50%, 0)';

  const origin =
    position.resolvedSide === 'top' ? 'center bottom' : 'center top';

  return (
    <>
      {enhancedChild}
      {rendered &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            id={tooltipId}
            role="tooltip"
            data-open={mountedOpen ? 'true' : 'false'}
            data-instant={isInstant ? 'true' : 'false'}
            onMouseEnter={() => {
              if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
            }}
            onMouseLeave={scheduleClose}
            style={{
              position: 'fixed',
              top: position.top,
              left: position.left,
              zIndex: 90,
              boxShadow: 'var(--shadow-popover)',
              backgroundColor: 'var(--tooltip-bg)',
              color: 'var(--tooltip-fg)',
              borderColor: 'var(--tooltip-border)',
              '--tooltip-origin': origin,
              transform: mountedOpen
                ? `${translateStyle} scale(1)`
                : `${translateStyle} scale(0.96)`,
            } as React.CSSProperties}
            className="editorial-tooltip pointer-events-auto inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium leading-none tracking-[-0.005em] whitespace-nowrap select-none"
          >
            <span>{content}</span>
            {shortcut && (
              <kbd
                style={{ backgroundColor: 'var(--tooltip-kbd-bg)' }}
                className="rounded px-1.5 py-0.5 font-mono text-[10px] leading-none"
              >
                {shortcut}
              </kbd>
            )}
          </div>,
          document.body
        )}
    </>
  );
}
