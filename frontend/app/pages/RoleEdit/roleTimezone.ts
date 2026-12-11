export const normalizeRoleTimezone = (value: string | null | undefined): string | null => value?.trim() || null;

export const FALLBACK_ROLE_TIMEZONES = [
  "Asia/Shanghai", "Asia/Hong_Kong", "Asia/Taipei", "Asia/Tokyo", "Asia/Seoul",
  "Asia/Singapore", "Asia/Bangkok", "Asia/Kolkata", "Asia/Dubai",
  "Europe/London", "Europe/Paris", "Europe/Berlin", "Europe/Madrid", "Europe/Rome",
  "Europe/Amsterdam", "Europe/Moscow",
  "America/New_York", "America/Chicago", "America/Denver", "America/Los_Angeles",
  "America/Toronto", "America/Vancouver", "America/Mexico_City", "America/Sao_Paulo",
  "Australia/Sydney", "Australia/Melbourne", "Australia/Perth",
  "Pacific/Auckland", "Pacific/Honolulu",
] as const;

export const isValidRoleTimezone = (value: string | null | undefined) => {
  const timezone = normalizeRoleTimezone(value);
  if (!timezone) return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: timezone }).format();
    return true;
  } catch {
    return false;
  }
};

export const buildRuntimeRoleTimezoneCatalog = (
  enumeratedTimezones: string[] | undefined,
  browserTimezone: string | null | undefined,
  accountTimezone?: string | null,
) => {
  const validBrowserTimezone = isValidRoleTimezone(browserTimezone)
    ? normalizeRoleTimezone(browserTimezone)
    : null;
  const runtimeTimezones = enumeratedTimezones ?? [...FALLBACK_ROLE_TIMEZONES];
  const defaultTimezone = isValidRoleTimezone(accountTimezone)
    ? normalizeRoleTimezone(accountTimezone)!
    : validBrowserTimezone ?? "UTC";
  const timezones = [defaultTimezone, validBrowserTimezone, "UTC", ...runtimeTimezones]
    .filter((timezone): timezone is string => Boolean(timezone));
  return {
    defaultTimezone,
    timezones: [...new Set(timezones)],
  };
};

export const followsUserTimezone = (value: string | null | undefined) => normalizeRoleTimezone(value) === null;

export const toggleRoleTimezone = (
  currentValue: string | null | undefined,
  draft: string | null | undefined,
  followUserTimezone: boolean,
  defaultTimezone: string,
) => {
  const currentTimezone = normalizeRoleTimezone(currentValue);
  const savedDraft = normalizeRoleTimezone(draft);

  if (followUserTimezone) {
    return {
      roleTimezone: null,
      draft: currentTimezone ?? savedDraft,
    };
  }

  const roleTimezone = savedDraft ?? defaultTimezone;
  return { roleTimezone, draft: roleTimezone };
};

export const buildRoleTimezoneOptions = (
  supportedTimezones: string[],
  currentValue: string | null | undefined,
  draft: string | null | undefined,
) => {
  const selectedTimezone = normalizeRoleTimezone(currentValue) ?? normalizeRoleTimezone(draft);
  return selectedTimezone && isValidRoleTimezone(selectedTimezone) && !supportedTimezones.includes(selectedTimezone)
    ? [selectedTimezone, ...supportedTimezones]
    : supportedTimezones;
};
