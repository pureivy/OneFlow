import { describe, expect, it } from "vitest";
import { assertExactDatabase, assertSafeDatabaseUrl } from "@/lib/db-guard";
import {
  currentLane,
  InvalidLaneError,
  laneDatabaseName,
  laneDatabaseUrl,
  laneDistDir,
  laneE2ePort,
  LANES,
  laneTestResultsDir,
} from "@/lib/lane";

const TEST_URL = "postgres://gepa_office@localhost:5432/oneflow_test";
const E2E_URL = "postgres://gepa_office@localhost:5432/oneflow_e2e";

describe("병렬 작업 갈래(OF_LANE)", () => {
  it("OF_LANE 이 없거나 비어 있으면 갈래 없음", () => {
    expect(currentLane({})).toBeNull();
    expect(currentLane({ OF_LANE: "" })).toBeNull();
  });

  it("a·b·c 만 받는다. 그 밖의 값은 공용 DB 로 떨어지지 않고 오류로 멈춘다", () => {
    for (const lane of LANES) expect(currentLane({ OF_LANE: lane })).toBe(lane);
    for (const bad of ["A", "d", "ab", " a", "1", "test", "a;drop"]) {
      expect(() => currentLane({ OF_LANE: bad }), bad).toThrow(InvalidLaneError);
    }
  });

  it("갈래가 없으면 기존 값 그대로다", () => {
    expect(laneDatabaseUrl(TEST_URL, null)).toBe(TEST_URL);
    expect(laneDatabaseName("oneflow_test", null)).toBe("oneflow_test");
    expect(laneE2ePort(null)).toBe(3100);
    expect(laneDistDir(null)).toBe(".next");
    expect(laneTestResultsDir(null)).toBe("test-results");
  });

  it("갈래별 DB·포트·빌드 폴더·결과 폴더가 서로 겹치지 않고 공용 값과도 다르다", () => {
    const values = [null, ...LANES].map((lane) => ({
      test: laneDatabaseUrl(TEST_URL, lane),
      e2e: laneDatabaseUrl(E2E_URL, lane),
      port: laneE2ePort(lane),
      dist: laneDistDir(lane),
      results: laneTestResultsDir(lane),
    }));
    for (const key of ["test", "e2e", "port", "dist", "results"] as const) {
      expect(new Set(values.map((v) => v[key])).size, key).toBe(values.length);
    }
    expect(values.map((v) => v.port)).toEqual([3100, 3101, 3102, 3103]);
    expect(laneDatabaseUrl(TEST_URL, "a")).toBe("postgres://gepa_office@localhost:5432/oneflow_test_a");
    expect(laneDatabaseUrl(E2E_URL, "c")).toBe("postgres://gepa_office@localhost:5432/oneflow_e2e_c");
    expect(laneDistDir("b")).toBe(".next-e2e-b");
    expect(laneTestResultsDir("b")).toBe("test-results-b");
  });

  it("갈래 DB 도 가드(localhost + oneflow_ 접두, 이름 정확히 일치)를 그대로 통과한다", () => {
    for (const lane of LANES) {
      const url = laneDatabaseUrl(TEST_URL, lane);
      expect(assertSafeDatabaseUrl(url)).toEqual({ host: "localhost", database: `oneflow_test_${lane}` });
      expect(assertExactDatabase(url, laneDatabaseName("oneflow_test", lane)).database).toBe(`oneflow_test_${lane}`);
      // 갈래 DB 는 공용 DB 이름으로는 통과하지 못한다(반대도 마찬가지).
      expect(() => assertExactDatabase(url, "oneflow_test")).toThrow();
      expect(() => assertExactDatabase(TEST_URL, laneDatabaseName("oneflow_test", lane))).toThrow();
    }
  });

  it("계정·비밀번호·포트·쿼리 문자열은 바꾸지 않는다", () => {
    expect(laneDatabaseUrl("postgresql://user:p%40ss@127.0.0.1:6543/oneflow_e2e?sslmode=disable", "b")).toBe(
      "postgresql://user:p%40ss@127.0.0.1:6543/oneflow_e2e_b?sslmode=disable",
    );
  });
});
