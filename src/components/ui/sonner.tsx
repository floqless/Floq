import { useEffect } from "react"
import { useTheme } from "next-themes"
import { Toaster as Sonner, useSonner, toast as rawToast, type ToasterProps } from "sonner"
import { sonnerIcons, toastIcons, getToastIcon, resolveToastIcon, ensureToastIcon } from "@/lib/toast-icons"

// Patch sonner's toast.message globally so calls through `import { toast } from "sonner"`
// automatically receive the default message icon when none is provided.
const originalMessage = rawToast.message
if (originalMessage) {
  rawToast.message = (message, data) => originalMessage(message, { icon: sonnerIcons.message, ...data })
}

const toastClassNames = {
  toast: "cn-toast",
  title: "cn-toast-title",
  description: "cn-toast-description",
  content: "cn-toast-content",
  icon: "cn-toast-icon",
  closeButton: "cn-toast-close",
  actionButton: "cn-toast-action",
  cancelButton: "cn-toast-cancel",
  success: "cn-toast-success",
  info: "cn-toast-info",
  warning: "cn-toast-warning",
  error: "cn-toast-error",
  loading: "cn-toast-loading",
}

const Toaster = ({ toastOptions, ...props }: ToasterProps) => {
  const { theme = "system" } = useTheme()
  // One notch, a queue behind it: the front toast shows "+N more" for the rest.
  const count = useSonner().toasts.length
  const pending = Math.max(0, count - 1)

  // Swipe polish on top of sonner's gesture: fade with drag distance, and Escape (with focus inside
  // the toasts) dismisses the front toast, where sonner's own Escape only collapses the stack.
  // Also guarantees that every toast in the DOM has an icon element rendered in its icon slot.
  useEffect(() => {
    if (count === 0) return
    const list = document.querySelector<HTMLElement>("[data-sonner-toaster]")
    if (!list) return
    list.querySelectorAll<HTMLElement>("[data-sonner-toast]").forEach((el) => ensureToastIcon(el))
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        if (record.type === "childList") {
          for (const node of record.addedNodes) {
            if (node instanceof HTMLElement) {
              if (node.matches("[data-sonner-toast]")) ensureToastIcon(node)
              else node.querySelectorAll<HTMLElement>("[data-sonner-toast]").forEach((el) => ensureToastIcon(el))
            }
          }
        }
        const el = record.target as HTMLElement
        if (!el.matches?.("[data-sonner-toast]")) continue
        ensureToastIcon(el)
        const x = parseFloat(el.style.getPropertyValue("--swipe-amount-x")) || 0
        const y = parseFloat(el.style.getPropertyValue("--swipe-amount-y")) || 0
        const fade = (1 - Math.min(Math.hypot(x, y) / 160, 1) * 0.45).toFixed(3)
        if (el.style.getPropertyValue("--toast-drag-fade") !== fade) el.style.setProperty("--toast-drag-fade", fade)
      }
    })
    observer.observe(list, { attributes: true, attributeFilter: ["style"], subtree: true, childList: true })
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return
      const target = event.target as Element | null
      if (!target?.closest("[data-sonner-toaster]")) return
      const toast = target.closest<HTMLElement>("[data-sonner-toast]") ?? list.querySelector<HTMLElement>('[data-sonner-toast][data-front="true"]')
      toast?.querySelector<HTMLButtonElement>(".cn-toast-close")?.click()
    }
    document.addEventListener("keydown", onKeyDown)
    return () => {
      observer.disconnect()
      document.removeEventListener("keydown", onKeyDown)
    }
  }, [count])

  return (
    <Sonner
      {...props}
      theme={theme as ToasterProps["theme"]}
      className={pending > 0 ? "toaster group" : "toaster toaster-solo group"}
      position="top-center"
      offset={52}
      mobileOffset={{ top: "calc(env(safe-area-inset-top) + 52px)", left: 12, right: 12 }}
      visibleToasts={3}
      gap={8}
      expand={false}
      swipeDirections={["top", "left", "right"]}
      closeButton
      icons={sonnerIcons}
      style={
        {
          "--normal-bg": "var(--popover)",
          "--normal-text": "var(--popover-foreground)",
          "--normal-border": "var(--border)",
          "--border-radius": "var(--radius)",
          "--toast-pending": pending,
        } as React.CSSProperties
      }
      toastOptions={{
        ...toastOptions,
        unstyled: true,
        closeButton: true,
        duration: 5000,
        closeButtonAriaLabel: "Dismiss notification",
        classNames: {
          ...toastOptions?.classNames,
          ...toastClassNames,
        },
      }}
    />
  )
}

const toast = Object.assign(
  (message: Parameters<typeof rawToast>[0], data?: Parameters<typeof rawToast>[1]) => {
    return rawToast(message, { icon: sonnerIcons.default, ...data })
  },
  rawToast,
  {
    message: (message: Parameters<typeof rawToast.message>[0], data?: Parameters<typeof rawToast.message>[1]) => {
      return rawToast.message(message, { icon: sonnerIcons.message, ...data })
    },
  }
)

export { Toaster, toast, sonnerIcons, toastIcons, getToastIcon, resolveToastIcon }
