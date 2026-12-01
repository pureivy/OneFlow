// 단위 테스트는 DB 에 닿지 않는다. 실수로 getDb() 를 부르면 바로 실패하게 접속 정보를 지운다.
delete process.env.DATABASE_URL;
process.env.SESSION_SECRET = "unit-test-session-secret-0123456789";
