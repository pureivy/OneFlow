# 일일업무·현황판

> `CLAUDE.md`에서 옮긴 규약이다(내용은 그대로). 이 영역의 코드를 고치기 전에 읽는다. 다른 절을 가리키는 "… 절"은 `CLAUDE.md`의 "모듈별 규약 문서" 목차에서 찾는다.

## 일일업무·현황판 (M3에서 정함. `src/modules/work/task-*.ts`, `src/modules/notification/`, `src/modules/dashboard/`)

- **업무의 날짜는 `due_on` 하나다.** 모든 업무에 `due_on`을 넣는다(직접 추가·지시는 비우면 오늘, 정기업무는 `period_date`). 이월(지연) = `status = 'todo'`이고 `due_on < 오늘`. "오늘 대상"(완료율의 분모) = `due_on = 오늘` 또는 (`due_on < 오늘`이고, 아직 미완료이거나 오늘(서울) 완료한 것). 미래 날짜 업무는 /today 의 "예정"에만 나오고 현황판 집계에 넣지 않는다. 사용 중지된 직무의 업무는 집계에서 뺀다.
- **누구의 업무인가**는 저장하지 않고 조회 때 `listResponsibleByPosition(asOf)`(직무 → 책임자, 공석이면 부서장 → 대표)로 정한다. 화면 한 번에 이 지도를 한 번만 읽어 넘긴다. 처리 권한(service `canHandlePosition`): 대표·시스템 관리자, 그 부서의 부서장, 그 직무의 책임자.
- **`ensureDailyJobs(db, today, now)`** (`task-service.ts`): `app_setting.daily_jobs_through`가 오늘 이상이면 바로 끝난다. 아니면 트랜잭션에서 `pg_advisory_xact_lock` → 표식 재확인 → (표식+1 ~ 오늘, 첫 실행은 템플릿 시작일부터)의 정기업무를 `onConflictDoNothing`(부분 유니크 `recurring_template_id, period_date`)으로 넣고 표식을 올린다. 호출은 `runDailyJobs()`(`work/daily-jobs.ts`, 요청당 1회, 실패해도 화면은 뜬다)로 하고, 사무 레이아웃과 `/today`·`/tasks`·`/dashboard` 페이지가 부른다. **레이아웃은 클라이언트 이동 때 다시 실행되지 않으므로** 날짜에 기대는 페이지는 직접 부른다. 이후 마일스톤의 "하루 1회" 작업도 이 함수 안(같은 잠금·표식)에 더한다.
- 정기업무 규칙은 `work/recurrence.ts`(순수 함수, 클라이언트도 import 하므로 `lib/clock` 대신 `lib/dates`를 쓴다): 매월 N일인데 그 달에 N일이 없으면 말일. 템플릿 시작일은 오늘 이후만 받는다(과거분을 소급해 만들지 않는다). 저장·재사용 즉시 오늘 몫을 만들고, 사용 중지 기간의 몫은 되살리지 않는다. 템플릿 관리는 직무 상세의 `?tab=recurring`(task.assign + 자기 부서).
- 삭제·조회 범위: 정기업무로 생긴 업무는 지울 수 없다. 업무지시로 생긴 업무는 지시자와 대표·시스템 관리자만 지운다. 직원은 `/tasks`에서 자기가 책임지는 직무의 업무만 본다(부서장은 자기 부서, 대표·관리자는 전체). 현황판의 직원 줄을 누르면 그 사람의 전체 업무 목록으로 간다.
- **알림**: 사건형만 저장한다(종은 15초 자동 갱신 대상이 아니다. 화면을 옮기거나 새로 고칠 때, `/dashboard`의 자동 갱신 때 바뀐다). 쓰기는 `notification/service.ts`의 `notify(tx, …)` 하나(업무지시 `task_directive`, 인수인계 확정 `handover`). 종(`NotificationBell`)은 사무 레이아웃이 `OfficeShell`의 `bell` 로 넘긴다. 조건형 경고는 저장하지 않고 `dashboard/attention.ts`의 `ATTENTION_SOURCES`에 출처 함수를 더한다.
- **현황판 패널**: `dashboard/panels/<이름>.tsx` 파일 1개 = 패널 1개, `dashboard/registry.ts`의 `DASHBOARD_PANELS`에 한 줄. `zone: "top"`은 "주의 필요"와 숫자뿐이다(390 첫 화면). 범위는 `scopeFor(user)`(대표·관리자 = 전체, 부서장 = 자기 부서, 직원 = 본인)이고 패널·출처가 `ctx.scope`를 스스로 지킨다. 여러 패널이 쓰는 조회는 `dashboard/loaders.ts`(React `cache`)로 요청당 한 번만.
- E2E: 날짜를 건너뛰는 스펙이 표식(`daily_jobs_through`)을 앞당겨 둘 수 있으므로 업무 E2E 는 절대 건수가 아니라 자기가 만든 데이터의 전후 차이를 본다.

## 목록 쪽 나누기 (2026-12-04)

- 공용 부품: `lib/paging.ts`(`PAGE_SIZE` 100, `parsePageParam`·`resolvePage`·`parseDateParam`·`parseTextParam`·`buildPageHref`·`pageNumbers`), `components/ui/pager.tsx`(`<Pager>`, 링크만), `components/ui/list-filter.tsx`(`<ListFilter>`, GET 폼 — `page`를 싣지 않아 조건을 바꾸면 1쪽). 조건 이름은 `from`·`to`·`partner`·`q`·`page`.
- 조회 함수는 화면에 `limit: PAGE_SIZE, offset`을 받고, 건수(합계)는 같은 조건 함수를 쓰는 별도 함수가 센다. 범위를 넘는 쪽은 마지막 쪽.
- 업무 목록 보기: `summarizeTaskCounts`(조건 전체의 건수·완료·지연을 DB 에서. 전에는 읽은 200건만 셌다). 주·월 보기는 기간 전체를 그대로 읽는다.
