import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { formatDateTime } from "@/lib/clock";
import { cn } from "@/lib/utils";
import type { TaskRow } from "../task-queries";
import { TaskCheck, TaskDeleteButton, TaskStatusMark } from "./task-check";

/** "12/1" */
export function shortDate(date: string): string {
  const [, month, day] = date.split("-");
  return `${Number(month)}/${Number(day)}`;
}

/**
 * 업무 한 줄(/today, /tasks 공용). 왼쪽 체크를 누르면 완료·완료 취소.
 * canHandle 이 false 면 체크 대신 상태 표시만 나온다(권한 없는 버튼은 숨긴다. 서버 액션도 다시 검사한다).
 */
export function TaskItem({
  task,
  asOf,
  canHandle,
  canDelete,
  showPosition,
}: {
  task: TaskRow;
  asOf: string;
  canHandle: boolean;
  canDelete: boolean;
  showPosition: boolean;
}) {
  const done = task.status === "done";
  return (
    <li className="flex items-start gap-3 py-2.5" data-testid="task-item" data-task-id={task.id} data-status={task.status}>
      {canHandle ? <TaskCheck id={task.id} done={done} title={task.title} /> : <TaskStatusMark done={done} />}
      <div className="min-w-0 flex-1 pt-0.5">
        <p className={cn("text-sm font-medium break-words", done ? "text-muted line-through" : "text-ink")}>{task.title}</p>
        <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
          {task.source === "directive" ? <Badge tone="primary">지시{task.directedByName ? ` · ${task.directedByName}` : ""}</Badge> : null}
          {task.source === "recurring" ? <Badge>정기</Badge> : null}
          {task.overdue && task.dueOn ? <Badge tone="danger">이월 · {shortDate(task.dueOn)}</Badge> : null}
          {!task.overdue && task.dueOn && task.dueOn !== asOf && !done ? <span>기한 {shortDate(task.dueOn)}</span> : null}
          {showPosition ? <span className="break-words">{task.positionName}</span> : null}
          {done && task.doneAt ? (
            <span>
              완료 {formatDateTime(task.doneAt)}
              {task.doneByName ? ` · ${task.doneByName}` : ""}
            </span>
          ) : null}
          {task.manualId !== null ? (
            <Link href={`/duties/manuals/${task.manualId}`} className="text-primary underline underline-offset-2">매뉴얼</Link>
          ) : null}
        </p>
        {task.description ? <p className="mt-1 text-sm break-words whitespace-pre-wrap text-muted">{task.description}</p> : null}
      </div>
      {canDelete ? <TaskDeleteButton id={task.id} title={task.title} /> : null}
    </li>
  );
}
