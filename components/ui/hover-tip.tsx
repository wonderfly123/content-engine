"use client"

import * as React from "react"

import { cn } from "@/lib/utils"
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip"

interface HoverTipProps {
  /** What the card shows. Empty (null, undefined, "") renders the children with no card. */
  content: React.ReactNode
  /** The one element to hover. It must accept a ref and pointer events (a disabled button does not: wrap it in a span). */
  children: React.ReactElement
  side?: "top" | "right" | "bottom" | "left"
  /** Keeps the card's line breaks (a caption). */
  preserveLines?: boolean
  className?: string
}

/**
 * The app's hover card, used in place of a `title` attribute (the grey browser tooltip is not used anywhere).
 * It wraps the trigger without adding an element; the card is the dark Radix tooltip from ui/tooltip.
 */
export function HoverTip({ content, children, side = "bottom", preserveLines = false, className }: HoverTipProps) {
  if (content === null || content === undefined || content === "" || content === false) return children
  return (
    <TooltipProvider delayDuration={250} skipDelayDuration={150}>
      <Tooltip>
        <TooltipTrigger asChild>{children}</TooltipTrigger>
        <TooltipContent
          side={side}
          sideOffset={6}
          className={cn(
            "max-w-80 px-3 py-2 text-left text-[12px] leading-snug break-words",
            preserveLines && "whitespace-pre-line",
            className
          )}
        >
          <div className="max-h-60 overflow-y-auto">{content}</div>
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  )
}
