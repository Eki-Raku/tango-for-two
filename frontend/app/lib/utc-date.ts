/** 后端无时区日期时间按 UTC 解析；已有偏移和纯日期保留原义。 */
export function parseUtcDate(value: string): Date {
  const normalized = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d+)?$/.test(value)
    ? `${value.replace(" ", "T")}Z` : value;
  return new Date(normalized);
}
