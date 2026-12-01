> 참고용 설계 산출물. 서로 어긋나는 부분은 저장소 루트 CLAUDE.md의 정본 결정이 우선한다.

# OneFlow 데이터 모델 설계 (1~5단계, PostgreSQL)

작업 폴더가 비어 있어(그린필드) 아래는 전부 신규 설계이며, 실행·검증된 스키마가 아닙니다. 경로는 모두 생성 예정 제안입니다.

## 0. 전역 규칙

| 결정 | 근거 |
|---|---|
| PK는 `bigint GENERATED ALWAYS AS IDENTITY`, 문서에는 별도 `*_no`(UNIQUE) | 조인과 바코드가 단순해지고, 사람이 읽는 번호와 분리된다 |
| enum은 전부 `text + CHECK` (native enum 금지) | 값 추가 마이그레이션이 쉽고 ORM·관리형 PG와 무관하다 |
| 수량 `numeric(14,3)`, 금액 `numeric(16,2)`, 환율 `numeric(12,4)` | 중량(kg)과 개수(EA)를 한 타입으로 처리한다 |
| 모든 수량은 `item.base_uom` 기준으로 저장, 박스 환산은 `item.pack_uom/pack_qty`로 표시만 | 단위 환산 오류의 원천을 차단한다 |
| 시각은 `timestamptz`, 업무일자는 `date`(Asia/Seoul) | 일 마감·납기 비교가 날짜 단위다 |
| `company_id`/`tenant_id` 없음 | 단일 회사로 확정됐다 |
| 마스터는 `is_active`로 비활성, 문서는 삭제 없이 `cancelled`/`void` | 이력을 보존한다 |
| 공통 컬럼 `created_at, created_by(app_user), updated_at` (아래 표기 생략) | |
| 확장·신기능 의존 금지(pg_cron, 최신 메이저 전용 문법 불가). 쓰는 것은 identity, partial unique index, 복합 FK, plpgsql 트리거 1개 | 로컬 PG19에서 관리형 PG(구버전 가능)로 옮기기 쉽다 |
| 사람이 결정하는 상태만 저장하고, 이행 상태(부분출고·생산완료·지연)는 수량에서 뷰로 파생 | 상태 불일치를 방지한다 |
| 1단계 테이블은 3단계 이후 테이블로 FK를 갖지 않음 | 단계별로 마이그레이션을 쌓을 수 있다 |

표기: `[P1]`=도입 단계, `U()`=UNIQUE, `PU()`=partial unique, `CK`=CHECK.

---

## 1. 공용 마스터 [P1에 전부 생성]

**조직·사용자**
- `department` — code U, name, parent_id→department, sort_order, is_active
- `employee` — emp_no U, name, department_id, job_title(직급), status CK(active|on_leave|resigned), hired_on, resigned_on, phone, email, is_field_worker. CK(status='resigned' ⇒ resigned_on NOT NULL)
- `app_user` — employee_id U, login_id U, password_hash, pin_hash(패드용), role CK(ceo|manager|staff|operator), is_active
- `position`(직무 슬롯) — code U, department_id, name, summary, is_head, is_active. PU(department_id) WHERE is_head
  - 부서장을 `department.head_position_id`가 아니라 여기 둔다. 순환 FK를 피하기 위해서다.
- `position_duty`(업무분장 항목) — position_id, title, description, sort_order, is_active
- `position_assignment`(담당자 이력) — position_id, employee_id, role CK(primary|backup), started_on, ended_on NULL, end_reason CK(transfer|resignation|reorg|other). PU(position_id) WHERE ended_on IS NULL AND role='primary'. CK(ended_on >= started_on)
  - 한 직원이 여러 직무를 겸직할 수 있다(중소기업 현실).
  - "직원별 담당업무"는 현재 assignment → position → duty로 파생한다.

**품목**
- `uom` — code PK(EA, KG, G, L, ML, BOX…), name
- `item`
  - 식별: code U, name, name_en, category(text), barcode(GTIN, PU WHERE NOT NULL)
  - 구분: item_type CK(raw|sub|packaging|semi|finished) = 원재료|부재료|포장재|반제품|완제품
  - 단위: base_uom→uom, pack_uom, pack_qty
  - 보관·기한: storage_condition CK(ambient|chilled|frozen), shelf_life_days
  - 관리값: safety_stock_qty CK(>=0), qc_required bool, std_sale_price, std_cost
  - 소개서: show_in_brochure, brochure_desc
  - is_active
  - 모든 품목은 LOT 관리한다. LOT 의미가 약한 포장재는 입고번호로 LOT를 자동 생성한다. 모델이 하나로 통일되고 선입선출이 그대로 동작한다.

**거래처**
- `partner`
  - code U, name, name_en, region CK(domestic|overseas), country_code, is_customer, is_supplier. CK(is_customer OR is_supplier)
  - biz_reg_no(PU WHERE NOT NULL), ceo_name, address
  - currency(기본 KRW), payment_terms_days, tax_type CK(taxable|zero_rated|exempt)
  - min_remaining_shelf_days NULL, owner_position_id→position, show_in_brochure, is_active
- `partner_contact` — partner_id, name, title, phone, email, is_primary
- `partner_ship_to` — partner_id, name, address, receiver, phone, is_default
- `partner_item_price` [P2] — partner_id, item_id, price_type CK(sale|purchase), unit_price, currency, valid_from, valid_to. U(partner_id,item_id,price_type,valid_from)

**창고**
- `warehouse` — code U, name, storage_condition CK(ambient|chilled|frozen), is_active
- `location` — warehouse_id, code, name, barcode U, is_default, is_available(false=격리·반품·불량 존), is_active. U(warehouse_id,code). PU(warehouse_id) WHERE is_default
  - 창고마다 기본 location 1개를 자동 생성해 원장의 location_id를 항상 NOT NULL로 둔다.
  - 품목과 창고의 보관조건이 다르면 앱이 경고만 한다(강제 아님).

**공통 인프라**
- `attachment` — owner_table, owner_id, file_path, file_name, mime, size (다형 참조: 인증서 사본, 매뉴얼 첨부, HACCP 사진, PDF)
- `doc_sequence` — PK(prefix, period), last_no. `SELECT … FOR UPDATE`로 채번
- `app_setting` — key PK, value jsonb (수주 조회 기간, 소비기한 임박일수, 장기재고 일수, VAT율 등)
- `holiday` — date PK, name
- `audit_log`(추가만 가능) — at, user_id, action CK(insert|update|delete|status_change|login|export|print), entity_table, entity_id, before jsonb, after jsonb, request_id
  - DB 트리거가 아니라 서비스 계층이 같은 트랜잭션에서 기록한다. 사용자 식별이 필요하기 때문이다.
- `alert` — alert_type, severity CK(info|warn|critical), entity_table, entity_id, dedupe_key, title, body, first_seen_at, last_seen_at, resolved_at. PU(dedupe_key) WHERE resolved_at IS NULL
- `notification` — alert_id NULL, recipient_user_id, title, body, link, read_at

---

## 2. 회사정보·소개서 [P1]

- `company_profile` — id smallint PK CK(id=1)(싱글턴), name, name_en, biz_reg_no, ceo_name, founded_on, address, phone, website, business_summary, vision, logo_attachment_id
- `company_history` — event_date, date_precision CK(year|month|day), title, description, show_in_brochure
- `certification` — cert_type CK(HACCP|FSSC22000|ISO|HALAL|ORGANIC|OTHER), name, cert_no, issuer, issued_on, expires_on, scope, show_in_brochure. 유효·만료임박·만료는 expires_on에서 파생한다.
- `intellectual_property` — ip_type CK(patent|trademark|design|utility_model), title, application_no, registration_no, country_code, applied_on, registered_on, expires_on, status CK(applied|registered|expired|abandoned), show_in_brochure
- `exhibition` — name, region CK(domestic|overseas), country_code, city, start_on, end_on, result_summary, owner_position_id, show_in_brochure
- `export_record`(가동 이전 실적 수기 입력) — year, month NULL, country_code, partner_id NULL, item_id NULL, product_desc, amount, currency, amount_krw, note
  - 가동 이후 실적은 해외 `sales_invoice` 집계와 합쳐 뷰 `v_export_performance`로 보여 준다.
- `brochure_snapshot` — version_no U, status CK(draft|published), content jsonb(소개서 데이터 전체의 동결본), content_hash, template_version, pdf_attachment_id, generated_by, generated_at, published_at
  - 자동 업데이트 규칙: 소개서 화면은 항상 현재 테이블에서 렌더한다.
  - 현재 데이터 해시와 최신 published 스냅샷의 content_hash가 다르면 "변경됨" 표시 후 PDF를 재생성해 새 버전을 쌓는다.
  - 트리거 없이 구현하고, 외부에 배포한 PDF 버전을 추적할 수 있다.
- `sales_opportunity` [P2] — partner_id NULL, prospect_name, region, country_code, title, stage CK(lead|contact|sample|quote|negotiation|won|lost|hold), expected_amount, currency, expected_close_on, owner_position_id
- `sales_activity` [P2] — opportunity_id, activity_on, kind, content, employee_id (현황판의 "국내외 영업·수출 진행현황")

시드에는 실제 사실을 넣지 않는다. 전부 `[샘플] …` 접두어가 붙은 플레이스홀더로 한다.

---

## 3. 업무관리 [P1]

모든 업무 객체는 `position_id`에 귀속하고, 수행자는 `*_employee_id`에 별도로 기록한다.

- `task`
  - position_id NOT NULL, title, description, source CK(directive|recurring|self|handover)
  - directive_id NULL, recurring_template_id NULL, period_date NULL, due_on, priority CK(low|normal|high)
  - status CK(todo|in_progress|done|cancelled), done_at, done_by_employee_id, result_note, created_by_employee_id
  - PU(recurring_template_id, period_date) WHERE recurring_template_id IS NOT NULL. 정기업무 생성이 멱등이 된다.
  - 전이: todo→in_progress→done. todo|in_progress→cancelled(지시자·부서장). done→in_progress(재오픈).
  - "미완료"는 `status IN (todo,in_progress) AND due_on < today`로 파생한다.
- `task_comment` — task_id, employee_id, body (진행 보고)
- `work_directive`(업무지시) — issued_by_employee_id, issued_by_position_id, title, content, due_on, priority, status CK(open|closed|cancelled)
  - 지시 1건이 대상 직무별 `task` N건으로 나뉜다. 진행률은 task 완료 비율이다.
- `recurring_task_template`
  - position_id, title, description, manual_id NULL, frequency CK(daily|weekly|monthly)
  - weekdays smallint[](1~7), month_day smallint(1~31, -1=말일), skip_holidays, start_on, end_on, is_active
  - CK(frequency별 필수 필드 일관성)
  - 인스턴스는 앱 스케줄러가 매일 "오늘+7일"까지 `task`로 생성한다.
- `daily_report`(일일계획·업무일지) — employee_id, work_date, issues_text(특이사항), tomorrow_text, is_highlight(대표 보고), status CK(draft|submitted|confirmed), submitted_at, confirmed_by. U(employee_id, work_date)
- `daily_report_item` — report_id, position_id, task_id NULL, content, result CK(planned|done|partial|not_done), hours NULL, note
  - 아침에 planned로 작성하고 저녁에 결과를 표시한다. 오늘 마감 task는 자동으로 올라온다.
- `period_plan`(주간·월간) — scope CK(employee|department), employee_id NULL, department_id NULL, period_type CK(week|month), period_start, goals_text, result_text, status CK(draft|submitted|confirmed)
  - CK(week ⇒ isodow=1, month ⇒ day=1). CK(scope와 id 일치). PU(employee_id,period_type,period_start), PU(department_id,period_type,period_start)
- `period_plan_item` — plan_id, position_id NULL, title, target, result, status CK(planned|done|partial|not_done|carried_over)
- `manual` — position_id NULL, department_id NULL, title, category, status CK(draft|published|archived), current_version_id
- `manual_version` — manual_id, version_no, content_md, change_note, authored_by_employee_id. U(manual_id, version_no)
- `handover` — position_id, from_employee_id, to_employee_id NULL, reason, effective_on, summary_md, status CK(draft|submitted|accepted|approved), approved_by
- `handover_item` — handover_id, kind CK(duty|open_task|recurring|manual|partner|note), ref_table, ref_id, content, confirmed
  - `approved` 시 한 트랜잭션에서 기존 assignment의 ended_on을 채우고 신규 assignment를 삽입한다.
  - task·정기업무·매뉴얼은 직무에 붙어 있으므로 재배정 작업이 필요 없다.

---

## 4. 수주(발주 통합) [P2]

- `sales_order`
  - order_no U, partner_id(is_customer), ship_to_id, po_ref(거래처 발주번호), order_date, due_date
  - currency, exchange_rate, owner_position_id, revision int, note
  - status CK(draft|confirmed|closed|cancelled), confirmed_at/by, cancelled_at/by, cancel_reason
- `sales_order_line` — sales_order_id, line_no, item_id, ordered_qty CK(>0), unit_price CK(>=0), due_date, status CK(open|closed_short|cancelled). U(sales_order_id, line_no)
  - shipped_qty는 저장하지 않는다(6장에서 파생).
- `sales_order_change`(추가만 가능) — sales_order_id, line_id NULL, revision, change_type CK(confirm|header_update|line_add|line_qty|line_due_date|line_price|line_cancel|line_close_short|order_cancel|order_close|order_reopen), before jsonb, after jsonb, reason, changed_by, changed_at
  - CK(change_type IN (line_qty, line_cancel, order_cancel, line_close_short) ⇒ reason NOT NULL)
  - `audit_log`와 따로 두는 이유: 이쪽은 업무 화면에 "변경·취소 이력"으로 노출되고 사유가 필수인 도메인 기록이고, audit_log는 전 테이블 대상 기술 추적이다.

상태 전이
- draft→confirmed→closed. draft|confirmed→cancelled. closed→confirmed(출고 취소로 재오픈).
- confirmed 이후의 모든 수정은 change 행과 revision+1을 남긴다.
- 출고 수량이 있는 라인은 cancel할 수 없고 `closed_short`(잔량 종결)만 가능하다.
- ordered_qty는 기출고 수량 미만으로 줄일 수 없다(트랜잭션 내 검사).
- 모든 라인이 완납 또는 종결되면 시스템이 `closed`로 바꾸고 change에 기록한다.

파생 뷰 `v_sales_order_line_status`
```
shipped_qty(sol) = Σ shipment_pick.picked_qty
                   WHERE shipment_line.sales_order_line_id = sol.id
                     AND shipment.status='shipped' AND shipment.kind='order'
remaining(sol)   = CASE WHEN so.status='confirmed' AND sol.status='open'
                        THEN GREATEST(sol.ordered_qty - shipped_qty, 0) ELSE 0 END
출고상태  = shipped=0 → 미출고 | 0<shipped<ordered → 부분출고 | shipped>=ordered → 출고완료
납기지연  = remaining>0 AND sol.due_date < today
```
반품은 shipped_qty를 줄이지 않는다. 교환은 별도 출고(kind='exchange')로 처리한다.

---

## 5. BOM·생산 [P2 계획 / P3 현장]

- `bom` — item_id(semi|finished), version_no, batch_output_qty CK(>0), is_active, valid_from, note. U(item_id, version_no). PU(item_id) WHERE is_active
- `bom_line` — bom_id, component_item_id, qty_per_batch CK(>0), loss_rate_pct CK(0~100). U(bom_id, component_item_id)
  - 단위당 소요 = qty_per_batch / batch_output_qty × (1 + loss_rate_pct/100)
  - 반제품은 다단계(BOM 안의 BOM)로 두고, 순환은 앱이 검증하며 깊이는 3 이하로 제한한다.
- `work_order`(생산계획과 생산지시를 한 테이블로)
  - wo_no U, item_id, bom_id, planned_date, planned_qty CK(>0), original_planned_qty
  - target_location_id, line_name NULL, sales_order_line_id NULL(참고 표시용, 계산에는 미사용)
  - status CK(planned|released|in_progress|completed|cancelled), released_at/by, completed_at/by
  - 계획과 지시를 별도 문서로 두면 동기화 문제가 생긴다. `planned`가 계획, `released`가 지시다.
  - 일·주·월 계획은 planned_date 집계 화면이다.
  - 전이: planned→released→in_progress→completed. planned|released→cancelled. in_progress는 실적이 0일 때만 cancelled.
- `work_order_material` [P3] — work_order_id, component_item_id, required_qty. U(work_order_id, component_item_id). release 시점의 BOM 스냅샷이다.
- `production_result` [P3] (패드 실적, WO당 N회) — work_order_id, lot_id, work_date, good_qty CK(>=0), defect_qty CK(>=0), loss_qty CK(>=0), started_at, ended_at, recorded_by, status CK(posted|reversed), client_uuid U(태블릿 재전송 멱등)
- `defect_code` [P3] — code U, name, kind CK(defect|loss)
- `production_defect` [P3] — result_id, defect_code_id, qty, note
- `production_worker` [P3] — result_id, employee_id, started_at, ended_at. CK(ended_at > started_at). 작업시간(분)은 파생한다.
- `material_consumption` [P3] — work_order_id, result_id NULL, item_id, lot_id, location_id, qty CK(>0), consumed_at, recorded_by, status CK(posted|reversed), client_uuid U
  - 패드가 BOM 소요량과 FEFO LOT를 제안하고 작업자가 스캔·수정해 확정한다.
  - 투입 LOT → WO → 산출 LOT의 계보가 남아 회수 추적이 가능하다.

계획 대비 실적은 `Σ good_qty / planned_qty`, 수율은 `good / (good+defect+loss)`, 자재 차이는 `Σ consumption − required_qty`로 계산한다.

---

## 6. LOT·재고 원장 [P3]

- `lot`
  - item_id, lot_no, mfg_date, expiry_date NULL, origin CK(production|purchase|opening|return)
  - work_order_id NULL, purchase_receipt_line_id NULL, supplier_lot_no, label_barcode U
  - status CK(quarantine|released|hold|rejected), unit_cost, cost_status CK(provisional|final)
  - U(item_id, lot_no), U(id, item_id)(복합 FK용), CK(expiry_date >= mfg_date)
  - 전이: quarantine→released|rejected. released↔hold. hold→rejected.
  - "만료"는 상태가 아니라 `expiry_date < today`로 파생한다.
  - 생성 시 `item.qc_required`면 quarantine, 아니면 released다.
  - lot_no 규칙: `{item.code}-{YYMMDD(mfg)}-{seq}`. expiry = mfg_date + shelf_life_days(수정 가능).
- `lot_status_history` — lot_id, from_status, to_status, reason, haccp_record_id NULL, changed_by, changed_at
- `stock_ledger`(추가만 가능한 원장, 유일한 진실)
  - moved_at, item_id, lot_id, location_id, qty(부호 있음, CK <>0), move_type
  - ref_table, ref_id, ref_line_id, reverses_id NULL U →self, unit_cost, note, created_by, client_uuid
  - FK(lot_id, item_id)→lot(id, item_id)
  - move_type 입고(+): opening, purchase_receipt, production_receipt, sales_return, transfer_in, adjust_plus
  - move_type 출고(−): production_issue, shipment_issue, purchase_return, transfer_out, adjust_minus, scrap
  - CK: `reverses_id IS NOT NULL OR (move_type IN (입고군) AND qty>0) OR (move_type IN (출고군) AND qty<0)`
  - UPDATE/DELETE는 권한 회수와 `BEFORE UPDATE OR DELETE` 트리거의 RAISE로 막는다. 정정은 반대 부호의 역분개 행(reverses_id)만 허용한다.
- `stock_balance`(현재고) — PK(lot_id, location_id), item_id, qty CK(qty >= 0), updated_at

**현재고는 뷰가 아니라 집계 테이블로 한다.**
- `stock_ledger`의 AFTER INSERT 트리거만 UPSERT(`qty = qty + NEW.qty`)하고, 앱 계정에는 직접 쓰기 권한을 주지 않는다.
- 근거: 뷰에는 CHECK를 걸 수 없어 태블릿 동시 스캔 때 음수 재고를 막으려면 모든 코드 경로가 잠금을 기억해야 한다.
- 집계 행은 UPSERT 행 잠금으로 직렬화되고 `CHECK(qty>=0)`가 DB 차원에서 음수 재고를 거부한다. 앱은 이를 "재고 부족"으로 표시한다.
- 원장이 정본이라는 원칙은 유지된다. `v_stock_balance_check`(원장 합계와 balance 비교)와 `rebuild_stock_balance()`로 검증·재구축한다.

재고 문서
- `stock_transfer` / `stock_transfer_line`(lot_id, from_location_id, to_location_id, qty) → transfer_out과 transfer_in 한 쌍
- `stock_count`(warehouse_id, count_date, status CK(draft|posted)) / `stock_count_line`(lot_id, location_id, system_qty, counted_qty) → 차이만 adjust_plus 또는 adjust_minus
- `purchase_receipt` — receipt_no U, partner_id(is_supplier), purchase_order_id NULL, received_on, supplier_doc_no, status CK(draft|posted|cancelled)
- `purchase_receipt_line` — receipt_id, po_line_id NULL, item_id, qty CK(>0), unit_price, supplier_lot_no, mfg_date, expiry_date, location_id, lot_id(post 시 생성), incoming_check CK(pass|fail|na), temp_c NULL

파생 뷰
- `v_stock_on_hand(item, warehouse, lot)`
- `v_stock_available`(7장 가용재고 정의)
- `v_stock_below_safety`: Σavailable < safety_stock_qty
- `v_lot_expiring`: expiry_date ≤ today+N AND qty>0. 폐기예정에는 rejected 상태와 만료분을 포함한다.
- `v_long_stock`: 최초 입고 후 N일이 지났고 최근 N일 출고가 0

FEFO·선입선출 할당
```
후보 = stock_balance b JOIN lot l JOIN location loc
WHERE l.item_id=:item AND l.status='released' AND loc.is_available
  AND (l.expiry_date IS NULL
       OR l.expiry_date > today + COALESCE(partner.min_remaining_shelf_days, 0))
  AND b.qty - open_alloc(b.lot_id, b.location_id) > 0
ORDER BY l.expiry_date ASC NULLS LAST, l.mfg_date ASC, l.id ASC   -- 소비기한이 없으면 FIFO
FOR UPDATE OF b
→ 필요한 수량이 찰 때까지 탐욕적으로 배정

open_alloc(lot, loc) = Σ GREATEST(allocated_qty, picked_qty)
                       OVER shipment_pick WHERE shipment.status IN ('picking','picked')
```
별도 예약 테이블은 두지 않는다. 할당은 출고 피킹 행(`shipment_pick`)에만 존재한다.

---

## 7. 출고·물류 [P3]

- `shipment` — shipment_no U, kind CK(order|exchange|sample|other), partner_id, ship_to_id, planned_date, sales_return_id NULL(교환), status CK(planned|picking|picked|shipped|cancelled), shipped_at, shipped_by
  - 전이: planned→picking→picked→shipped. shipped 이전에는 cancelled 가능.
  - shipped 취소는 역분개 트랜잭션으로만 한다(원장 reverses, 명세서·매출 void, 수주 재오픈).
- `shipment_line` — shipment_id, sales_order_line_id NULL, item_id, planned_qty CK(>0). CK(kind='order' ⇒ sales_order_line_id NOT NULL)는 앱과 트리거 대신 서비스에서 검증한다. PU(shipment_id, sales_order_line_id)
  - 과출고 방지: `sales_order_line` 행 잠금 후 `Σ planned_qty(취소 제외) ≤ ordered_qty`를 검사한다.
- `shipment_pick` — shipment_line_id, lot_id, location_id, allocated_qty CK(>=0), picked_qty CK(>=0), fefo_override_reason NULL, scanned_at, scanned_by, client_uuid U. U(shipment_line_id, lot_id, location_id)
  - 스캔 검증 1: LOT 라벨 바코드(`lot.label_barcode`)의 item이 라인 item과 다르면 거부한다(오출고 방지).
  - 스캔 검증 2: 할당되지 않은 LOT면 FEFO 위반 경고와 사유 입력을 요구한다.
  - 스캔 검증 3: Σpicked가 planned를 넘으면 거부한다.
  - 스캔 검증 4: 확정 시 Σpicked < planned면 "부분출고 확정"을 확인받는다(누락 방지). 잔량은 수주에 남는다.
  - 품목 바코드(`item.barcode`)는 품목 식별용이고, LOT 라벨 바코드가 출고 검증용이다.
- `transaction_statement`(거래명세서) — statement_no U, shipment_id, partner_id, issue_date, supply_amount, vat_amount, total_amount, snapshot jsonb(발행 시점의 상호·품목·단가 동결), pdf_attachment_id, status CK(issued|void), void_reason. PU(shipment_id) WHERE status='issued'
  - 재발행은 void 후 신규 발행이다.
- `delivery` — shipment_id, method CK(own_truck|courier|freight|pickup|forwarder), carrier_name, tracking_no, vehicle_no, status CK(ready|in_transit|delivered|failed), dispatched_at, delivered_at, receiver_name, note (출고 1건에 N건)
- `sales_return` — return_no U, partner_id, shipment_id NULL, return_type CK(return|exchange), reason_code CK(damaged|wrong_item|quality|expiry|customer|other), received_on, exchange_shipment_id NULL, status CK(requested|received|inspected|closed|cancelled)
- `sales_return_line` — return_id, shipment_line_id NULL, item_id, lot_id, qty CK(>0), disposition CK(restock|scrap|pending), location_id
  - received: 원장 `sales_return(+)`으로 격리 location(is_available=false)에 넣는다.
  - inspected: restock이면 정상 location으로 transfer, scrap이면 `scrap(−)`.
  - exchange: `shipment(kind='exchange')`를 생성한다. 수주 잔량에는 영향이 없다.
  - [P4] 반품 확정 시 `sales_invoice(kind='credit_note')`를 만든다.

---

## 8. HACCP·품질 [P3]

- `haccp_template` — code U, name, record_type CK(ccp|temperature|hygiene|cleaning|incoming|process|final|other), position_id(담당 직무), frequency CK(per_lot|per_run|daily|weekly|monthly|on_event), fields jsonb(`[{key,label,type,unit,min,max,required}]`), version, is_active
- `haccp_record` — template_id, template_version, record_date, recorded_at, recorded_by_employee_id, work_order_id NULL, production_result_id NULL, lot_id NULL, purchase_receipt_line_id NULL, warehouse_id NULL, values jsonb, result CK(pass|fail), deviation_note, corrective_action, verified_by, verified_at, status CK(recorded|verified|void)
  - CK(result='fail' ⇒ deviation_note NOT NULL)
  - 실제 양식은 회사마다 다르고 아직 모르므로 양식별 테이블 대신 템플릿과 jsonb로 둔다. 시드는 `[샘플] 가열공정 온도기록` 같은 플레이스홀더다.

연계 규칙
- `fail`이고 lot_id가 있으면 lot을 `hold`로 바꾸고 `lot_status_history`와 alert(haccp_fail)을 남긴다. hold LOT는 가용재고와 FEFO에서 자동 제외된다.
- `qc_required` 품목의 LOT는 final 또는 incoming 기록이 `pass`일 때만 quarantine→released가 된다.
- 주기형 템플릿은 `recurring_task_template`과 같은 방식으로 담당 직무에 task를 생성한다.

---

## 9. 재무 [P4]

복식부기 총계정원장은 만들지 않는다. 문서와 입출금만 두고 잔액은 파생한다. 회계 정본은 기존 회계프로그램이다(과설계 금지).

- `purchase_order` — po_no U, partner_id, order_date, expected_date, currency, exchange_rate, status CK(draft|ordered|closed|cancelled)
- `purchase_order_line` — po_id, line_no, item_id, ordered_qty, unit_price, status CK(open|closed|cancelled). 입고 수량은 receipt_line에서 파생한다.
- `sales_invoice` — invoice_no U, kind CK(invoice|credit_note), partner_id, shipment_id NULL, sales_return_id NULL, invoice_date, due_date, currency, exchange_rate, supply_amount, vat_amount, total_amount, total_amount_krw, tax_invoice_no NULL(외부 발행 번호 기록), export_decl_no NULL, status CK(draft|posted|void). PU(shipment_id) WHERE status<>'void' AND kind='invoice'
- `sales_invoice_line` — invoice_id, shipment_line_id NULL, item_id, qty, unit_price, supply_amount, vat_amount, supply_amount_krw, cogs_amount(posted 시점 스냅샷)
- `purchase_invoice` — bill_no U, kind CK(goods|expense), partner_id, purchase_receipt_id NULL, bill_date, due_date, currency, exchange_rate, supply_amount, vat_amount, total_amount, total_amount_krw, status CK(draft|posted|void)
- `purchase_invoice_line` — bill_id, receipt_line_id NULL, item_id NULL, description, qty, unit_price, amount, expense_category NULL
- `bank_account` — name, bank, account_no_masked, currency, opening_balance, opening_date
- `payment` — payment_no U, direction CK(receipt|disbursement), partner_id, paid_on, amount CK(>0), currency, exchange_rate, amount_krw, method CK(bank|cash|card|note|offset), bank_account_id NULL, status CK(posted|void)
- `payment_allocation` — payment_id, sales_invoice_id NULL, purchase_invoice_id NULL, amount CK(>0). CK(둘 중 정확히 하나만 NOT NULL)
- `cost_period` — period char(7) PK('YYYY-MM'), status CK(open|closed), closed_at/by
- `period_cost_input` — period, category CK(direct_labor|mfg_overhead|sga|non_op_income|non_op_expense), amount, memo. 월 1회 총액을 입력한다(급여, 감가상각 등).
- `lot_cost` — lot_id PK, material_cost, conversion_cost, total_cost, good_qty, unit_cost, period, cost_status CK(provisional|final)
- `monthly_pl_snapshot` — period PK, revenue, cogs, gross_profit, sga, operating_profit, non_op, net_profit, detail jsonb, is_final
- `external_mapping` — system, entity_table, entity_id, external_code. U(system, entity_table, entity_id)
- `integration_job` — system, direction CK(export|import), kind, period, status, file_attachment_id, row_count, error
  - 연동 대상 프로그램이 정해지지 않았으므로 1차는 CSV·엑셀 내보내기다.

파생 규칙
```
매출 인식 = 출고 확정일. 출고 확정 트랜잭션에서 sales_invoice(posted) 자동 생성
VAT      = partner.tax_type: taxable → 원 단위 반올림(supply × 0.10), zero_rated/exempt → 0
미수금(partner)   = Σ posted sales_invoice.total_amount(credit_note는 음수)
                    − Σ payment_allocation.amount(receipt)          → v_ar_balance (due_date 기준 연령)
미지급금(partner) = Σ posted purchase_invoice.total_amount
                    − Σ payment_allocation.amount(disbursement)     → v_ap_balance
자금현황 = bank_account.opening_balance + Σ receipt − Σ disbursement (계좌·월별)
```
외화는 문서 통화로 잔액을 관리하고 KRW는 문서 환율로 표시한다. 환차손익은 회계프로그램 몫으로 범위에서 제외한다.

원가는 LOT별 실제원가(개별법) 한 가지만 쓴다. LOT·FEFO로 실제 투입·출고 LOT가 이미 기록되므로 별도 평가 로직이 필요 없다.
```
구매 LOT  unit_cost = receipt_line.unit_price × exchange_rate
생산 LOT  material_cost   = Σ material_consumption.qty × 투입 lot.unit_cost   (반제품 LOT 포함)
          conversion_rate(period) = (direct_labor + mfg_overhead) / Σ production_worker 분(period)
          conversion_cost = 해당 result의 작업자 분 합계 × conversion_rate
          unit_cost       = (material_cost + conversion_cost) / good_qty     (불량·로스는 양품이 흡수)
월 마감 전: 전월 rate로 provisional. cost_period closed 시 final로 재계산
            (같은 기간의 invoice_line.cogs_amount도 갱신)
COGS(invoice_line) = Σ shipment_pick.picked_qty × lot.unit_cost
수익성 = supply_amount_krw − cogs_amount   → v_profit_by_item, v_profit_by_partner
월 손익 = Σ매출(supply_krw) − ΣCOGS − sga ± non_op   → v_monthly_pl. 마감 시 monthly_pl_snapshot에 동결
```
현황판 매출 뷰 `v_sales_daily`는 P3에서 "출고 수량 × 수주 단가"로 정의하고, P4에서 같은 이름·컬럼으로 `sales_invoice_line` 기반으로 교체한다. 현황판 코드는 바뀌지 않는다.

---

## 10. AI 보고서 [P5]

- `ai_report` — report_type CK(daily_brief|weekly_brief|monthly_analysis|adhoc), period_start, period_end, version, title, content_md, input_snapshot jsonb(모델에 준 집계 수치), model, prompt_version, tokens_in, tokens_out, status CK(generating|ready|failed), error, requested_by NULL(스케줄). U(report_type, period_start, period_end, version)
  - AI는 원시 테이블이 아니라 집계 뷰(`v_*`) 결과만 입력으로 받고, 그 입력을 input_snapshot에 저장한다. 수치를 검증할 수 있고 재현이 가능하다.

---

## 11. 연동 규칙 (수주→생산필요수량→생산→재고→출고→매출)

### 11.1 생산 필요수량 (품목 i, 기준일 T, 조회 기간 H일, 기본은 전체)

```
발주잔량(i) = Σ GREATEST(sol.ordered_qty − shipped_qty(sol), 0)
              WHERE so.status='confirmed' AND sol.status='open' AND sol.item_id=i
                AND sol.due_date <= T+H

가용재고(i) = Σ stock_balance.qty
              WHERE lot.item_id=i AND lot.status='released' AND location.is_available
                AND (lot.expiry_date IS NULL OR lot.expiry_date > T)
            − Σ open_alloc  WHERE shipment.kind <> 'order'          -- 교환·샘플 할당분만 차감

생산예정(i) = Σ GREATEST(wo.planned_qty − Σ posted production_result.good_qty, 0)
              WHERE wo.item_id=i AND wo.status IN ('planned','released','in_progress')
                AND wo.planned_date <= T+H
            + Σ stock_balance.qty WHERE lot.item_id=i AND lot.status='quarantine'   -- 검사대기

생산필요수량(i) = GREATEST(0, 발주잔량 − 가용재고 − 생산예정)

-- 별도 컬럼
예상재고(i)     = 가용재고 + 생산예정 − 발주잔량
안전재고부족(i) = GREATEST(0, item.safety_stock_qty − 예상재고)
권장생산량(i)   = CEIL(GREATEST(생산필요수량, 안전재고부족) / bom.batch_output_qty)
                  × bom.batch_output_qty
```

이중 계산 방지 규칙
1. 수주 출고용 피킹 할당은 가용재고에서 빼지 않는다. 해당 수주가 아직 발주잔량에 있기 때문이다. 출고 확정 한 트랜잭션에서 잔량과 재고가 동시에 줄어든다.
2. 생산예정은 `planned − 이미 입고된 양품`이다. 입고분은 가용재고 또는 검사대기로 넘어간다.
3. hold·rejected·만료·격리 location 재고는 어느 항에도 넣지 않는다. 필요수량에 그대로 반영된다.
4. completed·cancelled WO는 잔량을 0으로 본다. 미달 생산분은 다시 필요수량으로 나타난다.

뷰 `v_production_requirement(item_id, backlog, available, planned, net_required, safety_shortfall, suggested)`로 제공한다. H는 인자가 필요하므로 SQL 함수 `fn_production_requirement(horizon_days)`와 병행한다.

### 11.2 원부자재·반제품 소요 (BOM 전개)

```
per_unit(parent, c) = bom_line.qty_per_batch / bom.batch_output_qty × (1 + loss_rate_pct/100)

자재수요(c) = Σ_released/in_progress WO  GREATEST(wom.required_qty − Σ posted consumption.qty, 0)
            + Σ_planned WO              wo.planned_qty × per_unit(wo.item, c)
            + Σ_부모 p                  권장생산량(p)[미계획분] × per_unit(p, c)

반제품 s: 자재수요(s)를 발주잔량 자리에 넣어 11.1을 재적용 → 그 필요수량을 다시 전개
          (레벨 순서, 깊이 3 이하)
자재부족(c) = GREATEST(0, 자재수요(c) − 가용재고(c) − PO잔량(c))
              -- PO잔량은 P4부터 반영, 그 전에는 0
```

### 11.3 수주 라인별 생산·출고 가능 상태 (가상 페깅, 저장하지 않음)

```
품목별로 open 라인을 (due_date, id) 순으로 정렬, cum = 누적 remaining
cum <= 가용재고                                          → '재고확보'
cum <= 가용재고 + Σ(planned_date <= 라인 due_date인 WO 잔량) → '생산예정'
그 외                                                    → '생산필요'   (due_date < T 이면 '납기지연')
```

### 11.4 트랜잭션별 처리 (각 블록은 단일 DB 트랜잭션)

```
confirm_order(so):
  so.status := confirmed; INSERT sales_order_change(confirm)        -- 재고 영향 없음

release_work_order(wo):
  wo.status := released
  INSERT work_order_material(required_qty = wo.planned_qty × per_unit)   -- 활성 BOM 스냅샷

post_consumption(wo, lot, loc, qty):                                -- 패드
  INSERT material_consumption
  INSERT stock_ledger(move_type='production_issue', qty=−qty, ref='material_consumption')
  wo.status := in_progress (최초 1회)

post_production_result(wo, good, defect, loss, workers[]):          -- 패드
  lot := INSERT lot(origin='production', mfg_date=work_date,
                    expiry=mfg+shelf_life_days,
                    status = item.qc_required ? 'quarantine' : 'released')
  INSERT production_result, production_defect[], production_worker[]
  INSERT stock_ledger('production_receipt', +good, lot, wo.target_location_id,
                      ref='production_result')
  INSERT lot_cost(provisional); lot.unit_cost := 계산값
  -- 불량·로스는 재고에 넣지 않고 기록만 한다

post_purchase_receipt(r):
  라인별 INSERT lot(origin='purchase'); INSERT stock_ledger('purchase_receipt', +qty)
  r.status := posted

confirm_shipment(s):                                                -- 패드·PC
  LOCK shipment; 모든 pick에 대해:
    INSERT stock_ledger('shipment_issue', −picked_qty, lot, loc, ref='shipment_pick')
    -- stock_balance CHECK(qty>=0)를 위반하면 전체 롤백 → "재고 부족"
  s.status := shipped
  INSERT transaction_statement(snapshot)
  [P4] INSERT sales_invoice(posted) + lines(cogs_amount = Σ picked × lot.unit_cost)
  수주의 모든 라인 remaining=0 → so.status := closed + sales_order_change(order_close)
  미출고·지연 alert resolve

post_sales_return / inspect:
  +sales_return → 격리 location → transfer(restock) | scrap(−)
  [P4] credit_note

post_payment(p, allocations[]):
  Σ allocation <= p.amount AND 문서별 Σ allocation <= total (행 잠금 후 검사)
```
태블릿 재전송은 `client_uuid` UNIQUE로 멱등 처리한다.

### 11.5 알림 생성

pg_cron 대신 앱 스케줄러가 주기적으로 실행한다.
```
각 v_alert_* 뷰 결과 → alert UPSERT ON dedupe_key (last_seen_at 갱신)
더 이상 해당하지 않는 open alert → resolved_at := now()
신규 alert → 역할·담당 직무의 현재 담당자에게 notification 생성
```
alert_type과 조건
- order_due_soon: 잔량>0 AND due_date ≤ T+3
- order_overdue: 잔량>0 AND due_date < T
- stock_below_safety
- lot_expiring / lot_expired
- long_stock
- task_overdue
- cert_expiring: expires_on ≤ T+60
- haccp_fail
- material_shortage
- ar_overdue [P4]

---

## 12. 단계별 마이그레이션 묶음과 검증 기준

| 단계 | 테이블 | 검증 가능한 불변식 |
|---|---|---|
| P1 | 1장 전체, 2장(opportunity 제외), 3장 | 직무당 현재 primary 담당자는 1명 이하. 인수인계 승인 후 미완료 task가 신규 담당자에게 보인다. 템플릿을 2회 생성해도 task가 중복되지 않는다. |
| P2 | sales_order*, bom*, work_order, partner_item_price, sales_opportunity/activity | 확정 수주를 수정하면 change 행이 생긴다. `fn_production_requirement` 결과가 수기 계산과 같다. |
| P3 | lot*, stock_*, purchase_receipt*, work_order_material, production_*, material_consumption, shipment*, transaction_statement, delivery, sales_return*, haccp_* | `Σledger = stock_balance`. 동시 출고 2건에서 음수 재고가 불가능하다. FEFO 순서가 맞다. hold LOT는 할당에서 제외된다. 부분출고 후 잔량이 정확하다. |
| P4 | 9장 전체 | 미수금 = 인보이스 − 입금. 생산 LOT unit_cost를 재계산해도 같다. 월 손익 = 뷰 합계. |
| P5 | ai_report | input_snapshot 수치가 뷰 조회 결과와 같다. |

총 약 85개 테이블이다(P1 31, P2 9, P3 26, P4 16, P5 1 내외).

## 13. 확정이 필요한 가정

- **매출 인식 시점**: 출고 확정일로 가정했다. 세금계산서 발행일 기준이면 `sales_invoice.invoice_date`만 분리하면 된다.
- **전환원가 배부 기준**: 작업자 투입 시간(분)으로 가정했다. 설비 시간 기준이 필요하면 `production_result`에 가동시간 컬럼을 추가한다.
- **해외법인 확장**: 지금은 컬럼을 두지 않는다. 필요해지면 `warehouse`, `department`, 문서 헤더에 `site_id`를 추가하는 방식으로 연다.
- **패드 로그인**: `app_user.pin_hash`를 가정했다. 인증 설계 담당과 맞춰야 한다.

### Critical Files for Implementation

모두 생성 예정이며, ORM은 스택 담당의 결정에 따른다. 경로는 제안이다.

- /Users/gepa_office/GEPA_AI/OneFlow/src/db/schema/master.ts — 공용 마스터(item, partner, department, employee, position, position_assignment, warehouse, location)
- /Users/gepa_office/GEPA_AI/OneFlow/src/db/schema/inventory.ts — lot, stock_ledger, stock_balance, 입고·이동·실사
- /Users/gepa_office/GEPA_AI/OneFlow/src/db/migrations/sql/stock_ledger_triggers.sql — 원장 추가 전용 트리거, stock_balance UPSERT 트리거, 재구축 함수(ORM으로 표현할 수 없는 순수 SQL)
- /Users/gepa_office/GEPA_AI/OneFlow/src/db/migrations/sql/views_requirement.sql — v_sales_order_line_status, fn_production_requirement, v_stock_available, v_alert_*
- /Users/gepa_office/GEPA_AI/OneFlow/src/server/services/shipment/confirm-shipment.ts — FEFO 할당, 스캔 검증, 출고 확정 단일 트랜잭션(원장·명세서·매출·수주 종결)