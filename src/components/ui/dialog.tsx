"use client"

import * as React from "react"
import { Dialog as DialogPrimitive } from "radix-ui"

import { useTranslations } from "next-intl"

import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { letEscapeThrough } from "@/components/ui/escape-local"
import { keepOpenForToasts } from "@/components/ui/toast-outside"
import { XIcon } from "lucide-react"

function Dialog({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Root>) {
  return <DialogPrimitive.Root data-slot="dialog" {...props} />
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

function DialogClose({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Close>) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />
}

function DialogOverlay({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Overlay>) {
  return (
    <DialogPrimitive.Overlay
      data-slot="dialog-overlay"
      className={cn(
        "fixed inset-0 isolate z-50 bg-scrim duration-(--dur-base) supports-backdrop-filter:backdrop-blur-[2px] data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0 data-closed:duration-(--dur-fast)",
        className
      )}
      {...props}
    />
  )
}

/** A search box filters a list; nothing typed in one is lost by closing it. */
const isSearch = (target: EventTarget): boolean => target instanceof Element && target.closest('[data-slot="command"]') !== null

/**
 * --popover surface, 1px hairline, 10px radius, 20px padding, shadow-3.
 *
 * `grid-cols-1` because a grid's own column is as wide as the longest name in
 * it that does not wrap: on a phone a project's name pushed the buttons of
 * "New task" out of the window, past the edge of the screen.
 *
 * ONCE SOMETHING IS FILLED IN, A PRESS BESIDE THE DIALOG NO LONGER CLOSES IT:
 * it is the one way out that is mostly taken by accident, and it took the
 * words with it. Cancel, the cross and Escape still do. `filled` is for one
 * that OPENS with somebody's words in it: a refused reply, come back.
 */
function DialogContent({
  className,
  children,
  showCloseButton = true,
  filled = false,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & {
  showCloseButton?: boolean
  filled?: boolean
}) {
  const t = useTranslations("common")
  const [filledIn, setFilledIn] = React.useState(filled)
  return (
    <DialogPortal>
      <DialogOverlay />
      <DialogPrimitive.Content
        data-slot="dialog-content"
        className={cn(
          "fixed top-1/2 left-1/2 z-50 grid w-full max-w-[calc(100%-2rem)] grid-cols-1 -translate-x-1/2 -translate-y-1/2 gap-4 rounded-card border border-border bg-popover p-5 text-sm text-popover-foreground shadow-(--shadow-3) duration-(--dur-base) ease-entrance outline-none sm:max-w-md data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95 data-closed:duration-(--dur-fast) data-closed:ease-exit",
          className
        )}
        {...props}
        onInput={(event) => {
          props.onInput?.(event)
          if (!isSearch(event.target)) setFilledIn(true)
        }}
        onEscapeKeyDown={letEscapeThrough(props.onEscapeKeyDown)}
        onInteractOutside={keepOpenForToasts((event) => {
          props.onInteractOutside?.(event)
          if (filledIn) event.preventDefault()
        })}
        // This component outlives the dialog it draws: the next opening is blank.
        onCloseAutoFocus={(event) => {
          setFilledIn(false)
          props.onCloseAutoFocus?.(event)
        }}
      >
        {children}
        {showCloseButton && (
          <DialogPrimitive.Close data-slot="dialog-close" asChild>
            <Button variant="ghost" className="absolute top-3 right-3" size="icon-xs">
              <XIcon />
              <span className="sr-only">{t("close")}</span>
            </Button>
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
      className={cn("flex flex-col gap-1.5", className)}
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
  const t = useTranslations("common")
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        "-mx-5 -mb-5 flex flex-col-reverse gap-2 rounded-b-card border-t border-border bg-muted p-4 sm:flex-row sm:justify-end",
        className
      )}
      {...props}
    >
      {children}
      {showCloseButton && (
        <DialogPrimitive.Close asChild>
          <Button variant="outline">{t("close")}</Button>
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
      // `pr-6`: the cross stands beside the title's first line.
      className={cn("pr-6 text-lg leading-tight font-semibold text-foreground", className)}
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
      className={cn(
        "text-sm text-muted-foreground *:[a]:underline *:[a]:underline-offset-3 *:[a]:hover:text-foreground",
        className
      )}
      {...props}
    />
  )
}

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
}
