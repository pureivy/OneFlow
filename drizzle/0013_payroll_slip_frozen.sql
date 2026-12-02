-- 수기 SQL 마이그레이션(drizzle-kit generate --custom). 스키마 파일로 표현할 수 없는 것만 여기에 둔다.
-- payroll_slip(급여 명세)은 "부모 급여 월이 draft 이고 줄의 revision 이 부모의 revision 과 같을 때"만 고치거나 지울 수 있다.
-- 그 밖의 줄(확정된 차수의 줄, 마감 해제 뒤에 남은 옛 차수의 줄)은 행 단위 UPDATE·DELETE 를 거부한다.
-- UPDATE 는 옮겨 갈 자리(NEW 의 run_id·revision)도 같은 조건으로 본다(초안 줄을 얼어 있는 차수로 옮기지 못한다).
-- 부모 행을 FOR SHARE 로 읽으므로, 확정(부모 행 UPDATE)이 커밋되지 않은 동안의 줄 변경은 기다렸다가 확정된 상태를 보고 거부된다.
-- INSERT 는 보지 않는다(확정된 차수에 줄을 더하지 않는 것은 service 가 지킨다).
-- TRUNCATE 는 막지 않는다(테스트 하네스의 truncateAllTables 가 쓴다. 앱 코드는 TRUNCATE 를 쓰지 않는다).
-- 보존 기간이 지난 자료의 파기는 docs/hr-setup.md 의 절차로 한다(이 트리거를 잠시 끄고 지운다).
CREATE FUNCTION "payroll_slip_reject_frozen_change"() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  run_status text;
  run_revision integer;
BEGIN
  SELECT "status", "revision" INTO run_status, run_revision
    FROM "payroll_run" WHERE "id" = OLD."run_id" FOR SHARE;
  IF NOT FOUND OR run_status <> 'draft' OR OLD."revision" <> run_revision THEN
    RAISE EXCEPTION 'payroll_slip is frozen: % is not allowed (run %, revision %)', TG_OP, OLD."run_id", OLD."revision"
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  IF NEW."run_id" IS DISTINCT FROM OLD."run_id" OR NEW."revision" IS DISTINCT FROM OLD."revision" THEN
    SELECT "status", "revision" INTO run_status, run_revision
      FROM "payroll_run" WHERE "id" = NEW."run_id" FOR SHARE;
    IF NOT FOUND OR run_status <> 'draft' OR NEW."revision" <> run_revision THEN
      RAISE EXCEPTION 'payroll_slip is frozen: % into run %, revision % is not allowed', TG_OP, NEW."run_id", NEW."revision"
        USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "payroll_slip_frozen"
BEFORE UPDATE OR DELETE ON "payroll_slip"
FOR EACH ROW EXECUTE FUNCTION "payroll_slip_reject_frozen_change"();
