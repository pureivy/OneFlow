-- 수기 SQL 마이그레이션(drizzle-kit generate --custom). 스키마 파일로 표현할 수 없는 것만 여기에 둔다.
-- sales_order_change(발주 변경·취소 이력)는 추가 전용이다. 행 단위 UPDATE·DELETE 를 거부한다.
-- TRUNCATE 는 막지 않는다(테스트 하네스의 truncateAllTables 가 쓴다. 앱 코드는 TRUNCATE 를 쓰지 않는다).
CREATE FUNCTION "sales_order_change_reject_change"() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'sales_order_change is append-only: % is not allowed', TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "sales_order_change_append_only"
BEFORE UPDATE OR DELETE ON "sales_order_change"
FOR EACH ROW EXECUTE FUNCTION "sales_order_change_reject_change"();
