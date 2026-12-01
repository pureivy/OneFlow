import localFont from "next/font/local";

/** Pretendard(SIL OFL) 가변 폰트 자체 호스팅. 원본: npm pretendard → assets/fonts/ */
export const pretendard = localFont({
  src: "../../assets/fonts/PretendardVariable.woff2",
  weight: "45 920",
  display: "swap",
  variable: "--font-pretendard",
});
