import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"

import { cn } from "@/lib/utils"

const badgeVariants = cva(
  "inline-flex items-center gap-1 whitespace-nowrap border px-2 py-1 font-label text-base font-normal uppercase leading-none tracking-wider",
  {
    variants: {
      variant: {
        default: "border-primary bg-primary text-primary-foreground",
        secondary: "border-input bg-secondary text-secondary-foreground",
        destructive: "border-destructive bg-danger-soft text-destructive",
        outline: "border-current text-foreground",
        // Status inks: done or paid, waiting on someone, for information.
        success: "border-success bg-success-soft text-success",
        warning: "border-warning bg-warning-soft text-warning",
        info: "border-info bg-info-soft text-info",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
)

export interface BadgeProps
  extends React.HTMLAttributes<HTMLDivElement>,
    VariantProps<typeof badgeVariants> {}

function Badge({ className, variant, ...props }: BadgeProps) {
  return (
    <div className={cn(badgeVariants({ variant }), className)} {...props} />
  )
}

export { Badge, badgeVariants }
