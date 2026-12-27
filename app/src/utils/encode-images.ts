import type { AttachmentMetadata } from "@/attachments/types";
import { encodeAttachmentsForSend } from "@/attachments/service";

type ImageInput = AttachmentMetadata;

export async function encodeImages(
  images?: ImageInput[],
): Promise<{ data: string; mimeType: string }[] | undefined> {
  const encoded = await encodeAttachmentsForSend(images);
  if (images?.length && encoded?.length !== images.length) {
    throw new Error("Image unavailable. Edit the message and attach it again.");
  }
  return encoded;
}
