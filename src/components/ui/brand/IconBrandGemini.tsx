import * as React from "react"
import { cn } from "cn"

export interface IconBrandGeminiProps
  extends Partial<Omit<React.ComponentPropsWithoutRef<"svg">, "stroke">> {
  size?: string | number
  title?: string
}

// Four-pointed spark.
const PATH = "M12 1Q12.800 11.200 23 12Q12.800 12.800 12 23Q11.200 12.800 1 12Q11.200 11.200 12 1Z"

const IconBrandGemini = React.forwardRef<SVGSVGElement, IconBrandGeminiProps>(
  ({ size = 24, title, className, color = "#4285f4", ...props }, ref) => (
    <svg
      ref={ref}
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      width={size}
      height={size}
      role="img"
      aria-label={title ?? "Gemini"}
      fill={color}
      className={cn("shrink-0", className)}
      {...props}
    >
      {title && <title>{title}</title>}
      <path d={PATH} />
    </svg>
  )
)
IconBrandGemini.displayName = "IconBrandGemini"

export default IconBrandGemini
