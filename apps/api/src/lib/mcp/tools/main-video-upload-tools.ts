import { z } from "zod";
import { db } from "../../../db/index.js";
import { recordAudit } from "../../audit.js";
import { completeMainVideoUpload, startMainVideoUpload } from "../../posts/main-video-upload.js";
import { expectedUpdatedAtField, loadPostAnyState, postBlock, unwrapPost, uuidField } from "./write-support.js";
import { UNTRUSTED_DESCRIPTION_PREFIX as U, untrusted } from "./untrusted.js";
import { ToolError, defineTool, type McpToolContext, type McpToolDef } from "./types.js";

const ADDITIVE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const;
const OVERWRITES = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false } as const;

const postId = uuidField("post id from list_posts or get_post").describe("Post id (UUID) from list_posts or get_post.");

/** Ikkala vosita ham: `posts:write` (vosita ruxsati) + `media:upload` (shu yerda) va admin aktyor. */
function requireUploadScope(ctx: McpToolContext): void {
  if (!ctx.scopes.has("media:upload")) {
    throw new ToolError(
      "insufficient_scope",
      "This tool also requires the 'media:upload' permission, which was not granted to this connection.",
      "Ask the owner to reconnect the connector and approve the media upload permission.",
      { requiredScope: "media:upload", grantedScopes: [...ctx.scopes].sort() },
    );
  }
}

export const createMainVideoUploadTool = defineTool({
  name: "create_main_video_upload",
  title: "Start uploading the post's own MP4 as its main video",
  description:
    "Step 1 of 2 for putting the owner's OWN MP4 file (H.264 video, AAC or no audio, up to the server limit, 300 MB by default, up to 1 hour) on a post as its main video; it is then shown on the post page in place of the cover. " +
    "Returns a short-lived (30 min) presigned PUT URL for the storage bucket, the headers that URL requires, an upload_token and a ready curl command. The file bytes do NOT go through this tool or the API: you upload them yourself, for example `curl -T file.mp4 -H \"Content-Type: video/mp4\" \"<put_url>\"` (the declared size must equal the real file size exactly, and the Content-Type must be video/mp4). " +
    "Then call complete_main_video_upload with the upload_token to verify the file and attach it. Nothing is attached to the post by this call. Works only when the blog uses R2 storage. Needs posts:write AND media:upload, and the owner (admin) account. Counts toward the upload rate limit.",
  scope: "posts:write",
  limit: "upload",
  inputSchema: {
    id: postId,
    size_bytes: z.number().int().positive().describe("Exact size of the MP4 file in bytes (for example `stat -c %s file.mp4`)."),
  },
  annotations: ADDITIVE,
  kind: "write",
  async handler(args, ctx) {
    requireUploadScope(ctx);
    const started = await unwrapPost(await startMainVideoUpload(ctx.actor, args.id, args.size_bytes), args.id);
    // Chegara hisobi jurnaldan olinadi (`media.upload`): yuklash BOSHLANGANI ham hisoblanadi.
    await recordAudit(db, ctx.actor, { action: "media.upload", entityType: "post", entityId: args.id, summary: "Asosiy video yuklash boshlandi", meta: { bytes: args.size_bytes, kind: "main_video" } });
    const headerArgs = Object.entries(started.headers).map(([k, v]) => `-H "${k}: ${v}"`).join(" ");
    return {
      data: {
        ok: true,
        summary: `Upload started. PUT the file (exactly ${args.size_bytes} bytes) to put_url before ${started.expiresAt}, then call complete_main_video_upload.`,
        put_url: started.putUrl,
        headers: started.headers,
        upload_token: started.uploadToken,
        expires_at: started.expiresAt,
        max_bytes: started.maxBytes,
        curl: `curl -T file.mp4 ${headerArgs} "${started.putUrl}"`,
        next: "Run the curl command (replace file.mp4 with the real path), then call complete_main_video_upload with id, upload_token and the post's current expected_updated_at.",
      },
    };
  },
});

export const completeMainVideoUploadTool = defineTool({
  name: "complete_main_video_upload",
  title: "Finish uploading the post's own MP4 as its main video",
  description:
    U + "Step 2 of 2 (after create_main_video_upload and the PUT upload). The server checks the uploaded object (exact size, MP4 structure, H.264/AAC, 16-4096 px, at most 1 hour); if it is invalid the object is deleted and you get an error code. If it is valid it becomes the post's main video (replacing any previous main video), with the usual revision, audit log and site refresh like update_post. " +
    "expected_updated_at is REQUIRED (from your last read of the post); on a conflict nothing is written and the uploaded file stays so you can retry with a fresh token. Calling it again with the same upload_token is safe (it reports alreadyApplied). To remove the main video later use update_post with main_video_job_id=null. Needs posts:write AND media:upload, and the owner (admin) account.",
  scope: "posts:write",
  limit: "edit",
  inputSchema: {
    id: postId,
    upload_token: z.string().min(1).max(2048).describe("The upload_token returned by create_main_video_upload."),
    expected_updated_at: expectedUpdatedAtField,
  },
  annotations: OVERWRITES,
  kind: "write",
  async handler(args, ctx) {
    requireUploadScope(ctx);
    const post = await loadPostAnyState(args.id);
    if (!post || post.deletedAt) throw new ToolError("not_found", "No such post (or it is in the trash).", "Use list_posts to find a valid post id.");
    const result = await unwrapPost(await completeMainVideoUpload(ctx.actor, args.id, { uploadToken: args.upload_token, expectedUpdatedAt: args.expected_updated_at }), args.id);
    const fresh = await loadPostAnyState(args.id);
    if (!fresh) throw new ToolError("internal_error", "The post vanished after the change.");
    return {
      data: {
        ok: true,
        summary: result.alreadyApplied ? "This upload was already applied; nothing was changed." : "The video was verified and set as the post's main video. A replaced uploaded file is not kept in the history: it is deleted automatically after about 6-7 hours.",
        alreadyApplied: result.alreadyApplied,
        warnings: result.warnings,
        post: postBlock(fresh),
        ...untrusted(["post.title"]),
      },
    };
  },
});

export const MAIN_VIDEO_UPLOAD_TOOLS: McpToolDef[] = [createMainVideoUploadTool, completeMainVideoUploadTool] as unknown as McpToolDef[];
