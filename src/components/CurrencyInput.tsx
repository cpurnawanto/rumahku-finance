import { useRef, type CSSProperties } from "react";
import { formatThousands } from "../money";

interface CurrencyInputProps {
  value: number;
  onChange: (value: number) => void;
  placeholder?: string;
  required?: boolean;
  allowNegative?: boolean;
  showZero?: boolean;
  style?: CSSProperties;
  autoFocus?: boolean;
}

export function CurrencyInput({
  value,
  onChange,
  placeholder = "0",
  required = false,
  allowNegative = false,
  showZero = false,
  style,
  autoFocus = false,
}: CurrencyInputProps) {
  const inputRef = useRef<HTMLInputElement>(null);

  const displayValue =
    value === 0 && !showZero ? "" : formatThousands(value);

  function handleChange(e: React.ChangeEvent<HTMLInputElement>) {
    const raw = e.target.value;
    const caret = e.target.selectionStart ?? raw.length;
    const isNeg = allowNegative && raw.trim().startsWith("-");

    const digitsBeforeCaret = raw
      .slice(0, caret)
      .replace(/[^\d]/g, "").length;

    const digitsOnly = raw.replace(/[^\d]/g, "");
    const parsed = digitsOnly ? Number(digitsOnly) : 0;
    const nextValue = isNeg ? -parsed : parsed;

    onChange(nextValue);

    const formattedNext =
      nextValue === 0 && !showZero ? "" : formatThousands(nextValue);

    requestAnimationFrame(() => {
      const el = inputRef.current;
      if (!el || document.activeElement !== el) return;
      if (!formattedNext) {
        el.setSelectionRange(0, 0);
        return;
      }
      let seenDigits = 0;
      let nextPos = formattedNext.length;
      for (let i = 0; i < formattedNext.length; i++) {
        if (/\d/.test(formattedNext[i])) {
          seenDigits += 1;
        }
        if (seenDigits >= digitsBeforeCaret) {
          nextPos = digitsBeforeCaret === 0 ? (isNeg ? 1 : 0) : i + 1;
          break;
        }
      }
      el.setSelectionRange(nextPos, nextPos);
    });
  }

  return (
    <div className="currency-input-wrap">
      <span className="currency-prefix">Rp</span>
      <input
        ref={inputRef}
        className="input tabular currency-input"
        inputMode={allowNegative ? "text" : "numeric"}
        required={required}
        autoFocus={autoFocus}
        placeholder={placeholder}
        style={style}
        value={displayValue}
        onChange={handleChange}
      />
    </div>
  );
}
