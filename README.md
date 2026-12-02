# OneFlow — (주)알앤알코리아 통합관리 시스템

Next.js 16(App Router) + PostgreSQL + Drizzle. 계획은 `docs/plan.md`, 결정과 코드 규약은 `CLAUDE.md`.

## 처음 실행

필요: Node 24, pnpm 12, 로컬 PostgreSQL(localhost:5432).

```bash
pnpm install
cp .env.example .env.local      # SESSION_SECRET, SEED_PASSWORD, SEED_PIN 을 채운다
pnpm db:create                  # oneflow_dev / oneflow_test / oneflow_e2e 와 병렬 작업용 DB 6개 생성(없을 때만). 하나도 없는 첫 실행은 안내에 따라 --allow-maintenance-db
pnpm db:migrate
pnpm db:seed                    # 기본 시드(여러 번 실행해도 같다)
pnpm dev                        # http://localhost:3000
```

샘플 계정은 `docs/sample-accounts.md`. 비밀번호는 `.env.local`의 `SEED_PASSWORD`.

같은 와이파이의 태블릿·폰에서는 `http://<이 Mac 의 주소>:3000`. dev 서버로 접속할 때는 `.env.local`의 `DEV_ALLOWED_ORIGINS`에 그 주소(호스트명만)를 적고 서버를 다시 띄운다.

## 명령

| 명령 | 하는 일 |
|---|---|
| `pnpm verify` | typecheck + lint + vitest(단위·통합) + Playwright E2E |
| `pnpm test` / `pnpm test:unit` / `pnpm test:integration` | vitest. 통합은 `oneflow_test`를 비우고 마이그레이션한 뒤 실행 |
| `pnpm test:e2e` | `oneflow_e2e`를 초기화하고 운영 빌드를 3100 포트에 띄워 실행 |
| `OF_LANE=a\|b\|c pnpm test…` | 병렬 작업용. 통합 테스트·E2E가 갈래별 DB(`oneflow_test_a` 등)·포트(3101~3103)·빌드 폴더(`.next-e2e-a`)를 쓴다. 규칙은 `CLAUDE.md`의 "병렬 작업(갈래) 규약" |
| `pnpm db:generate` | 스키마 변경으로 SQL 마이그레이션 생성(`drizzle/`). 트리거 등 수기 SQL은 `pnpm exec drizzle-kit generate --custom --name=…` |
| `pnpm db:migrate` | 마이그레이션 적용. `--target dev\|test\|e2e`(기본 dev) |
| `pnpm db:seed` / `pnpm db:seed:demo` | 기본 시드 / 시연 시드(기본 + 최근 30일의 [샘플] 발주·생산·입고·출고·반품 이력). 시연 때 사람이 확인할 항목은 `docs/demo-checklist.md` |
| `pnpm db:reset` | DB를 비우고 마이그레이션 재적용(시드는 따로) |
| `pnpm db:backup` | `pg_dump`로 `backups/`에 백업 |

DB를 지우는 명령은 접속 호스트가 localhost이고 DB 이름이 `oneflow_`로 시작할 때만 실행된다.

## 회사정보·회사소개서 (M1)

- 메뉴 "회사정보"(`/company`)에서 기본현황·연혁·인증·특허·상표·전시회·수출 실적을 관리한다. 고칠 수 있는 사람은 대표와 관리 부서장이고, 나머지 사무 계정은 조회만 한다.
- "회사소개서" 탭에서 PDF 를 미리 보고 내려받는다(`/api/company/profile.pdf`). 저장본이 없고 열 때마다 지금의 내용으로 새로 만든다. 소개서에 내보낼 제품·거래처는 기준정보의 품목·거래처에서 "회사소개서에 노출"을 체크한다.
- 올린 파일(로고·제품 사진·인증서 사본)은 `./storage/<DB 이름>/`에 저장된다(커밋하지 않는다). 다른 폴더를 쓰려면 `.env.local`에 `STORAGE_DIR`을 적는다. DB 백업에는 파일이 들어가지 않으므로 이 폴더를 따로 보관한다. 한 파일은 5MB 까지다(PNG·JPG·PDF). 900KB 를 넘는 사진은 브라우저가 줄여서 올린다.

## 조직·직무 (M2)

- 메뉴 "조직·직무"(`/duties`)에서 부서별 직무와 현재 담당자·공석, 부서 공통 매뉴얼을 본다. "직원별 담당업무" 탭은 직원이 지금 맡은 직무의 업무분장과 매뉴얼을 보여 준다.
- 직무를 누르면 업무분장, 매뉴얼(개정할 때마다 버전이 쌓이고 이전 버전을 열어 볼 수 있다), 담당 이력이 나온다. 직무·업무분장·매뉴얼은 그 부서의 부서장과 대표가 고친다.
- 담당자 변경(인수인계): 현재 담당자가 인계를 작성하고(후임·메모는 나중에 채워도 된다), 부서장이 후임을 정하거나 공석으로 두고 확정하면 그날 바로 바뀐다. 새 담당자는 직무 화면에서 "인수 확인"을 누른다. 부서장 직무는 대표 또는 시스템 관리자만 바꿀 수 있고 두 사람의 역할을 함께 정한다.
- 공석인 직무의 일은 부서장, 부서장도 없으면 대표에게 넘어간다.
- 퇴사 처리는 기준정보의 직원 패널에서 한다. 맡은 직무가 있으면 인수인계로 가는 안내가 먼저 나온다. 잘못 처리했으면 같은 패널의 "재직으로 되돌리기"로 복구한다(직무는 다시 지정하고, 계정은 대표 또는 시스템 관리자가 다시 켠다).

## 일일업무·현황판 (M3)

- "오늘 업무"(`/today`): 내가 맡은 직무(공석이라 넘어온 직무 포함)의 오늘 할 일과 이월된 일이 나온다. 동그라미를 한 번 누르면 완료, 다시 누르면 취소다. 맨 위 한 줄로 할 일을 추가하고, 아래 업무일지에 특이사항을 적는다("주요 업무보고로 올리기"를 켜면 부서장·대표의 현황판에 올라간다).
- "업무"(`/tasks`): 목록·주·월 보기와 필터(완료 여부, 직무, 부서). 주·월 보기 위에 목표·실적 메모를 적는다. 부서장은 "부서 업무", 대표는 "전체 업무"를 본다.
- 업무지시: 대표·부서장이 `/tasks`의 "업무지시"로 직무(또는 사람을 골라 그 사람의 직무)에 지시한다. 여러 직무에 한 번에 지시할 수 있고 "지시한 업무"에서 진행을 본다. 받은 사람에게는 화면 위 종 모양 알림이 뜬다.
- 정기업무: 조직·직무 → 직무 → "정기업무" 탭에서 매일·매주·매월 되풀이되는 일을 등록한다. 해당하는 날 그 직무 담당자의 오늘 업무에 자동으로 생긴다(31일처럼 그 달에 없는 날은 말일).
- 현황판(`/dashboard`): 맨 위에 "주의 필요"와 오늘 숫자, 아래에 부서별·직원별 진행(부서를 누르면 직원별로 펼쳐짐), 주요 업무보고, 담당자 없는 직무. 15초마다 새로 읽는다.

## 출고·물류 (M9)

- `출고`(/shipments): 발주 잔량에서 출고계획을 만들면 선입선출로 LOT 이 할당된다. 확정은 현장 패드(/floor/ship)에서 LOT 라벨을 찍어 하고, 확정하면 재고 차감·거래명세서 발행·발주 종결 판정이 한 번에 일어난다.
- 거래명세서 PDF: `/api/shipments/<출고 id>/statement.pdf`(금액 권한자만). 반품·교환, 배송 정보(운송사·송장·배송 완료)도 같은 화면에서 다룬다.
- 종단 시나리오 E2E(`tests/e2e/full-flow.spec.ts`, docs/plan.md 5절 1~8번)는 전체 E2E 의 맨 마지막에 돈다. 따로 돌릴 때: `pnpm test:e2e --project=full-flow --no-deps`.
- 규칙·잠금 순서·알려진 한계는 `CLAUDE.md`의 "출고·물류" 절.

## AI 보고 (M12)

- `보고`(/reports)의 "AI 보고" 탭: 일·주·월 보고를 버튼으로 만든다. 숫자 표는 그 시점의 집계(스냅샷)를 코드가 그리고, AI 는 그 숫자를 보고 서술만 쓴다. "질의응답" 탭은 오늘 기준 숫자를 근거로 질문에 답한다(대화는 저장하지 않는다). 현황판의 "AI 요약" 패널도 버튼으로만 만든다. 금액 권한자(대표·관리·영업)만 쓴다.
- AI 는 **이 Mac 에 로그인된 Anthropic 구독의 Claude Code CLI**(`claude`)를 서버가 실행해서 부른다. API 키·SDK 를 쓰지 않는다. 그래서 ① 서버를 띄운 macOS 사용자 계정으로 `claude`에 로그인돼 있어야 하고 ② 구독 사용 한도를 Claude Code 와 함께 쓴다.
- 호출이 실패하면(로그인 없음·한도·시간 초과) 같은 숫자로 만든 "기본 양식" 보고가 실패 사유와 함께 저장된다.
- 설정(`.env.local`, 설명은 `.env.example`): `AI_MODE`(`cli` 기본 · `fake` 모의 응답 · `off` 끔), `AI_MODEL`(기본 `sonnet`), `AI_CLI_PATH`, `AI_TIMEOUT_MS`, `AI_MAX_WAITING`(실행 중인 호출 뒤에서 기다릴 수 있는 요청 수, 기본 2 — 넘으면 "잠시 뒤 다시"). 서버 환경에 `ANTHROPIC_*`·`CLAUDE_CODE_USE_*` 값이 있어도 AI 호출에는 넘기지 않는다(구독 로그인으로만 호출). 테스트와 E2E 는 항상 모의 응답을 쓰고 실제 CLI 를 부르지 않는다. 화면만 볼 때는 `AI_MODE=fake pnpm dev`.
- 규칙·한계는 `CLAUDE.md`의 "AI 보고" 절.

## 알려진 한계

- 로컬 운영 중에는 같은 와이파이 안에서만 접속된다.
- LAN은 HTTP라 세션 쿠키가 평문으로 오간다. 실사용 전 HTTPS가 필요하다(`COOKIE_SECURE=true`).
