import {
  BarChart3,
  BookOpen,
  Bot,
  CalendarDays,
  CandlestickChart,
  FlaskConical,
  LayoutDashboard,
  NotebookPen,
  Radio,
  Settings,
  ShieldCheck,
  Target,
  type LucideIcon,
} from "lucide-react";

export interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
}

export const NAV: NavItem[] = [
  { href: "/dashboard", label: "Dashboard", icon: LayoutDashboard },
  { href: "/live-market", label: "Live Market", icon: Radio },
  { href: "/chart-analysis", label: "Chart Analysis", icon: CandlestickChart },
  { href: "/signals", label: "ICT Trading Signals", icon: Target },
  { href: "/ai-analyst", label: "AI Trading Analyst", icon: Bot },
  { href: "/strategies", label: "Strategy Library", icon: BookOpen },
  { href: "/calendar", label: "Economic Calendar", icon: CalendarDays },
  { href: "/backtesting", label: "Backtesting", icon: FlaskConical },
  { href: "/journal", label: "Trading Journal", icon: NotebookPen },
  { href: "/risk", label: "Risk Management", icon: ShieldCheck },
  { href: "/settings", label: "Settings", icon: Settings },
];

export const BRAND_ICON = BarChart3;
