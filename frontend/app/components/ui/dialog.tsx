import * as React from "react"
import { XIcon } from "lucide-react"
import { Dialog as DialogPrimitive } from "radix-ui"

import { cn } from "~/lib/utils"
import { T2Button } from "~/components/ui/t2-button"

const DialogModalContext = React.createContext(true)

function Dialog({
  modal = true,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Root>) {
  return (
    <DialogModalContext.Provider value={modal}>
      <DialogPrimitive.Root data-slot="dialog" modal={modal} {...props} />
    </DialogModalContext.Provider>
  )
}

function DialogTrigger({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Trigger>) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />
}

function DialogPortal({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Portal>) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />
}

function DialogOverlay({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Overlay>) {
  return (
    <DialogPrimitive.Overlay
      data-slot="dialog-overlay"
      className={cn(
        "theme-dialog-backdrop t2-overlay-backdrop",
        className
      )}
      {...props}
    />
  )
}

// Radix pauses the modal scope while a portal popover owns its child scope.
// During that handoff, keep the modal's own Tab edges working.
function wrapModalTab(event: React.KeyboardEvent<HTMLDivElement>) {
  if (event.defaultPrevented || event.key !== "Tab" || event.altKey || event.ctrlKey || event.metaKey) return

  const content = event.currentTarget
  const active = content.ownerDocument.activeElement
  if (content.dataset.state !== "open" || !(active instanceof HTMLElement)
    || active.closest('[role="dialog"], [role="alertdialog"]') !== content || event.target !== active) return

  const candidates = Array.from(content.querySelectorAll<HTMLElement>(
    "button, input, select, textarea, a[href], area[href], summary, iframe, audio[controls], video[controls], [tabindex]",
  )).filter(element => element.tabIndex >= 0 && !element.matches(':disabled, input[type="hidden"]')
    && !element.closest('[inert], [hidden], [aria-hidden="true"]')
    && element.getClientRects().length > 0 && getComputedStyle(element).visibility === "visible")

  // A checked native radio owns the group's tab stop.
  const stops = candidates.filter(element => !(element instanceof HTMLInputElement)
    || element.type !== "radio" || !element.name || element.checked
    || !candidates.some(checked => checked instanceof HTMLInputElement && checked.type === "radio"
      && checked.form === element.form && checked.name === element.name && checked.checked))
  const order = (element: HTMLElement) => element.tabIndex || Number.MAX_SAFE_INTEGER
  stops.sort((left, right) => order(left) - order(right))
  const first = stops[0], last = stops.at(-1)
  const from = event.shiftKey ? first : last
  const to = event.shiftKey ? last : first
  if (active === from && to) {
    event.preventDefault()
    to.focus({ preventScroll: true })
    if (to !== active && to instanceof HTMLInputElement && content.ownerDocument.activeElement === to) to.select()
  }
}

function DialogContent({
  className,
  children,
  showCloseButton = true,
  presentation = "default",
  onKeyDown,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & {
  showCloseButton?: boolean
  presentation?: "default" | "themed"
}) {
  const modal = React.useContext(DialogModalContext)
  return (
    <DialogPortal data-slot="dialog-portal">
      <DialogOverlay className={presentation === "themed" ? "theme-dialog-backdrop-custom" : undefined} />
      <DialogPrimitive.Content
        data-slot="dialog-content"
        className={cn(
          presentation === "themed" ? "theme-dialog-panel" : "t2-dialog-surface fixed top-[50%] left-[50%] z-[var(--t2-z-dialog,60)] grid w-full max-w-[calc(100%-2rem)] translate-x-[-50%] translate-y-[-50%] gap-4 rounded-[8px] border border-[var(--t2-line-strong)] bg-[var(--t2-panel)] p-6 shadow-[var(--t2-shadow-float)] outline-none sm:max-w-lg",
          className
        )}
        {...props}
        onKeyDown={(event) => {
          onKeyDown?.(event)
          if (modal) wrapModalTab(event)
        }}
      >
        {children}
        {showCloseButton && (
          <DialogPrimitive.Close asChild>
            <T2Button type="button" variant="ghost" size="icon" aria-label="关闭弹窗"
              className="absolute top-4 right-4 size-9">
              <XIcon aria-hidden="true" />
            </T2Button>
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Content>
    </DialogPortal>
  )
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-header"
      className={cn("flex flex-col gap-2 text-center sm:text-left", className)}
      {...props}
    />
  )
}

function DialogFooter({
  className,
  showCloseButton = false,
  children,
  ...props
}: React.ComponentProps<"div"> & {
  showCloseButton?: boolean
}) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        "flex flex-col-reverse gap-2 sm:flex-row sm:justify-end",
        className
      )}
      {...props}
    >
      {children}
      {showCloseButton && (
        <DialogPrimitive.Close asChild>
          <T2Button variant="outline">Close</T2Button>
        </DialogPrimitive.Close>
      )}
    </div>
  )
}

function DialogTitle({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Title>) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn("text-lg leading-none font-semibold", className)}
      {...props}
    />
  )
}

function DialogDescription({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn("text-sm text-muted-foreground", className)}
      {...props}
    />
  )
}

export {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
}
