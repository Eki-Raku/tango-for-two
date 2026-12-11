/** Decimal/Numeric允许指数表示；只移动十进制位，展示仅做 2 位截断（不四舍五入）。 */
type ParsedDecimalParts = {
  negative: boolean;
  whole: string;
  rawFraction: string;
  isZero: boolean;
};

function decimalParts(value: string): ParsedDecimalParts | "invalid" | "range" {
  if (typeof value !== "string") return "invalid";
  const trimmed = value.trim();
  if (trimmed.length > 150) return "range";
  const match = /^([+-]?)(\d+)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(trimmed);
  if (!match) return "invalid";
  const exponent = parseInt(match[4] || "0", 10);
  if (!Number.isSafeInteger(exponent) || Math.abs(exponent) > 100) return "range";
  const digits = match[2] + (match[3] || "");
  const point = match[2].length + exponent;
  const whole = point <= 0 ? "0" : point >= digits.length ? digits + "0".repeat(point - digits.length) : digits.slice(0, point);
  const rawFraction = (point <= 0 ? "0".repeat(-point) + digits : digits.slice(point)).replace(/0+$/, "");
  const isZero = !/[1-9]/.test(digits);
  return {
    negative: match[1] === "-" && !isZero,
    whole,
    rawFraction,
    isZero,
  };
}

function tryParseDecimalParts(value: string): ParsedDecimalParts | null {
  const result = decimalParts(value);
  return typeof result === "string" ? null : result;
}

function parseDecimalParts(value: string): ParsedDecimalParts {
  const result = decimalParts(value);
  if (result === "invalid") throw new TypeError("Credits金额格式无效");
  if (result === "range") throw new RangeError("Credits金额超出范围");
  return result;
}

function formatTruncatedParts(parts: ParsedDecimalParts): string {
  const fraction = parts.rawFraction.slice(0, 2).replace(/0+$/, "");
  const hasDisplayedValue = /[1-9]/.test(parts.whole) || /[1-9]/.test(fraction);
  const sign = parts.negative && hasDisplayedValue ? "-" : "";
  return `${sign}${BigInt(parts.whole).toLocaleString()}${fraction ? `.${fraction}` : ""}`;
}

/** 精确判断原始 Credits 金额是否为 0（不受展示 2 位截断影响；非法或超范围值返回 false）。 */
export function isZeroCredit(value: string): boolean {
  return tryParseDecimalParts(value)?.isZero ?? false;
}

export const creditNumber = (value: string) => {
  return formatTruncatedParts(parseDecimalParts(value));
};

export function exactCreditNumber(value: string): string {
  const { negative, whole, rawFraction } = parseDecimalParts(value);
  return `${negative ? "-" : ""}${BigInt(whole).toLocaleString()}${rawFraction ? `.${rawFraction}` : ""}`;
}

/** 百分比 2 位截断展示；正且小于 0.01 时显示 ＜0.01，避免先经浮点误判。 */
export function percentNumber(value: string): string {
  const parts = tryParseDecimalParts(value);
  if (!parts) return "—";
  const truncated = formatTruncatedParts(parts);
  if (!parts.negative && !parts.isZero && truncated === "0") return "＜0.01";
  return truncated;
}

export function creditRatio(amount: string, grant: string) {
  const grantParts = tryParseDecimalParts(grant);
  if (!grantParts || grantParts.negative || grantParts.isZero) {
    return { value: 0, label: "未分配额度" };
  }
  const amountParts = tryParseDecimalParts(amount);
  if (!amountParts) {
    return { value: 0, label: "—" };
  }
  if (amountParts.isZero) {
    return { value: 0, label: "0%" };
  }
  const numerator = BigInt(amountParts.whole + amountParts.rawFraction)
    * 10000n
    * (10n ** BigInt(grantParts.rawFraction.length));
  const denom = BigInt(grantParts.whole + grantParts.rawFraction)
    * (10n ** BigInt(amountParts.rawFraction.length));
  const basisPoints = numerator / denom;
  if (basisPoints === 0n) {
    return {
      value: amountParts.negative ? 0 : 0.001,
      label: amountParts.negative ? "0%" : "＜0.01%",
    };
  }
  const sign = amountParts.negative ? -1 : 1;
  const maxFiniteBp = 1_000_000_000_000n;
  const value = basisPoints > maxFiniteBp
    ? sign * Number(maxFiniteBp) / 100
    : sign * Number(basisPoints) / 100;
  const whole = basisPoints / 100n;
  const frac = String(basisPoints % 100n).padStart(2, "0").replace(/0+$/, "");
  return {
    value,
    label: `${amountParts.negative ? "-" : ""}${whole.toLocaleString()}${frac ? `.${frac}` : ""}%`,
  };
}

export function usageTimezone(user?: { display_timezone?: string | null; user_timezone?: string | null } | null, browser = Intl.DateTimeFormat().resolvedOptions().timeZone) {
  for (const zone of [user?.display_timezone, user?.user_timezone, browser]) {
    if (!zone) continue;
    try { new Intl.DateTimeFormat(undefined, { timeZone: zone }); return zone; } catch { /* Try the next configured timezone. */ }
  }
  return "UTC";
}

export function usageDate(value: string, timezone: string, full = false) {
  return new Intl.DateTimeFormat("zh-CN", { timeZone: timezone, month: "2-digit", day: "2-digit",
    ...(full ? { year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" as const } : {}) }).format(new Date(value));
}
