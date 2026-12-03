import React, { useState } from 'react';

interface ReadInPeaceLogoProps {
  size?: number;
  className?: string;
  showWordmark?: boolean;
  variant?: 'mark' | 'boxed';
  animateEntrance?: boolean;
  isPulsing?: boolean;
  onPulseEnd?: () => void;
  onMarkClick?: () => void;
  ariaExpanded?: boolean;
}

/**
 * Minimal architectural geometric monogram for Read in Peace.
 * Two balanced folio planes with a precision negative-space spine and accent leaf.
 */
export function ReadInPeaceLogo({
  size = 28,
  className = '',
  showWordmark = false,
  variant = 'mark',
  animateEntrance = false,
  isPulsing = false,
  onPulseEnd,
  onMarkClick,
  ariaExpanded,
}: ReadInPeaceLogoProps) {
  const [hasEntered, setHasEntered] = useState(false);
  const isInteractive = Boolean(onMarkClick);

  const svgAnimClass = isPulsing
    ? 'animate-logo-pulse'
    : animateEntrance && !hasEntered
    ? 'animate-logo-enter'
    : '';

  const handleKeyDown = (e: React.KeyboardEvent<SVGSVGElement>) => {
    if (!onMarkClick) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onMarkClick();
    }
  };

  return (
    <div className={`inline-flex items-center gap-2.5 select-none shrink-0 ${className}`}>
      <div
        style={{ width: size, height: size }}
        className="relative flex items-center justify-center shrink-0"
        aria-hidden={isInteractive ? undefined : 'true'}
      >
        <svg
          viewBox="0 0 36 36"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
          role={isInteractive ? 'button' : undefined}
          tabIndex={isInteractive ? 0 : undefined}
          aria-label={isInteractive ? 'Read in Peace brand info' : undefined}
          aria-expanded={isInteractive ? ariaExpanded : undefined}
          aria-haspopup={isInteractive ? 'dialog' : undefined}
          onKeyDown={isInteractive ? handleKeyDown : undefined}
          onAnimationEnd={(e) => {
            if (e.animationName === 'logo-fade-slide-up') {
              setHasEntered(true);
            } else if (e.animationName === 'logo-scale-pulse' && onPulseEnd) {
              setHasEntered(true);
              onPulseEnd();
            }
          }}
          className={`w-full h-full ${svgAnimClass} ${
            isInteractive ? 'cursor-pointer rounded-[9px]' : ''
          }`}
        >
          {variant === 'boxed' ? (
            <>
              <rect
                x="1"
                y="1"
                width="34"
                height="34"
                rx="9"
                fill="var(--bg-surface)"
                stroke="var(--border-hairline)"
                strokeWidth="1.25"
                onClick={onMarkClick}
                className={isInteractive ? 'cursor-pointer' : undefined}
              />
              {/* Left architectural folio plane */}
              <path
                d="M8.5 11.25C8.5 10.2835 9.2835 9.5 10.25 9.5H14.5C16.1569 9.5 17.5 10.8431 17.5 12.5V26.25C16.52 25.32 15.22 24.75 13.8 24.75H10.25C9.2835 24.75 8.5 23.9665 8.5 23V11.25Z"
                fill="var(--text-primary)"
                onClick={onMarkClick}
                className={isInteractive ? 'cursor-pointer' : undefined}
              />
              {/* Right architectural folio plane (accented) */}
              <path
                d="M27.5 11.25C27.5 10.2835 26.7165 9.5 25.75 9.5H21.5C19.8431 9.5 18.5 10.8431 18.5 12.5V26.25C19.48 25.32 20.78 24.75 22.2 24.75H25.75C26.7165 24.75 27.5 23.9665 27.5 23V11.25Z"
                fill="var(--accent-primary)"
                onClick={onMarkClick}
                className={isInteractive ? 'cursor-pointer' : undefined}
              />
              {/* Subtle geometric bookmark notch */}
              <path
                d="M22.25 9.5H24.75V16L23.5 14.9L22.25 16V9.5Z"
                fill="var(--bg-surface)"
                fillOpacity="0.88"
                onClick={onMarkClick}
                className={isInteractive ? 'cursor-pointer' : undefined}
              />
            </>
          ) : (
            <>
              {/* Clean frameless geometric mark */}
              <path
                d="M4.5 8.75C4.5 7.50736 5.50736 6.5 6.75 6.5H13.25C15.5972 6.5 17.5 8.40279 17.5 10.75V29.25C16.15 28.05 14.38 27.35 12.5 27.35H6.75C5.50736 27.35 4.5 26.3426 4.5 25.1V8.75Z"
                fill="var(--text-primary)"
              />
              <path
                d="M31.5 8.75C31.5 7.50736 30.4926 6.5 29.25 6.5H22.75C20.4028 6.5 18.5 8.40279 18.5 10.75V29.25C19.85 28.05 21.62 27.35 23.5 27.35H29.25C30.4926 27.35 31.5 26.3426 31.5 25.1V8.75Z"
                fill="var(--accent-primary)"
              />
              <path
                d="M23.75 6.5H27.25V15.2L25.5 13.75L23.75 15.2V6.5Z"
                fill="var(--bg-canvas)"
              />
            </>
          )}
        </svg>
      </div>

      {showWordmark && (
        <span className="font-heading font-semibold text-[18px] tracking-tight text-ink whitespace-nowrap shrink-0 leading-none">
          Read in Peace
        </span>
      )}
    </div>
  );
}
