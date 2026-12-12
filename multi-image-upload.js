// multi-image-upload.js — collect several images for one segment, upload to R2,
// then hand the URLs to the worker in a single call.
const axios = require('axios');

const MIN_IMAGE_DURATION     = 1.5;   // keep in sync with worker.js
const MAX_IMAGES_PER_SEGMENT = 10;
const COLLECT_TIMEOUT_MS     = 15 * 60 * 1000;
const STATUS_DEBOUNCE_MS     = 1200;  // lets a whole album arrive first
const DOWNLOAD_CONCURRENCY   = 3;
const MAX_FILE_BYTES         = 20 * 1024 * 1024; // Bot API getFile limit
const ALLOWED_MIME = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

let deps = null;
const statusTimers = new Map(); // chatId -> timeout

function init(d) { deps = d; } // { userStates, getTelegramFileUrl, uploadFile, workerUrl, Markup }

function getCollecting(chatId) {
  const s = deps.userStates.get(chatId);
  const c = s && s.collectingImages;
  if (!c) return null;
  if (Date.now() - c.startedAt > COLLECT_TIMEOUT_MS) {
    delete s.collectingImages;
    return null;
  }
  return c;
}

function keyboard(c, withDone = true) {
  const { Markup } = deps;
  const rows = [];
  if (withDone && c.files.length > 0) {
    rows.push([Markup.button.callback(
      `✅ Done (${c.files.length})`, `multi_done_${c.jobId}_${c.segmentIndex}`
    )]);
  }
  rows.push([Markup.button.callback('❌ Cancel', `multi_cancel_${c.jobId}_${c.segmentIndex}`)]);
  return Markup.inlineKeyboard(rows);
}

async function upsertStatus(ctx, c, text, withDone = true) {
  const chatId = ctx.chat.id;
  const extra = keyboard(c, withDone);
  try {
    if (c.statusMessageId) {
      await ctx.telegram.editMessageText(chatId, c.statusMessageId, undefined, text, extra);
      return;
    }
  } catch (e) {
    if (String(e.description || e.message).includes('not modified')) return;
  }
  const m = await ctx.telegram.sendMessage(chatId, text, extra);
  c.statusMessageId = m.message_id;
}

function scheduleStatus(ctx) {
  const chatId = ctx.chat.id;
  clearTimeout(statusTimers.get(chatId));
  statusTimers.set(chatId, setTimeout(async () => {
    statusTimers.delete(chatId);
    const c = getCollecting(chatId);
    if (!c || c.finalizing) return;
    const n   = c.files.length;
    const per = c.remaining / Math.max(1, n);
    let text =
      `📸 ${n} image${n === 1 ? '' : 's'} received (max ${c.maxImages}).\n` +
      `⏱ Each will show for about ${per.toFixed(1)}s.\n\n` +
      `Send more, or tap Done.`;
    if (c.limitHit) text += `\n\n⚠️ Limit reached — extra images were ignored.`;
    try { await upsertStatus(ctx, c, text); } catch (e) {
      console.error('multi-image status error:', e.message);
    }
  }, STATUS_DEBOUNCE_MS));
}

async function start(ctx, jobId, segmentIndex) {
  const chatId = ctx.chat.id;
  let seg;
  try {
    const { data } = await axios.get(`${deps.workerUrl}/job-info/${jobId}`, { timeout: 15000 });
    seg = (data.job.segments || [])[segmentIndex];
  } catch (e) {
    return ctx.reply('❌ Could not load the segment. Please try again.');
  }
  if (!seg) return ctx.reply('❌ Segment not found.');
  if (seg.isReserved && seg.overlayReservedKey) {
    return ctx.reply('ℹ️ This segment uses a fixed overlay and takes a single background.');
  }

  const target    = seg.clipsTargetDuration || seg.duration || 5;
  const filled    = seg.clipsDurationFilled || 0;
  const remaining = Math.max(0, target - filled);
  if (remaining < 0.1) return ctx.reply('✅ This segment is already full.');

  const maxImages = Math.min(
    MAX_IMAGES_PER_SEGMENT,
    Math.max(1, Math.floor((remaining + 1e-6) / MIN_IMAGE_DURATION))
  );

  let s = deps.userStates.get(chatId);
  if (!s) { s = {}; deps.userStates.set(chatId, s); }
  // Only one upload mode at a time
  delete s.uploadingClipImage;
  delete s.uploadingSegmentImage;

  const c = {
    jobId, segmentIndex, remaining, maxImages,
    files: [], seen: new Set(),
    startedAt: Date.now(), statusMessageId: null,
    finalizing: false, limitHit: false
  };
  s.collectingImages = c;

  await upsertStatus(ctx, c,
    `🖼 Segment ${segmentIndex + 1}: send up to ${maxImages} images.\n\n` +
    `⏱ ${remaining.toFixed(1)}s to fill — I'll split it evenly across your images ` +
    `(≥${MIN_IMAGE_DURATION}s each).\n` +
    `Send them one by one or as an album. Tip: send as "File" to keep full quality.\n\n` +
    `Tap Done when you've sent them all.`,
    false
  );
}

function collect(ctx, c, file) {
  if (c.finalizing) {
    ctx.reply('⏳ Still uploading your images — please wait a moment.');
    return true;
  }
  if (c.seen.has(file.uniqueId)) return true;          // duplicate
  if (c.files.length >= c.maxImages) {
    c.limitHit = true;
    scheduleStatus(ctx);
    return true;
  }
  c.seen.add(file.uniqueId);
  c.files.push({ ...file, order: c.files.length, url: null });
  scheduleStatus(ctx);
  return true;
}

async function handlePhoto(ctx) {
  const c = getCollecting(ctx.chat.id);
  if (!c) return false;
  const p = ctx.message.photo[ctx.message.photo.length - 1];
  return collect(ctx, c, {
    fileId: p.file_id, uniqueId: p.file_unique_id, ext: 'jpg', mime: 'image/jpeg'
  });
}

async function handleDocument(ctx) {
  const c = getCollecting(ctx.chat.id);
  if (!c) return false;
  const d   = ctx.message.document;
  const ext = ALLOWED_MIME[d.mime_type];
  if (!ext) {
    await ctx.reply('⚠️ Only JPG, PNG or WebP images are supported. Send a photo, or tap Done / Cancel.');
    return true;
  }
  if (d.file_size && d.file_size > MAX_FILE_BYTES) {
    await ctx.reply('⚠️ That file is over 20 MB — please send a smaller one.');
    return true;
  }
  return collect(ctx, c, {
    fileId: d.file_id, uniqueId: d.file_unique_id, ext, mime: d.mime_type
  });
}

async function uploadOne(ctx, c, f) {
  const tg   = await ctx.telegram.getFile(f.fileId);
  const url  = await deps.getTelegramFileUrl(tg.file_path);
  const resp = await axios.get(url, {
    responseType: 'arraybuffer', timeout: 60000, maxContentLength: 25 * 1024 * 1024
  });
  const key = `jobs/${c.jobId}/clips/img-seg${c.segmentIndex}-${Date.now()}-${f.order}.${f.ext}`;
  f.url = await deps.uploadFile(key, Buffer.from(resp.data), f.mime);
}

async function finalize(ctx, jobId, segmentIndex) {
  const chatId = ctx.chat.id;
  const c = getCollecting(chatId);
  if (!c || String(c.jobId) !== String(jobId) || c.segmentIndex !== segmentIndex) {
    return ctx.answerCbQuery('This upload session has expired.', { show_alert: true });
  }
  if (c.finalizing) return ctx.answerCbQuery('Already uploading…');
  if (c.files.length === 0) {
    return ctx.answerCbQuery('Send at least one image first.', { show_alert: true });
  }

  c.finalizing = true;
  clearTimeout(statusTimers.get(chatId));
  statusTimers.delete(chatId);
  await ctx.answerCbQuery('Uploading…');
  await upsertStatus(ctx, c, `⏳ Uploading ${c.files.length} image(s)…`, false).catch(() => {});

  try {
    // Upload in small batches; already-uploaded files are skipped on retry
    const pending = c.files.filter(f => !f.url);
    let failed = 0;
    for (let i = 0; i < pending.length; i += DOWNLOAD_CONCURRENCY) {
      const results = await Promise.allSettled(
        pending.slice(i, i + DOWNLOAD_CONCURRENCY).map(f => uploadOne(ctx, c, f))
      );
      failed += results.filter(r => r.status === 'rejected').length;
    }
    if (failed > 0) throw new Error(`${failed} image(s) failed to upload`);

    // Preserve the order the user sent them in
    const imageUrls = c.files.map(f => f.url);
    const { data } = await axios.post(
      `${deps.workerUrl}/upload-clip-images`,
      { jobId: Number(jobId), segmentIndex, imageUrls, source: 'user_upload_multi' },
      { timeout: 60000 }
    );
    if (!data.success) throw new Error(data.error || 'Worker rejected the upload');

    const s = deps.userStates.get(chatId);
    if (s) delete s.collectingImages;

    const per = data.durations && data.durations.length
      ? (data.durations.reduce((a, b) => a + b, 0) / data.durations.length).toFixed(1)
      : '?';
    let msg =
      `✅ ${data.added} image${data.added === 1 ? '' : 's'} added to segment ${segmentIndex + 1} ` +
      `(~${per}s each).`;
    if (data.dropped > 0) {
      msg += `\n⚠️ ${data.dropped} extra image(s) ignored — each needs at least ${MIN_IMAGE_DURATION}s.`;
    }
    await ctx.telegram.editMessageText(chatId, c.statusMessageId, undefined, msg).catch(() => ctx.reply(msg));
    // The worker now advances on its own (next segment request / review)
  } catch (err) {
    console.error('multi-image finalize error:', err.message);
    c.finalizing = false;
    await upsertStatus(ctx, c,
      `❌ ${err.message}.\nTap Done to retry (already-uploaded images are kept), or Cancel.`
    ).catch(() => {});
  }
}

async function cancel(ctx) {
  const chatId = ctx.chat.id;
  clearTimeout(statusTimers.get(chatId));
  statusTimers.delete(chatId);
  const s = deps.userStates.get(chatId);
  if (s) delete s.collectingImages;
  await ctx.answerCbQuery('Cancelled').catch(() => {});
  await ctx.editMessageText('❌ Multi-image upload cancelled.').catch(() => {});
}

// Returns true if the callback was handled
async function handleCallback(ctx, data) {
  let m;
  if ((m = data.match(/^multi_images_(\d+)_(\d+)$/))) {
    await ctx.answerCbQuery().catch(() => {});
    await start(ctx, m[1], Number(m[2]));
    return true;
  }
  if ((m = data.match(/^multi_done_(\d+)_(\d+)$/))) {
    await finalize(ctx, m[1], Number(m[2]));
    return true;
  }
  if (/^multi_cancel_\d+_\d+$/.test(data)) {
    await cancel(ctx);
    return true;
  }
  return false;
}

function button(Markup, jobId, segmentIndex) {
  return [Markup.button.callback('🖼 Multiple images', `multi_images_${jobId}_${segmentIndex}`)];
}

module.exports = { init, handleCallback, handlePhoto, handleDocument, button };
