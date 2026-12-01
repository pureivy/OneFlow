import { describe, expect, it } from "vitest";
import { assertExactDatabase, assertSafeDatabaseUrl, UnsafeDatabaseError } from "@/lib/db-guard";

describe("assertSafeDatabaseUrl", () => {
  it.each([
    ["postgres://gepa_office@localhost:5432/oneflow_dev", "oneflow_dev"],
    ["postgres://gepa_office@localhost/oneflow_test", "oneflow_test"],
    ["postgresql://user:pw@127.0.0.1:5432/oneflow_e2e", "oneflow_e2e"],
    ["postgres://user@[::1]:5432/oneflow_dev", "oneflow_dev"],
    ["postgres://user@LOCALHOST:5432/oneflow_dev?sslmode=disable", "oneflow_dev"],
  ])("통과: %s", (url, database) => {
    expect(assertSafeDatabaseUrl(url).database).toBe(database);
  });

  it.each([
    ["빈 값", ""],
    ["공백", "   "],
    ["URL 아님", "oneflow_dev"],
    ["다른 프로토콜", "mysql://localhost/oneflow_dev"],
    ["밑줄 없는 이름", "postgres://u@localhost:5432/oneflow"],
    ["접두가 다른 이름", "postgres://u@localhost:5432/rnr_dev"],
    ["접두가 중간에 있는 이름", "postgres://u@localhost:5432/my_oneflow_dev"],
    ["유지보수 DB", "postgres://u@localhost:5432/postgres"],
    ["DB 이름 없음", "postgres://u@localhost:5432/"],
    ["대문자 이름", "postgres://u@localhost:5432/ONEFLOW_DEV"],
    ["이름에 특수문자", "postgres://u@localhost:5432/oneflow_dev%22%3Bdrop"],
    ["원격 호스트", "postgres://u@db.example.com:5432/oneflow_dev"],
    ["localhost 로 시작하는 원격 호스트", "postgres://u@localhost.example.com:5432/oneflow_dev"],
    ["사설 IP", "postgres://u@192.168.1.10:5432/oneflow_dev"],
    ["빈 호스트", "postgres:///oneflow_dev"],
    ["?host= 덮어쓰기", "postgres://u@localhost:5432/oneflow_dev?host=db.example.com"],
    ["?hostaddr= 덮어쓰기", "postgres://u@localhost:5432/oneflow_dev?hostaddr=10.0.0.1"],
    ["?dbname= 덮어쓰기", "postgres://u@localhost:5432/oneflow_dev?dbname=rnr_dev"],
    ["?HOST= 대문자 덮어쓰기", "postgres://u@localhost:5432/oneflow_dev?HOST=db.example.com"],
    ["?options= 덮어쓰기", "postgres://u@localhost:5432/oneflow_dev?options=-c%20x"],
  ])("거부: %s", (_name, url) => {
    expect(() => assertSafeDatabaseUrl(url)).toThrow(UnsafeDatabaseError);
  });

  it("undefined 와 null 을 거부한다", () => {
    expect(() => assertSafeDatabaseUrl(undefined)).toThrow(UnsafeDatabaseError);
    expect(() => assertSafeDatabaseUrl(null)).toThrow(UnsafeDatabaseError);
  });
});

describe("assertExactDatabase", () => {
  it("이름이 정확히 같을 때만 통과한다", () => {
    expect(assertExactDatabase("postgres://u@localhost/oneflow_test", "oneflow_test").database).toBe("oneflow_test");
    expect(() => assertExactDatabase("postgres://u@localhost/oneflow_dev", "oneflow_test")).toThrow(UnsafeDatabaseError);
    expect(() => assertExactDatabase("postgres://u@localhost/oneflow_test2", "oneflow_test")).toThrow(UnsafeDatabaseError);
  });
});
