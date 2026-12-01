import { z } from "zod";
import { PARTNER_REGIONS } from "@/db/schema";
import { checkbox, codeText, optionalEmail, optionalId, optionalText, requiredText } from "@/modules/master/validators";

export const partnerSchema = z
  .object({
    id: optionalId,
    code: codeText("거래처 코드를 입력해 주세요."),
    name: requiredText(100, "거래처명을 입력해 주세요."),
    region: z.enum(PARTNER_REGIONS, { error: "국내·해외 구분을 선택해 주세요." }),
    isCustomer: checkbox,
    isSupplier: checkbox,
    currency: z
      .string({ error: "통화를 입력해 주세요." })
      .trim()
      .toUpperCase()
      .regex(/^[A-Z]{3}$/, "통화는 영문 3자리 코드로 입력해 주세요(예: KRW, USD)."),
    country: optionalText(50),
    bizRegNo: optionalText(30),
    ceoName: optionalText(50),
    address: optionalText(200),
    contactName: optionalText(50),
    phone: optionalText(30),
    email: optionalEmail,
    showInBrochure: checkbox,
    note: optionalText(500),
  })
  .refine((v) => v.isCustomer || v.isSupplier, {
    path: ["isCustomer"],
    message: "매출처와 매입처 중 하나 이상을 선택해 주세요.",
  });
export type PartnerInput = z.infer<typeof partnerSchema>;
