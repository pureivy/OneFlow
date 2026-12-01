import type { EmployeeStatus, ItemType, PartnerRegion, StorageCondition } from "@/db/schema";

/** 코드값 → 화면 용어. 폼의 선택지도 이 표에서 만든다. */
export const ITEM_TYPE_LABELS: Record<ItemType, string> = {
  raw: "원재료",
  sub: "부재료",
  packaging: "포장재",
  semi: "반제품",
  finished: "완제품",
};

export const STORAGE_CONDITION_LABELS: Record<StorageCondition, string> = {
  ambient: "상온",
  chilled: "냉장",
  frozen: "냉동",
};

export const PARTNER_REGION_LABELS: Record<PartnerRegion, string> = {
  domestic: "국내",
  overseas: "해외",
};

export const EMPLOYEE_STATUS_LABELS: Record<EmployeeStatus, string> = {
  active: "재직",
  on_leave: "휴직",
  resigned: "퇴사",
};
