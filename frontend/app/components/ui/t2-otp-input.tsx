import * as React from "react";
import { motion, AnimatePresence } from "framer-motion";

import { cn } from "~/lib/utils";

interface T2OtpInputProps {
  /** Number of digits (default: 6) */
  length?: number;
  /** Current value (controlled) */
  value: string;
  /** Called when value changes */
  onChange: (value: string) => void;
  /** Called when all digits are filled */
  onComplete?: (value: string) => void;
  /** Disabled state */
  disabled?: boolean;
  /** Error state - shows red borders + shake */
  error?: boolean;
  /** Auto-focus first empty cell on mount */
  autoFocus?: boolean;
}

/* ── shake keyframes (injected once) ── */
const shakeKeyframes = `
@keyframes t2-otp-shake {
  0%, 100% { transform: translateX(0); }
  10%, 30%, 50%, 70%, 90% { transform: translateX(-3px); }
  20%, 40%, 60%, 80% { transform: translateX(3px); }
}
`;

let styleInjected = false;
function injectShakeStyle() {
  if (styleInjected || typeof document === "undefined") return;
  const style = document.createElement("style");
  style.textContent = shakeKeyframes;
  document.head.appendChild(style);
  styleInjected = true;
}

function T2OtpInput({
  length = 6,
  value,
  onChange,
  onComplete,
  disabled = false,
  error = false,
  autoFocus = true,
}: T2OtpInputProps) {
  const inputRef = React.useRef<HTMLInputElement>(null);
  const prevErrorRef = React.useRef(error);

  // Inject shake keyframes once
  React.useEffect(() => {
    injectShakeStyle();
  }, []);

  // Auto-focus on mount
  React.useEffect(() => {
    if (autoFocus && !disabled) {
      // Small delay to ensure DOM is ready
      const timer = setTimeout(() => inputRef.current?.focus(), 50);
      return () => clearTimeout(timer);
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Re-focus input after error shake completes
  React.useEffect(() => {
    if (error && !prevErrorRef.current) {
      const timer = setTimeout(() => inputRef.current?.focus(), 450);
      return () => clearTimeout(timer);
    }
    prevErrorRef.current = error;
  }, [error]);

  // Keep hidden input focused when user clicks anywhere in the component
  const handleContainerClick = React.useCallback(() => {
    inputRef.current?.focus();
  }, []);

  // Handle input changes — filter to digits only
  const handleInput = React.useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const digits = e.target.value.replace(/\D/g, "").slice(0, length);
      onChange(digits);
      if (digits.length === length && value.length < length) {
        onComplete?.(digits);
      }
    },
    [length, onChange, onComplete, value.length],
  );

  // Handle paste — distribute digits across boxes
  const handlePaste = React.useCallback(
    (e: React.ClipboardEvent) => {
      e.preventDefault();
      const pasted = e.clipboardData
        .getData("text")
        .replace(/\D/g, "")
        .slice(0, length);
      if (pasted) {
        onChange(pasted);
        if (pasted.length === length) {
          onComplete?.(pasted);
        }
      }
    },
    [length, onChange, onComplete],
  );

  // Handle keydown for backspace navigation
  const handleKeyDown = React.useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (e.key === "Backspace" && value.length > 0 && inputRef.current) {
        // Let the native backspace remove the last char via onChange
        // The input value is controlled, so we handle it manually
        e.preventDefault();
        const newValue = value.slice(0, -1);
        onChange(newValue);
      }
    },
    [value, onChange],
  );

  // Build display array: each slot is a digit or empty
  const slots = Array.from({ length }, (_, i) => value[i] ?? "");

  return (
    <div
      className={cn(
        "relative grid w-full select-none items-center justify-center gap-1.5 min-[360px]:gap-2",
      )}
      onClick={handleContainerClick}
      style={{
        gridTemplateColumns: `repeat(${length}, minmax(0, 2.5rem))`,
        ...(error ? { animation: "t2-otp-shake 0.4s ease-in-out" } : {}),
      }}
    >
      {/* Hidden native input — captures all keyboard / autofill */}
      <input
        ref={inputRef}
        type="text"
        inputMode="numeric"
        autoComplete="one-time-code"
        autoCorrect="off"
        spellCheck={false}
        maxLength={length}
        value={value}
        onChange={handleInput}
        onKeyDown={handleKeyDown}
        onPaste={handlePaste}
        disabled={disabled}
        aria-label="验证码输入"
        className="sr-only"
      />

      {/* Visual boxes — styled to match T2Input exactly (inline CSS vars to avoid surface-input's w-full) */}
      {slots.map((digit, index) => {
        const isActive = value.length === index && !disabled;
        const isFilled = digit !== "";

        return (
          <div
            key={index}
            className={cn(
              "flex items-center justify-center",
              "aspect-square w-full min-w-0 max-w-10",
              "text-xl font-semibold text-foreground",
              "transition-[border-color,box-shadow,background] duration-200 outline-none",
              // Active / focus state — match T2Input focus-visible
              isActive && "ring-[3px] ring-ring/40",
              // Error state
              error && "ring-destructive/30",
              // Disabled state
              disabled && "pointer-events-none cursor-not-allowed opacity-50",
            )}
            style={{
              background: isFilled ? "var(--muted)" : "var(--field-bg)",
              border: `1px solid ${error ? "var(--destructive)" : isActive ? "var(--ring)" : "var(--field-border)"}`,
              boxShadow: "var(--field-shadow)",
              backdropFilter: "var(--field-filter)",
              borderRadius: "var(--surface-radius-field)",
            }}
          >
            <AnimatePresence mode="wait">
              {isFilled ? (
                <motion.span
                  key={digit}
                  initial={{ scale: 0.5, opacity: 0 }}
                  animate={{ scale: 1, opacity: 1 }}
                  exit={{ scale: 0.5, opacity: 0 }}
                  transition={{ duration: 0.15, ease: "easeOut" }}
                  className="text-foreground"
                >
                  {digit}
                </motion.span>
              ) : (
                <motion.span
                  key="placeholder"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  className="w-1.5 h-1.5 bg-muted-foreground/30"
                />
              )}
            </AnimatePresence>
          </div>
        );
      })}
    </div>
  );
}

export { T2OtpInput };
export type { T2OtpInputProps };
