"use client"

import * as React from "react"
import { XIcon } from "lucide-react"
import { Dialog as SheetPrimitive } from "radix-ui"

import { cn } from "~/lib/utils"
import { UNSAVED_CHANGES_COPY, useUnsavedDialogGuard } from "~/components/transition/unsavedChangesContext"
import { DialogOverlay } from "./dialog"
import { T2Button } from "./t2-button"
import { ThemedDialog } from "./themed-dialog"

type SheetProps = React.ComponentProps<typeof SheetPrimitive.Root> & {
  dirty?: boolean
  busy?: boolean
  onDiscard?: () => void
  discardTitle?: string
  discardDescription?: string
  discardConfirmLabel?: string
  discardCancelLabel?: string
}

function Sheet({
  dirty = false,
  busy = false,
  onDiscard,
  discardTitle,
  discardDescription,
  discardConfirmLabel,
  discardCancelLabel,
  open,
  onOpenChange,
  children,
  ...props
}: SheetProps) {
  const activeOpen = Boolean(open)
  const { pendingAction, requestLeave, cancelLeave, confirmLeave } = useUnsavedDialogGuard({
    open: activeOpen,
    dirty,
    busy,
    onClose: () => onOpenChange?.(false),
    onDiscard,
  })

  return (
    <SheetPrimitive.Root
      data-slot="sheet"
      open={open}
      onOpenChange={next => {
        if (next) {
          onOpenChange?.(true)
          return
        }
        if (dirty || busy) {
          requestLeave("close")
          return
        }
        onOpenChange?.(false)
      }}
      {...props}
    >
      {children}
      {activeOpen && pendingAction ? (
        <ThemedDialog
          open
          dirty={false}
          title={discardTitle ?? UNSAVED_CHANGES_COPY.title}
          description={discardDescription ?? UNSAVED_CHANGES_COPY.description}
          confirmLabel={discardConfirmLabel ?? UNSAVED_CHANGES_COPY.confirmLabel}
          cancelLabel={discardCancelLabel ?? UNSAVED_CHANGES_COPY.cancelLabel}
          onClose={cancelLeave}
          onConfirm={confirmLeave}
        />
      ) : null}
    </SheetPrimitive.Root>
  )
}

function SheetTrigger({
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Trigger>) {
  return <SheetPrimitive.Trigger data-slot="sheet-trigger" {...props} />
}

function SheetClose({
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Close>) {
  return <SheetPrimitive.Close data-slot="sheet-close" {...props} />
}

function SheetPortal({
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Portal>) {
  return <SheetPrimitive.Portal data-slot="sheet-portal" {...props} />
}

function SheetOverlay({
  className,
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Overlay>) {
  return <DialogOverlay data-slot="sheet-overlay" className={className} {...props} />
}

function SheetContent({
  className,
  children,
  side = "right",
  showCloseButton = true,
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Content> & {
  side?: "top" | "right" | "bottom" | "left"
  showCloseButton?: boolean
}) {
  return (
    <SheetPortal>
      <SheetOverlay />
      <SheetPrimitive.Content
        data-slot="sheet-content"
        data-side={side}
        className={cn(
          "t2-sheet-surface fixed z-[var(--t2-z-dialog,60)] flex flex-col gap-4 border-[var(--t2-line-strong)] bg-[var(--t2-panel)] shadow-[var(--t2-shadow-float)]",
          side === "right" &&
            "inset-y-0 right-0 h-full w-3/4 border-l sm:max-w-sm",
          side === "left" &&
            "inset-y-0 left-0 h-full w-3/4 border-r sm:max-w-sm",
          side === "top" &&
            "inset-x-0 top-0 h-auto border-b",
          side === "bottom" &&
            "inset-x-0 bottom-0 h-auto border-t",
          className
        )}
        {...props}
      >
        {children}
        {showCloseButton && (
          <SheetPrimitive.Close asChild>
            <T2Button type="button" variant="ghost" size="icon" aria-label="关闭面板" className="absolute top-3 right-3 size-11">
              <XIcon aria-hidden="true" />
            </T2Button>
          </SheetPrimitive.Close>
        )}
      </SheetPrimitive.Content>
    </SheetPortal>
  )
}

function SheetHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sheet-header"
      className={cn("flex flex-col gap-1.5 p-4", className)}
      {...props}
    />
  )
}

function SheetFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sheet-footer"
      className={cn("mt-auto flex flex-col gap-2 p-4", className)}
      {...props}
    />
  )
}

function SheetTitle({
  className,
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Title>) {
  return (
    <SheetPrimitive.Title
      data-slot="sheet-title"
      className={cn("font-semibold text-foreground", className)}
      {...props}
    />
  )
}

function SheetDescription({
  className,
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Description>) {
  return (
    <SheetPrimitive.Description
      data-slot="sheet-description"
      className={cn("text-sm text-muted-foreground", className)}
      {...props}
    />
  )
}

export {
  Sheet,
  SheetTrigger,
  SheetClose,
  SheetContent,
  SheetHeader,
  SheetFooter,
  SheetTitle,
  SheetDescription,
}
