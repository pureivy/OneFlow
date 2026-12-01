# 현장 기기

## 현장 패드 (사용자 제공, 2026-12-01)

- 모델: 삼성 갤럭시 북 10.6 Wi-Fi (SM-W620NZKFKOO), 128GB, 2020-04-07 제조
- 라벨 사진에서 확인된 것은 위 항목뿐이다. 아래는 이 모델의 일반 사양으로 알고 있는 내용이며 실기기에서 확인이 필요하다.
  - 운영체제: Windows 10 (안드로이드 태블릿이 아님). 브라우저는 Edge 또는 Chrome
  - 화면: 10.6인치 1920×1280. Windows 배율 150%면 브라우저 폭은 약 1280×853(가로)
  - 성능: Core m3급, 메모리 4GB

## 설계에 주는 영향

- 현장 화면(`/floor`)의 E2E 기준 폭은 1280×853으로 한다. 1024 폭에서도 넘치지 않아야 한다(배율 설정이 다를 수 있음). Playwright 프로젝트 `floor-1280`이 이 폭이고, 현장 흐름 스펙(`*.tablet.spec.ts`)은 1024와 1280×853 두 폭에서 모두 돈다(`playwright.config.ts`).
- 메모리가 작으므로 현장 화면은 가볍게 유지한다(큰 목록은 페이지 단위, 무거운 차트 없음).
- 숫자 입력은 화면 자체 키패드를 쓰고 Windows 터치 키보드가 뜨지 않게 한다.
- USB·블루투스 바코드 스캐너(키보드 입력)를 그대로 쓸 수 있다. 한/영 상태에 영향받지 않도록 라벨 값은 숫자만 쓴다(정본 결정과 동일).
- Windows이므로 패드에 연결된 프린터로 브라우저 인쇄가 가능하다. 라벨 인쇄는 사무실 PC의 `/labels`가 기본이고, 패드 직접 인쇄는 프린터 기종 확인 후 정한다.

## 실기기 확인 목록 (시연 체크리스트에 포함)

- Windows 버전과 브라우저 종류·버전, 화면 배율
- 같은 와이파이에서 `http://<Mac 주소>:3000` 접속
- 스캐너 입력, 터치 버튼 크기, 화면 자동 꺼짐 설정
- 10분 동안 조작이 없을 때 작업자 선택 화면으로 돌아가는지, 화면이 꺼졌다 켜진 뒤에도 그런지

## 단말 분실·도난 시 (현장 단말 계정 세션 끊기)

현장 단말 계정(`PAD01` 등, role=floor)은 한 번 로그인하면 90일 동안 유지된다. M0에는 이 계정을 화면에서 끄는 기능이 없다(직원 계정과 달리 `/master`에 나오지 않는다). 태블릿을 잃어버리면 이 Mac에서 아래를 실행한다. 대상 DB는 운영 중인 `oneflow_dev`이고, `PAD01`은 잃어버린 단말의 로그인 ID로 바꾼다.

```sh
psql -d oneflow_dev -v ON_ERROR_STOP=1 <<'SQL'
begin;
-- 1) 그 단말의 로그인 세션을 모두 지운다(다음 요청부터 /login 으로 튕긴다).
delete from session where user_id = (select id from app_user where login_id = 'PAD01' and role = 'floor');
-- 2) 단말을 되찾을 때까지 계정을 꺼 둔다(비밀번호를 알아도 로그인되지 않는다).
update app_user set is_active = false, updated_at = now() where login_id = 'PAD01' and role = 'floor';
commit;
SQL
```

- 서버는 매 요청 세션과 `is_active`를 DB에서 확인하므로 실행 즉시 적용된다. 서버를 다시 띄울 필요가 없다.
- 다시 쓰려면 `update app_user set is_active = true, failed_login_count = 0, locked_until = null where login_id = 'PAD01' and role = 'floor';` 후 단말에서 다시 로그인한다.
- 작업자 PIN은 단말에 저장되지 않는다. 그래도 PIN이 노출됐다고 보면 `/master` 직원 탭에서 해당 작업자의 PIN을 새로 설정한다.
- 이 SQL은 감사 로그(`audit_log`)에 남지 않는다. 실행한 사람·시각·사유를 따로 적어 둔다. 화면 기능(계정 관리 권한자의 "단말 사용 중지 / 세션 모두 끊기")은 M7 전에 만든다.
