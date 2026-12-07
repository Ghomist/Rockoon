import type { ComponentType } from "react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

export interface NavItem {
  id: string;
  label: string;
  icon?: ComponentType<{ className?: string }>;
  badge?: string;
}

interface Props {
  items: NavItem[];
  activeId: string;
  onSelect: (id: string) => void;
}

export default function SettingsNav({ items, activeId, onSelect }: Props) {
  return (
    <nav className="flex flex-col gap-0.5 p-2">
      {items.map(item => {
        const Icon = item.icon;
        const active = activeId === item.id;
        return (
          <Button
            key={item.id}
            variant="ghost"
            size="sm"
            className={cn(
              "relative h-8 justify-start gap-2 font-medium text-muted-foreground transition-colors duration-150 hover:text-foreground",
              active && "bg-accent text-accent-foreground [&_svg]:text-primary"
            )}
            onClick={() => onSelect(item.id)}
          >
            <span
              aria-hidden
              className={cn(
                "pointer-events-none absolute inset-y-1.5 left-0 w-[3px] rounded-full bg-primary transition-opacity duration-150 will-change-[opacity]",
                active ? "opacity-100" : "opacity-0"
              )}
            />
            {Icon && <Icon className="size-4 shrink-0" />}
            <span className="truncate">{item.label}</span>
            {item.badge && (
              <Badge variant="outline" className="ml-auto shrink-0 text-[10px]">
                {item.badge}
              </Badge>
            )}
          </Button>
        );
      })}
    </nav>
  );
}
