import { ChevronLeft, ChevronRight } from "lucide-react";
import { T2Button } from "./t2-button";

export type T2PaginationProps = {
  /** 当前页码（1-indexed） */
  page: number;
  /** 总记录数 */
  total: number;
  /** 每页条数，默认 20 */
  pageSize?: number;
  /** 切换页码回调（1-indexed） */
  onPageChange: (page: number) => void;
  disabled?: boolean;
  ariaLabel?: string;
  prevAriaLabel?: string;
  nextAriaLabel?: string;
  unitLabel?: string;
  /** 单页（total <= pageSize）时是否完全隐藏整个栏，默认 false（仅展示统计摘要，隐藏冗余翻页按钮） */
  hideOnSinglePage?: boolean;
  /** 是否始终显示翻页按钮（例如定高弹窗目录需保持按钮常驻） */
  alwaysShowControls?: boolean;
  /** 紧凑模式（用于弹窗内，仅展示上/下一页与当前页码，不展开数字页码组） */
  compact?: boolean;
  className?: string;
};

function buildPageWindow(current: number, totalPages: number): Array<number | "ellipsis-start" | "ellipsis-end"> {
  if (totalPages <= 7) {
    return Array.from({ length: totalPages }, (_, index) => index + 1);
  }
  const items: Array<number | "ellipsis-start" | "ellipsis-end"> = [1];
  const start = Math.max(2, current - 1);
  const end = Math.min(totalPages - 1, current + 1);
  if (start > 2) items.push("ellipsis-start");
  for (let p = start; p <= end; p += 1) items.push(p);
  if (end < totalPages - 1) items.push("ellipsis-end");
  items.push(totalPages);
  return items;
}

export function T2Pagination({
  page,
  total,
  pageSize = 20,
  onPageChange,
  disabled = false,
  ariaLabel = "分页导航",
  prevAriaLabel = "上一页",
  nextAriaLabel = "下一页",
  unitLabel = "条",
  hideOnSinglePage = false,
  alwaysShowControls = false,
  compact = false,
  className,
}: T2PaginationProps) {
  const safeSize = Math.max(1, pageSize);
  const pageCount = Math.max(1, Math.ceil(total / safeSize));
  const currentPage = Math.min(Math.max(1, page), pageCount);

  if (total <= 0 && !alwaysShowControls) return null;
  if (total <= safeSize && hideOnSinglePage && !alwaysShowControls) return null;

  const start = total > 0 ? (currentPage - 1) * safeSize + 1 : 0;
  const end = total > 0 ? Math.min(currentPage * safeSize, total) : 0;
  const showControls = pageCount > 1 || alwaysShowControls;
  const pages = !compact && pageCount > 1 ? buildPageWindow(currentPage, pageCount) : [];

  return (
    <nav
      aria-label={ariaLabel}
      className={`t2-pagination model-browser-pagination${className ? ` ${className}` : ""}`}
      data-single-page={pageCount <= 1 ? "true" : "false"}
    >
      <span className="t2-pagination-summary">
        {total <= 0
          ? `0 ${unitLabel}`
          : pageCount > 1
            ? `显示 ${start}–${end} / 共 ${total} ${unitLabel} · 第 ${currentPage} / ${pageCount} 页`
            : `共 ${total} ${unitLabel}`}
      </span>
      {showControls && (
        <div className="t2-pagination-controls">
          <T2Button
            type="button"
            variant="ghost"
            size="icon"
            className="t2-pagination-step"
            aria-label={prevAriaLabel}
            disabled={disabled || currentPage <= 1 || total <= 0}
            onClick={() => onPageChange(currentPage - 1)}
          >
            <ChevronLeft aria-hidden="true" />
          </T2Button>
          {pages.length > 0 ? (
            <div className="t2-pagination-pages" role="group" aria-label="页码">
              {pages.map(item =>
                typeof item === "number" ? (
                  <button
                    key={item}
                    type="button"
                    className="t2-pagination-page"
                    aria-label={`第 ${item} 页`}
                    aria-current={item === currentPage ? "page" : undefined}
                    disabled={disabled}
                    onClick={() => {
                      if (item !== currentPage) onPageChange(item);
                    }}
                  >
                    {item}
                  </button>
                ) : (
                  <span key={item} className="t2-pagination-ellipsis" aria-hidden="true">
                    …
                  </span>
                ),
              )}
            </div>
          ) : pageCount > 1 ? (
            <span className="t2-pagination-compact-indicator" aria-hidden="true">
              {currentPage} / {pageCount}
            </span>
          ) : null}
          <T2Button
            type="button"
            variant="ghost"
            size="icon"
            className="t2-pagination-step"
            aria-label={nextAriaLabel}
            disabled={disabled || currentPage >= pageCount || total <= 0}
            onClick={() => onPageChange(currentPage + 1)}
          >
            <ChevronRight aria-hidden="true" />
          </T2Button>
        </div>
      )}
    </nav>
  );
}
