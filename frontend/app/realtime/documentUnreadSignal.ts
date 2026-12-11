import { publicBrand } from "~/branding/publicBrand";

let unreadPulseTimer: number | null = null;
let unreadOriginalTitle = "";
let unreadOriginalIcon = "";

export function clearDocumentUnreadSignal(): void {
  if (typeof document === "undefined") return;
  if (unreadPulseTimer !== null) window.clearInterval(unreadPulseTimer);
  unreadPulseTimer = null;
  if (unreadOriginalTitle) document.title = unreadOriginalTitle;
  const icon = document.querySelector<HTMLLinkElement>('link[rel~="icon"]');
  if (icon && unreadOriginalIcon) icon.href = unreadOriginalIcon;
  unreadOriginalTitle = "";
  unreadOriginalIcon = "";
}

export function signalDocumentUnread(): void {
  if (typeof document === "undefined" || document.visibilityState === "visible") return;
  if (unreadPulseTimer !== null) return;
  unreadOriginalTitle = document.title;
  const icon = document.querySelector<HTMLLinkElement>('link[rel~="icon"]');
  unreadOriginalIcon = icon?.href || "";
  let highlighted = false;
  const pulse = () => {
    highlighted = !highlighted;
    document.title = highlighted ? `● 新消息 · ${publicBrand.public_name}` : unreadOriginalTitle;
    if (icon) icon.href = highlighted ? "/favicon-unread.svg" : unreadOriginalIcon;
  };
  pulse();
  unreadPulseTimer = window.setInterval(pulse, 900);
}
