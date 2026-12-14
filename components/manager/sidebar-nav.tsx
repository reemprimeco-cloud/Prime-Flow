"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Activity,
  Archive,
  BarChart3,
  Bell,
  CalendarDays,
  Contact,
  FileText,
  Gauge,
  HeartPulse,
  LayoutGrid,
  PackageCheck,
  PackageSearch,
  Users,
} from "lucide-react";

import { cn } from "@/lib/utils";

const NAV_ITEMS = [
  { href: "/dashboard", label: "Dashboard", icon: LayoutGrid },
  { href: "/quote-requests", label: "Quote Requests", icon: FileText },
  { href: "/operations", label: "Operations", icon: Activity },
  { href: "/calendar", label: "Calendar", icon: CalendarDays },
  { href: "/workload", label: "Workload", icon: Gauge },
  { href: "/employees", label: "Employees", icon: Users },
  { href: "/customers", label: "Customers", icon: Contact },
  { href: "/material-requests", label: "Material Requests", icon: PackageSearch },
  { href: "/notifications", label: "Notification Center", icon: Bell },
  { href: "/reports", label: "Reports", icon: BarChart3 },
  { href: "/completed-orders", label: "Completed Orders", icon: PackageCheck },
  { href: "/archive", label: "Archive", icon: Archive },
  { href: "/diagnostics", label: "Diagnostics", icon: HeartPulse },
] as const;

interface SidebarNavProps {
  /** Fires after a real navigation link is clicked — lets the mobile drawer close itself. */
  onNavigate?: () => void;
  /** Counts shown as a pill beside a nav item, keyed by its href. */
  badges?: Record<string, number>;
}

export function SidebarNav({ onNavigate, badges }: SidebarNavProps = {}) {
  const pathname = usePathname();

  return (
    <nav className="flex flex-col gap-1">
      {NAV_ITEMS.map(({ href, label, icon: Icon, ...rest }) => {
        const comingSoon = "comingSoon" in rest && rest.comingSoon;
        const isActive = pathname === href || pathname.startsWith(`${href}/`);

        if (comingSoon) {
          return (
            <span
              key={href}
              title="Coming in a later phase"
              className="flex cursor-not-allowed items-center gap-3 rounded-xl px-3.5 py-2.5 text-sm font-medium text-muted-foreground/50"
            >
              <Icon className="size-[18px] shrink-0" />
              {label}
              <span className="ml-auto rounded-full bg-muted px-1.5 py-0.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Soon
              </span>
            </span>
          );
        }

        return (
          <Link
            key={href}
            href={href}
            onClick={onNavigate}
            className={cn(
              "flex items-center gap-3 rounded-xl px-3.5 py-2.5 text-sm font-medium transition-colors",
              isActive
                ? "bg-secondary text-secondary-foreground"
                : "text-muted-foreground hover:bg-muted hover:text-foreground"
            )}
          >
            <Icon className="size-[18px] shrink-0" />
            {label}
            {(badges?.[href] ?? 0) > 0 && (
              <span className="ml-auto inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-destructive px-1.5 text-xs font-bold text-destructive-foreground tabular-nums">
                {badges?.[href]}
              </span>
            )}
          </Link>
        );
      })}
    </nav>
  );
}
