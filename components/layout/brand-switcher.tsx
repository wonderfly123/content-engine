"use client";

import { useEffect, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Check, ChevronsUpDown, Plus } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { accentInUse, isHexColor, type AppColors } from "@/lib/brands/app-colors";
import {
  DEFAULT_BRAND_SLUG,
  useBrandStore,
  type Brand,
} from "@/lib/stores/brand-store";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { withBrand } from "@/lib/reels/cut-display";
import { cn } from "@/lib/utils";
import type { OrganizationRole } from "@/lib/auth/roles";

interface BrandSwitcherProps {
  collapsed?: boolean;
}

interface ApiBrandRow {
  id: string;
  name: string;
  slug: string;
  status: "draft" | "active" | "archived";
  chatsEnabled?: boolean;
  commentRepliesEnabled?: boolean;
  appColors?: AppColors | null;
  role?: OrganizationRole;
}

interface ApiBrands {
  brands: ApiBrandRow[];
  /** The caller's role in their own organization. */
  role: OrganizationRole | null;
}

async function fetchBrands(): Promise<ApiBrands> {
  const res = await fetch("/api/brands", { cache: "no-store" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const json = (await res.json()) as Partial<ApiBrands>;
  return { brands: json.brands ?? [], role: json.role ?? null };
}

export function BrandSwitcher({ collapsed = false }: BrandSwitcherProps) {
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams();
  const [open, setOpen] = useState(false);
  const { active, brands, workspaceRole, setActive, setBrands, markLoaded } = useBrandStore();

  // Live brand list from the API; on error the store keeps what it had (nothing, for a new user).
  const { data, error } = useQuery({
    queryKey: ["brands"],
    queryFn: fetchBrands,
    staleTime: 60_000,
    retry: 1,
  });

  useEffect(() => {
    if (!data) return;
    const activeOnly = data.brands
      .filter((b) => b.status === "active")
      .map((b) => ({ id: b.id, name: b.name, slug: b.slug, chatsEnabled: b.chatsEnabled === true, commentRepliesEnabled: b.commentRepliesEnabled === true, appColors: b.appColors ?? null, role: b.role }));
    const next = activeOnly;
    setBrands(next, data.role);
    // A saved brand (ce.brand) the caller can no longer see is dropped for one they can.
    const current = active ? next.find((b) => b.id === active.id) : undefined;
    if (!current) {
      setActive(next.find((b) => b.slug === DEFAULT_BRAND_SLUG) ?? next[0] ?? null);
    } else if (current.name !== active!.name || current.slug !== active!.slug || current.chatsEnabled !== active!.chatsEnabled || current.commentRepliesEnabled !== active!.commentRepliesEnabled || current.role !== active!.role || JSON.stringify(current.appColors ?? null) !== JSON.stringify(active!.appColors ?? null)) {
      // The brand was renamed, had Chats or comment replies switched, or its colours or the caller's role changed: use the new values, not the ones saved in this browser.
      setActive(current);
    }
  }, [data, active, setActive, setBrands]);

  // A failed list also ends the wait, so pages say "no brand" instead of "Loading…" forever.
  useEffect(() => {
    if (error) markLoaded();
  }, [error, markLoaded]);

  // Each brand's own accent for its dot in the list. Saved brands are checked before reaching a style.
  const dots = new Map(brands.map((b) => [b.id, accentInUse(b.appColors)]));
  const anyDot = [...dots.values()].some(isHexColor);

  const handleSelect = (brand: Brand) => {
    setActive(brand);
    setOpen(false);
    // Stay on this page with the new brand; page-specific parameters (an open cut) belong to the old brand and are dropped.
    router.push(`${pathname}?${withBrand(search, brand.slug)}`);
  };

  const handleAddBrand = () => {
    setOpen(false);
    router.push("/onboarding");
  };

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          className={cn(
            "w-full justify-between gap-3 px-3 has-[>svg]:px-3",
            collapsed && "px-2 justify-center",
          )}
          aria-label="Switch brand"
        >
          {collapsed ? (
            <span className="text-xs font-semibold">
              {(active?.name ?? "?").slice(0, 1).toUpperCase()}
            </span>
          ) : (
            <>
              <span className="flex min-w-0 items-center gap-2">
                <span className="hidden h-2 w-2 shrink-0 rounded-full bg-primary branded:block" aria-hidden="true" />
                <span className="truncate text-left">
                  {active?.name ?? "Select brand"}
                </span>
              </span>
              <ChevronsUpDown className="h-4 w-4 opacity-60 shrink-0" aria-hidden="true" />
            </>
          )}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="z-[60] w-56 bg-popover">
        <DropdownMenuLabel>Brands</DropdownMenuLabel>
        {brands.map((brand) => (
          <DropdownMenuItem
            key={brand.id}
            onSelect={() => handleSelect(brand)}
            className="flex items-center justify-between"
          >
            <span className="flex items-center gap-2">
              {/* A brand without a colour keeps an empty space, so the names stay in line. */}
              {anyDot && <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: dots.get(brand.id) ?? "transparent" }} aria-hidden="true" />}
              {brand.name}
            </span>
            {active?.id === brand.id && (
              <Check className="h-4 w-4" aria-hidden="true" />
            )}
          </DropdownMenuItem>
        ))}
        {workspaceRole === "organization_admin" && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={handleAddBrand}>
              <Plus className="mr-2 h-4 w-4" aria-hidden="true" />
              Add brand
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
