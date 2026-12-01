# OneFlow — (주)알앤알코리아 통합관리 시스템 구축 계획

## Context

알앤알코리아(식품제조 중소기업)가 "대표 중심 운영 → 시스템 중심 운영" 전환을 위해 회사정보·직원업무·발주·생산·재고·출고·재무·AI 보고가 하나로 연동되는 시스템을 요청했다. 직원이 바뀌어도 업무와 노하우가 남고, 현장은 패드로 입력하며, 대표는 스마트폰으로 전체를 본다.

**사용자 확정 사항**
- 범위: 요구서 1~5단계 전체
- 회사소개서: PDF 먼저(PPT는 후순위. 데이터 조립 함수를 렌더러와 분리해 나중에 추가 가능하게 함)
- 운영: 우선 이 Mac 로컬. 나중에 관리형 Postgres로 이전 가능해야 함
- 구조: 알앤알코리아 단일 회사 전용
- 기존 `rnr_dev` / `rnr_test` / `rnr_restore_test` DB와 `~/rnr-data-dev` 폴더: **삭제한다**(M0 첫 작업, 되돌릴 수 없음)
- AI 기능: API 키가 아니라 **Anthropic 구독(이 Mac에 로그인된 Claude)** 으로 호출한다

**환경**: 작업 폴더 `/Users/gepa_office/GEPA_AI/OneFlow`는 비어 있음(git 아님). Node 24.21, pnpm 12.16, Homebrew PostgreSQL 19(5432 실행 중, 사용자 `gepa_office`). Docker·Vercel CLI 없음.

**설계 근거**: 설계 워크플로(영역별 설계 4건 + 비판 검토 3건) 결과가 아래 저널에 있다. 설계안끼리 어긋난 부분은 이 계획의 "정본 결정"이 우선한다.
`/Users/gepa_office/.claude/projects/-Users-gepa-office-GEPA-AI-OneFlow/d4bb4add-918d-4d6d-a7db-70c46b6e38dc/subagents/workflows/wf_4db1f7b0-2dd/journal.jsonl`

---

## 1. 기술 스택

| 항목 | 결정 |
|---|---|
| 앱 | Next.js 16 App Router + React 19 + TypeScript strict, 단일 앱. 버전은 `create-next-app`이 설치하는 것을 그대로 고정 |
| DB | 로컬 PostgreSQL. DB 이름 `oneflow_dev`, `oneflow_test`, `oneflow_e2e`. PG19 전용 기능·확장·LISTEN/NOTIFY 금지 |
| ORM | Drizzle ORM + drizzle-kit, 드라이버 `pg`. `generate`로 만든 SQL을 커밋하고 `migrate`로 적용. `push` 금지 |
| 인증 | 자체 DB 세션(불투명 토큰 쿠키 + `session` 테이블), `crypto.scrypt` 해시. 쿠키 `secure`는 `COOKIE_SECURE` 환경변수(로컬 기본 false) |
| 변경 처리 | 화면 변경은 Server Action. Route Handler는 PDF·엑셀·업로드 파일 서빙·AI 스트리밍만 |
| UI | Tailwind 4 + shadcn/ui, 한국어 단일, Pretendard 자체 호스팅 |
| PDF | `@react-pdf/renderer` 서버 렌더(회사소개서, 거래명세서). 한글 TTF를 저장소에 포함 |
| 바코드 | 블루투스/USB 스캐너(키보드 입력)가 기본, 목록 선택으로도 진행 가능. 라벨은 `bwip-js` Code128, 값은 숫자만. 카메라 스캔은 HTTPS 환경이 생긴 뒤 |
| AI | Anthropic 구독 사용. 서버가 이 Mac에 로그인된 Claude Code CLI를 헤드리스(`claude -p`, 도구 비활성, JSON 출력)로 자식 프로세스 실행한다. Claude Agent SDK와 API 키용 SDK는 쓰지 않는다. 호출부는 `lib/ai.ts` 어댑터 하나에 가두고 모델은 `AI_MODEL` 환경변수. 구독 로그인이 없거나 호출이 실패하면 템플릿 보고서 |
| 테스트 | Vitest(단위 + 실제 Postgres 통합), Playwright(E2E) |
| 회계 연동 | 엑셀/CSV 내보내기 + 고정 양식 가져오기(품목, 거래처, 기초재고) |

구현 에이전트는 Next 16 규약(`proxy.ts`, 비동기 `params`, LAN 접속 시 Server Action 출처 검사 등)을 기억에 의존하지 않고 `node_modules/next/dist/docs`에서 확인한 뒤 `CLAUDE.md`에 적는다. 헤드리스 호출의 정확한 옵션(출력 형식, 도구 차단, 모델 지정, 시간 제한)은 내 기억만으로 확정하지 않고 M12 착수 시 `claude-code-guide` 에이전트와 공식 문서로 확인한 뒤 구현한다.

구독 방식의 제약: 구독에 로그인된 이 Mac에서만 동작하고 구독 사용 한도를 함께 쓴다. 나중에 클라우드로 옮기면 그 서버에는 구독 로그인이 없으므로 `lib/ai.ts`를 API 키 방식으로 바꿔야 한다.

## 2. 폴더 구조

```
src/
  app/
    (auth)/login
    (office)/  dashboard today tasks duties company master orders production
               inventory shipments finance reports labels settings
    (floor)/floor/  production receive stock ship      ← 태블릿 전용 셸(터치 64px 이상)
    api/  files/[...key]  company/profile.pdf  shipments/[id]/statement.pdf
          export/[dataset]  ai/chat
  db/schema/   master.ts company.ts work.ts inventory.ts sales.ts production.ts
               shipping.ts finance.ts system.ts       ← 스키마는 여기에만
  modules/<company|org|work|orders|production|inventory|shipping|finance|ai|dashboard>/
               queries.ts service.ts actions.ts validators.ts components/
  lib/   db.ts auth.ts authz.ts audit.ts decimal.ts clock.ts storage.ts labels.ts
  pdf/   fonts.ts CompanyProfile.tsx TradingStatement.tsx
drizzle/   SQL 마이그레이션
scripts/   db-create.ts db-reset.ts db-backup.ts seed-base.ts seed-demo.ts
tests/     unit/ integration/ e2e/
docs/design/   설계 워크플로 산출물 7건(참고용)
```

- `service.ts`: `tx`를 받는 업무 로직(테스트 대상). `actions.ts`: 인증 → zod 검증 → service 호출 → `revalidatePath`.
- 다른 모듈의 테이블에 직접 쓰지 않고 그 모듈의 service를 호출한다.

## 3. 정본 결정 (설계안 충돌을 정리한 것. M0에서 `CLAUDE.md`에 그대로 옮김)

**이름·수치**
- 역할 `ceo` / `manager` / `staff` / `floor` + `is_admin`. 현장 경로 `/floor`. 테이블명 단수형(`stock_ledger`, `position`, `sales_order` …)
- 화면 용어: 받은 주문은 "발주", 코드는 `sales_order`. 넣는 주문은 "구매", 코드는 `purchase_order`
- 품목 유형 5종(원재료·부재료·포장재·반제품·완제품). 박스는 포장재의 분류
- 샘플 데이터는 `[샘플]` 접두. 문서번호 `SO-YYMM-0001` 형식(`doc_sequence`를 `INSERT … ON CONFLICT DO UPDATE … RETURNING` 한 문장으로 채번)
- 수량 `numeric(14,3)`, 금액 `numeric(16,2)`, 시각 `timestamptz`, 업무일자 `date`
- 화면 자동 갱신: 탭이 보일 때 15초마다 `router.refresh()`. 뷰포트 390 / 1024 / 1280×853(현장 기준) / 1440
- "오늘"은 `lib/clock.ts`(주입 시계, Asia/Seoul) 하나로만 계산. 날짜가 들어가는 파생(지연, 임박, 가용재고, 필요수량, 선입선출)은 DB 뷰가 아니라 `asOf`를 받는 TS 쿼리 함수 한 벌

**조직·업무**
- 업무·정기업무·매뉴얼은 `position`(직무)에 붙는다. 담당자는 `position_assignment` 이력. 업무지시도 항상 직무로 저장(사람을 고르면 그 사람의 직무를 선택)
- 권한의 원본은 `app_user.role` + 부서의 `function`(sales / production / logistics / admin / other). 금액은 `view_amount` 권한자(대표·관리·영업)에게만 조회 함수가 반환
- 인수인계는 2상태(작성 → 확정, 즉시 적용). 후임 미정이면 공석으로 두고 그 직무의 업무는 부서장 → 대표 순으로 보인다
- 퇴사 처리 한 트랜잭션: 배정 종료 + 계정 비활성 + 세션 삭제
- 정기업무는 스케줄러 없이 `ensureDailyJobs(today)`가 사무 레이아웃 진입 시 오늘분까지 생성(유니크 키 `(템플릿, 기준일)`로 멱등)
- 주간·월간 계획: `/tasks`의 주·월 보기 + 상단 목표·실적 메모(`period_plan` 1테이블)
- 패드 인증: 단말 계정(`app_user`, role=floor, 직원 없음)으로 장기 로그인 → 작업자 이름 타일 + 4자리 PIN으로 서버 측 작업자 서브세션. PIN 5회 실패 시 5분 잠금

**재고**
- `stock_ledger`는 추가 전용(UPDATE/DELETE 차단 트리거). 현재고는 원장 집계 쿼리. 수량을 저장하는 컬럼·집계 테이블 없음
- 원장 쓰기는 `inventory/service.ts`의 `postMovement(tx, …)` 하나. 품목 행을 id 오름차순으로 `FOR UPDATE` 잠근 뒤 새 문장으로 합계를 확인하고 INSERT. 다른 출고에 잡힌 수량은 건드리지 못함
- 원천 문서 유니크 `(move_type, ref_table, ref_id)`로 이중 기록 차단
- 선입선출: 소비기한 → 제조일자 → id 순. 가용재고 = 출고 가능 상태이고 미만료인 LOT
- 패드 요청 멱등: 서버가 폼에 `request_id`를 발급, `pad_request(request_id PK, result)`에 같은 트랜잭션으로 기록
- 창고는 냉장·냉동·상온 구분만(세부 위치 없음). 격리·보류는 `lot.status`

**발주·생산·출고**
- 생산 필요수량 = `max(0, 발주잔량 − 가용재고 − 생산예정)`. 화면 숫자는 이것 하나
- 미출고 = 잔량 > 0. 납기 지연 = 미출고이면서 납기 경과
- 발주 변경·취소는 사유 필수, `sales_order_change`에 전·후 값 기록. 감량 하한 = 기출고 + 미확정 출고 계획량. 피킹 이후 출고가 있으면 취소 차단
- 과출고 검사: `확정 출고 수량 + 미확정 출고 계획량 ≤ 발주 수량`
- 생산 실적 1건 등록 = 한 트랜잭션에서 자재 출고(−)와 완제품 입고(+). 자재량은 BOM 소요량으로 미리 채우고 수정만. 지시 "완료"는 상태 전이와 원가 확정만 하고 원장을 쓰지 않음
- 생산 LOT = (생산지시, 제조일자)당 1개. 완료 전까지 격리, 완료 시 미해결 품질 부적합이 있으면 보류, 없으면 출고 가능
- 패드 생산 필수 흐름: 시작 → 양품·불량·로스 입력 → 완료. 로스는 제품 단위 공정 손실, 원재료 초과 사용은 "자재 차이"
- 출고 스캔 = LOT 스캔 + 키패드 수량. 다른 품목이면 전체 화면 차단, 수량 미달이면 "부분출고" 명시 선택
- 출고 확정 한 트랜잭션: 재고 차감 + 거래명세서 스냅샷 자동 생성 + (M10부터) 매출 생성 + 발주 종결 판정
- 반품은 원 출고의 LOT·수량 한도 안에서만. 재입고 또는 폐기

**재무·알림·소개서·AI**
- 매출 인식 = 출고 확정일. 2단계 화면에는 "발주 금액"만 표시
- 원가 = (투입 자재 × LOT 단가 + 작업시간 × 표준 가공비 단가) ÷ 양품. 지시 완료 시 1회 확정해 `lot.unit_cost`에 기록. 월 마감 재계산 없음
- 구매 입고 확정 시 매입 자동 생성. 거래처 잔액 = 매출(매입) − 입금(지급)
- 조건형 알림(납기 지연, 미출고, 출고 누락, 재고 부족, 폐기 예정, 인증 만료 임박)은 저장하지 않고 조회 시 계산해 "주의 필요" 목록·배지로 표시. 사건형(업무지시, 발주 변경, 인계)만 `notification`에 저장
- 회사소개서: `getBrochureData()` → PDF 렌더. 저장본 없이 요청할 때마다 현재 DB로 생성. 미리보기는 PDF 자체
- 국내외 영업 진행: `sales_lead` 1테이블 + `/orders`의 "영업 진행" 탭
- AI 보고: 숫자 표는 코드가 스냅샷에서 렌더, 모델은 서술만. 질의응답은 스냅샷 JSON을 넣은 단일 호출

**테이블 목록 (이것이 전부다. 설계 문서에 있더라도 여기 없는 테이블은 만들지 않는다)**

| 스키마 파일 | 테이블 | 도입 |
|---|---|---|
| `master.ts` | `department`, `employee`, `position`, `position_assignment`(인계 메모·인수 확인 시각 포함), `app_user`, `session`, `partner`, `item`, `item_barcode`, `warehouse` | M0 |
| `system.ts` | `attachment`, `audit_log`, `notification`, `app_setting`, `doc_sequence`, `ai_report`(M12) | M0 |
| `company.ts` | `company_profile`, `company_history`, `certification`, `intellectual_property`, `exhibition`, `export_record` | M1 |
| `work.ts` | `position_duty`, `manual`, `manual_version`, `task`, `recurring_task_template`, `daily_report`, `period_plan` | M2~M3 |
| `inventory.ts` | `lot`, `stock_ledger`, `bom`, `bom_line`, `pad_request` | M4 |
| `sales.ts` | `sales_order`, `sales_order_line`, `sales_order_change`, `partner_item_price`, `sales_lead` | M5 |
| `production.ts` | `work_order`, `production_result`, `material_consumption`, `production_worker`, `qc_check`, `qc_record` | M6~M7 |
| `shipping.ts` | `shipment`(배송 방식·운송사·송장·배송상태 포함), `shipment_line`, `shipment_pick`, `transaction_statement`, `sales_return`, `sales_return_line` | M9 |
| `finance.ts` | `sales_invoice`, `purchase_order`, `purchase_order_line`, `purchase_receipt`, `purchase_invoice`, `payment`, `period_cost_input` | M8(입고)·M10 |

테이블을 더하려면 이 표를 먼저 고치고 사유를 `CLAUDE.md`에 남긴다.

**보충 정의**
- 원장의 원천 문서 유니크 `(move_type, ref_table, ref_id)`에서 `ref_id`는 줄 단위 행을 가리킨다: 자재 출고는 `material_consumption.id`, 생산 입고는 `production_result.id`, 출고는 `shipment_pick.id`, 구매 입고는 `purchase_receipt.id`, 반품은 `sales_return_line.id`. 한 문서가 여러 LOT·품목을 움직여도 충돌하지 않는다.
- 출고 할당은 저장한다. 출고계획을 만들 때 선입선출로 `shipment_pick`에 할당 수량을 기록하고, 스캔 실적이 같은 행에 쌓인다. "다른 출고에 잡힌 수량" = 미확정 출고의 할당 − 스캔 실적.
- 생산예정 = 완료되지 않은 생산지시의 계획 수량 합계. 그 지시가 만든 격리 중 LOT는 가용재고에서 빠지므로 이중으로 세지 않는다. 지시가 완료되면 예정에서 빠지고 LOT가 가용으로 들어온다.
- 발주 줄 상태(저장하지 않고 파생): 출고 완료(출고 ≥ 발주) → 부분출고(출고 > 0) → 출고대기(잔량을 가용재고로 채울 수 있음) → 생산예정(생산예정으로 채울 수 있음) → 생산필요. 발주 상태는 가장 뒤처진 줄의 상태, 취소는 별도 상태, 납기 지연은 덧붙는 표시.
- 품질: LOT 보류·해제·부적합 변경은 `/inventory`의 LOT 패널에서 사유를 넣고 부서장이 처리(`audit_log` 기록). `/production`의 "품질기록" 탭에서 전체 기록 조회·부적합 필터·부서장 확인. 온도·위생처럼 생산과 무관한 주기 점검은 정기업무로 등록한다.
- E2E의 날짜 진행: 서버가 `E2E=1`로 떠 있을 때만 `lib/clock.ts`가 `app_setting.test_now` 값을 읽는다. 테스트는 이 값을 바꿔 날짜를 옮긴다. 그 외 환경에서는 무시된다.

**안전 규칙**
- 기존 자료 삭제(M0 첫 작업, 1회): `rnr_dev`, `rnr_test`, `rnr_restore_test`를 `dropdb`로 지우고 `~/rnr-data-dev` 폴더를 삭제한다. 백업은 남기지 않는다. 실행 직전에 세 DB에 접속 중인 세션이 있는지 확인하고, 있으면(다른 프로그램이 아직 쓰는 중) 삭제를 멈추고 사용자에게 알린다. 현재 내용: `rnr_dev`에 기록 10건·직원 4건·결재 4건 등, 첨부 폴더에 항목 23개.
- `db:reset`, 테스트 하네스, drop·truncate를 하는 모든 스크립트는 접속 호스트가 localhost이고 DB 이름이 `oneflow_`로 시작할 때만 실행된다.
- 마일스톤마다 로컬 git 커밋을 남긴다. 원격 저장소 연결과 푸시는 하지 않는다.
- 한글 폰트는 npm `pretendard` 패키지의 정적 폰트(SIL OFL)를 `assets/fonts/`에 복사해 쓴다. M0 스파이크가 실패하면 Noto Sans KR TTF, 그래도 실패하면 인쇄용 HTML을 Playwright Chromium으로 PDF 변환하는 방식으로 바꾼다.

**알려진 한계(문서에 명시)**
- 로컬 운영 중에는 같은 와이파이 안에서만 접속된다. 대표의 회사 밖 스마트폰 접속은 배포 이후
- LAN은 HTTP라 카메라 스캔 불가, 세션 쿠키 평문. 실사용 전 HTTPS 필요
- 해외법인·해외사업장 통합, 상업송장·포장명세서, 택배사 조회 연동, 오프라인 입력 큐는 범위 밖

## 4. 마일스톤

공통 게이트: `pnpm verify`(typecheck + lint + 단위·통합 + 해당 E2E) 통과. 각 마일스톤 끝에 독립 리뷰 에이전트가 검토한다.

| M | 단계 | 내용 | 완료 기준(자동 검증) |
|---|---|---|---|
| M0 | 기반 | 기존 `rnr_*` DB 3개와 `~/rnr-data-dev` 삭제, `git init`, 스캐폴드, `CLAUDE.md`(3절 전체), 설계 문서 7건을 `docs/design/`에 저장, DB 스크립트(`db:create` `db:migrate` `db:seed` `db:reset` `db:backup`), 로그인·역할·권한, 공용 마스터 CRUD(부서·직원·거래처·품목·창고), 사무/현장 셸, 주입 시계, 테스트 하네스, 한글 PDF 스파이크 | 4역할 × 전 라우트·Server Action 권한 매트릭스 / 빈 DB에 마이그레이션 전체 적용 / 시드 2회 실행 멱등 / 한글 2쪽 PDF의 텍스트 추출이 원문과 일치 / typecheck·build 통과 |
| M1 | 1 | 회사 기본정보, 연혁, 인증, 특허·상표, 전시회, 수출 실적, 제품 소개(품목의 소개서 노출·문구·사진), 주요 거래처, 회사소개서 PDF | 연혁 1행 추가 후 PDF 텍스트에 그 행 포함 / staff는 수정 불가 |
| M2 | 1 | 조직도, 부서 책임자, 직무·업무분장, 담당자 배정 이력, 매뉴얼(버전), 인수인계, 퇴사 처리(M0에 기본 처리 있음. 여기서 잘못 처리한 퇴사의 복구·재입사 경로를 정한다), 직원별 담당업무 조회 | 담당자 교체 후 매뉴얼·업무 이력 행 수 불변 / 퇴사자 세션 무효 / 공석 직무 업무가 부서장에게 보임 |
| M3 | 1 | `/today`(오늘 업무 → 완료 → 업무일지), `/tasks`(주·월 보기, 지시한 업무), 정기업무, 업무지시, 현황판 v1(업무) | 주입 시계로 2026-12 진행: 매일·매주(화요일)·매월 정기업무 건수 일치, 중복 없음 / 완료율이 SQL 직접 계산과 일치 / 390px E2E |
| M4 | 2 | `lot`, `stock_ledger`, `postMovement`, 선입선출 할당기, BOM, 기초재고 등록, 현재고 조회, 라벨·스캔 파서, `pad_request` | 임의 이동 1,000건 후 현재고 = 원장 합계 / 원장 UPDATE·DELETE 거부 / 음수 이동 거부 / 커넥션 2개 동시 차감의 합계 ≤ 재고 |
| M5 | 2 | 발주 등록(국내외, 통화), 발주 현황 보드(전 부서 공유), 필요수량, 변경·취소 이력, 주의 필요 목록, 영업 진행 탭 | 필요수량 경계값 / 확정 후 변경마다 이력 1건 / 주입 시계가 납기 다음 날이면 지연 1건 |
| M6 | 2 | 생산계획(일·주·월), 발주·재고 연계 생산지시, BOM 소요량과 원자재 과부족, 현황판 v2 | BOM 전개 수치 / 지시 생성 후 필요수량 0·생산예정 200 |
| M7 | 3 | 패드 생산 실적(양품·불량·로스, 자재, 작업자·작업시간), LOT 생성, 품질 점검기록(`qc_check`·`qc_record`), 계획 대비 실적, 현장 단말 계정 관리 화면(계정 관리 권한자의 단말 사용 중지·세션 모두 끊기. 그 전까지는 `docs/devices.md`의 SQL 절차) | 실적 등록이 원자적 / 같은 `request_id` 2회 전송 시 원장 중복 없음 / 부적합이면 LOT 보류 / 현장 버튼 64px 이상 |
| M8 | 3 | 패드 입고·이동·조정·폐기, 창고별 재고, 안전재고 부족, 장기재고·폐기예정, 실사 조정, `/labels` 일괄 인쇄 | 소비기한 순서와 제조일 순서가 뒤집힌 LOT 쌍에서 선입선출 검증 / 임박·장기 분류 |
| M9 | 3 | 출고계획, 스캔 출고, 부분출고, 오출고 차단, 거래명세서 PDF, 배송(운송사·송장·상태), 반품·교환, 현황판 v3 | 다른 품목 스캔 거부 / 과출고 거부 / 부분출고 후 잔량 출고 가능 / 진행 중 출고가 있는 발주 감량 차단 / 반품 한도 |
| M10 | 4 | 출고 확정 시 매출, 구매발주·입고·매입, 입금·지급, 미수금·미지급금 | 미수금 = 매출 − 입금 / 해외 거래처 영세율 |
| M11 | 4 | 생산원가, 제품별·거래처별 수익성, 월 손익, 자금 현황(거래처 입출금 기준), 내보내기·가져오기, 현황판 v4 | 단위원가·매출원가·이익률이 5절 검산과 일치 / CSV 합계 = 화면 합계 |
| M12 | 5 | AI 일·주·월 보고, 경영 질의응답, 현황판 AI 요약, 종단 리허설 | 보고서 수치 표 = 스냅샷 = 화면 집계 / 구독 호출 실패 시 템플릿 보고 / 구독으로 실제 보고서 1건 생성 확인 / 5절 종단 E2E 전체 통과 |

**의존 순서**
```
M0 ─┬─ M1
    ├─ M2 ── M3
    └─ M4 ─┬─ M5 ── M6 ── M7 ─┐
           └─ M8 ─────────────┴─ M9 ── M10 ── M11 ── M12
```

**실행 방식**
- 마일스톤마다 워크플로 1개: 스키마 선행(1개 에이전트, `main`에서 직렬) → 기능 구현(모듈이 겹치지 않는 범위만 병렬) → 독립 리뷰 → 검증. 마이그레이션은 항상 `main`에서 한 번에 하나만 생성하고, 병합된 마이그레이션은 수정하지 않는다.
- M1 / M2→M3 / M4는 3갈래 병렬, M5→M6→M7과 M8은 2갈래 병렬, M9 이후는 순차.
- 단계(1·2·3·4·5)가 끝날 때마다 사용자에게 화면 확인 방법과 결과를 보고한다.
- 실제 회사 자료가 없으면 `[샘플]` 데이터로 진행하고, 사실처럼 보이는 값(연도, 인증번호, 실제 거래처명)은 만들지 않는다.

## 5. 종단 시나리오 (`tests/e2e/full-flow.spec.ts`)

시작(2026-12-01): `[샘플] 제품 1` 120박스(LOT 11-10 제조 80, LOT 11-20 제조 40, 단가 9,500, 판매가 30,000), 원재료 A 500kg(4,000), 부재료 B 200kg(1,000), 포장재 1,000개(500). BOM 1박스 = A 2.0kg + B 0.5kg + 포장재 1개. 가공비 단가 시간당 15,000. 안전재고: 제품 50, A 100, B 50, 포장재 300.

| # | 동작 | 기대 |
|---|---|---|
| 1 | 발주 300박스, 납기 12-08 | 가용 120, 필요 180 |
| 2 | 300 → 320 변경 | 변경 이력 1건, 필요 200 |
| 3 | 생산지시 200박스 | 소요 A 400 / B 100 / 포장재 200, 필요 0, 생산예정 200 |
| 4 | 패드 실적: 양품 196, 불량 4, A 410, B 100, 포장재 200, 2명 × 4시간 | 제품 316, A 90(부족 표시), B 100, 포장재 800, 달성률 98.0%, 자재 차이 A 10kg, 단위원가 10,000 |
| 5 | 1차 출고 200 스캔(최신 LOT를 먼저 스캔) | 선입선출 경고, 80 + 40 + 80 출고, 제품 116, 잔량 120, 명세서 6,600,000 자동 생성 |
| 6 | 시계 12-09 | 납기 지연 1건(잔량 120) |
| 7 | 2차 출고 116(다른 품목 스캔 시도) | 다른 품목 거부, 제품 0, 잔량 4, 명세서 3,828,000 |
| 8 | 320 → 316 변경 | 이력 2건, 발주 종결, 지연 0 |
| 9 | 구매 A 500kg 입고 | A 590, 매입 2,200,000(부가세 포함), 미지급금 2,200,000 |
| 10 | 입금 6,600,000, 기타비용 1,000,000 | 미수금 3,828,000 |
| 11 | 현황판·AI 보고 | 매출 9,480,000, 매출원가 3,100,000, 매출총이익 6,380,000(67.3%), 영업이익 5,380,000 |

분기(위 합계가 흔들리지 않도록 별도 발주·별도 테스트로 실행): 해외 발주 등록 후 취소(이력 1건, 집계 제외), 반품 1건 재입고, 교환 출고 1건.

## 6. 검증

- **자동**: `pnpm verify`. 통합 테스트는 `oneflow_test`, E2E는 `oneflow_e2e`에서 실행. E2E는 흐름별 대상 기기 폭(현장 1280×853과 1024, 현황판 390, 사무 1440)과 4종 폭 넘침 스모크 1개.
- **수동 확인(단계 종료 시)**: `pnpm db:reset && pnpm db:seed:demo && pnpm dev` 후 PC `http://localhost:3000`, 태블릿·폰은 같은 와이파이에서 `http://<Mac 주소>:3000`. 샘플 계정으로 역할별 흐름을 눌러 본다.
- **사람만 판정할 수 있는 항목**(실제 스캐너, 라벨 프린터, 장갑 낀 조작, 화면 가독성)은 시연 체크리스트(`docs/demo-checklist.md`)로 분리한다.
- 브라우저 실제 구동 확인은 Playwright로 스크린샷을 남긴다.

## 7. 사용자에게 받을 자료 (없으면 `[샘플]`로 진행)

회사 기본정보·연혁·로고·인증·특허·전시회·수출 실적 / 조직도·직원·업무분장·기존 매뉴얼·정기업무 목록 / 품목·BOM·창고·현재 재고 실사표 / 거래처·판매 단가 / 현재 쓰는 발주서·생산일지·거래명세서 양식 / LOT 번호 규칙, 태블릿·스캐너·라벨 프린터 기종 / HACCP 점검 항목 / 기존 회계프로그램 종류와 양식 / 가공비 단가와 손익 비용 항목.
