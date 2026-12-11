export type TimezoneOption = {
  value: string;
  label: string;
  searchText: string;
};

const LOCALIZED_ZONES: Record<string, [string, string]> = {
  "Asia/Shanghai": ["中国", "上海"],
  "Asia/Hong_Kong": ["中国香港", "香港"],
  "Asia/Taipei": ["中国台湾", "台北"],
  "Asia/Tokyo": ["日本", "东京"],
  "Asia/Seoul": ["韩国", "首尔"],
  "Asia/Singapore": ["新加坡", "新加坡"],
  "America/New_York": ["美国", "纽约"],
  "America/Los_Angeles": ["美国", "洛杉矶"],
  "America/Chicago": ["美国", "芝加哥"],
  "Europe/London": ["英国", "伦敦"],
  "Europe/Paris": ["法国", "巴黎"],
  "Europe/Berlin": ["德国", "柏林"],
  "Australia/Sydney": ["澳大利亚", "悉尼"],
};

export function buildTimezoneOptions(
  values: string[] = supportedTimezones(),
  at: Date = new Date(),
): TimezoneOption[] {
  return values.map((value) => {
    const localized = LOCALIZED_ZONES[value];
    const [region, city] = localized || fallbackRegionAndCity(value);
    const offset = timezoneOffset(value, at);
    const label = `${region} · ${city} · ${offset}`;
    return {
      value,
      label,
      searchText: `${label} ${value}`.toLocaleLowerCase("zh-CN"),
    };
  });
}

export function searchTimezoneOptions(options: TimezoneOption[], query: string): TimezoneOption[] {
  const normalized = query.trim().toLocaleLowerCase("zh-CN");
  if (!normalized) return options;
  return options.filter((option) => option.searchText.includes(normalized));
}

function supportedTimezones(): string[] {
  const intl = Intl as typeof Intl & { supportedValuesOf?: (key: "timeZone") => string[] };
  return intl.supportedValuesOf?.("timeZone") || Object.keys(LOCALIZED_ZONES);
}

function fallbackRegionAndCity(value: string): [string, string] {
  const [region = "其他地区", ...parts] = value.split("/");
  return [
    {
      Africa: "非洲",
      America: "美洲",
      Antarctica: "南极洲",
      Asia: "亚洲",
      Atlantic: "大西洋地区",
      Australia: "澳大利亚",
      Europe: "欧洲",
      Indian: "印度洋地区",
      Pacific: "太平洋地区",
    }[region] || region,
    (parts.at(-1) || value).replaceAll("_", " "),
  ];
}

function timezoneOffset(value: string, at: Date): string {
  try {
    const part = new Intl.DateTimeFormat("en-US", {
      timeZone: value,
      timeZoneName: "longOffset",
    }).formatToParts(at).find((item) => item.type === "timeZoneName")?.value;
    if (!part || part === "GMT") return "UTC+00:00";
    return part.replace("GMT", "UTC");
  } catch {
    return "UTC";
  }
}
