# 재무

> `CLAUDE.md`에서 옮긴 규약이다(내용은 그대로). 이 영역의 코드를 고치기 전에 읽는다. 다른 절을 가리키는 "… 절"은 `CLAUDE.md`의 "모듈별 규약 문서" 목차에서 찾는다.

## 재무 (M10에서 정함. `src/modules/finance/`)

- 파일: `service.ts`(매출·매입 생성, 입금·지급), `purchase-service.ts`(구매발주와 입고 연결 검증), `queries.ts`, `actions.ts`, `validators.ts`, `labels.ts`(클라이언트도 쓰는 상수), `dashboard.ts`, `components/`. 금액 규칙은 3절의 "4단계 금액 정본"이 정본이다.
- **import 방향**: `shipping/service` → `finance/service`, `inventory/operations` → `finance/service`·`finance/purchase-service`. finance 의 service 두 파일은 shipping·inventory 의 service 를 import 하지 않는다(순환). `finance/actions.ts`만 `inventory/operations`의 `setPurchaseReceiptPrice`를 부른다. 화면 컴포넌트가 `finance/queries`에서 가져오는 것은 `import type`뿐이다.
- **매출은 직접 만들거나 고치는 화면이 없다.** `confirmShipment`가 명세서 발행 뒤 같은 트랜잭션에서 `createSalesInvoiceForShipment`를 부른다: 발주 출고(`kind = 'normal'`)만, 금액은 `StatementSnapshot`의 줄·합계를 그대로(원화 환산 = 문서 통화 × 환율, 원 단위 아님·소수 둘째 자리), 원가 = Σ 피킹 수량 × 그 순간의 `lot.unit_cost`. 줄 스냅샷(`SalesInvoiceLine`)에 `lots: { lotId, qty, unitCost }[]`를 함께 얼려 둔다(jsonb 라 마이그레이션 없이 타입만 더했다). 출고당 1건은 부분 유니크 + "이미 있으면 그대로 돌려준다"로 지킨다(확정 재전송은 `confirmShipment`가 먼저 `replayed`로 끝낸다).
- **반품 매출**: `inspectReturn`이 검수 완료 때 `createSalesInvoiceForReturn`을 부른다. `sales_return.kind = 'return'`이고 원 출고에 매출이 있을 때만 만든다(교환 접수는 같은 물건이 다시 나가므로 매출을 되돌리지 않고, 그 교환 출고도 매출을 만들지 않는다). 매출은 반품 수량 전부(재입고·폐기 모두)를 원 매출 줄의 단가·세율로 되돌리고, **원가는 재입고 줄만 원 매출이 얼려 둔 LOT 단가로** 되돌린다(지금의 `lot.unit_cost`를 다시 읽지 않는다 — 단가 없던 LOT 의 매출은 원가 0·`has_uncosted`이고 환입도 0 이다). 매출 인식일 = 검수한 날(`seoulDate(now)`).
- **구매발주**(`purchase-service.ts`): 등록 즉시 `open`. 공급처·발주일·줄의 품목은 바꾸지 못한다(줄 취소 + 새 줄). 수정은 열 때의 버전(`updated_at` epoch ms)을 같이 보내고, 줄 수량은 입고 누계 아래로 줄일 수 없고 입고된 줄은 취소할 수 없다. 단가는 `canSetPrice`(= `view_amount`)일 때만 쓰고, 금액 권한이 없는 사람이 고쳐도 기존 단가는 그대로 둔다(보낸 값은 버린다). 취소는 입고가 없을 때만(사유 필수), 사람이 하는 종결도 사유 필수, 다시 여는 기능은 없다. **자동 종결** = 취소되지 않은 모든 줄의 입고 누계 ≥ 발주 수량(`recomputePurchaseOrderClosure`. 입고 뒤와 수정 뒤에 부른다). 입고 수량·잔량은 저장하지 않고 `purchase_receipt`를 발주 줄로 합산한다(`receivedByLine`).
- **발주 줄을 골라 받는 입고**: `receivePurchase`의 줄에 `purchaseOrderLineId`(선택)를 넣는다. 순서는 **구매발주 행 잠금(id 오름차순) → `lockItems` → 나머지**(이 순서를 바꾸지 않는다). `checkReceiptAgainstOrders`가 진행 중인 발주인지·같은 공급처인지·같은 품목인지·**잔량을 넘지 않는지**(같은 요청 안의 여러 줄을 합쳐서. 초과 입고는 거부하고 발주 수량을 먼저 고치게 한다)를 본다. **단가는 발주 줄의 단가가 직접 넣은 값을 이긴다**(패드는 단가를 보내지도 받지도 않는다). 발주 줄에 단가가 없으면 `canSetPrice`인 사람이 넣은 값을 쓰고, 그것도 없으면 단가 미입력 입고가 된다. 화면: 사무 `ReceiptForm`은 공급처에 진행 중인 발주가 있을 때만 줄마다 "구매발주" 선택 칸이 생기고, 패드 `FloorReceive`는 품목 단계 위에 발주 줄 타일(최대 6개, 고른 공급처 것 먼저)이 나온다. 선택지는 `listOpenPurchaseLines()`(단가 없음, `hasPrice`만).
- **매입**: `createPurchaseInvoiceForReceipt`가 단가 있는 입고 1행마다 살아 있는 매입 1건(다시 불러도 1건 — 0016 부터 유니크가 아니라 service 가 지킨다). 공급가 = 수량 × 단가를 **원 단위로 반올림**, 부가세 = 공급가 × 10% 원 단위 반올림(해외 공급처는 0), 매입일 = 입고일. `setPurchaseReceiptPrice`(`inventory/operations.ts`. `finance.edit` + `view_amount`)는 단가가 비어 있는 입고에만 되고(넣은 단가를 바꾸는 것은 아래 "입고 단가 정정") `lot.unit_cost`는 비어 있을 때만 채운다.
- **입금·지급**: 입금은 매출처(`is_customer`), 지급은 매입처(`is_supplier`)에만, 날짜는 오늘 이하. 수정은 없고 삭제는 사유 필수(`audit_log.before`에 지운 행). 잔액보다 많이 받거나 줘도 막지 않는다(선수금·선급금은 음수 잔액으로 보인다).
- **조회는 `{ includeAmount }`를 받는다.** `getPartnerBalances`·`getPartnerLedger`·`getFinanceSummary`는 금액 권한이 없으면 통째로 null, 목록(`listSalesInvoices`·`listPurchaseInvoices`·`listPayments`·`listPurchaseOrders`)은 금액 칸만 null 이다. 거래처 잔액·원장은 `asOf`까지의 문서만 센다(매출 인식일·매입일·입금일 기준). 원장의 같은 날 순서는 매출·매입 → 입금·지급.
- 화면 `/finance`("구매·재무", 탭 `sales`·`purchases`·`po`·`payments`·`balance`·`unpriced`): 화면 진입은 `purchase.view`(사무 전원)이고 구매발주 탭만 모두에게 보인다. 매출·매입·입금·지급·거래처 잔액 탭은 `finance.view` + `view_amount`, 단가 미입력 입고 탭은 `finance.edit` + `view_amount`에게만 나온다(권한 없는 탭 주소로 오면 볼 수 있는 첫 탭). 거래처 잔액의 거래처 이름을 누르면 `?partner=ID`로 원장이 아래에 열린다. 구매발주에서 고를 수 있는 품목은 완제품을 뺀 전부다.
- 현황판: 출고 패널(`dashboard/panels/shipping.tsx`)의 금액은 `sales_invoice` 기반 **매출**(공급가, 매출 인식일 기준 오늘·이번 달, 반품 매출 포함)과 이번 달 거래처별·제품별 매출이고, 미수금·미지급금 타일(부가세 포함)이 더해졌다 — 모두 `loadFinanceSummary(ctx)`(`finance/dashboard.ts`, React `cache`, `view_amount`만). 금액 권한이 없으면 제목이 "출고"이고 확정 출고 건수만 나온다. "주의 필요"에 단가 미입력 입고 건수가 `finance.edit` + `view_amount`에게 뜬다(`unpricedReceiptAttention`).
- 생산 원가의 "원가 미확정 자재 포함": `getWorkOrderExecution`의 `cost.hasUncostedMaterial`·`uncostedLotNos`(완료 감사 기록의 `uncostedLotIds`에서 읽는다. 금액 권한자만). `/production` 지시 상세의 원가 아래에 경고로 나온다. 매출 목록에는 `has_uncosted`가 "원가 미확정 포함" 배지로 나온다.
- 시연 시드: 이력 단계(`demo-history.ts`)의 출고 확정·단가 있는 구매 입고가 매출·매입을 자동으로 만든다. `demo-finance.ts`(이력 뒤, `history: true`)가 지급 1건(첫 입고의 매입 합계)·입금 1건(첫 매출의 합계)·진행 중인 구매발주 1건(원재료 A 400kg, 입고 전)을 service 로 더한다. 금액은 지어내지 않고 이력이 만든 문서에서 읽는다. 검산은 `tests/integration/seed-demo-history.test.ts`(미수금 2,178,000 · 미지급금 1,320,000).
- E2E: DB 를 함께 쓰므로 잔액은 절대값이 아니라 SQL 로 읽은 "전" 값과의 차이로 단언한다(`finance.desktop.spec.ts`, `full-flow.spec.ts` 9~10번). 매입은 지울 수 없어 `finance.desktop.spec.ts`는 같은 금액을 지급으로 등록해 미지급금을 되돌리고 반제품 1(SF-001)만 쓴다(LOT 2개·구매 입고 2건·지급 1건이 E2E DB 에 남는다). 구매발주를 만드는 스펙은 끝에 종결·취소한다(열려 있으면 패드 입고 화면에 발주 타일이 남는다).

## 목록 쪽 나누기 (2026-12-04)

- 공용 부품: `lib/paging.ts`(`PAGE_SIZE` 100, `parsePageParam`·`resolvePage`·`parseDateParam`·`parseTextParam`·`buildPageHref`·`pageNumbers`), `components/ui/pager.tsx`(`<Pager>`, 링크만), `components/ui/list-filter.tsx`(`<ListFilter>`, GET 폼 — `page`를 싣지 않아 조건을 바꾸면 1쪽). 조건 이름은 `from`·`to`·`partner`·`q`·`page`.
- 조회 함수는 화면에 `limit: PAGE_SIZE, offset`을 받고, 건수(합계)는 같은 조건 함수를 쓰는 별도 함수가 센다. 범위를 넘는 쪽은 마지막 쪽.
- 재무: `summarizeSalesInvoices`·`summarizePurchaseInvoices`(건수·공급가·부가세·합계)·`summarizePayments`(건수·입금·지급), 금액 권한이 없으면 금액 null. `/finance`의 CSV 링크는 고른 기간(`from`·`to`)을 넘긴다.

## 입고 취소·입고 단가 정정 (2026-12-04)

- **입고 취소** `cancelPurchaseReceipt`(`inventory/operations.ts`), 액션 `cancelPurchaseReceiptAction`(`inventory.adjust`), `/inventory` 입고 탭의 입고 내역 줄 "취소". 그 LOT 에 이 입고 말고 다른 원장 줄이 하나도 없을 때만(출고·투입·이동·조정된 LOT 은 재고 조정으로). 재고 `adjust −`(사유 "입고 취소 <입고번호>: <사유>"), 살아 있는 매입은 되돌림 행, 입고 행의 `cancelled_at`·`cancelled_by`·`cancel_reason`. 잠금 순서는 입고와 같다(구매발주 → 품목 → 입고 행).
- 취소된 입고는 구매발주 입고 누계(`receivedByLine`), 단가 미입력 목록·건수, 이카운트 "매입 없는 입고" 건수에서 빠진다. 전량 입고로 **자동 종결**된 발주는 누계가 수량 아래로 내려가면 다시 열린다(`reopenAutoClosedPurchaseOrder` — 마지막 상태 감사 기록이 `manual: false`일 때만. 사람이 종결한 발주는 그대로).
- **입고 단가 정정** `correctPurchaseReceiptPrice`, 액션 `correctReceiptPriceAction`(`finance.edit` + `view_amount`), `/finance` 매입 탭의 살아 있는 매입 줄 "단가 정정". 재고는 그대로. 살아 있는 매입을 되돌리고(오늘), `purchase_receipt.unit_price`·`lot.unit_cost`를 새 값으로, 새 단가로 새 매입(오늘). 이미 굳은 원가(그 LOT 을 투입해 완료된 지시, 그 LOT 이 나간 매출)는 다시 계산하지 않는다. 단가가 아직 없는 입고는 지금처럼 "단가 미입력 입고"(`setPurchaseReceiptPrice` — 취소된 입고는 거부).
- **매입 되돌림**(`purchase_invoice.kind = 'reversal'`, `reverses_id` 유니크, 금액 ≤ 0 — CHECK). `reversePurchaseInvoiceForReceipt`(`finance/service.ts`)가 만든다. 날짜는 되돌린 날이라 지난 달 매입·미지급금은 바뀌지 않는다. "입고당 살아 있는 매입(되돌려지지 않은 purchase) 1건"은 입고 행 잠금 아래에서 service 가 지킨다(입고당 유니크는 0016 에서 풀었다). `purchase_invoice.unit_price`는 그 매입을 만들 때의 단가(0016 이 기존 행을 입고 단가로 채웠다).
- 읽는 쪽: 합계(잔액·조회 합계)는 음수 행이 그대로 상쇄한다. 매입 목록은 `kind`·`live`(정정 가능)·행의 단가를 보여 준다. 거래처 원장의 되돌림 줄은 품목 이름 뒤에 "(되돌림)". 이카운트 구매 자료는 되돌려지지 않은 purchase 만 낸다(되돌림 행 제외 — 이미 넘긴 원 매입은 이카운트에서 직접 고친다).

## 매출 취소 (2026-12-04)

- `sales_invoice.kind = 'cancel'`: 매출이 있는 확정 출고를 재무가 취소할 때 원 매출을 그대로 뒤집은 음수 행(출고 id 필수, 금액·원가 ≤ 0, 출고당 1건). 날짜는 취소한 날 — 지난 달 매출·손익·미수금은 바뀌지 않는다. 원가도 전부 되돌린다(재고가 원 LOT 으로 전량 돌아오므로). 세부·다시 입력 흐름은 `docs/conventions/shipping.md`의 "매출 취소·사무 PC 출고 확정".
- 유니크: `sales_invoice_shipment_uq`는 kind = 'sale' 만, `sales_invoice_cancel_uq`는 kind = 'cancel' 만(0017).
