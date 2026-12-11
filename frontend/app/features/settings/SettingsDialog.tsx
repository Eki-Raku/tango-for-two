import type { ComponentProps } from "react";
import { ThemedDialog } from "~/components/ui/themed-dialog";
import { useSettingsPending, useSettingsVisible } from "./useSettingsApi";

type Props = ComponentProps<typeof ThemedDialog>;

/** 保活模块隐藏时收起弹窗，并将未保存退出确认统一交由 ThemedDialog 托管。 */
export function SettingsDialog({ open, dirty = false, ...props }: Props) {
  const visible = useSettingsVisible();
  const active = open && visible;
  useSettingsPending(Boolean(open && dirty));

  return <ThemedDialog {...props} open={active} dirty={dirty} />;
}
