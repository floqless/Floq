import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "cn"
import { Slot } from "radix-ui"

const MATERIAL_VARIANTS = new Set(["primary", "secondary", "destructive"])

const buttonVariants = cva(
  "group/button inline-flex shrink-0 cursor-pointer items-center justify-center rounded-lg border border-transparent bg-clip-padding text-sm font-medium whitespace-nowrap transition-[background-color,border-color,color,scale] duration-150 ease-out-strong outline-none select-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/70 focus-visible:ring-offset-2 focus-visible:ring-offset-background active:not-aria-[haspopup]:scale-[0.97] motion-reduce:active:scale-100 disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        // The one action the view is for: near-black (white on dark), at most one per view.
        primary:
          "bg-primary font-semibold text-primary-foreground shadow-(--button-primary-shadow) hover:bg-primary-hover",
        // Every other labelled action: a quiet raised key with a hairline edge.
        secondary:
          "border-(--button-edge) bg-(--button-fill) text-foreground shadow-(--button-shadow) hover:bg-(--button-fill-hover) aria-expanded:bg-(--button-fill-hover)",
        ghost:
          "hover:bg-foreground/7 hover:text-foreground aria-expanded:bg-foreground/7 aria-expanded:text-foreground dark:hover:bg-foreground/10 dark:aria-expanded:bg-foreground/10",
        destructive:
          "bg-destructive/10 text-destructive hover:bg-destructive/20 focus-visible:border-destructive/40 focus-visible:ring-destructive/20 dark:bg-destructive/20 dark:hover:bg-destructive/30 dark:focus-visible:ring-destructive/40",
        link: "text-primary-text underline-offset-4 hover:underline",
      },
      size: {
        default:
          "h-8 gap-1.5 px-3 has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2",
        xs: "h-6 gap-1 rounded-[min(var(--radius-md),10px)] px-2 text-xs in-data-[slot=button-group]:rounded-lg has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*='size-'])]:size-3",
        sm: "h-7 gap-1 rounded-[min(var(--radius-md),12px)] px-2.5 text-[0.8rem] in-data-[slot=button-group]:rounded-lg has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*='size-'])]:size-3.5",
        lg: "h-10 gap-2 px-4 has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2",
        icon: "size-8",
        "icon-xs":
          "size-6 rounded-[min(var(--radius-md),10px)] in-data-[slot=button-group]:rounded-lg [&_svg:not([class*='size-'])]:size-3",
        "icon-sm":
          "size-7 rounded-[min(var(--radius-md),12px)] in-data-[slot=button-group]:rounded-lg",
        "icon-lg": "size-9",
      },
    },
    defaultVariants: {
      variant: "primary",
      size: "default",
    },
  }
)

function Button({
  className,
  variant = "primary",
  size = "default",
  asChild = false,
  material,
  loading = false,
  children,
  disabled,
  ...props
}: React.ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean
    /** Force (true) or forbid (false) the floq-button styling. Default: automatic by variant and size. */
    material?: boolean
    /** Disables the button, sets aria-busy and shows a spinner. */
    loading?: boolean
  }) {
  // The floq-button material is reserved for labelled primary, secondary and destructive buttons. Ghost, link and
  // icon buttons stay flat.
  const useMaterial = !asChild && (material ?? (MATERIAL_VARIANTS.has(variant ?? "primary") && !String(size).startsWith("icon")))
  const classes = cn(buttonVariants({ variant, size }), useMaterial && "floq-button", className)
  const busy = loading ? { "aria-busy": true as const } : {}
  const isDisabled = disabled || loading
  const content = loading ? (
    <>
      <span aria-hidden="true" className="size-3.5 shrink-0 animate-spin rounded-full border-2 border-current border-t-transparent motion-reduce:animate-none" />
      {children}
    </>
  ) : children

  if (asChild) {
    return (
      <Slot.Root
        data-slot="button"
        data-variant={variant}
        data-size={size}
        className={classes}
        {...(disabled ? { "aria-disabled": true } : {})}
        {...props}
      >{children}</Slot.Root>
    )
  }

  return (
    <button
      data-slot="button"
      {...(useMaterial ? { "data-floq-variant": variant ?? "primary" } : { "data-variant": variant })}
      data-size={size}
      className={classes}
      disabled={isDisabled}
      {...busy}
      {...props}
    >{content}</button>
  )
}

export { Button, buttonVariants }
