# 재고(원장·운영)

> `CLAUDE.md`에서 옮긴 규약이다(내용은 그대로). 이 영역의 코드를 고치기 전에 읽는다. 다른 절을 가리키는 "… 절"은 `CLAUDE.md`의 "모듈별 규약 문서" 목차에서 찾는다.

## 재고 원장 (M4에서 정함. `src/modules/inventory/`)

- **원장에 쓰는 길은 `service.ts`의 `postMovement(tx, { actor, lines, movedAt, reservedByOthers? })` 하나다.** `tests/unit/ledger-single-writer.test.ts`가 `src/`·`scripts/` 전체에서 `stockLedger` INSERT/UPDATE/DELETE 와 raw SQL 을 찾아 `service.ts` 밖에 있으면 실패한다. 입고·투입·출고·반품을 만드는 마일스톤(M6·M8·M9·M11)은 자기 service 에서 `postMovement`를 부른다.
- 순서: 줄 검증(이동 유형별 부호·사유·원천 문서) → **품목 행을 id 오름차순으로 `SELECT … FOR UPDATE`**(`lockItems(tx, ids)`) → 새 문장으로 원천 문서 재전송 조회 → LOT·창고 확인 → (LOT, 창고) 잔고 합계 + 예약 확인 → 음수면 `UserError` → INSERT → audit 1건. 같은 원천 문서 `(move_type, ref_table, ref_id)`가 다시 오면 새 줄을 쓰지 않고 기존 줄을 `replayed: true`로 돌려준다(유니크 위반을 catch 하지 않고 잠금 뒤 조회로 판정한다).
- **같은 트랜잭션에서 LOT 을 만들고 원장에 쓰려면 LOT INSERT 전에 관련 품목을 모두 `lockItems`로 잠근다.** lot → item FK 가 잡는 `FOR KEY SHARE`가 뒤늦은 `FOR UPDATE`와 만나면 교착한다(`receiveStock`이 그렇게 한다). 할당(M9)·예약을 쓰는 쪽도 같은 품목 잠금 아래에서 쓴다.
- `postMovement`는 잔고만 본다. LOT 상태(보류·부적합)·만료로 출고를 막는 것은 고르는 쪽(`listFefoCandidates`·`allocateFefo`)의 일이다. 폐기·조정은 보류·만료 LOT 에도 해야 하기 때문이다. `changeLotStatus`는 `lockItems`(품목) → LOT 순서로 잠근 뒤 바꾼다(품목 잠금 아래에서 후보를 고르는 할당과 직렬화. 반대 순서로 잠그지 않는다).
- **완료되지 않은 생산지시의 LOT 은 `changeLotStatus`로 출고 가능(released)으로 바꿀 수 없다**(보류·부적합으로는 바꿀 수 있다). 품목 잠금 뒤 생산 쪽 잎 조회 `getIncompleteWorkOrderOfLot`로 지시 상태를 본다. 격리 해제는 `completeWorkOrder` 한 길뿐이고, 그 호출만 `completingWorkOrderId`(완료 처리 중인 지시 id)를 넘겨 자기 LOT 에 한해 통과한다. 풀리면 미검사 수량이 가용재고에 들어가면서 그 지시의 계획 수량이 생산예정에도 남아 필요수량에서 두 번 빠진다(리뷰 D2. `production-results.test.ts`).
- 음수 이동이 다른 출고의 할당에 막히면 오류 문구에 잡고 있는 출고번호와 "다시 할당" 안내가 붙는다(`reservation.ts`의 `listReservingShipmentNos`). 보류·만료된 LOT 의 할당도 그대로 "잡힌 수량"으로 센다 — 상태로 걸러 세지 않는 이유: 보류 → 일부 폐기 → 해제 뒤에 할당이 잔고보다 커지고, `pickShipment`는 자기 할당 안에서는 잔고를 다시 보지 않는다. 그런 LOT 을 폐기·조정하려면 그 출고를 "다시 할당"(보류·만료 LOT 의 할당이 풀린다)하거나 취소한다.
- 예약 훅: `reservation.ts`의 `ReservationReader = (db, { itemId, lotId, warehouseId, excludeRefs }) => Promise<수량 문자열>`. 기본 reader 는 M9 에서 실제 조회(`shipmentReservations`: 미확정 출고의 `shipment_pick`)가 됐다(자기 문서의 할당은 `excludeRefs`로 빼고 답한다. "출고·물류" 절). `setReservationReader(…)`는 바꿔 끼우는 길로만 남아 있다. 테스트는 `postMovement`·`allocateFefo`의 `reservedByOthers` 인자로 주입한다.
- 기초재고의 단가는 `view_amount` 권한자만 넣는다. 권한이 없으면(물류·생산 부서장) 화면에 단가 칸이 없고 `registerOpeningStockAction`이 받은 값도 버린다(읽지 못하는 값을 쓰지 않게 한다. `inventory-actions.test.ts`). 소비기한이 이미 지난 줄(제조일 + 기준일수 자동 제안 포함)은 등록은 되지만 가용재고에 들어가지 않는다: 입력 화면이 줄과 등록 버튼 위에 경고하고(`OpeningForm`의 `today` prop), 액션의 성공 문구도 건수를 알려 준다. 만료 판정은 `scan.ts`의 순수 함수 `isExpiredOn(expiresOn, asOf)` 하나다(`queries.ts`의 `isExpired`도 이것을 부른다. 당일까지는 유효). 주의 재고의 만료·임박 표의 상태 칸은 저장된 상태가 아니라 `lotState`(`ExpiryAlertRow.state`: 출고 가능인데 기한이 지났으면 "기한 지남")를 보여 준다.
- 업무 함수: `createLot`, `receiveStock`(기초재고 `opening` / 구매 입고 `purchase`), `adjustStock`(실사 `counted` / 증감 `delta`, 사유 필수), `transferStock`(한 트랜잭션에 −/+), `scrapStock`, `changeLotStatus`(released·hold·rejected, 사유 필수, audit), `saveBom`(고칠 때마다 새 버전, 이전 버전은 `is_active=false`로 남음).
- **LOT 번호·라벨**(`scan.ts`, 순수 함수 — import 가 없어 클라이언트에서도 쓴다): `lot_no = {품목코드}-{YYMMDD}-{순번 2자리}`(날짜는 제조일자, 모르면 입고일). `label_barcode` = **숫자 정확히 10자리**(LOT id 9자리 0채움 + Luhn 검증 숫자, `lotLabelValue(id)`). 품목 바코드는 10자리를 쓸 수 없다(`saveItem`이 거부) — 길이로 둘을 가른다. `parseScan(text)` → `lot` / `item` / `unknown`(모양만 본다. DB 확인은 `queries.resolveScan`).
- 바코드 그림: `src/lib/labels.ts`의 `barcodeSvg(value)`·`barcodePng(value)`(bwip-js Code128, 숫자만, 서버 전용). 클라이언트 컴포넌트는 `lib/labels.ts`가 아니라 `modules/inventory/scan.ts`를 가져온다.
- 스캐너: `src/hooks/use-scanner.ts`의 `useScanner((code) => …, { enabled })`. 문서 keydown 을 모으다 Enter 에서 넘긴다. 입력란에 포커스가 있으면 무시한다. 스캔 전용 입력란(ScanInput)은 만들지 않는다.
- 패드 멱등: `pad-request.ts`의 `withPadRequest(tx, requestId, kind, fn, meta?)` → `{ result, replayed }`. 같은 `request_id`가 다시 오면 `fn`을 부르지 않고 저장된 결과를 돌려준다. 패드 액션은 `newPadRequestId()`를 폼에 심어 보낸다.
- 조회(`queries.ts`, 모두 `asOf` 를 받는다): `getStockOverview(filter, asOf, { includeCost })`(품목 → LOT → 창고. 단가는 `includeCost`일 때만 — 화면은 `can(user, "view_amount")`를 넘긴다), `getAvailableQty`, `listFefoCandidates`·`allocateFefo`·순수 `planFefo`(소비기한 → 제조일자 → id, 날짜 없는 LOT 은 맨 뒤), `listBelowSafetyStock`, `listExpiryAlerts`, `listLongTermStock`, `getStockAlerts`, `explodeBom(itemId, qty)`(1단계). 만료 = `expires_on < asOf`(소비기한 당일까지는 가용).
- 기준 일수는 `app_setting`: `inventory_expiry_warning_days`(기본 30), `inventory_long_term_days`(기본 90). 장기재고의 "출고"는 `production_issue`·`shipment_issue`만 센다. 편집 화면은 아직 없다.
- 시드: `seedInventory(tx, { startedOn })`가 `receiveStock`으로 시작 상태를 넣는다. 멱등 키는 (품목, `lot.note` 표식)이다.
- E2E: 원장은 지울 수 없으므로 재고를 바꾸는 스펙은 시드 합계(제품 1 120, 원재료 A 500, 부재료 B 200, 포장재 1,000, 제품 2 10+10)를 건드리지 않게 자기 LOT 을 만들어 쓴다(`inventory.desktop.spec.ts`는 반제품 1에만 쓴다).
- `overflow-x-auto` 표 안에 `sr-only`(position: absolute) 요소를 넣지 않는다. 스크롤 상자를 빠져나가 390 폭에서 페이지가 넘친다(`aria-label`을 쓴다).

## 재고 운영 (M8에서 정함. `src/modules/inventory/operations.ts`·`ops-queries.ts`·`floor-actions.ts`, `src/modules/org/approver-pin.ts`)
- 구매 입고는 `receivePurchase(tx, …)` 하나다. 패드(`/floor/receive`, `floorReceiveAction`, 한 번에 품목 1개)와 사무(`/inventory?tab=receive`, `registerPurchaseReceiptAction`, 여러 줄)가 같이 쓴다. 순서: `lockItems` → `purchase_receipt` 행(lot_id 비움) → `receiveStock({kind:"purchase", ref:{table:"purchase_receipt", id}})` → lot_id 채움 → `writeAudit`. 단가는 `canSetPrice`(= `view_amount`)일 때만 문서와 `lot.unit_cost`에 남는다(패드는 항상 false). 포장재는 날짜·공급처 LOT 없이 LOT 이 자동 생성된다(LOT 번호의 날짜 = 입고일).
- 패드 재고 액션(`floor-actions.ts`: 입고·이동·조정·폐기)은 모두 `requireFloorWorker()` + `can(user, "floor.inventory")`로 시작하고 `withPadRequest`로 감싼다. 요청 번호는 서버가 발급해 화면에 넘기고, 클라이언트는 **성공한 뒤에만** 응답의 `nextRequestId`로 바꾼다. 사무 구매 입고도 같은 방식이다.
- 패드 폐기는 `scrapOnPad`: 승인자(계정이 `inventory.scrap.approve`를 가진 직원)의 PIN 을 `verifyApproverPin`으로 확인한 뒤 폐기하고, `audit_log`에 `action="override"`, `entity_table="stock_ledger"`, `after={kind:"scrap_approval", approverEmployeeId, approverUserId, …}`, `reason`을 남긴다. PIN 이 틀리면 던지지 않고 실패 횟수만 커밋한다(5회 실패 5분 잠금은 작업자 PIN 과 같은 칸). **PIN 은 "현장 작업자"로 지정된 직원만 가질 수 있으므로 승인할 부서장은 `/master`에서 현장 작업자로 지정하고 PIN 을 설정해야 한다**(그러면 작업자 선택 타일에도 나온다). 기본 시드의 부서장은 PIN 이 없어 패드 폐기를 승인할 사람이 없다.
- **패드 폐기는 두 사람 확인이다**: 승인자가 등록하는 작업자 본인(`actor.actingEmployeeId`)이면 `scrapOnPad`가 PIN 을 보기 전에 `UserError`로 거부하고(실패 횟수를 올리지 않는다), 승인자 타일 목록(`listApprovers(db, 권한, { excludeEmployeeId })`)에서도 현재 작업자를 뺀다. 부서장이 직접 패드에서 폐기를 등록하려면 PIN 이 있는 승인 권한자가 한 명 더 있어야 한다.
- 패드 조정(`floorAdjustAction`)은 승인 없이 실사 수량을 받는다(사유 필수, 작업자 기록). 폐기와 달리 승인을 요구하지 않는다는 점에 유의.
- 실사 조정은 `applyStocktake`: 화면이 보여 준 수량은 받지 않는다. 품목 잠금 뒤 같은 트랜잭션에서 시스템 수량을 다시 읽어 차이가 있는 줄만 `postMovement` 한 번으로 조정한다(`audit_log.action="stocktake"`).
- **폐기 예정**(`listScrapDue`) = 재고가 남아 있는 LOT 중 소비기한이 지났거나 상태가 부적합(rejected)인 것. 임박(아직 기한 안)은 폐기 예정이 아니다. 현황판 "주의 필요"의 재고 출처는 `src/modules/inventory/attention.ts`(재고 부족 = `listBelowSafetyStock`, 폐기 예정)이고 `/inventory?tab=alerts`로 간다.
- 재고 기준 일수(`inventory_expiry_warning_days`·`inventory_long_term_days`)는 `/settings`의 "재고 기준 일수" 카드에서 `inventory.adjust` 권한자가 바꾼다(`saveInventorySettings`, 1~3650일).
- `/labels`: 인쇄 대기·인쇄 여부를 저장하지 않는다. 최근 LOT(`listRecentLots`)에서 골라 `?ids=…&copies=…`로 같은 화면이 A4 3×8(70×37mm) 라벨 용지를 그린다. 인쇄 CSS 는 그 페이지의 `<style>`에만 있다(`@media print`에서 `.label-sheet`만 보이게). "use client" 파일의 상수는 서버 컴포넌트에서 값으로 쓸 수 없다(`MAX_LABEL_COPIES`는 `inventory/labels.ts`에 둔다).
- 패드 화면의 숫자 입력은 `components/floor-keypad.tsx`의 `FloorKeypad`(수량·숫자)와 `FloorMessage`를 쓴다. 날짜·자유 사유만 입력란(높이 64px)을 쓴다.

## 목록 쪽 나누기 (2026-12-04)

- 공용 부품: `lib/paging.ts`(`PAGE_SIZE` 100, `parsePageParam`·`resolvePage`·`parseDateParam`·`parseTextParam`·`buildPageHref`·`pageNumbers`), `components/ui/pager.tsx`(`<Pager>`, 링크만), `components/ui/list-filter.tsx`(`<ListFilter>`, GET 폼 — `page`를 싣지 않아 조건을 바꾸면 1쪽). 조건 이름은 `from`·`to`·`partner`·`q`·`page`.
- 조회 함수는 화면에 `limit: PAGE_SIZE, offset`을 받고, 건수(합계)는 같은 조건 함수를 쓰는 별도 함수가 센다. 범위를 넘는 쪽은 마지막 쪽.
- 입출고 내역: `countMovements`, 조건에 `q`(품목 코드·이름 부분 일치, `searchCondition`이 `%`·`_`를 이스케이프)·기간.
