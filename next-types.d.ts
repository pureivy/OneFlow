/// <reference types="next" />
/// <reference types="next/image-types/global" />

// `pnpm typecheck`(tsconfig.typecheck.json) 가 next-env.d.ts 대신 읽는 고정 파일이다.
// next-env.d.ts 는 Next 가 빌드 폴더 경로를 넣어 다시 쓰는 파일이라, 병렬 작업 갈래의 E2E 빌드(.next-e2e-<갈래>)가
// 돌 때마다 내용이 바뀐다. 타입 검사는 그 파일에 기대지 않고 `.next/types` 를 직접 읽는다.
