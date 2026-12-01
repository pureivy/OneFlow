-- 수기 SQL 마이그레이션(drizzle-kit generate --custom). 스키마 파일로 표현할 수 없는 것만 여기에 둔다.
-- 두 번째 방어선: 원장에 행이 들어간 뒤 그 (LOT, 창고)의 잔고가 음수이면 거부한다.
-- 정상 경로(inventory/service.ts 의 postMovement)는 품목 잠금 아래에서 잔고·예약을 먼저 확인하므로 이 트리거에 걸리지 않는다.
-- 이 트리거는 postMovement 를 거치지 않은 INSERT(소스 검사 tests/unit/ledger-single-writer.test.ts 를 빠져나간 코드, 수작업 SQL)가
-- 음수 재고를 만드는 것을 막는다. 품목 잠금 없이 동시에 들어온 두 INSERT 는 서로를 보지 못하므로 그것까지 막지는 못한다.
-- AFTER ROW 트리거는 문장이 끝난 뒤 실행되므로, 한 문장에 담긴 여러 줄(창고 이동의 −/+)은 합쳐진 결과로 판정된다.
CREATE FUNCTION "stock_ledger_reject_negative_balance"() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  balance numeric;
BEGIN
  SELECT COALESCE(SUM("qty"), 0) INTO balance
    FROM "stock_ledger"
   WHERE "lot_id" = NEW."lot_id" AND "warehouse_id" = NEW."warehouse_id";
  IF balance < 0 THEN
    RAISE EXCEPTION 'stock_ledger_non_negative_balance: lot % warehouse % balance % would be negative', NEW."lot_id", NEW."warehouse_id", balance
      USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_ledger_non_negative_balance';
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "stock_ledger_non_negative_balance"
AFTER INSERT ON "stock_ledger"
FOR EACH ROW EXECUTE FUNCTION "stock_ledger_reject_negative_balance"();
