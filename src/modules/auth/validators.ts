import { z } from "zod";

export const PASSWORD_MIN_LENGTH = 8;

export const loginSchema = z.object({
  loginId: z.string().trim().min(1, "사번을 입력해 주세요.").max(50),
  password: z.string().min(1, "비밀번호를 입력해 주세요.").max(200),
});

export const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1, "현재 비밀번호를 입력해 주세요.").max(200),
    newPassword: z
      .string()
      .min(PASSWORD_MIN_LENGTH, `새 비밀번호는 ${PASSWORD_MIN_LENGTH}자 이상이어야 합니다.`)
      .max(200),
    confirmPassword: z.string().max(200),
  })
  .refine((v) => v.newPassword === v.confirmPassword, {
    path: ["confirmPassword"],
    message: "새 비밀번호가 서로 다릅니다.",
  })
  .refine((v) => v.newPassword !== v.currentPassword, {
    path: ["newPassword"],
    message: "현재 비밀번호와 다른 비밀번호를 입력해 주세요.",
  });

export type LoginInput = z.infer<typeof loginSchema>;
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;
