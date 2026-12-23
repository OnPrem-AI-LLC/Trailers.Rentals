import * as React from "react"
import { Slot } from "@radix-ui/react-slot"
import { cva, type VariantProps } from "class-variance-authority"

import { cn } from "@/lib/utils"

// A solid button that cannot be pressed yet: an empty plate with a dashed edge,
// so it reads as waiting and not as faded paint.
const INACTIVE = "disabled:border-2 disabled:border-dashed disabled:border-maroon disabled:bg-card disabled:text-maroon disabled:shadow-none"

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap font-label font-normal uppercase leading-none tracking-wider transition-colors disabled:pointer-events-none [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default: `keyline-thin bg-primary text-primary-foreground hover:brightness-125 ${INACTIVE}`,
        destructive:
          "bg-destructive text-destructive-foreground hover:bg-destructive/85 disabled:opacity-60",
        outline:
          "border-2 border-primary bg-transparent text-primary hover:bg-accent hover:text-accent-foreground disabled:border-dashed disabled:border-input disabled:text-muted-foreground",
        secondary:
          "border border-input bg-secondary text-secondary-foreground hover:bg-accent hover:text-accent-foreground disabled:opacity-60",
        ghost: "text-primary hover:bg-accent hover:text-accent-foreground disabled:opacity-60",
        link: "text-primary underline underline-offset-4 hover:decoration-2",
        // The strongest button on the page: solid, with an engraved line inside
        // the edge. Maroon on paper; turns gold by itself inside a Band.
        rent: `keyline bg-primary text-primary-foreground hover:brightness-125 ${INACTIVE}`,
        // The same in gold, wherever it is placed.
        "rent-gold":
          "keyline bg-gold text-ink [--keyline-ground:hsl(var(--gold))] [--keyline:var(--ink)] hover:brightness-110",
      },
      size: {
        default: "h-11 px-4 text-xl",
        sm: "h-11 px-3 text-lg md:h-9",
        lg: "h-14 px-8 text-[1.75rem]",
        // Full-size rent button: "Rent this trailer".
        xl: "min-h-[58px] px-6 py-1.5 text-[1.9375rem]",
        icon: "h-11 w-11",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, ...props }, ref) => {
    const Comp = asChild ? Slot : "button"
    return (
      <Comp
        className={cn(buttonVariants({ variant, size, className }))}
        ref={ref}
        {...props}
      />
    )
  }
)
Button.displayName = "Button"

export { Button, buttonVariants }
