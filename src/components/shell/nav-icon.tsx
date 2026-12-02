import {
  Banknote,
  Boxes,
  Building2,
  CalendarCheck,
  CalendarClock,
  ClipboardList,
  Database,
  Factory,
  FileBarChart,
  LayoutDashboard,
  ListChecks,
  PackageOpen,
  PackageSearch,
  Settings,
  ShoppingCart,
  Tags,
  Truck,
  Users,
  Wallet,
  type LucideIcon,
} from "lucide-react";
import type { NavIconName } from "@/lib/nav";

const ICONS: Record<NavIconName, LucideIcon> = {
  dashboard: LayoutDashboard,
  today: CalendarCheck,
  tasks: ListChecks,
  duties: Users,
  hr: CalendarClock,
  payroll: Banknote,
  company: Building2,
  master: Database,
  orders: ShoppingCart,
  production: Factory,
  inventory: Boxes,
  shipments: Truck,
  finance: Wallet,
  reports: FileBarChart,
  labels: Tags,
  settings: Settings,
  receive: PackageOpen,
  stock: PackageSearch,
};

export const FallbackIcon = ClipboardList;

export function NavIcon({ name, className }: { name: NavIconName; className?: string }) {
  const Icon = ICONS[name] ?? FallbackIcon;
  return <Icon className={className} aria-hidden="true" />;
}
