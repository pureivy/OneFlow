# OneFlow — (주)알앤알코리아 통합관리 시스템

Next.js 16(App Router) + PostgreSQL + Drizzle. 계획은 `docs/plan.md`, 결정과 코드 규약은 `CLAUDE.md`.

## 처음 실행

필요: Node 24, pnpm 12, 로컬 PostgreSQL(localhost:5432).

```bash
pnpm install
cp .env.example .env.local      # SESSION_SECRET, SEED_PASSWORD, SEED_PIN 을 채운다
pnpm db:create                  # oneflow_dev / oneflow_test / oneflow_e2e 생성(없을 때만). 셋 다 없는 첫 실행은 안내에 따라 --allow-maintenance-db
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
| `pnpm db:generate` | 스키마 변경으로 SQL 마이그레이션 생성(`drizzle/`) |
| `pnpm db:migrate` | 마이그레이션 적용. `--target dev\|test\|e2e`(기본 dev) |
| `pnpm db:seed` / `pnpm db:seed:demo` | 기본 시드 / 시연 시드 |
| `pnpm db:reset` | DB를 비우고 마이그레이션 재적용(시드는 따로) |
| `pnpm db:backup` | `pg_dump`로 `backups/`에 백업 |

DB를 지우는 명령은 접속 호스트가 localhost이고 DB 이름이 `oneflow_`로 시작할 때만 실행된다.

## 알려진 한계

- 로컬 운영 중에는 같은 와이파이 안에서만 접속된다.
- LAN은 HTTP라 세션 쿠키가 평문으로 오간다. 실사용 전 HTTPS가 필요하다(`COOKIE_SECURE=true`).
