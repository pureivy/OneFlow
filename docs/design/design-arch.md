> 참고용 설계 산출물. 서로 어긋나는 부분은 저장소 루트 CLAUDE.md의 정본 결정이 우선한다.

# OneFlow 아키텍처·기술 스택 설계 (알앤알코리아 통합관리 시스템)

## 0. 확인된 환경 사실 (2026-12-01, 읽기 전용 확인)

- `/Users/gepa_office/GEPA_AI/OneFlow` 는 비어 있다.
- PostgreSQL 19.0(Homebrew)이 `localhost:5432` 에서 실행 중이고, 접속 사용자는 `gepa_office`, 인코딩은 UTF8이다.
- **같은 서버에 `rnr_dev`, `rnr_test`, `rnr_restore_test` DB가 이미 있다.** 출처를 모르므로 건드리지 않고, 새 DB는 `oneflow_dev` / `oneflow_test` 로 이름을 분리한다. 기존 DB가 이 프로젝트의 선행 작업인지는 사용자 확인이 필요하다.
- 재배포 가능한 한글 TTF가 시스템에 없다(시스템 폰트 `AppleSDGothicNeo.ttc` 뿐). PDF용 한글 폰트는 저장소에 직접 넣어야 한다.
- Playwright용 Chromium 캐시는 있으나(1228/1243/1255) 설치할 Playwright 버전과 맞는지는 미확인이다.
- npm 최신 버전은 오늘 조회했다(8절 표).

## 1. 핵심 결정

| 항목 | 결정 | 근거 |
|---|---|---|
| 프레임워크 | Next.js 16.4.x App Router + React 19.3, 단일 앱(모노레포 아님) | 화면·서버 로직·PDF·API를 한 프로세스로 묶어 로컬 시연과 이후 배포가 단순하다. |
| 언어 | TypeScript strict. 버전은 `create-next-app` 이 깔아주는 것으로 고정 | npm latest가 7.0.2(메이저 변경)라 Next·drizzle-kit 호환을 확인하기 전에는 임의로 올리지 않는다. |
| ORM·마이그레이션 | Drizzle ORM 0.45 + drizzle-kit 0.31, 드라이버 `pg` 8.x | SQL에 가까워 원장 집계·뷰·`FOR UPDATE` 를 그대로 쓸 수 있다. Prisma는 latest가 8.0 RC라 제외한다. |
| 마이그레이션 방식 | `drizzle-kit generate` 로 만든 SQL 파일을 커밋하고 `migrate` 로 적용. `push` 금지 | 관리형 Postgres로 옮길 때 같은 파일을 그대로 재생한다. |
| 인증 | 자체 구현 DB 세션(불투명 토큰 쿠키 + `sessions` 테이블), 해시는 Node 내장 `crypto.scrypt` | 사번/비밀번호와 패드 PIN 두 흐름만 필요하다. 인증 라이브러리의 이메일·OAuth 전제가 오히려 짐이고 네이티브 의존성도 없다. |
| 권한 | 역할 4종 + 코드에 둔 정적 권한표 `can(user, action, scope)` | 권한 편집 화면과 권한 테이블은 과설계다. |
| 변경 처리 | 화면에서 일어나는 변경은 전부 Server Action | 폼, 검증, 화면 갱신이 한 경로로 통일된다. |
| Route Handler | 파일 응답(PDF·엑셀), 업로드 파일 서빙, 변경 감지 폴링, 크론 트리거, AI 스트리밍에만 사용 | 브라우저 폼이 아닌 호출자나 바이너리 응답만 API로 둔다. |
| 실시간 | 폴링. SSE는 쓰지 않는다 | 사용자 수십 명에 5초 지연이면 충분하고, 서버리스 이전 때 장기 연결 문제가 없다. |
| 바코드 | 블루투스/USB 스캐너의 키보드 입력이 1차, 카메라는 선택 기능 | 카메라는 HTTPS에서만 동작하는데 로컬 LAN은 HTTP다. 냉장·냉동 현장에서는 스캐너가 빠르고 확실하다. |
| PDF | `@react-pdf/renderer` 로 서버에서 렌더(회사소개서·거래명세서 공통) | 헤드리스 브라우저가 없어 서버리스로 옮겨도 동작한다. |
| 알림 | 저장하지 않고 조회 시점에 SQL로 계산 | 원장과 발주에서 항상 유도되므로 동기화 버그가 없다. |
| 스케줄러 | 멱등 작업 함수 + 별도 프로세스 `scripts/scheduler.ts`(node-cron) + 크론용 Route Handler | 로컬과 클라우드가 같은 함수를 호출한다. Mac이 잠들었다 깨도 누락분을 따라잡는다. |
| AI | `@anthropic-ai/sdk` 직접 사용, 모델 `claude-opus-5-5` | 공급자가 하나라 추상화 계층(AI SDK 7)이 필요 없다. |
| 연동 | 엑셀/CSV 가져오기·내보내기 | 기존 회계프로그램 제품명을 모르므로 파일 교환이 유일하게 확실한 수단이다. |
| UI | Tailwind 4 + shadcn/ui, 한국어 단일, Pretendard 자체 호스팅 | 컴포넌트를 소스로 소유하므로 패드용 큰 터치 타깃으로 고치기 쉽다. |
| 테스트 | Vitest(단위 + 실제 Postgres 통합) + Playwright(E2E, 뷰포트 3종) | 원장·선입선출은 DB 없이 검증이 무의미하다. |

Next 16 관련 사항(미들웨어가 `proxy.ts` 로 바뀐 점, 비동기 `params`, 캐시 설정)은 내 기억에 근거한 것이다. 구현 에이전트는 코드를 쓰기 전에 `node_modules/next/dist/docs` 에서 확인해야 한다.

## 2. 데이터베이스

**로컬 스크립트(`package.json`)**

- `db:create`: `psql -d postgres` 로 `oneflow_dev`, `oneflow_test` 를 생성한다(이미 있으면 통과).
- `db:generate`: 스키마 변경에서 SQL 마이그레이션을 만든다.
- `db:migrate`: 마이그레이션을 적용한다.
- `db:seed`: 샘플 데이터를 넣는다.
- `db:reset`: drop, create, migrate, seed 를 차례로 실행한다. `DATABASE_URL` 의 호스트가 localhost가 아니거나 DB 이름이 `oneflow_` 로 시작하지 않으면 거부한다.
- `.env.local`: `DATABASE_URL=postgres://gepa_office@localhost:5432/oneflow_dev`, `TZ=Asia/Seoul`

**시드 규칙**

- 모든 샘플은 이름에 `[샘플]` 접두를 붙인다(예: `[샘플] 거래처 A`, `[샘플] 제품 1`).
- 회사 연혁·인증·특허·전시회·수출 실적은 빈 상태로 두거나 "입력 필요" 플레이스홀더만 둔다. 실제 사실은 지어내지 않는다.
- 시드는 마스터(부서·직무·직원·창고·품목·거래처)와 시연용 거래(발주, 생산, 입출고) 두 파일로 나눈다. 실제 운영을 시작할 때는 마스터만 쓴다.

**스키마 원칙(아키텍처 수준)**

- PK는 `bigint identity`, 사람이 읽는 문서번호(`SO-20261201-001` 형식)는 별도 컬럼으로 둔다.
- 수량은 `numeric(14,3)`, 금액은 `numeric(16,2)` 다. Drizzle이 문자열로 돌려주므로 `src/lib/decimal.ts` 에서만 변환한다.
- 시각은 `timestamptz`, 납기·제조일·소비기한 같은 업무일자는 `date` 다. "오늘"은 항상 `Asia/Seoul` 기준 헬퍼 하나로 계산한다.
- 현재고는 `stock_movements` 원장을 집계한 뷰 `stock_on_hand`(품목·LOT·창고별 합계)로 본다. 수량을 직접 고치는 컬럼은 두지 않는다.
- 재고 이동은 `inventory/service.ts` 의 `postMovement(tx, …)` 하나로만 기록한다. 생산 완료와 출고 확정이 같은 트랜잭션 안에서 이 함수를 부른다.
- 출고 할당은 소비기한이 빠른 LOT부터, 같으면 제조일이 빠른 LOT부터 잡는다. 할당할 때 해당 LOT 행을 `SELECT … FOR UPDATE` 로 잠가 음수 재고를 막는다.
- 패드 요청에는 클라이언트가 만든 `request_id`(uuid)를 붙이고 유니크 제약을 건다. 와이파이 재시도로 인한 이중 등록을 막기 위함이다.
- 감사 이력은 `audit_log`(대상, 행위, 변경 전/후 jsonb, 행위자, 시각) 한 테이블에 `writeAudit(tx, …)` 헬퍼로 같은 트랜잭션에서 남긴다. 발주 변경·취소는 사유 입력을 필수로 한다.

**관리형 Postgres로 옮길 때 바뀌는 것**

1. `DATABASE_URL` 을 바꾼다(`sslmode=require` 추가, 풀러 주소 사용, 풀 크기 축소).
2. 데이터는 `pg_dump` / `pg_restore` 로 옮기거나 `db:migrate` 후 마스터만 가져온다.
3. 스케줄러는 플랫폼 크론이 `/api/cron/[job]` 을 호출하는 방식으로 바꾼다.
4. 업로드 파일은 `src/lib/storage.ts` 어댑터를 로컬 `./storage` 구현에서 오브젝트 스토리지 구현으로 교체한다.
5. 쿠키에 `secure` 를 켠다.

이 이전이 쉬우려면 지금부터 지켜야 할 제약이 둘 있다.

- 관리형 서비스는 PG 16~18인 경우가 많으므로 PG 19 전용 기능을 쓰지 않는다.
- 확장(pg_cron 등)과 LISTEN/NOTIFY를 쓰지 않는다.

## 3. 인증과 권한

- **사무직·대표**: 사번 + 비밀번호로 로그인한다. 세션은 30일, 초기 비밀번호는 관리자가 발급하고 첫 로그인 때 변경을 강제한다.
- **현장 패드**: 부서장이 패드를 "현장 단말" 계정으로 한 번 로그인시킨다(장기 세션). 작업자는 이름 타일을 누르고 4자리 PIN을 입력해 작업 세션을 연다. 10분간 조작이 없으면 작업자만 잠기고 단말 세션은 유지된다. 생산·입출고 기록에는 PIN으로 확인된 `worker_id` 가 남는다.
- **PIN 보호**: PIN도 scrypt로 해시하고 5회 실패하면 5분 잠근다.
- **역할**: `ceo`, `manager`, `staff`, `floor` 에 시스템 설정용 `is_admin` 플래그를 더한다.

| 역할 | 읽기 | 쓰기 |
|---|---|---|
| ceo | 전체 | 전체, 업무지시 |
| manager | 전체 운영 데이터 | 자기 부서 업무·직무·매뉴얼, 담당 모듈 |
| staff | 전체 발주·재고·생산 현황 | 자기 직무의 업무·일지, 담당 모듈 등록 |
| floor | 패드 화면 | 생산 실적, 입출고, 출고 확인 |

- 재무(4단계)와 AI 보고는 `ceo` 와 관리팀 `manager` 만 본다.
- "전 부서가 같은 발주를 본다"는 요구에 따라 발주·재고·생산 조회는 제한하지 않고 쓰기만 제한한다.
- `proxy.ts` 는 로그인 여부로 리다이렉트만 한다. 실제 권한 검사는 모든 Server Action과 조회 함수 첫 줄의 `requireUser()` / `can()` 이 맡는다.

## 4. 폴더 구조

```
src/
  app/
    (auth)/login
    (office)/            사이드바 레이아웃, PC·스마트폰 반응형
      dashboard/ company/ org/ work/ orders/ production/
      inventory/ shipping/ finance/ ai/ settings/
    (pad)/pad/           태블릿 전용 레이아웃(터치 타깃 56px 이상)
      production/ inventory/ shipping/
    api/
      live/[topic]/route.ts          변경 감지 폴링
      cron/[job]/route.ts            CRON_SECRET 보호
      files/[...key]/route.ts        업로드 파일 서빙(권한 검사)
      company/profile.pdf/route.ts
      shipping/[id]/statement.pdf/route.ts
      export/[dataset]/route.ts      xlsx·csv
      ai/chat/route.ts               스트리밍
  modules/
    company/ org/ work/ orders/ production/ inventory/
    shipping/ finance/ ai/ dashboard/
      schema.ts  queries.ts  service.ts  actions.ts
      validators.ts  components/  index.ts
  lib/      db.ts auth.ts authz.ts audit.ts decimal.ts dates.ts
            storage.ts labels.ts live.ts
  pdf/      fonts.ts  CompanyProfile.tsx  TradingStatement.tsx
  jobs/     recurring-tasks.ts  daily-report.ts  index.ts
  components/ui/         shadcn
scripts/    db-create.ts seed-master.ts seed-demo.ts db-reset.ts scheduler.ts
drizzle/    SQL 마이그레이션
tests/      unit/ integration/ e2e/
assets/fonts/
storage/    로컬 업로드(gitignore)
```

**모듈 경계 규칙**

- 공용 마스터의 소유를 고정한다. 부서·직무·직원은 `org`, 품목·창고는 `inventory`, 거래처는 `company` 가 갖는다. 다른 모듈은 FK와 `index.ts` 공개 조회 함수로만 참조한다.
- 다른 모듈의 `schema.ts` 는 조인을 위해 import할 수 있지만 다른 모듈 테이블에 직접 쓰지 않는다. 쓰기는 그 모듈의 `service.ts` 를 통한다.
- `service.ts` 의 함수는 `tx` 를 받는 순수 업무 로직이고(테스트 대상), `actions.ts` 는 인증, zod 검증, service 호출, `revalidatePath` 만 한다.
- `dashboard` 와 `ai` 는 읽기 전용이고 자체 테이블은 `ai_reports` 뿐이다.
- `work` 의 업무·정기업무·매뉴얼은 `org.positions`(직무)에 FK로 붙인다. 담당자는 `position_assignments`(직무, 직원, 시작일, 종료일) 이력으로 관리한다.

## 5. 기능별 구현 방식

**실시간 발주현황**

- `change_counters(topic, version)` 테이블을 두고, 발주·생산·출고 service가 트랜잭션 안에서 해당 topic의 version을 올린다.
- 클라이언트 훅 `useLiveRefresh(topic)` 이 탭이 보일 때만 5초마다 `/api/live/orders` 를 조회한다.
- version이 바뀌었을 때만 `router.refresh()` 를 호출하므로 평소 부하는 한 행 조회뿐이다.

**바코드**

- 내부 LOT 라벨은 QR(내용 `LOT:<lot_no>`)로 하고 `bwip-js` 로 라벨 인쇄 페이지를 만든다.
- 제품 바코드(EAN 등)는 품목 마스터 컬럼에 저장한다.
- 패드 화면은 항상 포커스된 스캔 입력 하나를 두고 Enter 종료로 인식한다. `ScanInput` 컴포넌트 하나를 생산·입출고·출고가 공유한다.
- 출고 확인에서는 스캔한 LOT가 해당 출고 지시의 품목과 다르면 빨간 전체 화면 경고로 차단한다(오출고 방지). 수량이 다 채워지지 않으면 "부분출고"를 명시적으로 선택해야 한다.
- 스캐너가 없어도 목록에서 선택해 진행할 수 있다.
- 카메라 스캔은 HTTPS 환경이 생긴 뒤 `@zxing/browser` 로 추가한다.

**회사소개서 PDF**

- 저장된 파일이 없고 요청할 때마다 DB에서 렌더하므로 기본정보를 바꾸면 자동으로 최신이 된다.
- 같은 데이터를 보여주는 HTML 미리보기 페이지를 두고, 비어 있는 섹션은 PDF에서 자동으로 생략한다.
- 한글 폰트는 정적 TTF(가변 폰트 불가)를 `assets/fonts` 에 넣어 `Font.register` 한다.
- 한글 줄바꿈을 위해 `Font.registerHyphenationCallback` 을 설정한다.
- `next.config` 의 `serverExternalPackages` 등록이 필요한지는 설치 후 확인한다.

**거래명세서 PDF**

- 출고 확정 시점에 공급자·공급받는자·품목·수량·단가·세액을 `shipment_documents.snapshot`(jsonb)에 문서번호와 함께 고정한다.
- PDF는 이 스냅샷으로만 렌더하므로 발행 후 마스터가 바뀌어도 문서는 변하지 않는다.
- 재발행은 새 버전 행으로 남긴다.

**알림 계산(`dashboard/queries.ts`)**

- 납기 지연: 납기일이 오늘보다 이전이고 출고수량이 발주수량보다 적으며 취소되지 않은 발주 품목.
- 납기 임박: 3일 이내.
- 재고 부족: 품목별 현재고 합계가 안전재고보다 적은 경우.
- 폐기 예정: 소비기한까지 N일 이내(품목별 설정).
- 장기재고: 마지막 출고 이동 후 N일 경과.
- 헤더 배지와 현황판이 같은 함수를 쓴다. 푸시·문자·이메일은 이번 범위에서 제외하고, AI 일일보고에 요약으로 포함한다.

**정기업무 스케줄러**

- `recurring_tasks`(직무, 주기 daily/weekly/monthly, 요일·일자)에서 `tasks` 를 만든다.
- 유니크 제약 `(recurring_task_id, due_date)` 로 멱등을 보장한다.
- `generateRecurringTasks(from, to)` 는 `job_runs` 의 마지막 실행일부터 오늘까지를 채우므로 Mac이 꺼져 있던 날도 복구된다.
- `pnpm dev` 는 Next와 `scripts/scheduler.ts` 를 함께 띄운다. 스케줄러는 기동 직후 한 번, 이후 매시 정각에 실행한다.
- `instrumentation.ts` 안에서 크론을 돌리지 않는다. 개발 모드 리로드로 중복 실행되기 때문이다.

**AI(5단계)**

1. `buildSnapshot(period)` 가 SQL로 매출·발주·생산 계획 대비 실적·재고·지연·업무 완료율을 집계한 JSON을 만든다. 숫자는 전부 SQL에서 나오고 모델은 숫자를 계산하지 않는다.
2. `generateReport(snapshot)` 은 `client.messages.parse()` 와 zod 스키마(요약, 특이사항[], 위험[], 권고[])로 구조화 출력을 받는다.
   - `output_config.effort` 를 명시한다(이 모델의 기본값은 `medium`).
   - `stop_reason` 이 `refusal` 인지 확인한다.
   - 서버 측 `fallbacks: "default"`(베타 헤더 `server-side-fallback-2026-07-01`)를 적용한다.
   - 결과는 `ai_reports` 에 스냅샷, 모델명, 토큰 사용량과 함께 저장한다.
3. 일일·주간 자동보고는 스케줄러의 `daily-report` 작업이 생성한다.
4. 질의응답(마지막 마일스톤)은 SDK Tool Runner(`betaZodTool`)로 구현한다.
   - 로컬 DB를 읽어야 하므로 루프를 우리 서버가 호스팅한다(Managed Agents가 아닌 이유).
   - 도구는 미리 정의한 읽기 전용 조회 함수 5~8개만 주고 자유 SQL은 주지 않는다. 각 도구는 호출한 사용자의 권한으로 실행한다.
5. **API 키가 없을 때**: `ai/provider.ts` 가 자격 증명 유무를 판정한다.
   - 없으면 같은 스냅샷으로 규칙 기반 템플릿 보고서를 만들고 화면에 "자동 집계 보고(AI 미사용)" 배지를 붙인다.
   - 질의응답 화면은 비활성 안내만 보여준다.
   - 테스트와 E2E는 항상 이 경로로 돌린다(비용 없음, 결과 고정).
6. 설정에 "AI 사용" 토글을 둔다. 회사 경영 데이터를 외부 API로 보내는 일이므로 대표가 명시적으로 켜야 동작한다.

**엑셀/CSV 연동(`finance` + 공용 `lib/tabular.ts`)**

- 내보내기: 발주·출고·매출·매입·재고 원장을 xlsx로, CSV는 UTF-8 BOM으로 낸다.
- 가져오기: 업로드, 인코딩 감지(UTF-8 또는 CP949는 `iconv-lite`), 열 매핑(양식별 저장), 오류 행 미리보기, 한 트랜잭션 커밋 순으로 진행한다.
- `import_batches` 에 기록하고 행마다 batch id를 달아 배치 단위로 취소할 수 있게 한다.
- 품목·거래처 마스터의 초기 이관도 같은 기능으로 한다.
- 특정 회계프로그램 전용 양식은 실제 샘플 파일을 받은 뒤 매핑 프리셋으로 추가한다.

**UI**

- 문구는 한국어 하드코딩이고 i18n 라이브러리는 쓰지 않는다. enum 라벨은 `lib/labels.ts` 한 곳에 둔다.
- 폼은 `useActionState` + 서버 zod 검증으로 처리한다. react-hook-form은 쓰지 않는다.
- 목록은 URL 쿼리 기반 서버 검색·페이지네이션이다. 테이블·데이터 페칭 라이브러리는 쓰지 않는다.
- 차트는 recharts(shadcn chart), 날짜는 date-fns `ko` 로케일이다.
- 대표 현황판은 모바일 우선 카드 스택으로 만들고, 목록은 좁은 화면에서 카드로 바뀐다.

**로컬 시연 네트워크**

- 패드·스마트폰은 같은 와이파이에서 `http://<Mac IP>:3000` 으로 접속한다.
- 시연은 `next build && next start -H 0.0.0.0` 으로 한다(dev 서버는 느리다).
- dev로 LAN 접속하려면 `allowedDevOrigins` 설정이 필요하다.
- 오프라인 모드는 범위 밖이다.

## 6. 테스트 전략

- **단위(Vitest)**: 선입선출 할당, 정기업무 날짜 생성, 발주 대비 생산 필요수량, 알림 판정, 원가 계산, 권한표.
- **통합(Vitest + `oneflow_test`)**: service 함수를 실제 Postgres로 검증하고 DB는 mock하지 않는다. 필수 시나리오는 다음과 같다.
  - 생산 완료 시 원자재 차감과 완제품 LOT 입고.
  - 출고 확정 시 재고 차감과 발주 상태 변경.
  - 동시 출고에서 음수 재고 방지.
  - 같은 `request_id` 재전송 시 1건만 기록.
  - 발주 변경 시 감사 이력 생성.
  - 담당자 교체 후 직무에 업무와 매뉴얼이 남는지.
- **E2E(Playwright)**: 데스크톱, 태블릿, 모바일 뷰포트 3종. 마일스톤마다 골든 패스 1~2개(예: 발주 등록, 생산지시, 패드 실적 등록, 패드 스캔 출고, 거래명세서 PDF 200 응답, 대표 현황판 수치 일치). 스캐너는 키 입력 + Enter로 흉내 낸다.
- **PDF**: 응답 헤더, 페이지 수 1 이상, 한글 폰트가 임베드됐는지 확인한다.
- **게이트**: `pnpm verify` 는 typecheck, lint, 단위·통합, build, E2E를 차례로 돌린다. 마일스톤 완료 기준은 이 명령의 통과다.

## 7. 구현 순서(기반 부분)

1. **M0 골격**
   - 작업: `create-next-app`, Tailwind·shadcn, Drizzle 연결, `db:*` 스크립트, 인증·세션·`proxy.ts`, 권한표, 레이아웃 2종(office/pad), `audit`·`storage`·`live` 헬퍼, 테스트 러너 3종.
   - 검증: 빈 화면에서 `pnpm verify` 가 통과한다.
2. **M1 이후(1~5단계 모듈)**: 이 골격 위에 `modules/*` 를 단계 순서대로 추가한다. 각 모듈은 schema, service + 통합 테스트, actions, 화면, E2E 순으로 만든다.
3. **PDF 폰트 스파이크**: 한글 렌더링 위험이 크므로 M1(회사소개서) 시작 전에 따로 확인한다.

## 8. 설치 패키지

버전은 2026-12-01 `npm view` 조회값이다.

| 패키지 | 조회 버전 | 설치 시 확인할 것 |
|---|---|---|
| next / react / react-dom | 16.4.6 / 19.3.1 | 동봉 문서로 `proxy.ts`, 캐시 설정, `allowedDevOrigins` 확인 |
| typescript | 7.0.2 | 가장 큰 위험. create-next-app 기본값을 따르고 Next·drizzle-kit·Vitest 호환 확인 |
| tailwindcss | 4.3.5 | - |
| shadcn (CLI) | 4.23.1 | Tailwind 4·React 19 초기화 옵션 |
| drizzle-orm / drizzle-kit | 0.45.4 / 0.31.11 | 두 버전의 짝, PG 19 인트로스펙션 동작 |
| pg / @types/pg | 8.23.1 | - |
| zod | 4.6.7 | Anthropic SDK zod 헬퍼가 v4를 지원하는지 |
| @react-pdf/renderer | 4.9.2 | React 19.3·Next 16 서버 렌더, 한글 폰트 임베드 |
| bwip-js | 4.11.4 | - |
| exceljs | 4.4.0 | 오래 갱신되지 않은 패키지라 Node 24 동작 확인 |
| papaparse | 5.7.1 | - |
| iconv-lite | 미조회 | 버전 확인 필요 |
| node-cron | 4.6.0 | - |
| @anthropic-ai/sdk | 1.15.0 | `messages.parse`, `betaZodTool`, `fallbacks` 시그니처를 설치본으로 확인 |
| recharts | 3.11.3 | - |
| date-fns | 4.4.0 | - |
| lucide-react | 미조회 | 버전 확인 필요 |
| vitest | 5.1.2 | - |
| @playwright/test | 1.65.1 | 캐시된 Chromium과 맞지 않으면 브라우저 설치 필요 |
| tsx, concurrently | 미조회 | 버전 확인 필요. 스크립트 실행과 dev 동시 기동용 |
| 린터 | 미조회 | create-next-app이 제시하는 옵션(Biome 또는 ESLint)을 따름 |

- 검토했지만 쓰지 않는 것: better-auth, AI SDK(`ai`), pg-boss, @tanstack/react-query, @tanstack/react-table, swr, react-hook-form, argon2, html5-qrcode.
- 나중에 추가할 것: `@zxing/browser` 0.2.1(HTTPS가 생긴 뒤 카메라 스캔용).
- pnpm 12는 의존성 빌드 스크립트를 기본 차단한다. 위 목록에는 네이티브 빌드가 필요한 패키지가 없도록 골랐다(Next가 끌어오는 sharp 등은 설치 때 승인 목록 확인).

## 9. 사용자 확인이 필요한 것

1. 기존 `rnr_dev` / `rnr_test` / `rnr_restore_test` DB가 이 프로젝트와 관련 있는지(재사용 또는 무시).
2. PDF·화면용 한글 폰트(Pretendard 또는 Noto Sans KR, 둘 다 OFL)를 내려받아 저장소에 넣어도 되는지.
3. 현재 쓰는 회계프로그램·ERP의 제품명과 내보내기 샘플 파일(가져오기 매핑 프리셋용).
4. 현장에 바코드 스캐너를 도입할지, 기존 제품·박스에 어떤 바코드가 인쇄돼 있는지.
5. 경영 데이터를 Claude API로 보내는 것에 대한 대표 동의와 API 키 준비 여부.

### Critical Files for Implementation

아직 없는 파일이며 M0에서 만들 대상이다.

- /Users/gepa_office/GEPA_AI/OneFlow/src/lib/db.ts
- /Users/gepa_office/GEPA_AI/OneFlow/src/lib/auth.ts
- /Users/gepa_office/GEPA_AI/OneFlow/src/lib/authz.ts
- /Users/gepa_office/GEPA_AI/OneFlow/src/modules/inventory/service.ts
- /Users/gepa_office/GEPA_AI/OneFlow/scripts/db-reset.ts