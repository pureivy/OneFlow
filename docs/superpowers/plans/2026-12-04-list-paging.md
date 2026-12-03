# 목록 쪽 나누기·조건 조회 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 8개 목록의 200건 제한을 없애고 한 쪽 100건 쪽 나누기 + 기간·거래처·품목 조건 + 조회 합계 + 기간 CSV 를 붙인다.

**Architecture:** 서버 컴포넌트 페이지가 URL(`from`·`to`·`partner`·`q`·`page`)을 읽어 조회 함수에 `offset`/`limit`를 넘기고, 같은 조건의 `count`(재무는 합계 포함)를 함께 읽는다. 쪽 이동·조건은 링크와 GET 폼이라 클라이언트 JS 가 필요 없다.

**Tech Stack:** Next.js 16 App Router(서버 컴포넌트), Drizzle, vitest(통합), Playwright(E2E).

**Spec:** `docs/superpowers/specs/2026-12-04-list-paging-design.md`

## Global Constraints
- 한 쪽 100건 고정(`PAGE_SIZE = 100`). 범위를 넘는 `page`는 마지막 쪽, 숫자가 아니거나 1 미만이면 1쪽.
- 조건을 비우면 전체, 정렬은 지금 그대로(최신순 등).
- 금액(합계 포함)은 `view_amount` 없으면 조회 함수가 null 을 돌려준다(화면에서 숨기는 것으로는 부족 — CLAUDE.md).
- 날짜는 `isDateString`(lib/dates)으로 검사, 잘못된 값은 조건 없음으로 본다. `from > to`면 둘을 바꾸지 않고 결과 0건(사용자가 본 그대로).
- 한국어 문구, 색은 토큰, 표는 `Table` 계열, 비면 `EmptyState`. 숫자 금액은 `formatAmount`, numeric 합계는 SQL `sum(...)::text`.
- 내보내기는 기존 `/api/export/[dataset]?from=&to=`를 그대로 쓴다(거래처 조건은 CSV 에 넣지 않는다 — 라벨에 "기간"만 표시).

## Review Focus
1. 조건을 바꾸면 `page`가 1로 돌아가야 한다(GET 폼에 page 를 넣지 않는다) — E2E 에서 2쪽 상태로 거래처를 고르면 "1–" 로 시작하는지 확인.
2. 쪽 링크가 다른 조건(`tab`, `partner`, `from` …)을 잃지 않아야 한다 — `buildPageHref` 단위 테스트.
3. 금액 권한 없는 사람이 `?tab=sales`로 와도 합계가 나오지 않는다 — 통합 테스트(`summarizeSalesInvoices`가 includeAmount=false 면 금액 null, 건수만).
4. 마지막 쪽 다음 `?page=999` — 마지막 쪽을 보여 준다(단위 테스트 `resolvePage`).
5. 출고 내역의 기간은 확정일(`confirmed_at`, 서울 날짜) 기준 — 통합 테스트로 경계(그날 23:59 확정 포함) 확인.

---

### Task 1: 공용 쪽 나누기 부품

**Files:**
- Create: `src/lib/paging.ts`(import 없음 — 클라이언트 가능), `src/components/ui/pager.tsx`, `src/components/ui/list-filter.tsx`
- Test: `tests/unit/paging.test.ts`

**Interfaces — Produces:**
- `PAGE_SIZE = 100`
- `parsePageParam(raw: string | string[] | undefined): number` — 1 이상 정수, 아니면 1
- `resolvePage(requested: number, total: number, size = PAGE_SIZE): { page: number; offset: number; lastPage: number }` — total 0 이면 `{1, 0, 1}`
- `parseDateParam(raw): string | null`, `parseIdParam(raw): number | null`, `parseTextParam(raw, max = 50): string | null`(trim, 빈 값 null)
- `buildPageHref(basePath: string, params: Record<string, string | null | undefined>, page: number): string` — null·빈 값은 빼고 page 1 이면 `page`도 뺀다
- `<Pager total page size basePath params />`(서버 컴포넌트): "총 N건 중 a–b" + 이전/다음 + 쪽 번호(현재 ±2, 처음·끝, 사이는 …). total ≤ size 면 "총 N건"만. `data-testid="pager"`, 현재 쪽 `aria-current="page"`.
- `<ListFilter basePath hidden={{ tab }} from to partner partners q qLabel />`(서버 컴포넌트, `<form method="get">`): 있는 prop 만 칸을 그린다(기간 두 칸 `type=date` name `from`/`to`, 거래처 `select` name `partner`(전체 = 빈 값), 검색 `q`). "조회" 버튼과 조건이 있으면 "조건 지우기" 링크. `data-testid="list-filter"`.

- [ ] Step 1: `tests/unit/paging.test.ts` — `parsePageParam("3")===3`, `("0")`·`("x")`·`(undefined)`·`(["2","3"])`(첫 값)→1/1/1/2; `resolvePage(5, 250)` → `{page:3, offset:200, lastPage:3}`; `resolvePage(2, 0)` → `{1,0,1}`; `buildPageHref("/finance", { tab:"sales", partner:"7", from:null }, 2)` === `"/finance?tab=sales&partner=7&page=2"`; page 1 이면 `page` 없음; `parseDateParam("2026-02-30")` null.
- [ ] Step 2: `pnpm test:unit tests/unit/paging.test.ts` → FAIL(모듈 없음)
- [ ] Step 3: 구현(위 Interfaces)
- [ ] Step 4: 같은 명령 PASS, `pnpm typecheck` 통과
- [ ] Step 5: 커밋 `목록 쪽 나누기 공용 부품: 쪽 계산·쪽 이동·조건 폼`

### Task 2: 재무 — 매출·매입·입금·지급

**Files:**
- Modify: `src/modules/finance/queries.ts`(`listSalesInvoices`·`listPurchaseInvoices`·`listPayments`에 `offset?: number`; 새 `summarizeSalesInvoices`·`summarizePurchaseInvoices`·`summarizePayments`), `src/app/(office)/finance/page.tsx`
- Test: `tests/integration/finance.test.ts`(추가), `tests/e2e/list-paging.desktop.spec.ts`(새로)

**Interfaces — Produces:**
- `type ListSummary = { count: number; supply: string | null; vat: string | null; total: string | null }` — 입금·지급은 `{ count; receivedTotal: string|null; paidTotal: string|null }`(`PaymentSummary`)
- `summarizeSalesInvoices(filter: { from?; to?; partnerId? }, options: AmountOptions, db?)` — 원화 환산 합계(`supply_amount_krw` 등). 반품(음수)도 그대로 더한다.
- 각 list 함수는 `limit` 기본 200 을 유지(다른 호출자), 화면은 `limit: PAGE_SIZE, offset`을 넘긴다.

- [ ] Step 1: 통합 테스트 — 매출 3건(거래처 2곳, 날짜 다름)을 기존 헬퍼 흐름으로 만든 뒤: `summarizeSalesInvoices({ partnerId: A }, { includeAmount: true })`의 count·total 이 SQL 직접 합과 같음; `includeAmount:false`면 count 는 같고 금액 null; `listSalesInvoices({ limit: 1, offset: 1 }, …)`가 최신순 두 번째 행. 입금·지급도 같은 모양 1개씩.
- [ ] Step 2: `pnpm exec vitest run tests/integration/finance.test.ts` → FAIL
- [ ] Step 3: 조회 함수 구현. 페이지: 세 탭에서 `ListFilter`(기간·거래처 — 매출은 매출처, 매입은 매입처, 입금·지급은 둘 다: 기존 `listPaymentPartners`/거래처 옵션 쿼리 재사용) → 합계 줄(`data-testid="list-summary"`, 금액 권한 없으면 건수만) → 표 → `Pager`. "최근 200건만" 문구 삭제. 머리 `DownloadLink`는 `params={{ from, to }}`로 기간을 넘기고, 기간이 있으면 라벨 `"<from>~<to> <이름> 내려받기(CSV)"`, 없으면 지금 라벨.
- [ ] Step 4: 통합 PASS. E2E `list-paging.desktop.spec.ts`: e2eQuery 로 [샘플] 매출처에 입금 105건 insert(`created_by` 등 필수 열은 스키마대로) → 대표로 `/finance?tab=payments&partner=<id>` → `pager`에 "총 105건 중 1–100", "다음" → "101–105"; 2쪽에서 기간을 넣고 조회하면 1쪽("1–")으로; `finally`에서 그 105건 삭제. `pnpm test:e2e tests/e2e/list-paging.desktop.spec.ts tests/e2e/finance.desktop.spec.ts` PASS.
- [ ] Step 5: 커밋 `구매·재무 목록: 기간·거래처 조건, 조회 합계, 쪽 나누기, 기간 CSV`

### Task 3: 출고 내역(확정 탭)

**Files:** Modify `src/modules/shipping/ship-queries.ts`, `src/app/(office)/shipments/page.tsx`, `src/modules/shipping/components/shipment-board.tsx`(`limited` 문구 제거) · Test `tests/integration/shipping.test.ts`(추가)

**Interfaces:** `ShipmentFilter`에 `confirmedFrom?: string | null; confirmedTo?: string | null; partnerId?: number | null; offset?: number`. 새 `countShipments(filter: ShipmentFilter, db?): Promise<number>`(같은 조건, ids·limit 무시 안 함 — ids 도 반영). 확정일 조건은 `seoulStartOfDay(from) ≤ confirmed_at < seoulStartOfDay(addDays(to,1))`.

- [ ] Step 1: 통합 — 확정 출고 2건(확정 시각 하나는 그날 23:59 KST)으로 `countShipments({ view:"confirmed", confirmedFrom: 그날, confirmedTo: 그날 })===1`(경계 포함), partnerId 조건, offset.
- [ ] Step 2: FAIL 확인 → Step 3 구현: 확정 탭에만 `ListFilter`(기간·거래처) + `Pager`. 계획 탭(미확정)은 지금처럼(예정일순, 조건 없음 — 계획은 많지 않다) 두되 200 제한 문구만 남긴다.
- [ ] Step 4: 통합 PASS, `pnpm test:e2e tests/e2e/shipments.desktop.spec.ts`(있는 출고 스펙) PASS
- [ ] Step 5: 커밋 `출고 내역: 확정일 기간·거래처 조건과 쪽 나누기`

### Task 4: 입출고 내역

**Files:** Modify `src/modules/inventory/queries.ts`(`listMovements`에 `q?: string | null; offset?: number`, 새 `countMovements(filter)`), `src/app/(office)/inventory/page.tsx`(입출고 탭) · Test `tests/integration/inventory-queries.test.ts`(추가)

**Interfaces:** `q`는 품목 코드·이름 `ilike %q%`(`%`·`_`는 이스케이프). 내보내기(`MOVEMENT_EXPORT_LIMIT`) 경로는 그대로.

- [ ] Step 1: 통합 — 시드 원장에서 `countMovements({ q: "원재료" })`가 해당 품목 행 수와 같음, `q: "%"`는 0건(이스케이프), `from/to` 경계.
- [ ] Step 2~4: FAIL → 구현(기존 품목 유형·창고 필터 옆에 기간·검색 칸, 아래 `Pager`, "최근 200건만" 문구 삭제) → PASS, `pnpm test:e2e tests/e2e/inventory*.desktop.spec.ts`
- [ ] Step 5: 커밋 `입출고 내역: 기간·품목 검색과 쪽 나누기`

### Task 5: 업무 목록·발주 보드

**Files:** Modify `src/modules/work/task-queries.ts`(`searchTasks`에 `offset`, 새 `countTasks(filter)` — 목록 보기에만), `src/app/(office)/tasks/page.tsx`; `src/modules/orders/queries.ts`(새 `listOrderBoardPage(filter, asOf, options, paging: { offset: number; limit: number }): Promise<{ orders: BoardOrder[]; total: number }>` — 기존 루프를 내부 함수로 빼 `break` 없이 전부 판정한 뒤 잘라서 변경 이력은 그 쪽만 읽는다. 기존 `listOrderBoard`는 같은 내부 함수 + 200 으로 동작 유지), `src/app/(office)/orders/page.tsx`, `src/modules/orders/components/order-board.tsx`(`limited` 제거) · Test `tests/integration/tasks.test.ts`, `tests/integration/orders.test.ts`(추가)

- [ ] Step 1: 통합 — `countTasks`가 같은 조건의 `searchTasks`(limit 없이) 길이와 같음; `listOrderBoardPage(…, { offset: 1, limit: 1 })`의 `total`이 `listOrderBoard` 길이와 같고 orders[0] 이 두 번째 발주.
- [ ] Step 2~4: FAIL → 구현(두 화면 기존 조건 유지, 아래 `Pager`, 발주 보드에서 알림으로 넘어온 `includeOrderId`는 1쪽 맨 위에 그대로) → PASS, `pnpm test:e2e tests/e2e/tasks*.spec.ts tests/e2e/orders*.spec.ts`
- [ ] Step 5: 커밋 `업무 목록·발주 보드: 쪽 나누기`

### Task 6: 문서·전체 검증
- [ ] `docs/known-limits.md`의 "최근 200건" 문장들(일일업무 `/tasks`, 재무 매출·매입 목록)을 고쳐 쓴다. `docs/conventions/finance.md`·`shipping.md`·`inventory.md`·`work.md`·`orders.md` 끝에 "목록 쪽 나누기(2026-12-04)" 한 줄씩(공용 부품 `lib/paging.ts`·`Pager`·`ListFilter`, 조건 이름).
- [ ] `pnpm verify` 전체 PASS
- [ ] 커밋 `목록 쪽 나누기: 문서`
