/** Mirror the server's base-prefix contract for previews only; server validation remains authoritative. */
export function gatewayAddress(value: string) {
  try {
    const input = value.trim();
    if (!input || /^(?:[/?#]|[^/]*@)/.test(input)) return null;
    const url = new URL(input.includes("://") ? input : `https://${input}`);
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) return null;
    const path = url.pathname.replace(/\/+$/, "");
    if (/\/(?:chat\/completions|completions|responses|messages|models|embeddings|images\/generations|rerank)$/i.test(path)) return null;
    return `${url.origin}${path || "/v1"}`;
  } catch { return null; }
}
