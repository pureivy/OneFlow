/**
 * 올릴 수 있는 파일 형식·크기(클라이언트 컴포넌트도 가져다 쓴다. 서버 전용 import 금지).
 * 저장·서빙은 lib/storage.ts.
 */
export const FILE_TYPES = {
  "image/png": { ext: "png", label: "PNG" },
  "image/jpeg": { ext: "jpg", label: "JPG" },
  "application/pdf": { ext: "pdf", label: "PDF" },
} as const;
export type FileMime = keyof typeof FILE_TYPES;

/** 회사소개서 PDF 에 넣을 수 있는 그림 형식(@react-pdf/renderer 가 읽는 것) */
export const IMAGE_MIMES: readonly FileMime[] = ["image/png", "image/jpeg"];

/**
 * 한 파일의 최대 크기(5MB). Server Action 의 요청 본문 한도(next.config.ts 의 experimental.serverActions.bodySizeLimit = 6mb,
 * multipart 머리글 포함)보다 작아야 한다. 한도를 바꾸려면 두 값을 함께 바꾼다.
 */
export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
/** 화면 문구에 쓰는 한도 표기 */
export const MAX_UPLOAD_LABEL = "5MB";
export const UPLOAD_TOO_LARGE_MESSAGE = `파일이 너무 큽니다. ${MAX_UPLOAD_LABEL} 이하의 파일을 올려 주세요.`;

/**
 * 이보다 큰 사진은 올리기 전에 브라우저에서 줄인다(회사소개서 PDF 가 요청마다 그림을 통째로 넣으므로 사진을 작게 유지한다).
 * 서버가 거부하는 한도는 아니다(줄이지 못한 사진은 MAX_UPLOAD_BYTES 안이면 그대로 올라간다).
 */
export const IMAGE_SHRINK_BYTES = 900 * 1024;

/** 첨부 파일의 서빙 주소(/api/files/[...key]) */
export function fileUrl(storageKey: string): string {
  return `/api/files/${storageKey}`;
}

/**
 * Content-Disposition 머리글 값. 머리글에는 ASCII 만 쓸 수 있으므로 한글 이름은 filename*(RFC 5987)로 준다.
 * encodeURIComponent 가 그대로 두는 ' ( ) * 도 퍼센트 인코딩한다.
 */
export function contentDisposition(kind: "inline" | "attachment", asciiName: string, fileName: string): string {
  const encoded = encodeURIComponent(fileName).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${kind}; filename="${asciiName}"; filename*=UTF-8''${encoded}`;
}
