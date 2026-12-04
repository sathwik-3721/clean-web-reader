import React, { useEffect, useId, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';

export interface EditorialSelectOption<T extends string> {
  value: T;
  label: string;
}

interface EditorialSelectProps<T extends string> {
  value: T;
  options: readonly EditorialSelectOption<T>[];
  onChange: (value: T) => void;
  ariaLabel: string;
  icon?: React.ReactNode;
  className?: string;
}

export function EditorialSelect<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
  icon,
  className = '',
}: EditorialSelectProps<T>) {
  const listboxId = useId();
  const [isOpen, setIsOpen] = useState(false);
  const [isMountedOpen, setIsMountedOpen] = useState(false);
  const [openUpward, setOpenUpward] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState(() =>
    Math.max(0, options.findIndex((opt) => opt.value === value))
  );

  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const selectedIndex = Math.max(
    0,
    options.findIndex((opt) => opt.value === value)
  );
  const selectedOption = options[selectedIndex] ?? options[0];

  const closeMenu = (restoreFocus = false) => {
    setIsMountedOpen(false);
    if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
    closeTimerRef.current = setTimeout(() => {
      setIsOpen(false);
    }, 135);
    if (restoreFocus) {
      triggerRef.current?.focus();
    }
  };

  const openMenu = () => {
    if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
    if (triggerRef.current && typeof window !== 'undefined') {
      const rect = triggerRef.current.getBoundingClientRect();
      const estimatedMenuHeight = options.length * 36 + 16;
      const spaceBelow = window.innerHeight - rect.bottom;
      setOpenUpward(spaceBelow < estimatedMenuHeight && rect.top > estimatedMenuHeight);
    }
    setHighlightedIndex(selectedIndex);
    setIsOpen(true);
    requestAnimationFrame(() => {
      setIsMountedOpen(true);
    });
  };

  const commitOption = (optionValue: T) => {
    onChange(optionValue);
    closeMenu(true);
  };

  useEffect(() => {
    if (!isOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        closeMenu(false);
      }
    };
    const handleGlobalKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeMenu(true);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleGlobalKey);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleGlobalKey);
    };
  }, [isOpen]);

  useEffect(() => {
    return () => {
      if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
    };
  }, []);

  const handleTriggerKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (!isOpen) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openMenu();
      }
      return;
    }

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlightedIndex((prev) => (prev + 1) % options.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlightedIndex((prev) => (prev - 1 + options.length) % options.length);
    } else if (e.key === 'Home') {
      e.preventDefault();
      setHighlightedIndex(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      setHighlightedIndex(options.length - 1);
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      const target = options[highlightedIndex];
      if (target) commitOption(target.value);
    } else if (e.key === 'Tab') {
      closeMenu(false);
    }
  };

  return (
    <div ref={containerRef} className={`relative inline-block ${className}`}>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => (isOpen ? closeMenu(false) : openMenu())}
        onKeyDown={handleTriggerKeyDown}
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        aria-controls={isOpen ? listboxId : undefined}
        aria-label={ariaLabel}
        className={`h-9 px-3 inline-flex items-center gap-2 rounded-lg border text-xs font-medium transition-[color,background-color,border-color,transform] duration-150 active:scale-[0.97] cursor-pointer whitespace-nowrap ${
          isOpen
            ? 'bg-subtle border-accent/60 text-ink'
            : 'bg-surface border-hairline text-ink-secondary hover:text-ink hover:bg-subtle/60'
        }`}
      >
        {icon && <span className="text-ink-muted shrink-0 flex items-center">{icon}</span>}
        <span className="text-ink">{selectedOption?.label}</span>
        <ChevronDown
          size={13}
          strokeWidth={1.75}
          style={{ transitionTimingFunction: 'var(--ease-out)' }}
          className={`text-ink-muted transition-transform duration-180 shrink-0 ${
            isOpen && isMountedOpen ? 'rotate-180' : 'rotate-0'
          }`}
        />
      </button>

      {isOpen && (
        <ul
          id={listboxId}
          role="listbox"
          aria-label={ariaLabel}
          data-open={isMountedOpen ? 'true' : 'false'}
          style={{
            boxShadow: 'var(--shadow-popover)',
            '--popover-origin': openUpward ? 'bottom right' : 'top right',
          } as React.CSSProperties}
          className={`editorial-popover absolute right-0 z-50 min-w-[168px] rounded-xl bg-surface border border-hairline p-1.5 text-xs ${
            openUpward ? 'bottom-full mb-1.5' : 'top-full mt-1.5'
          }`}
        >
          {options.map((opt, idx) => {
            const isSelected = opt.value === value;
            const isHighlighted = idx === highlightedIndex;
            return (
              <li key={opt.value} role="option" aria-selected={isSelected}>
                <button
                  type="button"
                  tabIndex={-1}
                  onMouseEnter={() => setHighlightedIndex(idx)}
                  onClick={() => commitOption(opt.value)}
                  className={`w-full px-2.5 py-2 rounded-lg flex items-center justify-between gap-3 text-left cursor-pointer whitespace-nowrap ${
                    isHighlighted
                      ? 'bg-subtle text-ink'
                      : isSelected
                        ? 'text-ink'
                        : 'text-ink-secondary'
                  } ${isSelected ? 'font-medium' : 'font-normal'}`}
                >
                  <span>{opt.label}</span>
                  <Check
                    size={13}
                    strokeWidth={2}
                    className={isSelected ? 'text-accent opacity-100 shrink-0' : 'opacity-0 shrink-0'}
                  />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
