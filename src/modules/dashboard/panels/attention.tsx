import Link from "next/link";
import { AlertTriangle, ChevronRight, CircleCheck } from "lucide-react";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { loadAttention } from "../attention";
import type { DashboardPanel } from "../types";

/** 주의 필요: 지금 손봐야 할 것만. 없으면 한 줄로 "없음". 줄을 누르면 해당 화면으로 간다. */
export const attentionPanel: DashboardPanel = {
  key: "attention",
  zone: "top",
  Component: async ({ ctx }) => {
    const items = await loadAttention(ctx);
    return (
      <Card data-testid="panel-attention" data-count={items.length}>
        <CardHeader title="주의 필요" />
        <CardBody className="p-0">
          {items.length === 0 ? (
            <p className="flex items-center gap-2 px-4 py-4 text-sm text-muted">
              <CircleCheck className="size-4 shrink-0 text-success" aria-hidden="true" />
              지금 확인할 것이 없습니다.
            </p>
          ) : (
            <ul className="divide-y divide-line">
              {items.map((item) => (
                <li key={item.key}>
                  <Link href={item.href} className="flex min-h-12 items-center gap-3 px-4 py-2.5 hover:bg-subtle" data-testid={`attention-${item.key}`}>
                    <AlertTriangle className={cn("size-4 shrink-0", item.tone === "danger" ? "text-danger" : "text-warning")} aria-hidden="true" />
                    <span className="min-w-0 flex-1 text-sm break-words text-ink">{item.label}</span>
                    <span className={cn("text-base font-semibold tabular-nums", item.tone === "danger" ? "text-danger" : "text-warning")}>{item.count}건</span>
                    <ChevronRight className="size-4 shrink-0 text-faint" aria-hidden="true" />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </CardBody>
      </Card>
    );
  },
};
