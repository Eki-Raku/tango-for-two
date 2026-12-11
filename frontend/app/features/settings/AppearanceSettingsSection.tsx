import * as React from "react";
import { Bug, Monitor, Moon, Sun, Vibrate, Volume2 } from "lucide-react";
import { Switch } from "@t2/ui";
import { useShowErrorDetails } from "~/lib/error-details-preference";
import { useSoundHapticsPreferences } from "~/lib/sound-haptics";

const THEME_OPTIONS = [
  {
    value: "light",
    label: "浅色",
    caption: "浅色界面，适合日间使用",
    icon: Sun,
  },
  {
    value: "dark",
    label: "深色",
    caption: "深色界面，适合夜间或暗光环境",
    icon: Moon,
  },
  {
    value: "system",
    label: "跟随系统",
    caption: "跟随系统自动切换浅色或深色",
    icon: Monitor,
  },
] as const;

export type ThemeMode = (typeof THEME_OPTIONS)[number]["value"];

type Props = { theme: ThemeMode; onThemeChange: (value: ThemeMode) => void };

/** 深浅偏好即时应用 + D7「声音与触觉」双开关统一设置区（全局默认静音）。 */
export function AppearanceSettingsSection({ theme, onThemeChange }: Props) {
  const itemRefs = React.useRef<Array<HTMLButtonElement | null>>([]);
  const selectedIndex = Math.max(0, THEME_OPTIONS.findIndex((option) => option.value === theme));
  const { hapticsEnabled, foleyEnabled, setHapticsEnabled, setFoleyEnabled } =
    useSoundHapticsPreferences();
  const [showErrorDetails, setShowErrorDetails] = useShowErrorDetails();

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const delta =
      event.key === "ArrowRight" || event.key === "ArrowDown"
        ? 1
        : event.key === "ArrowLeft" || event.key === "ArrowUp"
          ? -1
          : 0;
    if (!delta) return;
    event.preventDefault();
    const nextIndex = (selectedIndex + delta + THEME_OPTIONS.length) % THEME_OPTIONS.length;
    onThemeChange(THEME_OPTIONS[nextIndex].value);
    itemRefs.current[nextIndex]?.focus();
  };

  return (
    <div id="settings-section-appearance" className="appearance-settings">
      <div
        role="radiogroup"
        aria-label="显示模式"
        className="appearance-card-grid"
        onKeyDown={handleKeyDown}
      >
        {THEME_OPTIONS.map((option, index) => {
          const checked = index === selectedIndex;
          const Icon = option.icon;
          return (
            <button
              key={option.value}
              ref={(node) => {
                itemRefs.current[index] = node;
              }}
              type="button"
              role="radio"
              aria-checked={checked}
              aria-label={option.label}
              tabIndex={checked ? 0 : -1}
              data-ink-choice="card"
              data-theme-card={option.value}
              data-checked={checked ? "true" : undefined}
              className="appearance-theme-card"
              onClick={() => onThemeChange(option.value)}
            >
              <div className="appearance-preview" data-theme={option.value} aria-hidden="true">
                <div className="appearance-preview-chrome">
                  <span />
                  <i />
                  <i />
                </div>
                <div className="appearance-preview-scene">
                  <div className="appearance-preview-bubble" />
                  <div className="appearance-preview-bubble own" />
                  <div className="appearance-preview-input">
                    <span />
                    <i />
                  </div>
                </div>
              </div>
              <div className="appearance-card-meta" aria-hidden="true">
                <span className="appearance-card-icon">
                  <Icon />
                </span>
                <div className="appearance-card-text">
                  <strong>{option.label}</strong>
                  <small>{option.caption}</small>
                </div>
                <span className="appearance-card-dot" />
              </div>
            </button>
          );
        })}
      </div>

      <section
        aria-label="声音与触觉"
        className="mt-6 border-t border-[var(--t2-line)] pt-6"
      >
        <header className="mb-3">
          <h3 className="text-sm font-semibold text-[var(--t2-ink)]">声音与触觉</h3>
        </header>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <div className="flex items-center justify-between gap-4 rounded-[4px] border border-[var(--t2-line)] bg-[var(--t2-surface-soft)] px-4 py-3.5">
            <div className="flex items-start gap-3 min-w-0">
              <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-[4px] border border-[var(--t2-line)] bg-[var(--t2-panel)] text-[var(--t2-ink-2)]">
                <Vibrate className="size-4" aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <div className="text-sm font-medium text-[var(--t2-ink)]">
                  触觉震动反馈
                </div>
                <p className="mt-0.5 text-xs leading-relaxed text-[var(--t2-ink-2)]">
                  发送消息与切换开关时的轻震反馈
                </p>
              </div>
            </div>
            <Switch
              checked={hapticsEnabled}
              onCheckedChange={setHapticsEnabled}
              aria-label="触觉震动反馈"
            />
          </div>

          <div className="flex items-center justify-between gap-4 rounded-[4px] border border-[var(--t2-line)] bg-[var(--t2-surface-soft)] px-4 py-3.5">
            <div className="flex items-start gap-3 min-w-0">
              <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-[4px] border border-[var(--t2-line)] bg-[var(--t2-panel)] text-[var(--t2-ink-2)]">
                <Volume2 className="size-4" aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <div className="text-sm font-medium text-[var(--t2-ink)]">
                  交互音效
                </div>
                <p className="mt-0.5 text-xs leading-relaxed text-[var(--t2-ink-2)]">
                  切换页面与开关时的轻柔提示音
                </p>
              </div>
            </div>
            <Switch
              checked={foleyEnabled}
              onCheckedChange={setFoleyEnabled}
              aria-label="交互音效"
            />
          </div>
        </div>
      </section>

      <section
        aria-label="排错与诊断"
        className="mt-6 border-t border-[var(--t2-line)] pt-6"
      >
        <header className="mb-3">
          <h3 className="text-sm font-semibold text-[var(--t2-ink)]">排错与诊断</h3>
        </header>
        <div className="grid grid-cols-1 gap-3">
          <div className="flex items-center justify-between gap-4 rounded-[4px] border border-[var(--t2-line)] bg-[var(--t2-surface-soft)] px-4 py-3.5">
            <div className="flex items-start gap-3 min-w-0">
              <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-[4px] border border-[var(--t2-line)] bg-[var(--t2-panel)] text-[var(--t2-ink-2)]">
                <Bug className="size-4" aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <div className="text-sm font-medium text-[var(--t2-ink)]">
                  展开错误详情
                </div>
                <p className="mt-0.5 text-xs leading-relaxed text-[var(--t2-ink-2)]">
                  默认仅显示简洁错误标题；开启后在任务、工坊与接口报错处展开错误码、状态与诊断信息
                </p>
              </div>
            </div>
            <Switch
              checked={showErrorDetails}
              onCheckedChange={setShowErrorDetails}
              aria-label="展开错误详情"
            />
          </div>
        </div>
      </section>
    </div>
  );
}
