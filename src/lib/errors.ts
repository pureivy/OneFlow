/**
 * 사용자에게 그대로 보여 줄 업무 규칙 위반(예: "재고가 부족합니다").
 * service 에서 던지면 runAction 이 { ok: false, error } 로 바꾼다. 트랜잭션은 롤백된다.
 */
export class UserError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UserError";
  }
}
