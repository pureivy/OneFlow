# 발주

> `CLAUDE.md`에서 옮긴 규약이다(내용은 그대로). 이 영역의 코드를 고치기 전에 읽는다. 다른 절을 가리키는 "… 절"은 `CLAUDE.md`의 "모듈별 규약 문서" 목차에서 찾는다.

## 발주 (M5에서 정함. `src/modules/orders/`, `src/modules/shipping/queries.ts`, `src/modules/production/queries.ts`)

- **줄 상태·필요수량은 `orders/queries.ts`의 `getOrderDemand(asOf)` 하나에서 나온다.** 보드(`listOrderBoard`)·필요수량(`productionRequirement`)·주의 필요(`orderAttentionFrom`)·현황판 요약(`getOrderSummary`)이 모두 이것을 쓴다. 따로 계산하지 않는다. 품목별로 납기 빠른 줄부터 가용재고(`inventory.getAvailableQty`) → 생산예정(`production.getScheduledProductionQty`) 순으로 채우고, 못 채운 합이 필요수량 `max(0, 잔량 − 가용 − 예정)`이다. 필터(상태·지연)는 파생한 뒤에 건다.
- **필요수량의 가용재고는 미확정 교환·샘플 출고의 계획 수량을 뺀 값이다**(`shipping/queries.ts`의 `getOpenNonOrderPlannedQty` — 발주 줄이 없는 planned·picking 출고의 Σ planned_qty. 0 아래로는 내리지 않는다). 발주 출고는 잔량에 이미 들어 있어 빼지 않는다. 스캔한 수량도 확정 전에는 원장에 남아 있으므로 (계획 − 스캔)이 아니라 계획 수량 전체를 뺀다. `RequirementRow.available`이 이 값이고 뺀 수량은 `reservedOther`로 함께 나가 표에 "교환·샘플 출고 N 제외"로 보인다. 그래서 필요수량 표의 가용재고는 재고 화면의 가용재고보다 작을 수 있다(정본 식 `max(0, 잔량 − 가용 − 생산예정)`의 "가용"을 이렇게 읽는다. 리뷰 D1). 발주 잔량이 없는 품목의 과잉 판정(`getPlanTable`의 extra 행)은 빼지 않은 가용재고를 쓴다.
- 발주 취소가 출고계획(planned)에 막힐 때의 문구는 "물류 담당에게 출고계획 취소를 요청"하라고 안내한다(정본의 "피킹 이후 차단"보다 엄격한 것은 그대로다 — 발주 취소가 남의 계획·할당을 말없이 지우지 않게 하려는 의도적 편차).
- 출고 수량은 `shipping/queries.ts`의 `getShippedAndPlanned(lineIds)`만 읽는다(기출고 = 확정 출고의 피킹 수량, 미확정 = planned·picking 의 계획 수량, 취소는 무시). 감량 하한 = 기출고 + 미확정 계획. 출고(계획 포함)가 걸린 발주·줄은 취소할 수 없다.
- 종결 판정은 `service.recomputeOrderClosure(tx, { orderId, actor, now })` 하나다. 발주 변경 뒤에 부르고, **M9 는 출고 확정·취소 뒤에 같은 함수를 부른다**(그 전에 `sales_order` 행을 `FOR UPDATE`로 잠근다 — `updateOrder`·`cancelOrder`와 같은 잠금). 종결·재개는 audit 만 남기고 revision·change 를 만들지 않는다.
- 변경은 저장 1번 = `sales_order_change` 1건(before/after 스냅샷, 사유 필수, `revision` +1). 폼은 열 때의 `revision`을 같이 보내고 다르면 거부한다. 바뀐 것이 없으면 저장하지 않는다. 줄의 품목은 바꿀 수 없다(줄 취소 + 새 줄).
- 금액: 조회 함수가 `includeAmount`일 때만 단가·금액을 돌려준다(보드, 변경 이력의 단가 항목, 요약, 영업 진행 예상 금액). 발주 변경 알림(`order_change`) 본문에는 금액을 넣지 않는다. 거래처별 판매 단가(`listPartnerItemPrices`)는 `order.edit` + `view_amount` 일 때만 화면에 넘긴다. 영업 진행의 예상 금액은 금액 권한이 없으면 `saveLeadAction`이 받은 값을 버린다.
- 지연 = 납기 < asOf 이고 잔량이 남은 줄(납기 당일은 지연이 아니다). 주의 필요의 건수 단위는 발주다. 현황판의 금액은 발주일 기준·원화 환산(`unit_price × qty × exchange_rate`)이고 취소 발주는 뺀다. 2단계 화면에서는 "매출"이라 쓰지 않고 "발주 금액"이라 쓴다.
- 발주 줄 목록은 폼이 JSON 한 칸(`lines`)으로 보낸다(`inventory/validators`의 `jsonLinesField`). 클라이언트 컴포넌트는 `validators.ts`가 아니라 `labels.ts`의 상수(`MAX_ORDER_LINES` 등)를 가져온다.
- 현황판 연결: `orders/dashboard.ts`의 `loadOrderSummary(ctx)`(React `cache`)를 발주 패널(`dashboard/panels/orders.tsx`)과 `orderAttention`이 같이 쓴다.
- E2E: 제품 1(FG-001)의 필요수량은 진행 중인 모든 발주의 합이다. 제품 1 발주를 만드는 스펙은 끝에 취소한다(`orders.desktop.spec.ts`의 `forceCancel`). 시연 시드의 [샘플] 발주는 제품 2 × 5(가용 20 안)라 제품 1 숫자를 건드리지 않는다.

## 목록 쪽 나누기 (2026-12-04)

- 공용 부품: `lib/paging.ts`(`PAGE_SIZE` 100, `parsePageParam`·`resolvePage`·`parseDateParam`·`parseTextParam`·`buildPageHref`·`pageNumbers`), `components/ui/pager.tsx`(`<Pager>`, 링크만), `components/ui/list-filter.tsx`(`<ListFilter>`, GET 폼 — `page`를 싣지 않아 조건을 바꾸면 1쪽). 조건 이름은 `from`·`to`·`partner`·`q`·`page`.
- 조회 함수는 화면에 `limit: PAGE_SIZE, offset`을 받고, 건수(합계)는 같은 조건 함수를 쓰는 별도 함수가 센다. 범위를 넘는 쪽은 마지막 쪽.
- 발주 보드: `listOrderBoardPage` — 상태가 파생값이라 조건에 맞는 발주를 모두 판정한 뒤 자른다. 알림에서 연 발주(`includeOrderId`)는 건수·쪽 경계에 넣지 않고, 보고 있는 쪽에 없으면 맨 위에 덧붙인다(조건 밖의 발주도 그 하나만 따로 읽는다). 요청마다 조건에 맞는 발주 전체를 판정하므로 "전체"·"종결" 보기는 발주가 수천 건 쌓이면 느려질 수 있다(그때는 판정 결과를 줄이는 SQL 선거름을 더한다). `listOrderBoard`(200건)는 테스트·다른 용도로 남겼다.
