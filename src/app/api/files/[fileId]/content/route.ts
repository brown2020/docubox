import { NextRequest, NextResponse } from "next/server";
import { loadOwnedFileBytes } from "@/lib/api-access";
import { logger } from "@/lib/logger";
import {
  previewContentDisposition,
  previewContentType,
  sliceByteRange,
} from "@/lib/preview-content";
import { requireAuth, UnauthorizedError } from "@/lib/server-auth";

export const dynamic = "force-dynamic";

const CLIENT_ERROR_MESSAGES = new Set([
  "Invalid file",
  "Invalid file name",
  "Invalid storage path",
  "Invalid storage URL",
  "File URL is required for upload.",
  "The file appears to be empty. Please upload a valid file.",
]);

/** Firestore/Storage outages are server errors; only known bad requests or records are 4xx. */
function contentErrorStatus(error: unknown): number {
  const message = error instanceof Error ? error.message : "";
  if (message === "File not found") return 404;
  if (message.includes("too large")) return 413;
  return CLIENT_ERROR_MESSAGES.has(message) ? 400 : 500;
}

/**
 * Same-origin file bytes for the preview modal.
 * The browser must not fetch Firebase Storage directly: the bucket does not
 * send CORS headers for the preview origin. Ownership is the signed-in user's
 * Firestore file record, and the bytes come from that record's storage object.
 */
export async function GET(
  request: NextRequest,
  context: { params: Promise<{ fileId: string }> }
) {
  try {
    const { userId } = await requireAuth();
    const { fileId } = await context.params;
    const { file, buffer } = await loadOwnedFileBytes(userId, fileId);
    const bytes = new Uint8Array(buffer);
    const ranged = sliceByteRange(bytes, request.headers.get("range"));
    const headers = new Headers({
      "Content-Type": previewContentType(file.type, file.filename),
      "Content-Disposition": previewContentDisposition(file.filename),
      "Content-Length": String(ranged.body.byteLength),
      "Accept-Ranges": "bytes",
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "sandbox; default-src 'none'; script-src 'none'",
      ...(ranged.contentRange ? { "Content-Range": ranged.contentRange } : {}),
    });
    return new Response(ranged.body.slice(), { status: ranged.status, headers });
  } catch (error) {
    if (error instanceof UnauthorizedError) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const status = contentErrorStatus(error);
    logger.error("file-content", "Preview content request failed", { status });
    return NextResponse.json({ error: "Could not load file content." }, { status });
  }
}
