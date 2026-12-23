"use client";

import { MCP_FEATURES, MCP_FEATURE_LABELS, MCP_LEVELS, type McpAccess, type McpFeature, type McpLevel } from "@/lib/mcp/access";
import { cn } from "@/lib/utils";

const LEVEL_LABEL: Record<McpLevel, string> = { off: "Off", read: "Read", write: "Write" };
/** Posting has no read level: it is off or on (stored as write). */
const POSTING_LEVELS = ["off", "write"] as const;
const POSTING_LABEL: Record<McpLevel, string> = { ...LEVEL_LABEL, write: "On" };

/** One row per feature with a three-way Off / Read / Write control (Posting: Off / On). Used by Settings and by Admin. */
export function ClaudeAccessSwitches({
  value,
  onChange,
  disabled,
  label = "Claude connector",
}: {
  value: McpAccess;
  onChange: (feature: McpFeature, level: McpLevel) => void;
  /** True for people who may look but not change (not an organization admin), or while a save is running. */
  disabled?: boolean;
  label?: string;
}) {
  return (
    <div className="flex flex-col divide-y" aria-label={label}>
      {MCP_FEATURES.map((feature) => (
        <div key={feature} className="flex flex-wrap items-center justify-between gap-3 py-2.5">
          <span className="flex flex-col">
            <span className="text-sm font-medium">{MCP_FEATURE_LABELS[feature]}</span>
            {feature === "posting" && <span className="text-xs text-muted-foreground">Claude can accept, schedule and post for brand admins.</span>}
          </span>
          <div role="radiogroup" aria-label={`${MCP_FEATURE_LABELS[feature]} access`} className="inline-flex overflow-hidden rounded-md border">
            {(feature === "posting" ? POSTING_LEVELS : MCP_LEVELS).map((level) => (
              <button
                key={level}
                type="button"
                role="radio"
                aria-checked={value[feature] === level}
                disabled={disabled}
                onClick={() => value[feature] !== level && onChange(feature, level)}
                className={cn(
                  "px-3 py-1.5 text-sm transition-colors border-l first:border-l-0 disabled:cursor-not-allowed",
                  value[feature] === level ? "bg-primary text-primary-foreground" : "hover:bg-muted disabled:hover:bg-transparent disabled:opacity-60",
                )}
              >
                {(feature === "posting" ? POSTING_LABEL : LEVEL_LABEL)[level]}
              </button>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
