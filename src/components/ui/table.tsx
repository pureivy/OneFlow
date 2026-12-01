import * as React from "react";
import { cn } from "@/lib/utils";

/** 가로로 넘치면 표 안에서만 스크롤한다(페이지는 넘치지 않게). */
export function Table({ className, ...props }: React.TableHTMLAttributes<HTMLTableElement>) {
  return (
    <div className="w-full overflow-x-auto rounded-lg border border-line bg-surface">
      <table className={cn("w-full border-collapse text-sm", className)} {...props} />
    </div>
  );
}

export function THead(props: React.HTMLAttributes<HTMLTableSectionElement>) {
  return <thead className="bg-subtle text-left text-muted" {...props} />;
}

export function TBody(props: React.HTMLAttributes<HTMLTableSectionElement>) {
  return <tbody className="divide-y divide-line" {...props} />;
}

export function TR({ className, ...props }: React.HTMLAttributes<HTMLTableRowElement>) {
  return <tr className={cn("hover:bg-subtle/60", className)} {...props} />;
}

export function TH({ className, numeric, ...props }: React.ThHTMLAttributes<HTMLTableCellElement> & { numeric?: boolean }) {
  return <th scope="col" className={cn("h-10 px-3 text-xs font-medium whitespace-nowrap", numeric && "text-right", className)} {...props} />;
}

/**
 * numeric: 숫자 열은 오른쪽 정렬 + 고정폭 숫자.
 * 칸 안에서 줄바꿈하지 않는다(좁은 화면에서는 표가 가로로 스크롤). 긴 글 칸만 className="whitespace-normal min-w-48".
 */
export function TD({ className, numeric, ...props }: React.TdHTMLAttributes<HTMLTableCellElement> & { numeric?: boolean }) {
  return <td className={cn("h-11 px-3 py-2 align-middle whitespace-nowrap", numeric && "text-right tabular-nums", className)} {...props} />;
}
