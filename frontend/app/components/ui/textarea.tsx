import * as React from "react";

import { cn } from "~/lib/utils";

/**
 * T² 多行输入框（指南 G-C2）：与 T2Input 同一套底线外观。
 * 字数计数由外层字段标签显示，这里只负责输入本身。
 */
const Textarea = React.forwardRef<HTMLTextAreaElement, React.ComponentProps<"textarea">>(function Textarea(
  { className, ...props },
  ref
) {
  return (
    <textarea
      ref={ref}
      data-slot="textarea"
      className={cn(
        "t2-field soft-scrollbar flex min-h-20 w-full resize-none overflow-y-auto px-3.5 py-3 text-[15px] md:text-sm",
        className
      )}
      {...props}
    />
  );
});

export { Textarea };
