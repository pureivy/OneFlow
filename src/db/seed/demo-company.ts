import { crc32, deflateSync } from "node:zlib";
import { asc, eq } from "drizzle-orm";
import { item } from "@/db/schema";
import type { Db } from "@/lib/db";
import { getAttachment } from "@/lib/storage";
import { BROCHURE_PHOTO_KIND, LOGO_OWNER } from "@/modules/company/queries";
import { setCompanyLogo, setItemBrochurePhoto } from "@/modules/company/service";

/**
 * 시연 시드 — M1 회사정보. 회사소개서에 그림이 들어가는 모습을 보이려고 [샘플] 로고와 제품 사진 1장을 올린다.
 * 그림은 여기서 만든 단색 띠무늬 PNG 다(실제 로고·제품 사진이 아니다). 파일은 저장소(lib/storage.ts)에 쓴다.
 * 멱등: 이미 첨부가 있으면 아무것도 하지 않는다(화면에서 올린 것을 덮지 않는다).
 */

function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body) >>> 0, body.length + 4);
  return out;
}

/** 두 색이 대각선 띠로 번갈아 나오는 PNG(8비트 RGB). */
export function makeSamplePng(width: number, height: number, colors: [[number, number, number], [number, number, number]]): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (width * 3 + 1);
    for (let x = 0; x < width; x += 1) {
      const color = colors[Math.floor((x + y) / 24) % 2];
      raw.set(color, rowStart + 1 + x * 3);
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

export async function seedDemoCompany(db: Db): Promise<void> {
  await db.transaction(async (tx) => {
    if (!(await getAttachment(LOGO_OWNER, tx))) {
      const data = makeSamplePng(240, 160, [[29, 78, 216], [219, 234, 254]]);
      await setCompanyLogo(tx, { actor: null, file: { name: "[샘플] 로고.png", data } });
    }
    const [product] = await tx
      .select({ id: item.id })
      .from(item)
      .where(eq(item.showInBrochure, true))
      .orderBy(asc(item.code))
      .limit(1);
    if (product && !(await getAttachment({ ownerTable: "item", ownerId: product.id, kind: BROCHURE_PHOTO_KIND }, tx))) {
      const data = makeSamplePng(480, 360, [[234, 179, 8], [254, 249, 195]]);
      await setItemBrochurePhoto(tx, { actor: null, file: { name: "[샘플] 제품 사진.png", data }, itemId: product.id });
    }
  });
}
