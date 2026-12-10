import type { LucideIcon } from "lucide-react";
import { CalendarRange, Inbox, KanbanSquare, LayoutDashboard, PackageSearch, Route, ShieldCheck, Waypoints, Workflow } from "lucide-react";

export interface NavItem {
  path: string;
  label: string;
  icon: LucideIcon;
  /** shows the inbox counter badge */
  badge?: "inbox";
}
export interface NavSection {
  id: string;
  label: string;
  items: NavItem[];
}

/** Sidebar sections — How It Works is first and the default route. */
export const NAV: NavSection[] = [
  { id: "overview", label: "Overview", items: [
    { path: "/how-it-works", label: "How It Works", icon: Workflow },
    { path: "/command-center", label: "Command Center", icon: LayoutDashboard },
  ] },
  { id: "work", label: "Work", items: [
    { path: "/board", label: "Transfer Board", icon: KanbanSquare },
    { path: "/inbox", label: "My Inbox", icon: Inbox, badge: "inbox" },
    { path: "/opportunities", label: "Excess Inventory", icon: PackageSearch },
    { path: "/waves", label: "Transfer Waves", icon: CalendarRange },
  ] },
  { id: "govern", label: "Govern", items: [
    { path: "/routing", label: "Routing Rules", icon: Route },
    { path: "/data-model", label: "Data Model (ER)", icon: Waypoints },
    { path: "/admin", label: "Admin", icon: ShieldCheck },
  ] },
];

export const DEFAULT_ROUTE = "/how-it-works";

/** Detail routes the app registers (besides the NAV leaves). */
export const DETAIL_ROUTES = ["/requests/:requestId", "/waves/:waveId"] as const;

export function isActive(itemPath: string, pathname: string): boolean {
  return pathname === itemPath || pathname.startsWith(`${itemPath}/`);
}
