@AGENTS.md

# OneFlow — (주)알앤알코리아 통합관리 시스템

전체 계획과 마일스톤(M0~M12), 종단 시나리오는 `docs/plan.md`. `docs/design/`은 참고용이며 아래 정본 결정과 어긋나면 아래가 이긴다.

## 작업 규칙
- 응답·UI·커밋 메시지는 한국어. 코드 식별자는 영어.
- Next.js 코드를 쓰기 전에 `node_modules/next/dist/docs/`의 해당 문서를 읽는다. 확인한 규약은 이 파일의 "확인된 프레임워크 규약"에 적는다.
- 스키마는 `src/db/schema/`에만 둔다. 마이그레이션은 `pnpm db:generate`로 main에서 한 번에 하나만 만들고, 커밋된 마이그레이션은 수정하지 않는다. `drizzle-kit push` 금지. 트리거처럼 스키마 파일로 표현할 수 없는 것만 수기 SQL 마이그레이션으로 만든다(절차는 "DB·마이그레이션·시드").
- 여러 작업이 같은 작업 폴더에서 동시에 일할 때는 "병렬 작업(갈래) 규약"을 따른다. 갈래는 스키마·마이그레이션을 건드리지 않는다.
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
- **distDir**: `next.config.ts`의 `distDir`을 바꿔 `next build`를 돌리면 Next가 `tsconfig.json`의 `include`에 `<distDir>/types/**/*.ts`·`<distDir>/dev/types/**/*.ts`를 더해 파일을 다시 쓰고(포맷도 바뀐다), `next-env.d.ts`의 import 경로도 그 폴더로 바꾼다(`.next-e2e-a`로 빌드해 확인. 끄는 옵션은 없다). `typescript.tsconfigPath`로 다른 tsconfig를 지정하면 고쳐 쓰는 대상이 그 파일이 되고, 그 파일의 `include`에 두 경로가 이미 있으면 다시 쓰지 않는다. `next-env.d.ts`는 어떤 경우에도 저장소 루트에 다시 쓴다. `next typegen`은 `<distDir>/types`에 쓴다. 이 저장소의 쓰임은 "병렬 작업(갈래) 규약".
- **`.next/dev/types`가 빌드를 깨뜨릴 수 있다**: `tsconfig.json`의 `include`에는 Next 가 넣은 `.next/dev/types/**/*.ts`가 있어, `next dev`가 남긴 라우트 타입(`validator.ts`)도 `next build`의 타입 검사에 들어간다. dev 서버를 띄운 뒤 라우트를 지우거나 옮기면 `next build`(=`pnpm test:e2e`의 서버 준비)가 `.next/dev/types/validator.ts … Cannot find module '…/route.js'`로 실패한다(M1에서 스파이크 경로를 지운 뒤 통합 때 겪음). `.next/dev` 폴더를 지우면 된다(dev 서버를 다시 띄우면 새로 만든다). `pnpm typecheck`는 `tsconfig.typecheck.json`을 써서 이 문제를 잡지 못한다.
- **Cache Components는 끈다**(`cacheComponents: false`, `partialPrefetching` 제거). 스캐폴드 기본값은 켜짐이었다. 켠 상태에서 확인한 사실: ① 쿠키를 읽는 페이지는 `<Suspense>`로 감싸거나 `export const instant = false`를 두지 않으면 빌드가 실패한다. ② 요청 데이터를 읽기 전에 `new Date()`를 부르면 프리렌더 오류가 난다. ③ 문서 요청에서 인증 `redirect()`가 HTTP 리다이렉트가 아니라 200 응답의 스트림 안에서 처리되고, 그렇게 튕긴 뒤에는 Server Action의 `redirect("/dashboard")`가 화면을 옮기지 못했다(첫 로그인 비밀번호 변경 흐름 E2E로 재현). 끈 상태에서는 쿠키를 읽는 페이지가 요청마다 동적으로 렌더되고 `redirect()`가 실제 HTTP 리다이렉트가 된다. 다시 켜려면 이 세 가지를 먼저 해결한다.
- **캐시**: 이 앱은 `"use cache"`, `unstable_cache`, `fetch` 캐시를 쓰지 않는다. 변경 뒤에는 Server Action에서 `revalidatePath(경로)`로 클라이언트 라우터 캐시를 무효화한다.
- **폰트**: `next/font/local`의 `src`는 호출하는 파일 기준 상대 경로다. 가변 폰트는 `weight: "45 920"`처럼 범위로 준다(`src/app/fonts.ts` → `assets/fonts/PretendardVariable.woff2`).
- **Route Handler**: `export async function GET(request, { params })`. PDF·엑셀·파일 서빙·AI 스트리밍에만 쓴다.
- **pnpm**: `pnpm-workspace.yaml`의 `allowBuilds`에 `esbuild: true`를 넣어 빌드 스크립트를 허용했다(tsx·vitest·drizzle-kit이 쓴다).
- **Playwright**: 1.65.1은 Chromium revision 1255를 쓴다(이 Mac의 캐시에 있음). Next의 라우트 안내 요소가 `role="alert"`를 가지므로 테스트에서 `getByRole("alert")` 대신 `getByTestId("form-message")`를 쓴다.
- **PDF**: `@react-pdf/renderer` 4.9.2 + Pretendard 정적 **OTF**(Regular 400, Bold 700). TTF 변종·Noto Sans KR·Playwright `page.pdf()` 대안은 필요 없어 시도하지 않았다. M0 스파이크(`/api/dev/pdf-spike`, `SpikeDocument.tsx`, `pdf-spike.test.ts`)는 M1에서 지웠고, 같은 검사(렌더한 버퍼를 `pdfjs-dist/legacy/build/pdf.mjs`로 읽어 원문 한글 전부 추출, 쪽 경계를 넘는 문단, 굵은 글씨가 다른 글꼴, 띄어쓰기 없는 긴 한글이 좁은 칸 안에서 줄바꿈)는 회사소개서를 대상으로 `tests/integration/company-profile-pdf.test.ts`가 한다. 실제 경로는 `/api/company/profile.pdf`(비로그인 401, 현장 단말 403)이고 `pnpm build`·E2E(운영 빌드)·`next dev`에서 200을 확인했다.
  - 설정: `@react-pdf/renderer`는 Next가 기본으로 번들에서 빼는 패키지 목록(`serverExternalPackages` 문서)에 들어 있어 `next.config.ts`를 고치지 않았다. Route Handler는 Node 런타임(기본값)에서 `renderToBuffer(<문서 />)` 결과를 `new Response(new Uint8Array(buffer), { headers: { "Content-Type": "application/pdf" } })`로 돌려준다.
  - 폰트: `src/pdf/fonts.ts`의 `registerPdfFonts()`를 렌더 전에 부른다. 파일은 `assets/fonts/Pretendard-{Regular,Bold}.otf`(원본 `node_modules/pretendard/dist/public/static/`, 라이선스 `assets/fonts/LICENSE.txt`)이고 경로는 `process.cwd()` 기준이다. 서버와 테스트를 저장소 루트에서 실행해야 한다. 등록한 굵기는 400·700뿐이고 500은 Regular, 600은 Bold로 찍힌다(렌더해 확인). 기울임꼴 없음.
  - 한글 줄바꿈: react-pdf 기본값은 한글을 띄어쓰기에서만 나누므로, 띄어쓰기 없는 긴 한글(품목명 등)이 표 칸과 쪽 밖으로 넘쳤다. `fonts.ts`의 `splitForLineBreak`를 `Font.registerHyphenationCallback`에 등록해 한글 글자마다 줄바꿈을 허용했다(조각을 `{ string, hyphen: null }`로 돌려주면 줄 끝에 `-`가 찍히지 않는다. 문자열 배열로 돌려주면 `-`가 찍힌다). 영문·숫자 덩어리(`1kg`, `LOT`)는 쪼개지 않고, 닫는 괄호·문장부호는 앞 글자에, 여는 괄호는 뒤 글자에 붙는다. 그 결과 본문도 낱말 중간에서 줄이 바뀐다. 칸보다 긴 영문 단어는 여전히 칸을 넘친다.
  - 줄 간격: 단위 없는 `lineHeight`는 **같은 스타일 객체에 적힌** `fontSize`에 곱해진다. 그 객체에 `fontSize`가 없으면 상속값이 아니라 기본값 18에 곱해져 줄이 벌어진다. `lineHeight`를 쓸 때는 `fontSize`를 같이 적는다. `Page` 스타일에 `lineHeight`를 두면 `fixed` + `render`로 찍는 쪽 번호가 출력되지 않으므로 `Page`에는 두지 않는다(원인은 확인하지 못했다).
  - `src/pdf/**`에는 `server-only`·`next/*`를 import 하지 않는다(통합 테스트가 직접 렌더한다). 문서 컴포넌트는 데이터를 인자로 받고, 인증·권한은 Route Handler가 한다.
  - 텍스트 추출 검사에서는 문장이 줄·쪽에서 잘리므로 공백을 지우고 NFC로 맞춰 비교하고, 쪽 번호 조각은 본문에서 뺀다(쪽을 넘는 문장 사이에 끼어든다). pdfjs에는 `Buffer`가 아니라 `Uint8Array`를 넘긴다.
  - 확인하지 않은 것: `output: "standalone"` 등 저장소 루트 밖에서 실행할 때의 폰트 경로, 수십 쪽 문서의 렌더 시간, 인쇄 품질. 여러 쪽에 걸친 표는 머리글이 반복되지 않는다(회사소개서에서 확인).
  - **M1에서 더한 것**(회사소개서 `src/pdf/CompanyProfile.tsx`. 추출 도우미는 `tests/integration/pdf-text.ts`):
    - 그림: `<Image src={{ data: Buffer, format: "png" | "jpg" }} />`로 PNG와 JPEG(기준선 방식)가 들어간다(렌더한 PDF 를 pdfjs 의 `getOperatorList()`로 읽어 `paintImageXObject` 수를 센다). WebP 등은 시도하지 않았다. 그래서 로고·제품 사진 업로드는 PNG·JPG 만 받는다. 깨진 PNG 바이트를 넘기면 react-pdf 가 콘솔에 "Incomplete or corrupt PNG file"을 찍고 그 그림만 빼고 렌더한다(예외를 던지지 않는다).
    - 구역 제목이 쪽 끝에 홀로 남는 것: `minPresenceAhead`는 40·90 어느 값으로도 듣지 않았다(제목만 앞 쪽에 남았다). 제목을 `wrap={false}`인 고정 높이 칸(72pt)에 넣고 음수 `marginBottom`으로 다음 내용을 끌어올리는 방식이 통했다(`Section`).
    - 응답 머리글: `Content-Disposition`에 한글을 그대로 넣지 않는다. `lib/file-types.ts`의 `contentDisposition(kind, asciiName, fileName)`이 `filename="ascii.pdf"; filename*=UTF-8''<퍼센트 인코딩>` 형식으로 만든다(`/api/company/profile.pdf`, `/api/files/[...key]`).
    - 확인하지 않은 것: 실제 브라우저의 화면 안 PDF 미리보기(`<iframe>`). E2E 의 headless Chromium 은 PDF 뷰어가 없어 빈 칸으로 나온다. E2E 는 `page.request.get()`으로 상태·형식·본문 글자를 확인한다(통합 때의 dev 서버 확인도 같은 방식이었다).
- **파일 올리기(Server Action)**: 파일은 `<form>`의 `FormData`에 담아 Server Action 으로 보낸다. 요청 본문 한도는 기본 1MB(multipart 머리글 포함)라 `next.config.ts`의 `experimental.serverActions.bodySizeLimit`을 `"6mb"`로 올렸고(통합 때), `lib/file-types.ts`의 `MAX_UPLOAD_BYTES`는 5MB 다. **두 값은 함께 바꾼다**(본문 한도가 파일 한도보다 커야 한다). 2MB PDF 가 운영 빌드에서 올라가고 그대로 서빙되는 것, 5MB 를 넘는 PDF 는 클라이언트가 보내지 않고 문구를 보여 주는 것은 `tests/e2e/company.desktop.spec.ts`가 확인한다. 서버 액션도 같은 한도를 다시 검사한다(`UPLOAD_TOO_LARGE_MESSAGE`). 사진은 따로 `IMAGE_SHRINK_BYTES`(900KB)를 넘으면 브라우저가 긴 변 1600px JPEG 로 줄여 올린다(`company-parts.tsx`의 `shrinkImage`. 소개서 PDF 가 요청마다 그림을 통째로 넣기 때문이다. 줄이지 못한 사진은 5MB 안이면 그대로 올라간다). 확인하지 않은 것: 본문이 6MB 를 넘는 요청이 서버에서 실제로 어떻게 끊기는지(클라이언트가 먼저 막는다). proxy 는 요청 본문을 10MB 까지 버퍼에 담는다(`proxyClientMaxBodySize` 기본값, 문서로만 확인).
- **Route Handler 의 동적 구간**: `export async function GET(_request: Request, { params }: RouteContext<"/api/files/[...key]">)`. `RouteContext`는 `next typegen`이 만드는 전역 타입이고, catch-all 은 `string[]`로 온다. 폴더 이름에 점을 넣어 `app/api/company/profile.pdf/route.ts` → `/api/company/profile.pdf`가 된다.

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
  db/migrate.ts  db/seed/base.ts(공용 마스터)  company.ts  work.ts  inventory.ts(모듈별 기본 시드)
               demo.ts  demo-company.ts  demo-work.ts(시연 시드 단계)
  modules/<auth|master|company|org|work|notification|orders|production|inventory|shipping|finance|ai|dashboard>/
               queries.ts service.ts actions.ts validators.ts components/
  lib/   db.ts db-guard.ts auth.ts auth-core.ts authz.ts action.ts errors.ts audit.ts
         decimal.ts clock.ts dates.ts(순수 날짜 계산, 클라이언트 가능) docno.ts settings.ts nav.ts utils.ts
         storage.ts(첨부 저장, 서버 전용) file-types.ts(첨부 형식·한도, 클라이언트 가능) labels.ts(바코드 그림, 서버 전용)
         lane.ts(병렬 작업 갈래: OF_LANE → DB·포트·빌드 폴더)
  components/ui/      공용 UI(Button, Input, Field, Table, Dialog, SidePanel, Tabs, Badge, Toast, FloorButton …)
  components/shell/   사무 셸·현장 셸·내비 아이콘
  hooks/use-auto-refresh.tsx  use-scanner.ts
  pdf/   fonts.ts CompanyProfile.tsx TradingStatement.tsx
assets/fonts/  Pretendard(SIL OFL)
drizzle/   SQL 마이그레이션
scripts/   _env.ts db-create.ts db-migrate.ts db-reset.ts db-backup.ts seed-base.ts seed-demo.ts e2e-prepare.ts
tests/     unit/ integration/ e2e/ helpers/ permissions/(권한 매트릭스 기대표)
docs/design/   설계 워크플로 산출물 7건(참고용)
```

- 모듈 목록에 `auth`(로그인·비밀번호)와 `master`(부서·직원·거래처·품목·창고 공용 마스터)를 M0에서, `notification`(사건형 알림)을 M3에서 더했다. 위 그림에서 아직 없는 것(`orders`·`production`·`shipping`·`finance`·`ai` 모듈과 그 화면, `(floor)` 하위 화면, `sales.ts` 이후 스키마, `TradingStatement.tsx`, `export`·`ai` 핸들러)은 해당 마일스톤에서 만든다.
- 이름이 같은 파일 주의: `src/lib/labels.ts`는 바코드 그림(서버 전용), `src/modules/inventory/labels.ts`는 재고 화면 용어(이동 유형·LOT 상태의 한국어 이름)다.
- `service.ts`: `tx`를 받는 업무 로직(테스트 대상). `actions.ts`: 인증 → zod 검증 → service 호출 → `revalidatePath`.
- 다른 모듈의 테이블에 직접 쓰지 않고 그 모듈의 service를 호출한다.

## 코드 규약 (M0에서 정함. 새 코드는 아래 예시 파일을 그대로 따른다)

### 계층: queries / service / actions / validators
예시 한 벌: `src/modules/auth/` (`validators.ts`, `service.ts`, `actions.ts`, `components/`), 조회는 `src/modules/org/queries.ts`.

- **`validators.ts`** — zod 스키마와 추론 타입. 클라이언트 컴포넌트도 가져다 쓴다(서버 전용 import 금지). 수량·금액은 문자열로 받아 `lib/decimal`의 `parseDecimal`로 검증한다.
- **`queries.ts`** — 읽기 전용. 마지막 인자로 `db: DbOrTx = getDb()`를 받는다. 필요한 컬럼만 select 한다(`password_hash`, `pin_hash`를 내보내지 않는다). 날짜가 들어가는 계산은 `asOf: string`을 인자로 받는다. 금액은 `can(user, "view_amount")`가 false면 반환하지 않는다(화면에서 숨기는 것으로는 부족).
- **`service.ts`** — 쓰기 업무 로직. 첫 인자는 항상 `tx: Tx`. Next API(`cookies`, `redirect`, `revalidatePath`, `server-only`)를 쓰지 않는다(통합 테스트·시드 스크립트가 직접 부른다). 현재 시각·오늘 날짜는 인자로 받는다. 업무 규칙 위반은 `throw new UserError("사용자에게 보일 문구")`(`lib/errors.ts`). 변경마다 같은 트랜잭션에서 `writeAudit(tx, { actor, action, entityTable, entityId, before, after, reason })`. 다른 모듈의 테이블은 그 모듈의 service를 불러서 쓴다.
- **`actions.ts`** — 파일 첫 줄 `"use server"`. 순서 고정: ① `requireActionUser("권한")` ② zod 검증 ③ `withTx((tx) => service(tx, …))` ④ `revalidatePath("/경로")` ⑤ `ActionResult` 반환. 본문은 `runAction(async () => { … })`으로 감싼다(`ForbiddenError`·`UserError`·zod 오류를 `{ ok: false, error, fieldErrors }`로 바꾸고 `redirect`는 통과시킨다). 시그니처는 `(prev: ActionResult | null, formData: FormData) => Promise<ActionResult>`(받을 값이 없는 액션도 같다. 예: `markAllNotificationsReadAction`은 빈 스키마로 검증한다). 반환값에 DB 행을 그대로 담지 않는다.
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
- 권한 추가: `lib/authz.ts`의 `Action` 타입에 이름을 넣고 `PERMISSIONS`에 규칙을 등록한다(빠뜨리면 타입 오류). 규칙은 `roles`(허용 역할) + `functions`(부서장·직원에게 요구하는 부서 기능). `ceo`와 `is_admin`은 사무 권한을 모두 가진다. `floor`는 규칙에 명시된 것만.
- M1~M4 권한은 미리 등록돼 있다(`tests/unit/authz.test.ts`가 고정). 새 화면·액션은 먼저 아래에서 고르고, 맞는 것이 없을 때만 추가한다.

  | 권한 | 허용(대표·시스템 관리자는 항상) | 쓰는 곳 |
  |---|---|---|
  | `company.view` | 사무 전원 | `/company`, 회사소개서 PDF |
  | `company.edit` | 관리 부서장 | 기본현황·연혁·인증·특허·전시회·수출 실적·소개서 노출 |
  | `duty.view` | 사무 전원 | `/duties`, 직무 상세, 매뉴얼 읽기 |
  | `duty.edit` | 부서장(자기 부서만) | 직무·업무분장·담당자 배정·인계 확정 |
  | `manual.edit` | 부서장(자기 부서만) | 매뉴얼 작성·개정·보관 |
  | `handover.write` | 사무 전원(본인 것만 — service 가 검사) | 인계 메모 작성, 인수 확인 |
  | `task.view` / `task.do` | 사무 전원 | `/tasks` 조회 / 내 업무 추가·완료, 업무일지, 주간·월간 메모 |
  | `task.assign` | 부서장(업무지시는 부서 제한 없음. 정기업무 템플릿·부서 주간/월간 메모는 service 가 자기 부서만 허용) | 업무지시, 정기업무 템플릿 |
  | `inventory.view` | 사무 전원(+현장 단말) | `/inventory` 현재고·입출고 내역 |
  | `inventory.opening` | 물류·생산·관리 부서장 | 기초재고 등록 |
  | `inventory.adjust` | 물류·생산·관리 부서장 | 재고 조정·폐기·LOT 보류/해제 |
  | `inventory.edit` | 물류·생산·관리 부서장과 직원, 현장 단말 | 입고·이동(M8). 사무용 `transferStockAction`은 현장 단말을 거부한다(PIN 작업자 확인이 없다). 패드 이동은 M8 의 패드 액션이 `requireFloorWorker()`로 만든다 |
  | `bom.edit` | 생산·관리 부서장 | BOM |
  | `label.print` | 사무 전원, 현장 단말 | 라벨 인쇄(M8) |

- "자기 부서만"인 권한(`duty.edit`, `manual.edit`)은 퇴사 처리와 같은 2단 구조다. Server Action 은 `requireActionUser("duty.edit")`로 들어오고(권한 매트릭스는 이 진입 권한만 본다), service 가 대상의 부서를 알게 된 뒤 `assertCanForDepartment(actor, "duty.edit", departmentId)`(`lib/authz.ts`)를 부른다. 대표·시스템 관리자는 모든 부서, 부서장은 `actor.departmentId`와 같은 부서만 통과한다. 화면의 버튼 노출도 `canForDepartment(...)`로 정하고, 다른 부서 대상이 거부되는 것은 service 통합 테스트로 고정한다.
- `SessionUser`: `id, loginId, name, role, isAdmin, employeeId, departmentId, departmentName, departmentFunction, mustChangePassword, sessionId, actingEmployeeId`.
- 비밀번호·PIN 해시는 `hashSecret` / `verifySecret`(`lib/auth-core.ts`, scrypt). 로그인 5회 실패 시 5분 잠금.

### 시계·숫자·문서번호
- 오늘·지금: `await today()`(`"YYYY-MM-DD"`, 서울), `await now()`. 서버 코드에서 `new Date()`로 업무 날짜를 만들지 않는다. 예외는 인증뿐이다: 세션·쿠키 만료와 로그인 잠금은 `systemNow()`(실제 시각)로 계산한다. E2E가 `test_now`를 몇 달씩 옮겨도 로그인이 유지돼야 하고, 브라우저는 쿠키 만료를 실제 시각으로 판단하기 때문이다. 날짜 계산은 `addDays`, `diffDays`, `dayOfWeek`, `seoulDate`, `seoulStartOfDay`, 표시는 `formatKoreanDate`, `formatDateTime`. `lib/clock.ts`는 DB(`pg`)를 끌어오므로 **클라이언트 컴포넌트가 import 하는 파일은 `lib/clock` 대신 `lib/dates`(`addDays`·`diffDays`·`dayOfWeek`·`isDateString`의 본체, import 없음)를 쓴다**. 어기면 typecheck 는 통과하고 `next build`에서만 실패한다(M3에서 겪음).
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
- **통합** `tests/integration/*.test.ts` — 실제 PostgreSQL `oneflow_test`(갈래는 `oneflow_test_<갈래>`). 실행 시작 때 DB를 비우고 마이그레이션 전체를 적용하며, 파일 단위로 직렬 실행한다. `tests/helpers/db.ts`: `testDb()`, `resetData()`(전 테이블 truncate), `resetAndSeed()`(기본 시드까지), `createTestUser({ role, departmentFunction, isAdmin, isActive, mustChangePassword })`, `TEST_PASSWORD`. 파일마다 `beforeEach(resetData)` 또는 `beforeAll(resetAndSeed)`로 시작 상태를 스스로 만든다. service는 `testDb().transaction((tx) => service(tx, …))`로 부른다. 예시: `tests/integration/auth.test.ts`.
- **E2E** `tests/e2e/*.spec.ts` — `pnpm test:e2e`가 `oneflow_e2e`를 초기화(마이그레이션 + 시연 시드 + `test_now = 2026-12-01 09:00 KST`)하고 운영 빌드를 3100 포트에 `E2E=1`로 띄운다(갈래는 DB·포트·빌드 폴더가 따로다. 아래 "병렬 작업(갈래) 규약"). 파일 이름으로 폭을 정한다: `*.phone.spec.ts`(390), `*.tablet.spec.ts`(1024와 1280×853 둘 다 — 현장 패드 흐름), `*.floor.spec.ts`(1280×853만), `*.desktop.spec.ts`(1440), `*.all.spec.ts`(네 폭). 현장 기준 폭은 1280×853(`docs/devices.md`의 Windows 태블릿)이고, 배율이 다른 단말을 위해 1024에서도 넘치지 않아야 하므로 현장 흐름은 `*.tablet.spec.ts`로 쓴다. `tests/e2e/helpers.ts`: `login(page, "ceo")`, `ACCOUNTS`, `setTestNow(iso)`, `e2eQuery(sql, params)`, `expectNoHorizontalOverflow(page)`. E2E는 워커 1개로 직렬 실행되고 DB를 스펙끼리 공유하므로, 바꾼 상태(계정 비활성, 시계)는 `finally`에서 되돌리고 합계 단언은 자기가 만든 데이터로만 한다.
- `test.skip`, `.only`, 빈 테스트를 남기지 않는다. 게이트는 `pnpm verify`.
- **같은 DB·포트·빌드 폴더를 두 실행이 함께 쓰지 않는다.** 갈래 없이 돌리는 `pnpm test`·`pnpm test:e2e`·`pnpm build`·`pnpm verify`는 `oneflow_test`·`oneflow_e2e`·3100 포트·`.next`를 쓰고, 이것은 하나뿐이다(통합 담당이 한 번에 하나씩 실행). 병렬 작업은 `OF_LANE`으로 자기 것을 쓴다.

### 병렬 작업(갈래) 규약
여러 작업(갈래)이 같은 작업 폴더에서 동시에 일할 때의 규칙이다. 갈래 이름은 `a`·`b`·`c`(`src/lib/lane.ts`).

**실행** — 갈래는 DB·서버가 필요한 명령에 항상 `OF_LANE`을 붙인다.

| | 갈래 없음(통합 담당) | `OF_LANE=a` | `OF_LANE=b` | `OF_LANE=c` |
|---|---|---|---|---|
| 통합 테스트 DB | `oneflow_test` | `oneflow_test_a` | `oneflow_test_b` | `oneflow_test_c` |
| E2E DB | `oneflow_e2e` | `oneflow_e2e_a` | `oneflow_e2e_b` | `oneflow_e2e_c` |
| E2E 포트 | 3100 | 3101 | 3102 | 3103 |
| E2E 빌드 폴더 | `.next` | `.next-e2e-a` | `.next-e2e-b` | `.next-e2e-c` |
| Playwright 결과 | `test-results` | `test-results-a` | `test-results-b` | `test-results-c` |

- `OF_LANE=a pnpm test:integration`(또는 `OF_LANE=a pnpm test`), `OF_LANE=a pnpm test:e2e tests/e2e/company.desktop.spec.ts`(자기 스펙만), `OF_LANE=a pnpm test:e2e`(전체), `OF_LANE=a pnpm verify`. 갈래 DB 9개 중 6개(`oneflow_test_a…c`, `oneflow_e2e_a…c`)는 `pnpm db:create`가 만든다.
- `pnpm typecheck`·`pnpm lint`·`pnpm test:unit`은 갈래와 무관하게 각자 돌린다.
- 갈래는 `pnpm build`·`pnpm dev`·`pnpm db:reset`·`pnpm db:migrate`·`pnpm db:seed`(대상이 공용 `.next`와 `oneflow_dev`)와 `OF_LANE` 없는 `pnpm test`·`pnpm test:e2e`·`pnpm verify`를 돌리지 않는다. 화면 확인은 자기 갈래의 E2E로 한다. 3000 포트는 다른 프로젝트가 쓰고 있을 수 있다.
- 값이 `a`·`b`·`c`가 아니면(`A`, `d` 등) 공용 DB로 떨어지지 않고 오류로 멈춘다. 갈래 DB도 가드(`assertSafeDatabaseUrl`, `assertExactDatabase`)를 그대로 거친다(`tests/unit/lane.test.ts`).
- 실제로 확인한 것: `OF_LANE=a`와 `b`의 통합 테스트 동시 실행(각 371건 통과, 실행 중 접속이 `oneflow_test_a`·`_b`에만 있고 `oneflow_test`의 표식 행이 그대로), `OF_LANE=a`·`b`·`c`의 E2E 동시 실행(a·b는 전체 58건씩, c는 스펙 1개. 3101·3102 포트가 동시에 떠 있었고 `oneflow_e2e`의 표식 행과 `tsconfig.json`은 그대로).
- 갈래 E2E 빌드의 구조(`next.config.ts`): `next build`는 빌드 폴더가 바뀌면 `tsconfig.json`의 `include`와 `next-env.d.ts`를 그 폴더에 맞게 고쳐 쓴다(확인함). 그래서 갈래 빌드는 `NEXT_DIST_DIR=.next-e2e-<갈래>`일 때 자기 tsconfig(`tsconfig.e2e-<갈래>.json`)를 쓰고 빌드 중 타입 검사를 끈다. `next-env.d.ts`(커밋하지 않는 파일)는 마지막에 돈 빌드의 폴더를 가리키게 되므로, `pnpm typecheck`는 이 파일 대신 `next-types.d.ts` + `.next/types`를 읽는 `tsconfig.typecheck.json`으로 돈다. 타입 오류는 `pnpm typecheck`와 갈래 없는 `pnpm build`가 잡는다.

**작업 폴더를 함께 쓰는 데서 오는 간섭** — 하네스가 막아 주지 못한다.
- 다른 갈래가 쓰다 만 파일도 내 `typecheck`·`lint`·단위 테스트·E2E 빌드에 함께 들어온다. 내가 고치지 않은 파일에서 난 실패는 고치지 말고 잠시 뒤 다시 돌린다. 계속되면 보고에 적는다.
- 그래서 반쯤 된 상태를 남기지 않는다. 페이지(`page.tsx`)를 만들면 **같은 작업 단위에서** `nav.ts`의 `enabled`와 `tests/permissions/matrix.ts`의 줄을 함께 넣는다(셋 중 하나만 있으면 `tests/unit/nav.test.ts`·`permission-matrix.test.ts`가 모든 갈래에서 실패한다). Server Action·Route Handler도 만들 때 매트릭스 줄을 같이 넣는다.
- 타입이 깨진 채로 오래 두지 않는다(다른 갈래의 `pnpm typecheck`가 실패한다).
- git 커밋·스태시·체크아웃·`git clean`은 갈래가 하지 않는다(통합 담당만).

**공유 편집점** — 갈래가 고칠 수 있는 공유 파일은 아래가 전부다. 방법은 같다: **편집 직전에 파일을 다시 읽고, 자기 줄만 추가하거나 자기 값만 바꾼다. 다른 갈래의 줄을 고치거나 정렬·포맷을 바꾸지 않는다.**

| 파일 | 갈래가 해도 되는 것 |
|---|---|
| `src/lib/nav.ts` | 자기 경로 항목의 `enabled`를 `true`로(필요하면 그 항목의 `permission`) |
| `tests/permissions/matrix.ts` | `PAGE_MATRIX`·`HANDLER_MATRIX`·`ACTION_MATRIX`에 자기 줄 추가(공용 상수·`row()`·다른 줄은 그대로) |
| `src/lib/authz.ts` | `Action`·`PERMISSIONS`에 **추가만**. 이미 있는 규칙은 바꾸지 않는다(바꿔야 하면 보고) |
| `tests/unit/authz.test.ts` | 추가한 권한의 `it` 블록 추가만 |
| `src/db/seed/base.ts` | 맨 아래 "모듈별 기본 시드" 구역에서 자기 모듈의 호출 한 줄만(예: `await seedInventory(tx, options)`로 인자 추가). 공용 마스터 부분은 그대로 |
| `src/db/seed/demo.ts` | `DEMO_STEPS`의 자기 표시 줄(`// ── M1 … ──`) 아래에 한 줄 등록. 단계 함수 본문은 자기 파일(`src/db/seed/demo-<모듈>.ts`)에 둔다 |
| `src/components/shell/nav-icon.tsx` | 아이콘 추가만 |
| `CLAUDE.md` | 자기 마일스톤에서 확인한 프레임워크 규약·코드 규약을 해당 절 끝에 추가만 |
| `docs/sample-accounts.md`, `README.md` | 자기 기능 설명 추가만 |

- 갈래 전용(다른 갈래는 건드리지 않는다): M1 — `src/db/seed/company.ts`, `tests/integration/seed-company.test.ts`, `src/modules/company/**`, `src/app/(office)/company/**`, `src/app/api/company/**`, `src/pdf/**`, `src/lib/storage.ts`, `src/app/api/files/**`. M2→M3 — `src/db/seed/work.ts`, `tests/integration/seed-work.test.ts`, `src/modules/org/**`, `src/modules/work/**`, `src/app/(office)/duties|today|tasks/**`. M4 — `src/db/seed/inventory.ts`, `tests/integration/seed-inventory.test.ts`, `src/modules/inventory/**`, `src/app/(office)/inventory/**`, `src/lib/labels.ts`.
- 갈래가 건드리지 않는 것: `src/db/schema/**`, `drizzle/**`, `src/db/seed/base.ts`의 공용 마스터 부분, `src/db/migrate.ts`, `src/lib/lane.ts`, `src/lib/db-guard.ts`, `tests/helpers/**`, `tests/integration/migrate.test.ts`·`seed.test.ts`·`schema-constraints.test.ts`, `playwright.config.ts`, `vitest.config.mts`, `next.config.ts`, `tsconfig*.json`, `package.json`. 스키마에 빠진 것이 있으면 직접 고치지 말고 우회 가능한지 본 뒤 보고에 적는다.
- M1의 "제품 소개·주요 거래처"는 M4·M2 구역을 고치지 않고 만든다. 품목·거래처의 소개서 노출 여부와 문구(`show_in_brochure`, `brochure_text`)는 이미 `/master`의 품목·거래처 탭에서 저장된다(M0의 `saveItem`·`savePartner`). M1은 그 값을 읽기만 하고(`getBrochureData`), 제품 사진 올리기만 `modules/company`의 자기 액션으로 `attachment`(`owner_table='item'`, `kind='brochure_photo'`)에 쓴다. `src/modules/inventory/**`의 품목 service·화면은 M4 갈래만 고친다.
- 공용 코드(`src/components/ui/**`, `src/lib/*.ts`, `src/app/(office)/layout.tsx`, `src/app/(office)/dashboard/**`, `src/modules/master/**`)를 고쳐야 하면 기존 동작을 바꾸지 않는 추가만 하고 보고에 적는다. `(office)/layout.tsx`의 `ensureDailyJobs` 호출과 현황판 업무 위젯은 M3 갈래의 것이다.
- E2E 스펙은 공유 DB(자기 갈래의 `oneflow_e2e_<갈래>`)에서 다른 스펙과 직렬로 돈다. 기존 스펙이 세는 시드 행(부서 4, 품목 6 등)을 바꾸는 데이터는 자기 스펙 안에서 만들고 `finally`에서 되돌린다.

### DB·마이그레이션·시드
- 스키마를 고치면 `pnpm db:generate --name=<설명>` → `pnpm db:migrate`. 새 스키마 파일은 `src/db/schema/index.ts`에 한 줄 추가한다(drizzle-kit은 폴더의 `*.ts`를 모두 읽는다). 컬럼·테이블의 이름 변경이나 삭제가 섞이면 `drizzle-kit generate`가 대화형으로 물어보며 멈추므로, 추가와 변경을 한 번에 섞지 않는다.
- **수기 SQL 마이그레이션**(drizzle이 스키마에서 만들지 못하는 트리거·함수 등): ① 스키마 마이그레이션을 먼저 만든다. ② `pnpm exec drizzle-kit generate --custom --name=<설명>`이 빈 SQL 파일과 저널 항목·스냅샷을 만든다(drizzle-kit 0.31.11에서 확인). ③ 그 파일에 SQL을 쓴다. 문장 사이에는 `--> statement-breakpoint` 한 줄을 넣는다(마이그레이터가 이 표시로 문장을 나눠 실행한다. `$$ … $$` 함수 본문 안에는 넣지 않는다). ④ `pnpm exec drizzle-kit generate`가 "nothing to migrate", `pnpm exec drizzle-kit check`가 통과하는지 본다. ⑤ `tests/integration/migrate.test.ts`에 설치 여부 단언을 넣는다. 예: `drizzle/0002_stock_ledger_append_only.sql`(원장 UPDATE·DELETE 거부 트리거. 행 단위 트리거라 테스트 하네스의 `TRUNCATE`는 통과한다).
- 스키마 마이그레이션에 **이미 있는 행을 옮기는 문장**이 필요하면 생성된 SQL 파일 끝에 `--> statement-breakpoint` 뒤로 덧붙인다(커밋 전의 새 파일에만). 예: `drizzle/0003_handover_drafted_at.sql`(컬럼 추가 + 작성 중이던 인계를 초안으로 옮기는 UPDATE). 그 문장은 `migrate.test.ts`가 파일에서 읽어 그대로 실행해 본다.
- 커밋 전에 스키마를 다시 고쳐야 하면 방금 만든 마이그레이션 파일들(SQL, `meta/NNNN_snapshot.json`, `meta/_journal.json`의 항목)을 지우고 다시 만든다. 커밋된 뒤에는 새 마이그레이션을 쌓는다.
- `tests/integration/migrate.test.ts`는 테이블 집합이 "테이블 목록"과 **정확히** 같은지 본다. 테이블을 더하면 이 목록도 함께 고친다.
- 대상 DB는 `--target dev|test|e2e`(기본 dev). drop·truncate 하는 코드는 모두 `lib/db-guard.ts`의 `assertSafeDatabaseUrl`(localhost + `oneflow_` 접두)을 먼저 부른다. 테스트 하네스는 `assertExactDatabase`로 이름까지 확인한다(통합 테스트는 `tests/helpers/env.ts`의 `testDatabaseUrl()`, E2E의 `e2eQuery`는 `e2eDatabaseUrl()`).
- 기본 시드는 `seedBase` 한 트랜잭션이다. `src/db/seed/base.ts`가 공용 마스터를 자연키 upsert로 넣고, 이어서 모듈별 파일을 부른다: `company.ts`의 `seedCompany(tx)`(회사정보), `work.ts`의 `seedWork(tx, options)`(업무분장·매뉴얼·정기업무 템플릿 3건), `inventory.ts`의 `seedInventory(tx, options)`(BOM + `docs/plan.md` 5절의 기초재고 LOT. `receiveStock` 경유). 모듈 시드는 "찾아서 없을 때만 넣는다"(이미 있는 행은 건드리지 않는다). `tests/integration/seed.test.ts`가 전 테이블의 행 내용(시각 포함)을 지문으로 비교하므로, 다시 실행했을 때 `updated_at`을 포함해 한 글자도 바뀌면 안 된다. 모듈별 내용 검사는 `tests/integration/seed-<모듈>.test.ts`.
- 시드에 넣지 않는 것: 연도·날짜·인증번호·등록번호·사업자번호처럼 사실로 읽힐 값. 그래서 회사정보 테이블의 날짜·번호 컬럼은 nullable이고(화면 입력에서 필수로 받을지는 validators가 정한다), 연도가 필수인 `export_record`는 시드하지 않는다.
- 직무 담당자 시드는 **그 직무에 담당 이력(primary)이 하나도 없을 때만** 넣는다. 화면에서 공석으로 만들었거나 다른 사람에게 넘긴 직무는 `pnpm db:seed`를 다시 돌려도 원래 담당자가 되살아나지 않는다(`tests/integration/seed.test.ts`).
- 재고 기본 시드(`seedInventory`)는 `docs/plan.md` 5절의 시작 상태 전체다: BOM, 제품 1의 80·40박스(단가 9,500), 원재료 A 500kg, 부재료 B 200kg, 포장재 1,000개, 제품 2의 "소비기한·제조일 순서가 뒤집힌" LOT 쌍(10+10). 원장은 `postMovement`로만 쓸 수 있어 `receiveStock`을 부르고, 멱등 키는 (품목, `lot.note` 표식)이다. 검산은 `tests/integration/seed-inventory.test.ts`.
- 시연 데이터는 `src/db/seed/demo.ts`의 `DEMO_STEPS`에 마일스톤별 함수를 등록한다(각 모듈의 service를 호출, 멱등). 지금 있는 단계: M1 로고·제품 사진(`demo-company.ts`), M3 최근 업무·업무지시·업무일지(`demo-work.ts`). M2·M4 는 기본 시드만으로 화면이 채워져 시연 단계가 없다. `seed.test.ts`가 시연 시드도 두 번 돌려 지문을 비교한다.
- M0 스키마에서 설계 문서와 달라진 점: 부서장은 `position.is_head`(부서당 1개 부분 유니크), 현재 담당자는 `position_assignment`에서 `assignment_role = 'primary' and ended_on is null`인 행(직무당 1명 부분 유니크. M1~M4 스키마 차선에서 `assignment_role`을 더했다. 부담당 `backup`은 여러 명 둘 수 있고 조회만 한다). 현재 담당자를 읽는 쿼리는 `ended_on is null`만 보지 말고 `assignment_role = 'primary'`도 함께 건다. 현재 담당자 행이 없는 직무가 공석이다. 패드 PIN 잠금은 `employee.pin_failed_count / pin_locked_until`, 로그인 잠금은 `app_user.failed_login_count / locked_until`. 품목 판매 단가는 M5의 `partner_item_price`에 둔다.

### 조직·직무 (M2에서 정함)
- 파일: 직무·배정·인계는 `modules/org/position-{validators,service,queries,actions}.ts`, 업무분장·매뉴얼은 `modules/work/{validators,service,queries,actions}.ts`, 화면은 `/duties`(조직도 · 직원별 담당업무), `/duties/[id]`(직무 상세), `/duties/manuals/[id]`(매뉴얼·버전).
- 담당 기간은 반열림 구간 `[started_on, ended_on)`이다. 인계 확정은 그날 즉시 적용이라 전임자의 `ended_on`과 후임자의 `started_on`이 같은 날이고, 그 날의 담당자는 후임자다. 겹침 판정은 `periodsOverlap`(시작 < 상대의 끝) 하나를 쓴다. 배정을 바꾸는 service는 직무 행을 `FOR UPDATE`로 잠근 뒤 이력을 검사한다.
- "현재 담당자"(화면·쓰기)는 `assignment_role='primary' and ended_on is null`, 날짜 기준 책임자는 `resolveResponsible(positionId, asOf)`(담당자 → 같은 부서의 부서장 직무 담당자 → 사용 중인 대표 계정 → null. 퇴사한 직원은 담당자로 보지 않는다). 한 사람이 책임지는 직무 목록은 `listResponsiblePositions(employeeId, asOf)`. M3의 업무 목록은 이 둘을 쓴다.
- 인계 2상태: 작성 = 현재 담당자 본인이 자기 배정 행에 `handover_note`·`handover_to_employee_id`를 적고 `handover_drafted_at`(처음 저장한 시각)이 채워진다(`handover.write`). **"작성 중" = 현재 담당자 행의 `handover_drafted_at is not null`** 이다. 메모와 후임은 둘 다 비워 둘 수 있다(후임만 먼저 정하거나, 인계하겠다는 표시만 남길 수 있다). 작성 취소는 세 컬럼을 모두 비운다. 확정 = 그 부서의 부서장·대표가 후임 또는 공석을 정한다(`duty.edit` + `assertCanForDepartment`). 작성 없이 바로 확정할 수도 있고, 그러면 닫힌 행의 `handover_drafted_at`은 비어 있다. **받은 인계 메모는 새 행에 옮겨 적지 않고 전임자 행에서 읽는다**(`getPositionDetail`의 `received`. 새 행의 `handover_note`는 그 사람이 다음에 쓸 인계 메모 자리다). 인수 확인은 새 담당자 본인이 자기 행의 `handover_confirmed_at`을 채운다. `handover_drafted_at`은 통합 때 M2 갈래의 요청으로 더했다(그 전에는 "메모가 있으면 작성 중"이라 메모를 필수로 받는 우회를 했다).
- 부서장 직무(`is_head`)의 담당자 지정·인계 확정은 퇴사 처리와 같은 2단 구조다: 액션은 `duty.edit`로 들어오고 service가 `canManageUsers`(= `can(user, "user.manage")`)가 없으면 `ForbiddenError`. 계정이 있는 사람마다 새 역할을 필수로 받아 같은 트랜잭션에서 `updateAccount`로 바꾼다(본인 계정 변경 금지·마지막 계정 관리자 보호·세션 삭제가 그대로 적용된다). 부서장 직무는 그 부서 소속 직원만 맡을 수 있고, 담당자가 있는 동안에는 `is_head`를 바꾸거나 직무를 사용 중지할 수 없다.
- 퇴사 처리(`resignEmployee`)는 M0 동작 그대로(열린 배정 종료 + 계정 비활성 + 세션 삭제)에, 퇴사자가 후임으로 적힌 "작성 중" 인계의 후임을 지우는 것을 더했다. 열린 배정이 있을 때의 "인수인계 유도"는 화면 안내다(`/master` 직원 패널이 맡은 직무와 `/duties/[id]` 링크를 퇴사 버튼 위에 보여 준다). 그대로 퇴사 처리하면 직무는 공석이 된다. **퇴사일은 오늘 이하만 받는다**(`resignEmployee`의 `today` 인자, 액션은 `seoulDate(now)`): 미래 날짜로 닫으면 배정이 "아직 열린 것"으로 남아 같은 직무에 새 담당자를 지정할 수 없었다. 퇴사 예정일을 미리 넣는 기능은 없다(퇴사하는 날 처리).
- **조직 쓰기의 잠금 순서: 직무(`position`, id 오름차순) → 배정 행 → 직원 → 계정.** `confirmHandover`·`saveHandoverDraft`·`assignHolder`는 `lockPosition`으로 시작하고, `resignEmployee`도 그 직원의 열린 배정·"후임으로 적힌 작성 중 인계"의 직무를 먼저 잠근 뒤(`positionsTouchedByResignation`) 직원·계정을 잠근다(잠근 뒤 대상이 늘었으면 `UserError`로 다시 시도하게 한다). 순서를 바꾸면 인계 확정과 퇴사 처리가 서로 교착(40P01)한다. `tests/integration/duties.test.ts`가 `tests/helpers/locks.ts`(`holdLock` 세 번째 커넥션 + `waitForLockWaiters`가 `pg_stat_activity`로 대기 확인)로 두 순서를 강제로 엇갈리게 해 확인한다. 잠금 순서 테스트는 이 도우미로 쓴다.
- 인계 확정은 화면이 연 시점의 배정 행 버전(`assignmentVersion` = `position_assignment.updated_at` epoch ms, `getPositionDetail`의 `version`)을 함께 보낸다. 그 사이 인계 메모·후임이 바뀌었으면 `confirmHandover`가 거부하고 새로 고치게 한다(옛 메모로 확정되지 않게). 시계가 멈춘 E2E 에서도 버전이 바뀌도록 `saveHandoverDraft`·`cancelHandoverDraft`는 `nextRowVersion`으로 `updated_at`을 항상 앞으로 민다.
- **퇴사 복구·재입사**: `reinstateEmployee`(액션 `reinstateEmployeeAction`, `master.edit`)가 재직 상태만 되돌린다(`resigned_on`을 지움). 끝난 배정은 되살리지 않고(`/duties`에서 다시 지정), 계정은 꺼진 채로 둔다. 계정 재활성은 기존 `updateAccountAction`(`user.manage`)으로 하고, 재직으로 돌아온 뒤에만 된다.
- 매뉴얼 개정은 `manual` 행을 잠그고 `version_no = 최대 + 1`을 쌓는다. 내용이 같으면 버전을 늘리지 않는다. 삭제는 없고 보관(`is_active=false`)만 있다. 업무분장 항목도 사용 중지만 한다.
- drizzle 주의(실제로 겪음): 조인 없는 `select`에서는 `sql` 조각 안에 끼운 컬럼 객체가 테이블 이름 없이(`"id"`) 찍힌다. 상관 서브쿼리에서 바깥 테이블의 컬럼을 가리키려면 컬럼 객체 대신 이름을 직접 쓴다(`modules/work/queries.ts`의 `currentVersionNo`).
- 격자 안에 표를 넣을 때는 `grid grid-cols-1 …`로 시작한다(`grid-cols-1`이 `minmax(0, 1fr)`이라 표의 최소 폭이 칸을 밀어내지 않는다. `grid`만 쓰면 390 폭에서 페이지가 넘친다).

### 일일업무·현황판 (M3에서 정함. `src/modules/work/task-*.ts`, `src/modules/notification/`, `src/modules/dashboard/`)

- **업무의 날짜는 `due_on` 하나다.** 모든 업무에 `due_on`을 넣는다(직접 추가·지시는 비우면 오늘, 정기업무는 `period_date`). 이월(지연) = `status = 'todo'`이고 `due_on < 오늘`. "오늘 대상"(완료율의 분모) = `due_on = 오늘` 또는 (`due_on < 오늘`이고, 아직 미완료이거나 오늘(서울) 완료한 것). 미래 날짜 업무는 /today 의 "예정"에만 나오고 현황판 집계에 넣지 않는다. 사용 중지된 직무의 업무는 집계에서 뺀다.
- **누구의 업무인가**는 저장하지 않고 조회 때 `listResponsibleByPosition(asOf)`(직무 → 책임자, 공석이면 부서장 → 대표)로 정한다. 화면 한 번에 이 지도를 한 번만 읽어 넘긴다. 처리 권한(service `canHandlePosition`): 대표·시스템 관리자, 그 부서의 부서장, 그 직무의 책임자.
- **`ensureDailyJobs(db, today, now)`** (`task-service.ts`): `app_setting.daily_jobs_through`가 오늘 이상이면 바로 끝난다. 아니면 트랜잭션에서 `pg_advisory_xact_lock` → 표식 재확인 → (표식+1 ~ 오늘, 첫 실행은 템플릿 시작일부터)의 정기업무를 `onConflictDoNothing`(부분 유니크 `recurring_template_id, period_date`)으로 넣고 표식을 올린다. 호출은 `runDailyJobs()`(`work/daily-jobs.ts`, 요청당 1회, 실패해도 화면은 뜬다)로 하고, 사무 레이아웃과 `/today`·`/tasks`·`/dashboard` 페이지가 부른다. **레이아웃은 클라이언트 이동 때 다시 실행되지 않으므로** 날짜에 기대는 페이지는 직접 부른다. 이후 마일스톤의 "하루 1회" 작업도 이 함수 안(같은 잠금·표식)에 더한다.
- 정기업무 규칙은 `work/recurrence.ts`(순수 함수, 클라이언트도 import 하므로 `lib/clock` 대신 `lib/dates`를 쓴다): 매월 N일인데 그 달에 N일이 없으면 말일. 템플릿 시작일은 오늘 이후만 받는다(과거분을 소급해 만들지 않는다). 저장·재사용 즉시 오늘 몫을 만들고, 사용 중지 기간의 몫은 되살리지 않는다. 템플릿 관리는 직무 상세의 `?tab=recurring`(task.assign + 자기 부서).
- 삭제·조회 범위: 정기업무로 생긴 업무는 지울 수 없다. 업무지시로 생긴 업무는 지시자와 대표·시스템 관리자만 지운다. 직원은 `/tasks`에서 자기가 책임지는 직무의 업무만 본다(부서장은 자기 부서, 대표·관리자는 전체). 현황판의 직원 줄을 누르면 그 사람의 전체 업무 목록으로 간다.
- **알림**: 사건형만 저장한다(종은 15초 자동 갱신 대상이 아니다. 화면을 옮기거나 새로 고칠 때, `/dashboard`의 자동 갱신 때 바뀐다). 쓰기는 `notification/service.ts`의 `notify(tx, …)` 하나(업무지시 `task_directive`, 인수인계 확정 `handover`). 종(`NotificationBell`)은 사무 레이아웃이 `OfficeShell`의 `bell` 로 넘긴다. 조건형 경고는 저장하지 않고 `dashboard/attention.ts`의 `ATTENTION_SOURCES`에 출처 함수를 더한다.
- **현황판 패널**: `dashboard/panels/<이름>.tsx` 파일 1개 = 패널 1개, `dashboard/registry.ts`의 `DASHBOARD_PANELS`에 한 줄. `zone: "top"`은 "주의 필요"와 숫자뿐이다(390 첫 화면). 범위는 `scopeFor(user)`(대표·관리자 = 전체, 부서장 = 자기 부서, 직원 = 본인)이고 패널·출처가 `ctx.scope`를 스스로 지킨다. 여러 패널이 쓰는 조회는 `dashboard/loaders.ts`(React `cache`)로 요청당 한 번만.
- E2E: 날짜를 건너뛰는 스펙이 표식(`daily_jobs_through`)을 앞당겨 둘 수 있으므로 업무 E2E 는 절대 건수가 아니라 자기가 만든 데이터의 전후 차이를 본다.

### 첨부 파일 (M1에서 정함. `lib/storage.ts`, `lib/file-types.ts`, `/api/files/[...key]`)
- 파일은 디스크의 `<저장소 루트>/<storage_key>`, 메타는 `attachment` 행이다. 저장소 루트는 `STORAGE_DIR` 환경변수, 없으면 `./storage/<DB 이름>`(예: `storage/oneflow_dev`, `storage/oneflow_e2e_a`). 파일이 DB 행과 짝이라 DB 마다 폴더를 나눈다(갈래·개발·E2E 가 서로의 파일을 건드리지 않는다). 파일을 검사하는 통합 테스트는 `process.env.STORAGE_DIR`을 자기 임시 폴더로 바꾼다(`tests/integration/company.test.ts`). 시연 시드(`seedDemoCompany`)가 올리는 [샘플] 로고·제품 사진은 그 DB 의 저장소 폴더에 쌓인다: DB 를 비워도 파일은 남으므로 `storage/oneflow_test*`·`storage/oneflow_e2e*`에는 실행할 때마다 작은 PNG 2개가 늘어난다(지워도 된다). DB 를 백업·복구할 때는 같은 이름의 저장소 폴더도 함께 다룬다(`pnpm db:backup`은 파일을 담지 않는다).
- `storage_key`는 서버가 만든다(`<폴더>/<uuid>.<확장자>`). 올린 파일 이름은 `attachment.file_name`에만 남고 경로에 쓰지 않는다. 형식은 파일 앞머리(매직 바이트)로 판별하고(`sniffFileType`) PNG·JPG·PDF 만 받는다. 브라우저가 보낸 형식·확장자는 믿지 않는다.
- 쓰기: service 에서 `replaceAttachment(tx, { actor, owner: { ownerTable, ownerId, kind }, folder, file, allowed })`(같은 owner·kind 의 이전 행을 지우고 새 행을 넣는다. 감사 기록 포함)와 `deleteAttachments(tx, …)`. 둘 다 지워야 할 파일 키를 돌려주고, 액션이 트랜잭션 커밋 뒤 `removeFiles(keys)`를 부른다(파일 삭제 실패는 업무 실패가 아니다). `attachment`에는 FK 가 없으므로 주인 행을 지우는 service 가 `deleteAttachments`도 함께 부른다(`deleteCompanyRecord`). 올리기 액션은 `runUpload((written) => withTx((tx) => …service(tx, { …, written })))`로 감싼다: `replaceAttachment`가 파일을 쓰기 전에 키를 `written`에 적고, 트랜잭션이 실패하면 `runUpload`가 그 파일을 지운다(주인 없는 파일이 남지 않는다). 같은 owner·kind 의 동시 올리기는 `pg_advisory_xact_lock(hashtext('attachment:<table>:<kind>'), ownerId)`(2키 형식)로 직렬화한다(행이 둘 남지 않는다).
- 읽기: `/api/files/<storage_key>`(`fileUrl(key)`). 순서는 로그인(401) → attachment 행(404) → `ATTACHMENT_VIEW_PERMISSION[owner_table]` 권한(403) → 파일(404). 새 모듈이 첨부를 쓰면 `ATTACHMENT_VIEW_PERMISSION`에 `owner_table: 권한` 한 줄을 더한다. 등록되지 않은 owner_table 의 첨부는 대표에게도 주지 않는다. 모든 응답에 `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; sandbox`와 `X-Content-Type-Options: nosniff`가 붙고, **PDF 는 `attachment`(내려받기), 그림만 `inline`** 이다(올린 PDF 안의 스크립트가 우리 출처에서 열리지 않게). 우리가 만든 회사소개서(`/api/company/profile.pdf`)는 그대로 inline 이다.
- 클라이언트 컴포넌트는 `lib/storage.ts`(node:fs 사용)를 import 하지 않고 `lib/file-types.ts`(`FILE_TYPES`, `IMAGE_MIMES`, `MAX_UPLOAD_BYTES`, `fileUrl`)만 쓴다. 올리기 UI 는 `modules/company/components/company-parts.tsx`의 `<FileUpload>`.

### 회사정보·회사소개서 (M1)
- `/company`는 탭 9개(`?tab=`): 기본현황 · 연혁 · 인증 · 특허·상표 · 전시회 · 수출 실적 · 제품 · 주요 거래처 · 회사소개서. 조회 `company.view`, 저장·삭제·파일 올리기 `company.edit`.
- 연혁·인증·특허·전시회·수출 실적은 이력성 자료라 **삭제를 허용한다**(`deleteCompanyRecord`, 감사 로그의 `before`에 지운 행). 마스터(거래처·품목)의 "사용 중지"와 다르다.
- 제품·주요 거래처 탭은 조회 전용이다. 소개서 노출 여부·소개 문구는 `/master`의 품목·거래처에서 정하고, `/company`에서는 제품 사진만 올린다(품목 행은 고치지 않는다).
- 인증 유효 상태는 `certExpiry(expiresOn, asOf)`(`modules/company/queries.ts`): 만료일 없음 `none` / 남은 일수 > 60 `valid` / 0~60 `expiring`(당일 포함) / 지남 `expired`. 임박 기준 60일은 `CERT_EXPIRING_DAYS` 상수다(설정 화면 없음). 현황판 "주의 필요"에 붙일 때는 `listCertificationsNeedingAttention(asOf)`를 쓴다.
- 회사소개서: `getBrochureData({ asOf, canViewAmount })`(`modules/company/brochure.ts`, 순수 데이터 + 표시용 글자) → `loadBrochureImages(data)`(저장소에서 그림 바이트) → `renderCompanyProfilePdf(data, images)`(`src/pdf/CompanyProfile.tsx`). 담는 것: 행마다 "소개서 노출"이 켜진 것, 품목·거래처는 사용 중인 것, 인증은 `asOf`에 만료되지 않은 것. 내용 없는 구역은 제목까지 생략한다. 수출 실적의 금액은 `view_amount` 권한자의 PDF 에만 들어간다(같은 주소라도 보는 사람에 따라 금액 열이 있거나 없다). **조직 및 부서별 담당자** 구역은 입력이 따로 없고 `getOrgChart()`의 현재 배정에서 온다(부서·직무·부서장 표시·이름·직위. 공석·사용 중지 직무는 빼고, 직원 전화·이메일은 넣지 않는다). `app_setting.brochure_include_org`(`getBrochureIncludeOrg`, 기본 포함)로 끈다 — 회사소개서 탭의 "구성 저장"(`saveBrochureOptionsAction`, `company.edit`, 감사 기록). PPT 내보내기는 없다(docs/plan.md 가 뒤로 미뤘다).
- 연혁의 시기는 한 칸에 `2020` / `2020-03` / `2020-03-15`로 받아 `event_date`(그 해·달의 1일) + `date_precision`으로 저장한다(`parseHistoryPeriod` / `formatHistoryPeriod`).
- 기본현황 저장은 회사명(`app_setting.company_name`)과 `company_profile` 싱글턴을 한 트랜잭션에서 고치고, 회사명이 셸에도 나오므로 `revalidatePath("/", "layout")`을 부른다.

### 재고 원장 (M4에서 정함. `src/modules/inventory/`)

- **원장에 쓰는 길은 `service.ts`의 `postMovement(tx, { actor, lines, movedAt, reservedByOthers? })` 하나다.** `tests/unit/ledger-single-writer.test.ts`가 `src/`·`scripts/` 전체에서 `stockLedger` INSERT/UPDATE/DELETE 와 raw SQL 을 찾아 `service.ts` 밖에 있으면 실패한다. 입고·투입·출고·반품을 만드는 마일스톤(M6·M8·M9·M11)은 자기 service 에서 `postMovement`를 부른다.
- 순서: 줄 검증(이동 유형별 부호·사유·원천 문서) → **품목 행을 id 오름차순으로 `SELECT … FOR UPDATE`**(`lockItems(tx, ids)`) → 새 문장으로 원천 문서 재전송 조회 → LOT·창고 확인 → (LOT, 창고) 잔고 합계 + 예약 확인 → 음수면 `UserError` → INSERT → audit 1건. 같은 원천 문서 `(move_type, ref_table, ref_id)`가 다시 오면 새 줄을 쓰지 않고 기존 줄을 `replayed: true`로 돌려준다(유니크 위반을 catch 하지 않고 잠금 뒤 조회로 판정한다).
- **같은 트랜잭션에서 LOT 을 만들고 원장에 쓰려면 LOT INSERT 전에 관련 품목을 모두 `lockItems`로 잠근다.** lot → item FK 가 잡는 `FOR KEY SHARE`가 뒤늦은 `FOR UPDATE`와 만나면 교착한다(`receiveStock`이 그렇게 한다). 할당(M9)·예약을 쓰는 쪽도 같은 품목 잠금 아래에서 쓴다.
- `postMovement`는 잔고만 본다. LOT 상태(보류·부적합)·만료로 출고를 막는 것은 고르는 쪽(`listFefoCandidates`·`allocateFefo`)의 일이다. 폐기·조정은 보류·만료 LOT 에도 해야 하기 때문이다. `changeLotStatus`는 `lockItems`(품목) → LOT 순서로 잠근 뒤 바꾼다(품목 잠금 아래에서 후보를 고르는 할당과 직렬화. 반대 순서로 잠그지 않는다).
- 예약 훅: `reservation.ts`의 `ReservationReader = (db, { itemId, lotId, warehouseId, excludeRefs }) => Promise<수량 문자열>`. 기본은 0. M9 가 `setReservationReader(…)`로 한 번 등록한다(자기 문서의 할당은 `excludeRefs`로 빼고 답한다). 테스트는 `postMovement`·`allocateFefo`의 `reservedByOthers` 인자로 주입한다.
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

**M1~M4 스키마 요약** (정본은 `src/db/schema/*.ts`의 주석과 `tests/integration/schema-constraints.test.ts`. enum은 모두 `text + CHECK`이고 값 목록은 스키마 파일의 `as const` 배열로 내보낸다)
- `master.ts` 보강: `position_assignment.assignment_role`(`primary`|`backup`, 기본 primary), `handover_to_employee_id`(인계 작성 단계에서 정한 후임, 확정 전). `handover_drafted_at`(인계 작성 시각. 통합 때 0003 으로 추가). 인계 2상태 = 작성(현재 담당자 행에 `handover_drafted_at` + 선택으로 `handover_note`·`handover_to_employee_id`) → 확정(그 행의 `ended_on`을 채우고 후임이 있으면 새 primary 행 생성. 메모는 전임자 행에만 남고 새 행에는 적지 않는다). 인수 확인은 새 행의 `handover_confirmed_at`. 품목의 소개서 사진은 컬럼이 아니라 `attachment`(`owner_table='item'`, `kind='brochure_photo'`).
- `company.ts`: 회사명은 `company_profile`에 없다. 원본은 `app_setting.company_name`(`getCompanyName`/`setSetting`) 하나다. `company_profile`은 `id = 1` 싱글턴(영문명·사업자번호·대표자·설립일·주소·연락처·업종·사업 소개·비전). 로고는 `attachment`(`owner_table='company_profile'`, `owner_id=1`, `kind='logo'`), 인증서 사본은 `owner_table='certification'`, `kind='certificate'`. 연혁·인증·특허·전시회·수출 실적은 행마다 `show_in_brochure`.
- `work.ts`: `task.status`는 `todo`|`done` 둘뿐이다(취소 상태 없음. 잘못 만든 업무는 삭제하고 감사 로그를 남긴다). 완료 = `status='done'` + `done_at`(+`done_by_employee_id`), 되돌리면 셋 다 비운다. `source`는 `manual`(직접 추가)|`directive`(업무지시, `directive_group` uuid 필수)|`recurring`(템플릿, `recurring_template_id`+`period_date` 필수, 둘의 부분 유니크로 멱등). 지연은 저장하지 않는다(`todo`이면서 `due_on < asOf`). 정기업무 `weekday`는 `lib/clock`의 `dayOfWeek`와 같은 0=일…6=토, `month_day`가 그 달에 없으면 말일, `skip_weekends`가 true인 매일 업무는 토·일을 건너뛴다. 매뉴얼은 직무 또는 부서 중 정확히 하나에 붙고 현재 본문은 `version_no`가 가장 큰 `manual_version`. `period_plan.period_start`는 주간이면 그 주 월요일, 월간이면 그 달 1일.
- `inventory.ts`: `stock_ledger.qty`의 부호는 DB가 0만 막고 이동 유형별 부호는 `postMovement`가 검사한다(입고 +: `opening`·`purchase_receipt`·`production_receipt`·`sales_return`·`transfer_in`, 출고 −: `production_issue`·`shipment_issue`·`transfer_out`·`scrap`, 양쪽: `adjust`). 원천 문서가 없는 이동(기초재고·조정·폐기·창고 이동)은 `ref_table`·`ref_id`를 둘 다 비운다. `(lot_id, item_id)` 복합 FK로 원장의 품목과 LOT의 품목이 어긋날 수 없다. `lot.label_barcode`는 숫자만·전체 유니크이고 nullable이다(LOT을 넣은 뒤 id로 만들어 채우는 방식을 허용하려는 것. 품목 바코드 `item_barcode.barcode`와 겹치지 않게 만드는 규칙은 스캔 파서와 함께 M4가 정한다). `lot.manufactured_on`·`expires_on`도 nullable(모르는 구매품). `bom`은 품목당 `is_active` 1개, `base_qty` 기준 소요량을 `bom_line.qty`에 적는다. `pad_request.result`는 처리 끝에 같은 트랜잭션에서 채운다. (LOT, 창고) 잔고가 음수가 되는 INSERT 는 `drizzle/0004_stock_ledger_non_negative.sql`의 AFTER INSERT 트리거 `stock_ledger_non_negative_balance`가 막는다(`postMovement`를 거치지 않은 raw INSERT 에 대한 마지막 방어선. 같은 (LOT, 창고)에 동시에 들어오는 raw INSERT 끼리의 경합까지는 막지 못한다 — 그것은 `postMovement`의 품목 잠금이 맡는다. `schema-constraints.test.ts`).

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
- 사용자 결정 대기: ① 회사소개서 PPT 내보내기는 만들지 않았다(PDF 만). ② 소개서의 "조직 및 부서별 담당자"는 기본 포함·설정으로 끄기이고 직원 연락처는 넣지 않는다 — 넣을 범위(연락처 포함 여부, 부서 대표 번호)는 정해지지 않았다. ③ 퇴사 예정일을 미리 넣는 기능은 없다(퇴사일 ≤ 오늘). ④ 시연 시드에는 수출 실적·날짜 있는 연혁이 없다(`export_record.year`가 필수인데 시드에 연도처럼 사실로 보이는 값을 넣지 않는 규칙 때문). ⑤ 올린 PDF(인증서 사본)는 브라우저 안에서 열리지 않고 내려받아진다.
- 로컬 운영 중에는 같은 와이파이 안에서만 접속된다. 대표의 회사 밖 스마트폰 접속은 배포 이후
- LAN은 HTTP라 카메라 스캔 불가, 세션 쿠키 평문. 실사용 전 HTTPS 필요
- 현장 단말 계정(role=floor, 세션 90일)은 화면에서 비활성화·세션 끊기·비밀번호 재설정을 할 수 없다. 태블릿을 잃어버렸을 때의 절차(SQL)는 `docs/devices.md`의 "단말 분실·도난 시". 화면 기능(`user.manage` 전용 단말 관리)은 패드를 실사용하는 M7 전에 만든다
- `session.acting_started_at`은 이름과 달리 "작업자의 마지막 조작 시각"으로 쓴다(PIN 확인 때와 조작 때마다 갱신, 만료 = 이 값 + 10분). 컬럼 이름을 바꾸려면 마이그레이션이 필요해 M0에서는 주석(`org/floor-auth.ts`)으로만 남겼다
- 패드 무조작 잠금의 브라우저 타이머는 E2E가 가짜 시계(`page.clock`)로 확인한다. 실제 10분 경과와 태블릿의 화면 꺼짐·절전 뒤 동작은 실기기 확인 목록에 있다
- 해외법인·해외사업장 통합, 상업송장·포장명세서, 택배사 조회 연동, 오프라인 입력 큐는 범위 밖
- M1~M4 통합 시점에 남은 것(기능은 동작하고, 아래는 만들지 않았거나 확인하지 못한 부분이다)
  - 회사소개서: 실제 브라우저의 `<iframe>` PDF 미리보기는 사람이 확인해야 한다(headless 는 빈 칸). 표 머리글은 쪽을 넘어갈 때 반복되지 않는다. `pnpm db:backup`은 `storage/` 파일을 담지 않는다. `/company`에는 `loading.tsx`가 없다(탭 이동은 `/master`와 같다)
  - 조직·직무: 부담당(`backup`)은 조회·표시만 하고 지정 화면이 없다. 부서장 직무의 담당자 변경은 항상 `user.manage`(대표·시스템 관리자)가 한다. 퇴사 처리는 열린 배정을 그대로 닫아 직무를 공석으로 만든다(인수인계 유도는 화면 안내). 부서장 직무 인계의 역할 선택·공석 직무 담당자 지정·인계 작성 취소·직무와 업무분장 편집의 화면 흐름은 E2E 가 없고 service 통합 테스트로만 고정돼 있다
  - 일일업무: 시드의 대표(S0001)는 직무가 없어 `/today`가 빈 상태이고 추가 폼이 나오지 않는다(대표가 자기 할 일을 적으려면 직무를 지정한다). `/tasks` 목록 보기는 최근 200건까지만 보여 준다(쪽 나누기 없음). 미래 기한 업무는 미리 완료해도 그 기한 날에야 집계에 들어간다. `listResponsiblePositions`는 직무마다 쿼리를 돈다(직무 수십 개 전제)
  - 재고: 라벨 출력 화면(`barcodeSvg`/`barcodePng`), 구매 입고 화면(`receiveStock`의 `purchase`), 패드 이동, 기준 일수(`inventory_expiry_warning_days`·`inventory_long_term_days`) 편집 화면은 아직 없다(M8). `withPadRequest`·`allocateFefo`·`explodeBom`·예약 훅은 이후 마일스톤이 쓸 라이브러리로 통합 테스트만 있다. 현황판 "주의 필요"에는 재고 부족·폐기 예정이 아직 붙지 않았다(M8, `ATTENTION_SOURCES`). 실제 스캐너 기기는 확인하지 못했다(E2E 는 키 입력 + Enter). 원장은 지울 수 없어 `inventory.desktop.spec.ts`가 E2E DB 의 반제품 1(SF-001)에 LOT 2개와 원장 3행을 남긴다
  - 자동 테스트가 없는 것: 15초 자동 갱신의 실제 동작, 각 화면의 `loading.tsx`·`error.tsx`
