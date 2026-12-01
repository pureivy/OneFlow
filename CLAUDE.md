@AGENTS.md

# OneFlow — (주)알앤알코리아 통합관리 시스템

전체 계획과 마일스톤(M0~M12), 종단 시나리오는 `docs/plan.md`. `docs/design/`은 참고용이며 아래 정본 결정과 어긋나면 아래가 이긴다.

## 작업 규칙
- 응답·UI·커밋 메시지는 한국어. 코드 식별자는 영어.
- Next.js 코드를 쓰기 전에 `node_modules/next/dist/docs/`의 해당 문서를 읽는다. 확인한 규약은 이 파일의 "확인된 프레임워크 규약"에 적는다.
- 스키마는 `src/db/schema/`에만 둔다. 마이그레이션은 `pnpm db:generate`로 main에서 한 번에 하나만 만들고, 커밋된 마이그레이션은 수정하지 않는다. `drizzle-kit push` 금지.
- 검증 게이트: `pnpm verify`.
- 실제 회사의 사실(연혁, 인증번호, 실제 거래처명 등)을 지어내지 않는다. 시드는 `[샘플]` 접두.
- 원격 저장소 연결과 푸시는 하지 않는다.

## 확인된 프레임워크 규약
Next.js 16.4.6 기준. `node_modules/next/dist/docs/`에서 읽고 이 저장소에서 실제로 돌려 확인한 것만 적는다.

- **proxy**: `middleware.ts`는 폐기, `src/proxy.ts`가 `proxy(request)`를 export 한다. 런타임은 Node.js. matcher에서 빠진 경로는 그 경로의 Server Action 호출도 proxy를 거치지 않는다. 그래서 proxy는 "세션 쿠키가 없으면 `/login`"(한 방향)만 하고, 실제 인증·권한은 페이지·레이아웃·Server Action·Route Handler가 각자 한다. proxy가 로그인된 사용자를 `/login` 밖으로 보내면 만료된 쿠키로 무한 왕복하므로 넣지 않는다. 확장자가 있는 경로(`/api/…/x.pdf`)는 matcher가 제외하므로 Route Handler가 직접 검사한다.
- **params / searchParams**: 페이지와 Route Handler 모두 `Promise`다. `const { id } = await params`, `const { tab } = await searchParams`. 타입은 `next typegen`이 만드는 전역 `PageProps<"/master">`, `LayoutProps<"/">`를 쓴다(`pnpm typecheck`가 typegen을 먼저 돌린다).
- **cookies()**: async. 읽기는 서버 컴포넌트에서도 되지만 `set`·`delete`는 Server Action과 Route Handler에서만 된다(서버 컴포넌트 렌더 중에는 쿠키를 지울 수 없다).
- **Server Actions**: 프레임워크가 요청의 `Origin` 호스트와 `Host`(또는 `X-Forwarded-Host`)를 비교해 다르면 거부한다. 같은 와이파이에서 `http://<Mac 주소>:포트`로 직접 접속하면 둘이 같아서 `serverActions.allowedOrigins` 설정 없이 동작한다(dev 서버에 LAN 주소로 로그인해 확인). 앞단에 프록시·터널을 두고 호스트가 달라질 때만 `experimental.serverActions.allowedOrigins`에 브라우저 주소창의 호스트를 넣는다. 본문 한도는 기본 1MB.
- **redirect()**: Server Action 안에서는 `try` 밖에서 부르거나, catch 한 오류를 `unstable_rethrow(error)`로 다시 던져야 한다(`lib/action.ts`의 `runAction`이 처리).
- **dev 서버**: `next dev`·`next start`는 기본으로 `0.0.0.0`에 바인딩해 LAN에서 접속된다(`-H`로 변경). dev에서 `localhost`가 아닌 호스트로 접속하면 HMR 등 dev 자원이 차단되므로 `allowedDevOrigins`에 호스트명(프로토콜·포트 없이)을 넣는다. 이 저장소는 `.env.local`의 `DEV_ALLOWED_ORIGINS`(쉼표 구분)를 `next.config.ts`가 읽는다. 운영 빌드(`next start`)에는 해당 없음.
- **Cache Components는 끈다**(`cacheComponents: false`, `partialPrefetching` 제거). 스캐폴드 기본값은 켜짐이었다. 켠 상태에서 확인한 사실: ① 쿠키를 읽는 페이지는 `<Suspense>`로 감싸거나 `export const instant = false`를 두지 않으면 빌드가 실패한다. ② 요청 데이터를 읽기 전에 `new Date()`를 부르면 프리렌더 오류가 난다. ③ 문서 요청에서 인증 `redirect()`가 HTTP 리다이렉트가 아니라 200 응답의 스트림 안에서 처리되고, 그렇게 튕긴 뒤에는 Server Action의 `redirect("/dashboard")`가 화면을 옮기지 못했다(첫 로그인 비밀번호 변경 흐름 E2E로 재현). 끈 상태에서는 쿠키를 읽는 페이지가 요청마다 동적으로 렌더되고 `redirect()`가 실제 HTTP 리다이렉트가 된다. 다시 켜려면 이 세 가지를 먼저 해결한다.
- **캐시**: 이 앱은 `"use cache"`, `unstable_cache`, `fetch` 캐시를 쓰지 않는다. 변경 뒤에는 Server Action에서 `revalidatePath(경로)`로 클라이언트 라우터 캐시를 무효화한다.
- **폰트**: `next/font/local`의 `src`는 호출하는 파일 기준 상대 경로다. 가변 폰트는 `weight: "45 920"`처럼 범위로 준다(`src/app/fonts.ts` → `assets/fonts/PretendardVariable.woff2`).
- **Route Handler**: `export async function GET(request, { params })`. PDF·엑셀·파일 서빙·AI 스트리밍에만 쓴다.
- **pnpm**: `pnpm-workspace.yaml`의 `allowBuilds`에 `esbuild: true`를 넣어 빌드 스크립트를 허용했다(tsx·vitest·drizzle-kit이 쓴다).
- **Playwright**: 1.65.1은 Chromium revision 1255를 쓴다(이 Mac의 캐시에 있음). Next의 라우트 안내 요소가 `role="alert"`를 가지므로 테스트에서 `getByRole("alert")` 대신 `getByTestId("form-message")`를 쓴다.
- **PDF**: `@react-pdf/renderer` 4.9.2 + Pretendard 정적 **OTF**(Regular 400, Bold 700)로 M0 스파이크가 통과했다. TTF 변종·Noto Sans KR·Playwright `page.pdf()` 대안은 필요 없어 시도하지 않았다. 확인한 것: `tests/integration/pdf-spike.test.ts`(렌더한 버퍼를 `pdfjs-dist/legacy/build/pdf.mjs`로 읽어 원문 한글 79건 전부 추출, 2쪽, 쪽 경계를 넘는 문단, 굵은 글씨가 다른 글꼴, 띄어쓰기 없는 긴 한글이 120pt 칸 안에서 줄바꿈), `pnpm build`, `next start`·`next dev`에서 `/api/dev/pdf-spike` 요청(쿠키 없음 401, 일반 직원 403, `is_admin` 200 + 같은 추출 검사). 이 경로는 개발 확인용이라 M0 마감 때 운영 빌드에서는 404가 되게 했다(`NODE_ENV=production`이고 `E2E=1`이 아니면 404. E2E 서버는 운영 빌드라 예외). 404는 `tests/integration/auth-actions.test.ts`가 환경변수를 바꿔 핸들러를 직접 불러 확인했고, `E2E=1` 없는 실제 `next start`로는 확인하지 않았다. 대표도 `is_admin`이 아니면 403이다(의도). M1에서 `/api/company/profile.pdf`가 생기면 `src/app/api/dev/pdf-spike/`, `src/pdf/SpikeDocument.tsx`, 매트릭스의 해당 줄을 지운다.
  - 설정: `@react-pdf/renderer`는 Next가 기본으로 번들에서 빼는 패키지 목록(`serverExternalPackages` 문서)에 들어 있어 `next.config.ts`를 고치지 않았다. Route Handler는 Node 런타임(기본값)에서 `renderToBuffer(<문서 />)` 결과를 `new Response(new Uint8Array(buffer), { headers: { "Content-Type": "application/pdf" } })`로 돌려준다.
  - 폰트: `src/pdf/fonts.ts`의 `registerPdfFonts()`를 렌더 전에 부른다. 파일은 `assets/fonts/Pretendard-{Regular,Bold}.otf`(원본 `node_modules/pretendard/dist/public/static/`, 라이선스 `assets/fonts/LICENSE.txt`)이고 경로는 `process.cwd()` 기준이다. 서버와 테스트를 저장소 루트에서 실행해야 한다. 등록한 굵기는 400·700뿐이고 500은 Regular, 600은 Bold로 찍힌다(렌더해 확인). 기울임꼴 없음.
  - 한글 줄바꿈: react-pdf 기본값은 한글을 띄어쓰기에서만 나누므로, 띄어쓰기 없는 긴 한글(품목명 등)이 표 칸과 쪽 밖으로 넘쳤다. `fonts.ts`의 `splitForLineBreak`를 `Font.registerHyphenationCallback`에 등록해 한글 글자마다 줄바꿈을 허용했다(조각을 `{ string, hyphen: null }`로 돌려주면 줄 끝에 `-`가 찍히지 않는다. 문자열 배열로 돌려주면 `-`가 찍힌다). 영문·숫자 덩어리(`1kg`, `LOT`)는 쪼개지 않고, 닫는 괄호·문장부호는 앞 글자에, 여는 괄호는 뒤 글자에 붙는다. 그 결과 본문도 낱말 중간에서 줄이 바뀐다. 칸보다 긴 영문 단어는 여전히 칸을 넘친다.
  - 줄 간격: 단위 없는 `lineHeight`는 **같은 스타일 객체에 적힌** `fontSize`에 곱해진다. 그 객체에 `fontSize`가 없으면 상속값이 아니라 기본값 18에 곱해져 줄이 벌어진다. `lineHeight`를 쓸 때는 `fontSize`를 같이 적는다. `Page` 스타일에 `lineHeight`를 두면 `fixed` + `render`로 찍는 쪽 번호가 출력되지 않으므로 `Page`에는 두지 않는다(원인은 확인하지 못했다).
  - `src/pdf/**`에는 `server-only`·`next/*`를 import 하지 않는다(통합 테스트가 직접 렌더한다). 문서 컴포넌트는 데이터를 인자로 받고, 인증·권한은 Route Handler가 한다.
  - 텍스트 추출 검사에서는 문장이 줄·쪽에서 잘리므로 공백을 지우고 NFC로 맞춰 비교하고, 쪽 번호 조각은 본문에서 뺀다(쪽을 넘는 문장 사이에 끼어든다). pdfjs에는 `Buffer`가 아니라 `Uint8Array`를 넘긴다.
  - 확인하지 않은 것: `output: "standalone"` 등 저장소 루트 밖에서 실행할 때의 폰트 경로, 이미지(로고·제품 사진) 삽입, 수십 쪽 문서의 렌더 시간, 여러 쪽에 걸친 표의 머리글 반복, 인쇄 품질.

## 2. 폴더 구조

```
src/
  proxy.ts                                              ← 쿠키 없으면 /login (낙관적 검사만)
  app/
    (auth)/login  (auth)/change-password
    (office)/  dashboard today tasks duties company master orders production
               inventory shipments finance reports labels settings
    (floor)/floor/  production receive stock ship      ← 태블릿 전용 셸(터치 64px 이상)
    api/  files/[...key]  company/profile.pdf  shipments/[id]/statement.pdf
          export/[dataset]  ai/chat
  db/schema/   master.ts company.ts work.ts inventory.ts sales.ts production.ts
               shipping.ts finance.ts system.ts index.ts  ← 스키마는 여기에만
  db/migrate.ts  db/seed/base.ts  db/seed/demo.ts
  modules/<auth|master|company|org|work|orders|production|inventory|shipping|finance|ai|dashboard>/
               queries.ts service.ts actions.ts validators.ts components/
  lib/   db.ts db-guard.ts auth.ts auth-core.ts authz.ts action.ts errors.ts audit.ts
         decimal.ts clock.ts docno.ts settings.ts nav.ts utils.ts storage.ts labels.ts
  components/ui/      공용 UI(Button, Input, Field, Table, Dialog, SidePanel, Tabs, Badge, Toast, FloorButton …)
  components/shell/   사무 셸·현장 셸·내비 아이콘
  hooks/use-auto-refresh.tsx
  pdf/   fonts.ts CompanyProfile.tsx TradingStatement.tsx
assets/fonts/  Pretendard(SIL OFL)
drizzle/   SQL 마이그레이션
scripts/   _env.ts db-create.ts db-migrate.ts db-reset.ts db-backup.ts seed-base.ts seed-demo.ts e2e-prepare.ts
tests/     unit/ integration/ e2e/ helpers/ permissions/(권한 매트릭스 기대표)
docs/design/   설계 워크플로 산출물 7건(참고용)
```

- 모듈 목록에 `auth`(로그인·비밀번호)와 `master`(부서·직원·거래처·품목·창고 공용 마스터)를 M0에서 더했다. 아직 없는 폴더·파일(`storage.ts`, `labels.ts`, `pdf/` 등)은 해당 마일스톤에서 만든다.
- `service.ts`: `tx`를 받는 업무 로직(테스트 대상). `actions.ts`: 인증 → zod 검증 → service 호출 → `revalidatePath`.
- 다른 모듈의 테이블에 직접 쓰지 않고 그 모듈의 service를 호출한다.

## 코드 규약 (M0에서 정함. 새 코드는 아래 예시 파일을 그대로 따른다)

### 계층: queries / service / actions / validators
예시 한 벌: `src/modules/auth/` (`validators.ts`, `service.ts`, `actions.ts`, `components/`), 조회는 `src/modules/org/queries.ts`.

- **`validators.ts`** — zod 스키마와 추론 타입. 클라이언트 컴포넌트도 가져다 쓴다(서버 전용 import 금지). 수량·금액은 문자열로 받아 `lib/decimal`의 `parseDecimal`로 검증한다.
- **`queries.ts`** — 읽기 전용. 마지막 인자로 `db: DbOrTx = getDb()`를 받는다. 필요한 컬럼만 select 한다(`password_hash`, `pin_hash`를 내보내지 않는다). 날짜가 들어가는 계산은 `asOf: string`을 인자로 받는다. 금액은 `can(user, "view_amount")`가 false면 반환하지 않는다(화면에서 숨기는 것으로는 부족).
- **`service.ts`** — 쓰기 업무 로직. 첫 인자는 항상 `tx: Tx`. Next API(`cookies`, `redirect`, `revalidatePath`, `server-only`)를 쓰지 않는다(통합 테스트·시드 스크립트가 직접 부른다). 현재 시각·오늘 날짜는 인자로 받는다. 업무 규칙 위반은 `throw new UserError("사용자에게 보일 문구")`(`lib/errors.ts`). 변경마다 같은 트랜잭션에서 `writeAudit(tx, { actor, action, entityTable, entityId, before, after, reason })`. 다른 모듈의 테이블은 그 모듈의 service를 불러서 쓴다.
- **`actions.ts`** — 파일 첫 줄 `"use server"`. 순서 고정: ① `requireActionUser("권한")` ② zod 검증 ③ `withTx((tx) => service(tx, …))` ④ `revalidatePath("/경로")` ⑤ `ActionResult` 반환. 본문은 `runAction(async () => { … })`으로 감싼다(`ForbiddenError`·`UserError`·zod 오류를 `{ ok: false, error, fieldErrors }`로 바꾸고 `redirect`는 통과시킨다). 시그니처는 `(prev: ActionResult | null, formData: FormData) => Promise<ActionResult>`. 반환값에 DB 행을 그대로 담지 않는다.
- `lib/db.ts`, `lib/clock.ts`, `lib/audit.ts`, `lib/auth-core.ts`, `service.ts`에는 `server-only`·`next/*`를 import 하지 않는다. Next에 묶인 코드는 `lib/auth.ts`, `lib/action.ts`, `actions.ts`, `app/`에만 둔다.

```ts
// modules/<모듈>/actions.ts
"use server";
export async function savePartnerAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("master.edit");
    const input = partnerSchema.parse(formToObject(formData));
    await withTx((tx) => savePartner(tx, { actor: user, input }));
    revalidatePath("/master");
    return { ok: true, message: "저장했습니다." };
  });
}
```

### 인증·권한 (`lib/auth.ts`, `lib/authz.ts`)
- (office) 페이지·레이아웃 첫 줄: `const user = await requireOfficeUser();` — 미로그인은 `/login`, 비밀번호 변경 대상은 `/change-password`, 현장 단말 계정은 `/floor`로 보낸다.
- (floor) 레이아웃과 `/floor`(작업자 선택·현장 홈) 첫 줄: `const user = await requireFloorUser();` — 사무 계정은 `/dashboard`로 보낸다. 그 아래 업무 화면은 아래의 `requireFloorWorkerPage()`를 쓴다.
- 화면 권한: `if (!can(user, "master.view")) return <Forbidden />;` (`components/ui/forbidden.tsx`, `data-testid="forbidden"`). 버튼 노출도 `can(...)`으로 정하되, 그것만으로 막았다고 보지 않는다.
- Server Action 첫 줄: `const user = await requireActionUser("권한");` — 화면에서 버튼을 숨겼어도 반드시 다시 검사한다.
- 예외는 `modules/auth/actions.ts`의 세 액션뿐이다: `loginAction`(로그인 전), `logoutAction`(누구나, 자기 세션만 지움), `changePasswordAction`(비밀번호 변경 대상도 통과해야 하므로 `requireUser({ allowPasswordChange: true })` 뒤에 `can(user, "settings.password")`를 직접 검사).
- 패드 Server Action 첫 줄: `const { user, worker } = await requireFloorWorker();` — 단말 계정이 아니면 `ForbiddenError`, PIN으로 확인된 작업자가 없거나 10분 무조작으로 잠겼으면 `FloorWorkerRequiredError`. 작업자는 요청 본문이 아니라 서버 세션에서만 읽고, 기록에는 `worker.employeeId`를 쓴다. 부를 때마다 무조작 만료가 다시 10분으로 밀린다. 작업자 선택·잠금 액션(`floor-auth-actions.ts`)만 `requireActionUser("floor.use")`를 쓴다.
- (floor) 하위 페이지(`/floor/production` 등) 첫 줄: `const { user, worker } = await requireFloorWorkerPage();` — 작업자가 없으면 `/floor`(작업자 선택)로 보낸다. `/floor` 자체와 레이아웃만 `requireFloorUser()` + `getFloorWorker()`를 쓴다(렌더는 만료를 늘리지 않는다).
- **권한 매트릭스에 등록**: 페이지·Route Handler·Server Action을 새로 만들면 `tests/permissions/matrix.ts`에 줄을 추가한다(`PAGE_MATRIX` / `HANDLER_MATRIX` / `ACTION_MATRIX`, 배우별 기대값). 빠뜨리면 `tests/unit/permission-matrix.test.ts`가 "표에 없음"으로 실패한다. 페이지·핸들러는 `tests/e2e/permissions.desktop.spec.ts`, 액션은 `tests/integration/permission-matrix.test.ts`가 표와 대조한다. 액션 매트릭스는 빈 `FormData`로 부르므로 "권한 검사 → zod 검증" 순서를 지켜야 한다. 대상에 따라 달라지는 권한(아래 퇴사 처리)은 표가 아니라 service 통합 테스트로 고정한다.
- Route Handler: `const user = await getCurrentUser(); if (!user) return new Response(null, { status: 401 });` 뒤 `can(...)`으로 403.
- 사용자 조회는 매 요청 DB에서 세션 만료·`is_active`·퇴사 여부를 확인한다. 계정 비활성·퇴사·비밀번호 초기화 때는 `deleteUserSessions(tx, userId)`.
- `/master`의 등록·수정·사용 중지는 탭 구분 없이 `master.edit`(대표, 관리 부서장, 시스템 관리자) 하나다. 탭별 세분 권한(`master.partner.edit` 등)은 쓰는 곳이 없어 M0 마감 때 지웠다. 영업이 거래처를, 생산이 품목을 고치게 하려면 권한을 다시 나누고 화면의 `canEdit`·액션·매트릭스를 함께 바꾼다.
- 계정 관리(`user.manage`: 대표, 시스템 관리자)는 계정 발급·역할·사용 여부·비밀번호 재설정과 **로그인 계정이 있는 직원의 퇴사 처리**다. `resignEmployeeAction`은 `master.edit`로 들어오고, `resignEmployee(tx, { canManageUsers: can(user, "user.manage"), … })`가 대상에게 계정이 있는데 `canManageUsers`가 false면 `ForbiddenError`를 던진다. 계정이 없는 직원(현장 작업자 등)은 `master.edit`만으로 퇴사 처리된다. 화면도 같은 조건으로 버튼을 숨긴다.
- 마지막 계정 관리자 보호: 퇴사 처리·계정 비활성·역할 강등으로 "활성 상태인 대표 또는 시스템 관리자 계정"이 하나도 남지 않게 되면 `UserError`로 막는다(`org/service.ts`의 `assertAnotherUserManagerRemains`). 본인 계정의 역할·사용 여부 변경과 본인 퇴사 처리도 막혀 있다.
- 설계상 남는 점: 권한이 부서 `function`에서 나오므로, `master.edit`로 직원의 부서를 옮기거나 부서의 `function`을 바꾸면 그 사람들의 `view_amount`·`master.edit` 같은 부서 기반 권한이 함께 바뀐다(감사 로그에는 남는다). `user.manage`는 부서와 무관해서 이 경로로는 얻을 수 없다.
- 로그인 실패 문구는 없는 사번·틀린 비밀번호·잠긴 계정이 모두 같다(잠금 문구가 따로 있으면 그 사번의 계정이 있다는 것이 드러난다). 잠긴 동안에도 같은 scrypt 계산을 해서 응답 시간을 맞춘다. `login()`의 `reason: "locked"`는 내부 구분용이다.
- 권한 추가: `lib/authz.ts`의 `Action` 타입에 이름을 넣고 `PERMISSIONS`에 규칙을 등록한다(빠뜨리면 타입 오류). 규칙은 `roles`(허용 역할) + `functions`(부서장·직원에게 요구하는 부서 기능). `ceo`와 `is_admin`은 사무 권한을 모두 가진다. `floor`는 규칙에 명시된 것만. M1~M4 권한은 미리 등록돼 있다.
- `SessionUser`: `id, loginId, name, role, isAdmin, employeeId, departmentId, departmentName, departmentFunction, mustChangePassword, sessionId, actingEmployeeId`.
- 비밀번호·PIN 해시는 `hashSecret` / `verifySecret`(`lib/auth-core.ts`, scrypt). 로그인 5회 실패 시 5분 잠금.

### 시계·숫자·문서번호
- 오늘·지금: `await today()`(`"YYYY-MM-DD"`, 서울), `await now()`. 서버 코드에서 `new Date()`로 업무 날짜를 만들지 않는다. 예외는 인증뿐이다: 세션·쿠키 만료와 로그인 잠금은 `systemNow()`(실제 시각)로 계산한다. E2E가 `test_now`를 몇 달씩 옮겨도 로그인이 유지돼야 하고, 브라우저는 쿠키 만료를 실제 시각으로 판단하기 때문이다. 날짜 계산은 `addDays`, `diffDays`, `dayOfWeek`, `seoulDate`, `seoulStartOfDay`, 표시는 `formatKoreanDate`, `formatDateTime`.
- 스키마의 `date` 컬럼은 `date("…", { mode: "string" })`, 시각은 `timestamp("…", { withTimezone: true })`. 수량은 `qty("…")`, 금액은 `amount("…")`(`db/schema/master.ts`의 헬퍼).
- numeric은 문자열로 오간다. 계산은 `dec(a).plus(b)`(big.js), 저장은 `toQty` / `toAmount`, 표시는 `formatQty` / `formatAmount`. JS number로 더하거나 곱하지 않는다.
- 문서번호: `await nextDocNo(tx, "SO", todayStr)` → `SO-2612-0001`.
- 설정값: `getSetting(key)` / `setSetting(db, key, value)` (`app_setting`).

### UI 패턴
- 한국어만. 색은 `globals.css`의 토큰 이름으로만 쓴다(`bg-primary`, `text-muted`, `border-line`, `bg-danger-soft` …). 밝은 테마 하나.
- 화면 틀: `<PageHeader title description actions />` → (필요하면) `<LinkTabs>` → 내용. 탭은 URL(`?tab=`)로 상태를 갖고 `pickTab((await searchParams).tab, KEYS, 기본값)`으로 읽는다. 예시: `src/app/(office)/master/page.tsx`.
- 목록: `Table / THead / TBody / TR / TH / TD`. 숫자 열은 `numeric`. 칸은 줄바꿈하지 않고 좁은 화면에서는 표 안에서 가로 스크롤한다. 비었으면 `<EmptyState>`. 상태 표시는 `<Badge tone>`.
- 목록 + 패널: 행을 누르거나 "새로 등록"을 누르면 `<SidePanel>`(클라이언트 컴포넌트)이 오른쪽에서 열리고 그 안에 폼을 둔다. 목록 화면을 떠나지 않는다. 짧은 확인·사유 입력은 `<Dialog>`.
- 폼: 클라이언트 컴포넌트에서 `const [state, formAction] = useActionState(someAction, null)` → `<form action={formAction}>` + `<Field label htmlFor error={fieldErrors?.x}><Input name="x" /></Field>` + `<FormMessage state={state} />` + `<SubmitButton pendingText="저장 중…">`. 예시: `src/modules/auth/components/change-password-form.tsx`. 저장 뒤 패널을 닫을 때는 `useToast().success("저장했습니다.")`.
- 자동 갱신: 현황을 보여 주는 페이지에 `<AutoRefresh />`(`hooks/use-auto-refresh.tsx`, 탭이 보일 때 15초마다 `router.refresh()`).
- 현장 화면: 누를 수 있는 요소는 모두 `<FloorButton>` 또는 `floorButtonClass(...)`(최소 64×64px). E2E가 `/floor`의 모든 `a, button` 크기를 검사한다.
- 자리표시 문구("준비 중")나 동작하지 않는 버튼을 두지 않는다.

### 내비게이션 등록 (`lib/nav.ts`)
- 사무 메뉴는 `OFFICE_NAV`, 현장 타일은 `FLOOR_NAV`에 전체가 마일스톤 표기와 함께 등록돼 있다. 라우트를 실제로 만든 마일스톤에서 해당 항목의 `enabled`를 `true`로 바꾸고 `permission`을 확인한다. 아이콘은 `components/shell/nav-icon.tsx`.
- `permission`을 적지 않은 항목은 사무 역할 전체에게 보인다(현장 단말 제외). 현장 타일은 `floor.use`.
- `tests/unit/nav.test.ts`가 "`enabled`인 항목은 `page.tsx`가 있고, `page.tsx`가 있는 항목은 `enabled`"를 검사한다. E2E의 메뉴 목록 단언은 `OFFICE_NAV`에서 유도하므로 메뉴를 켤 때 테스트를 고칠 필요가 없다.

### 테스트
- **단위** `tests/unit/*.test.ts` — DB 없이 도는 순수 로직. `DATABASE_URL`을 지우고 실행하므로 DB에 닿으면 실패한다. 시계는 `setTestClock("2026-12-01T09:00:00+09:00")`.
- **통합** `tests/integration/*.test.ts` — 실제 PostgreSQL `oneflow_test`. 실행 시작 때 DB를 비우고 마이그레이션 전체를 적용하며, 파일 단위로 직렬 실행한다. `tests/helpers/db.ts`: `testDb()`, `resetData()`(전 테이블 truncate), `resetAndSeed()`(기본 시드까지), `createTestUser({ role, departmentFunction, isAdmin, isActive, mustChangePassword })`, `TEST_PASSWORD`. 파일마다 `beforeEach(resetData)` 또는 `beforeAll(resetAndSeed)`로 시작 상태를 스스로 만든다. service는 `testDb().transaction((tx) => service(tx, …))`로 부른다. 예시: `tests/integration/auth.test.ts`.
- **E2E** `tests/e2e/*.spec.ts` — `pnpm test:e2e`가 `oneflow_e2e`를 초기화(마이그레이션 + 시연 시드 + `test_now = 2026-12-01 09:00 KST`)하고 운영 빌드를 3100 포트에 `E2E=1`로 띄운다. 파일 이름으로 폭을 정한다: `*.phone.spec.ts`(390), `*.tablet.spec.ts`(1024), `*.desktop.spec.ts`(1440), `*.all.spec.ts`(세 폭). `tests/e2e/helpers.ts`: `login(page, "ceo")`, `ACCOUNTS`, `setTestNow(iso)`, `e2eQuery(sql, params)`, `expectNoHorizontalOverflow(page)`. E2E는 워커 1개로 직렬 실행되고 DB를 스펙끼리 공유하므로, 바꾼 상태(계정 비활성, 시계)는 `finally`에서 되돌리고 합계 단언은 자기가 만든 데이터로만 한다.
- `test.skip`, `.only`, 빈 테스트를 남기지 않는다. 게이트는 `pnpm verify`.
- **동시에 돌리지 않는다.** `oneflow_test`(통합 테스트가 시작할 때 비운다), `oneflow_e2e`, 3100 포트, `.next` 빌드 폴더는 하나뿐이다. 두 작업이 같은 작업 폴더에서 `pnpm test`·`pnpm test:e2e`·`pnpm build`·`pnpm verify`를 동시에 실행하면 서로 깨뜨린다. 병렬 작업 중에는 `pnpm typecheck`, `pnpm lint`, `pnpm test:unit`만 각자 돌리고, DB·빌드가 필요한 검증은 오케스트레이터가 한 번에 하나씩 실행한다.

### DB·마이그레이션·시드
- 스키마를 고치면 `pnpm db:generate` → `pnpm db:migrate`. 새 스키마 파일은 `src/db/schema/index.ts`에 한 줄 추가한다(drizzle-kit은 폴더의 `*.ts`를 모두 읽는다).
- 대상 DB는 `--target dev|test|e2e`(기본 dev). drop·truncate 하는 코드는 모두 `lib/db-guard.ts`의 `assertSafeDatabaseUrl`(localhost + `oneflow_` 접두)을 먼저 부른다. 테스트 하네스는 `assertExactDatabase`로 이름까지 확인한다(통합 테스트는 `tests/helpers/env.ts`의 `testDatabaseUrl()`, E2E의 `e2eQuery`는 `e2eDatabaseUrl()`).
- 기본 시드 `src/db/seed/base.ts`는 자연키 upsert로 멱등이다. 시연 데이터는 `src/db/seed/demo.ts`의 `DEMO_STEPS`에 마일스톤별 함수를 추가한다(각 모듈의 service를 호출, 멱등).
- M0 스키마에서 설계 문서와 달라진 점: 부서장은 `position.is_head`(부서당 1개 부분 유니크), 현재 담당자는 `position_assignment.ended_on is null`(직무당 1명 부분 유니크). 패드 PIN 잠금은 `employee.pin_failed_count / pin_locked_until`, 로그인 잠금은 `app_user.failed_login_count / locked_until`. 품목 판매 단가는 M5의 `partner_item_price`에 둔다.

## 3. 정본 결정 (설계안 충돌을 정리한 것. M0에서 `CLAUDE.md`에 그대로 옮김)

**이름·수치**
- 역할 `ceo` / `manager` / `staff` / `floor` + `is_admin`. 현장 경로 `/floor`. 테이블명 단수형(`stock_ledger`, `position`, `sales_order` …)
- 화면 용어: 받은 주문은 "발주", 코드는 `sales_order`. 넣는 주문은 "구매", 코드는 `purchase_order`
- 품목 유형 5종(원재료·부재료·포장재·반제품·완제품). 박스는 포장재의 분류
- 샘플 데이터는 `[샘플]` 접두. 문서번호 `SO-YYMM-0001` 형식(`doc_sequence`를 `INSERT … ON CONFLICT DO UPDATE … RETURNING` 한 문장으로 채번)
- 수량 `numeric(14,3)`, 금액 `numeric(16,2)`, 시각 `timestamptz`, 업무일자 `date`
- 화면 자동 갱신: 탭이 보일 때 15초마다 `router.refresh()`. 뷰포트 390 / 1024 / 1440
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
- 이 저장소의 스크립트·테스트는 `oneflow_`로 시작하지 않는 DB에 스스로 접속하지 않는다. 유일한 예외는 `pnpm db:create --allow-maintenance-db`다: `oneflow_` DB가 하나도 없는 첫 실행에서 사람이 이 옵션을 직접 붙였을 때만 유지보수 DB(`postgres`)에 접속하고, 거기서 하는 일은 `pg_database` 조회와 `CREATE DATABASE oneflow_*` 두 가지뿐이다. 옵션 없이 실행하면 접속하지 않고 안내(`createdb -E UTF8 -T template0 oneflow_dev` 후 재실행, 또는 옵션 사용)만 출력하고 멈춘다. `oneflow_` DB가 하나라도 있으면 그 DB에 접속해 나머지를 만든다.
- 마일스톤마다 로컬 git 커밋을 남긴다. 원격 저장소 연결과 푸시는 하지 않는다.
- 한글 폰트는 npm `pretendard` 패키지의 정적 폰트(SIL OFL)를 `assets/fonts/`에 복사해 쓴다. M0 스파이크가 실패하면 Noto Sans KR TTF, 그래도 실패하면 인쇄용 HTML을 Playwright Chromium으로 PDF 변환하는 방식으로 바꾼다.

**알려진 한계(문서에 명시)**
- 로컬 운영 중에는 같은 와이파이 안에서만 접속된다. 대표의 회사 밖 스마트폰 접속은 배포 이후
- LAN은 HTTP라 카메라 스캔 불가, 세션 쿠키 평문. 실사용 전 HTTPS 필요
- 퇴사 처리는 화면에서 되돌릴 수 없다(재입사·잘못 누른 퇴사의 복구 기능 없음). 복구 경로는 M2(조직·퇴사 처리)에서 `duty.edit`/`user.manage` 권한과 함께 정한다. 그때까지는 새 사번으로 다시 등록한다
- 현장 단말 계정(role=floor, 세션 90일)은 화면에서 비활성화·세션 끊기·비밀번호 재설정을 할 수 없다. 태블릿을 잃어버렸을 때의 절차(SQL)는 `docs/devices.md`의 "단말 분실·도난 시". 화면 기능(`user.manage` 전용 단말 관리)은 패드를 실사용하는 M7 전에 만든다
- `session.acting_started_at`은 이름과 달리 "작업자의 마지막 조작 시각"으로 쓴다(PIN 확인 때와 조작 때마다 갱신, 만료 = 이 값 + 10분). 컬럼 이름을 바꾸려면 마이그레이션이 필요해 M0에서는 주석(`org/floor-auth.ts`)으로만 남겼다
- 패드 무조작 잠금의 브라우저 타이머는 E2E가 가짜 시계(`page.clock`)로 확인한다. 실제 10분 경과와 태블릿의 화면 꺼짐·절전 뒤 동작은 실기기 확인 목록에 있다
- 해외법인·해외사업장 통합, 상업송장·포장명세서, 택배사 조회 연동, 오프라인 입력 큐는 범위 밖

