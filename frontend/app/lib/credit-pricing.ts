import type { ModelPurpose, PackageRoute, RoutePricing } from "./api/access";
import { creditNumber } from "./usage-format";

const DECIMAL_RE = /^([+-]?)(\d+)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/;
const MAX_INPUT_LEN = 150;
const MAX_EXP_ABS = 100;
const MAX_ASCII_LEN = 220;

type ParsedDecimal = {
  digits: string;
  scale: number;
};

/** 仅解析非负有限十进制字符串（含科学计数法）；返回去分组的整数数字串与小数位数。 */
function parseNonNegativeDecimal(raw: string, maxLen = MAX_INPUT_LEN): ParsedDecimal | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > maxLen) return null;
  const match = DECIMAL_RE.exec(trimmed);
  if (!match || match[1] === "-") return null;
  const intPart = match[2];
  const fracPart = match[3] || "";
  const exponent = parseInt(match[4] || "0", 10);
  if (!Number.isSafeInteger(exponent) || Math.abs(exponent) > MAX_EXP_ABS) {
    return null;
  }
  const combined = (intPart + fracPart).replace(/^0+/, "");
  if (!combined) return { digits: "0", scale: 0 };
  const scale = fracPart.length - exponent;
  if (Math.abs(scale) > MAX_ASCII_LEN) return null;
  return { digits: combined, scale };
}

function parsedToAscii({ digits, scale }: ParsedDecimal): string | null {
  if (digits === "0") return "0";
  let plain: string;
  if (scale <= 0) {
    const zeros = -scale;
    if (digits.length + zeros > MAX_ASCII_LEN) return null;
    plain = `${digits}${"0".repeat(zeros)}`;
  } else if (digits.length <= scale) {
    const zeros = scale - digits.length;
    if (zeros + digits.length + 2 > MAX_ASCII_LEN) return null;
    plain = `0.${"0".repeat(zeros)}${digits}`.replace(/\.?0+$/, "") || "0";
  } else {
    const split = digits.length - scale;
    const frac = digits.slice(split).replace(/0+$/, "");
    if (split + frac.length + 1 > MAX_ASCII_LEN) return null;
    plain = frac ? `${digits.slice(0, split)}.${frac}` : digits.slice(0, split);
  }
  return plain;
}

/** 纯 ASCII 十进制移位（不调用本地化分组）。 */
export function scaleDecimalAscii(raw: string, power10: number): string | null {
  if (!Number.isSafeInteger(power10) || Math.abs(power10) > MAX_EXP_ABS) return null;
  const parsed = parseNonNegativeDecimal(raw);
  if (!parsed) return null;
  return parsedToAscii({ digits: parsed.digits, scale: parsed.scale - power10 });
}

/** 纯 ASCII 非负十进制加法（不依赖任何 Locale 千分位符号）。 */
export function addDecimalAsciis(a: string, b: string): string | null {
  const pa = parseNonNegativeDecimal(a, MAX_ASCII_LEN);
  const pb = parseNonNegativeDecimal(b, MAX_ASCII_LEN);
  if (!pa || !pb) return null;
  const targetScale = Math.max(pa.scale, pb.scale, 0);
  if (targetScale - pa.scale > MAX_ASCII_LEN || targetScale - pb.scale > MAX_ASCII_LEN) {
    return null;
  }
  const va = BigInt(pa.digits) * (10n ** BigInt(targetScale - pa.scale));
  const vb = BigInt(pb.digits) * (10n ** BigInt(targetScale - pb.scale));
  const sum = va + vb;
  return parsedToAscii({ digits: sum.toString(), scale: targetScale });
}

/** 向下取整的纯 BigInt 十进制除法；分母为 0 或分子 <= 0 时返回 null。 */
export function divideFloorDecimalTexts(numerator: string, denominator: string): string | null {
  const pn = parseNonNegativeDecimal(numerator, MAX_ASCII_LEN);
  const pd = parseNonNegativeDecimal(denominator, MAX_ASCII_LEN);
  if (!pn || !pd || pn.digits === "0" || pd.digits === "0") return null;
  const targetScale = Math.max(pn.scale, pd.scale, 0);
  if (targetScale - pn.scale > MAX_ASCII_LEN || targetScale - pd.scale > MAX_ASCII_LEN) {
    return null;
  }
  const n = BigInt(pn.digits) * (10n ** BigInt(targetScale - pn.scale));
  const d = BigInt(pd.digits) * (10n ** BigInt(targetScale - pd.scale));
  if (d <= 0n) return null;
  return (n / d).toLocaleString();
}

export function formatCreditAscii(ascii: string): string {
  try {
    return creditNumber(ascii);
  } catch {
    const parsed = parseNonNegativeDecimal(ascii, MAX_ASCII_LEN);
    if (!parsed) return "暂未同步单价";
    const plain = parsedToAscii(parsed);
    if (!plain) return "暂未同步单价";
    const [whole, frac = ""] = plain.split(".");
    const truncatedFrac = frac.slice(0, 2).replace(/0+$/, "");
    return `${BigInt(whole).toLocaleString()}${truncatedFrac ? `.${truncatedFrac}` : ""}`;
  }
}

export function normalizeDecimalText(raw: string): string | null {
  const ascii = scaleDecimalAscii(raw, 0);
  return ascii === null ? null : formatCreditAscii(ascii);
}

function resolvePer1mAscii(raw: string): string | null {
  const ascii = scaleDecimalAscii(raw, 0);
  if (!ascii) return null;
  return parseNonNegativeDecimal(ascii, MAX_ASCII_LEN) ? ascii : null;
}

export function resolveTokenRates(pricing: Extract<RoutePricing, { mode: "token" }>, purpose?: ModelPurpose) {
  const input1mAscii = resolvePer1mAscii(pricing.input_per_1m);
  const output1mAscii = resolvePer1mAscii(pricing.output_per_1m);
  if (!input1mAscii || !output1mAscii) return null;

  const sampleAscii = (() => {
    const inK = scaleDecimalAscii(pricing.input_per_1m, -3);
    if (!inK) return null;
    if (purpose === "embedding") return inK;
    const outK = scaleDecimalAscii(pricing.output_per_1m, -3);
    if (!outK) return null;
    return addDecimalAsciis(inK, outK);
  })();

  return {
    inputPer1m: formatCreditAscii(input1mAscii),
    outputPer1m: formatCreditAscii(output1mAscii),
    sampleCreditsAscii: sampleAscii,
    sampleCredits: sampleAscii === null ? null : formatCreditAscii(sampleAscii),
  };
}

export function isSearchApiRoute(route: Pick<PackageRoute, "purpose" | "web_search_adapter">) {
  return route.purpose === "web_search" && route.web_search_adapter === "search_api";
}

export function isValidRoutePricing(pricing: RoutePricing | null | undefined): pricing is RoutePricing {
  if (!pricing || typeof pricing !== "object") return false;
  if (pricing.mode === "token") {
    return parseNonNegativeDecimal(pricing.input_per_1m) !== null
      && parseNonNegativeDecimal(pricing.output_per_1m) !== null;
  }
  if (pricing.mode === "request") {
    return parseNonNegativeDecimal(pricing.unit_rate) !== null;
  }
  if (pricing.mode === "tiered_expr") {
    return true;
  }
  return false;
}

export function formatRoutePricing(
  route: Pick<PackageRoute, "purpose" | "model_name" | "web_search_adapter" | "pricing">,
): string {
  if (isSearchApiRoute(route)) return "搜索引擎 API";
  const pricing = route.pricing;
  if (!isValidRoutePricing(pricing)) return "暂未同步单价";
  if (pricing.mode === "tiered_expr") {
    return "按用量、上下文或时段计价，以实际消费为准";
  }
  if (pricing.mode === "request") {
    const unitRate = normalizeDecimalText(pricing.unit_rate);
    return unitRate === null ? "暂未同步单价" : `每次 ${unitRate} Credits`;
  }
  const rates = resolveTokenRates(pricing, route.purpose);
  if (!rates) return "暂未同步单价";
  return `输入 ${rates.inputPer1m} / 输出 ${rates.outputPer1m} Credits · 每 1M Tokens`;
}

export function selectExampleRoute(
  routes: readonly PackageRoute[] | undefined,
  preferredPurpose?: ModelPurpose,
): PackageRoute | null {
  if (!routes?.length) return null;
  const priced = routes.filter(
    route => !isSearchApiRoute(route) && Boolean(route.model_name?.trim()) && isValidRoutePricing(route.pricing),
  );
  if (!priced.length) return null;
  if (preferredPurpose) {
    const matched = priced.find(route => route.purpose === preferredPurpose);
    if (matched) return matched;
  }
  return priced.find(route => route.purpose === "chat" && route.pricing?.mode === "token")
    ?? priced.find(route => route.pricing?.mode === "token")
    ?? priced[0];
}

export function selectSecondaryRequestRoute(
  routes: readonly PackageRoute[] | undefined,
  primaryRoute: PackageRoute | null,
): PackageRoute | null {
  if (!routes?.length) return null;
  return routes.find(
    route =>
      route !== primaryRoute
      && !isSearchApiRoute(route)
      && Boolean(route.model_name?.trim())
      && isValidRoutePricing(route.pricing)
      && route.pricing.mode === "request",
  ) ?? null;
}

export type CreditExampleSummary =
  | {
      kind: "token";
      modelName: string;
      purpose: ModelPurpose;
      inputPer1m: string;
      outputPer1m: string;
      sampleTokensLabel: string;
      sampleActionLabel: string;
      sampleCredits: string | null;
      estimatedSampleRuns: string | null;
    }
  | {
      kind: "request";
      modelName: string;
      unitRate: string;
      estimatedRuns: string | null;
    }
  | {
      kind: "tiered_expr";
      modelName: string;
    };

export function buildCreditExample(
  route: PackageRoute | null | undefined,
  cycleGrant?: string | null,
): CreditExampleSummary | null {
  if (!route || isSearchApiRoute(route) || !route.model_name?.trim() || !isValidRoutePricing(route.pricing)) {
    return null;
  }
  const modelName = route.model_name.trim();
  if (route.pricing.mode === "tiered_expr") {
    return { kind: "tiered_expr", modelName };
  }
  const grantAscii = cycleGrant ? scaleDecimalAscii(cycleGrant, 0) : null;
  if (route.pricing.mode === "request") {
    const unitRateAscii = scaleDecimalAscii(route.pricing.unit_rate, 0);
    if (unitRateAscii === null) return null;
    const estimatedRuns = grantAscii ? divideFloorDecimalTexts(grantAscii, unitRateAscii) : null;
    return { kind: "request", modelName, unitRate: formatCreditAscii(unitRateAscii), estimatedRuns };
  }
  const rates = resolveTokenRates(route.pricing, route.purpose);
  if (!rates) return null;
  const estimatedSampleRuns = grantAscii && rates.sampleCreditsAscii
    ? divideFloorDecimalTexts(grantAscii, rates.sampleCreditsAscii)
    : null;
  return {
    kind: "token",
    modelName,
    purpose: route.purpose,
    inputPer1m: rates.inputPer1m,
    outputPer1m: rates.outputPer1m,
    sampleTokensLabel: route.purpose === "embedding" ? "1,000 输入 tokens" : "1,000 输入 + 1,000 输出 tokens",
    sampleActionLabel: route.purpose === "chat" ? "同等对话" : "同等用量调用",
    sampleCredits: rates.sampleCredits,
    estimatedSampleRuns,
  };
}
