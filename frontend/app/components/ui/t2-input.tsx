import * as React from "react";

import { cn } from "~/lib/utils";

/**
 * T² 单行输入框（指南 G-C2）：底线式，聚焦时底线加粗、左侧出现墨色块。
 * 出错时设置 aria-invalid，外观由 .t2-field 统一处理；标签与提示由调用方的 label 承担。
 */
function T2Input({ className, type, ...props }: React.ComponentProps<"input">) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(
        "t2-field flex h-10 w-full min-w-0 px-3.5 py-2 text-[15px] md:text-sm",
        className,
      )}
      {...props}
    />
  );
}

export { T2Input };
