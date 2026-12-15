// telegram-bot.js 
const { Telegraf, Markup } = require('telegraf');
require('dotenv').config();
const axios = require('axios');
const pool = require('./db');
const fs = require('fs');
const path = require('path');
const { uploadFile, deleteFile, getFileUrl } = require('./storage');
const { setupTrendBot, initTrendTables } = require('./trend-bot');

// Main bot — official API — handles ALL updates and file downloads
const bot = new Telegraf(process.env.BOT_TOKEN, {
  handlerTimeout: 9_000_000 // ~2.5 hours — prevents Telegraf from force-killing slow handlers
});

// Separate client — local API — ONLY for sending large files out
const { Telegram } = require('telegraf');
const localTelegram = process.env.LOCAL_BOT_API_URL
  ? new Telegram(process.env.BOT_TOKEN, {
      apiRoot: process.env.LOCAL_BOT_API_URL
    })
  : null;

console.log(localTelegram
  ? `📡 Large file sender: ${process.env.LOCAL_BOT_API_URL}`
  : `📡 Large file sender: api.telegram.org (no local API configured)`
);

const { getUserSession, setUserSession, createSessionIfNotExists } = require('./sessions');
const { initCreditsTable, setCredits, getCredits, useCredits, calculateCreditCost, areCreditsExpired } = require('./credits');

// ─────────────────────────────────────────────
// userStates must be defined BEFORE setupTrendBot
// because setupTrendBot captures the reference
// ─────────────────────────────────────────────
const userStates     = new Map();
const scriptTimeouts = new Map();
const SCRIPT_BUFFER_TIMEOUT = 15000;

// Now safe to call — userStates exists
const { handleTrendFlowText, showTrendingHome } = setupTrendBot(bot, userStates);

// Initialize trend tables on startup
initTrendTables().catch(err =>
  console.error('❌ Failed to init trend tables:', err.message)
);


function getTelegramFileUrl(filePath) {
  // Always official API for downloads — local server is send-only
  return `https://api.telegram.org/file/bot${process.env.BOT_TOKEN}/${filePath}`;
}
// ─────────────────────────────────────────────
// Voice definitions
// Friendly names → must match voiceMap keys
// in audio-robot.js exactly
// All voices use Fish Audio — no style instructions
// voice selection goes straight to media type
// ─────────────────────────────────────────────

const FEMALE_VOICES = ['Luna', 'Aria', 'Zoe', 'Calla', 'Erin', 'Kore', 'Lucy', 'Leda', 'Sally', 'Violet'];
const MALE_VOICES   = ['Rex', 'Dave', 'Marcus', 'Desmond', 'Puck', 'Finn'];

// All valid voice keys — must match voiceMap in audio-robot.js
const ALL_VOICES = [...FEMALE_VOICES, ...MALE_VOICES];

// ============================================
// 🎤 VOICE PAGES — paginated browser
// ============================================

const voicePages = [
  {
    title: '🎙️ Female Voices - Set 1',
    voices: ['Luna', 'Aria', 'Zoe', 'Calla', 'Erin'],
    page: 0,
  },
  {
    title: '🎙️ Female Voices - Set 2',
    voices: ['Kore', 'Lucy', 'Leda', 'Sally', 'Violet'],
    page: 1,
  },
  {
    title: '🎙️ Male Voices',
    voices: ['Rex', 'Dave', 'Marcus', 'Desmond', 'Puck', 'Finn'],
    page: 2,
  },
];

// Voice keyboard rows — 3 per row, auto-generated
const VOICE_KEYBOARD_ROWS = [];
for (let i = 0; i < ALL_VOICES.length; i += 3) {
  VOICE_KEYBOARD_ROWS.push(ALL_VOICES.slice(i, i + 3));
}

async function showVoicePage(ctx, pageNum = 0) {
  const page = voicePages[pageNum];

  const keyboard = [];

  // Voice sample buttons — 2 per row
  for (let i = 0; i < page.voices.length; i += 2) {
    const row = [];
    row.push({
      text: `🔊 ${page.voices[i]}`,
      callback_data: `voice_sample_${page.voices[i]}`
    });
    if (page.voices[i + 1]) {
      row.push({
        text: `🔊 ${page.voices[i + 1]}`,
        callback_data: `voice_sample_${page.voices[i + 1]}`
      });
    }
    keyboard.push(row);
  }

  // Navigation
  const navRow = [];
  if (pageNum > 0) {
    navRow.push({ text: '◀️ Previous', callback_data: `voice_page_${pageNum - 1}` });
  }
  navRow.push({ text: `${pageNum + 1}/${voicePages.length}`, callback_data: 'noop' });
  if (pageNum < voicePages.length - 1) {
    navRow.push({ text: 'Next ▶️', callback_data: `voice_page_${pageNum + 1}` });
  }
  keyboard.push(navRow);

  const messageText =
    `🎤 *${page.title}*\n\n` +
    `Tap any voice below to hear a sample.\n` +
    `All voices support custom style instructions ✨`;

  if (ctx.callbackQuery) {
    try {
      await ctx.editMessageText(messageText, {
        parse_mode: 'Markdown',
        reply_markup: { inline_keyboard: keyboard }
      });
    } catch (error) {
      await ctx.answerCbQuery();
    }
  } else {
    await ctx.reply(messageText, {
      parse_mode: 'Markdown',
      reply_markup: { inline_keyboard: keyboard }
    });
  }
}

// ============================================
// 🎬 CAPTION SELECTION - PAGINATED
// ============================================

const captionPages = [
  {
    title: 'Set 1',
    styles: ['Karaoke', 'Banger', 'Acid', 'Lovly', 'Marvel'],
    page: 0
  },
  {
    title: 'Set 2',
    styles: ['Marker', 'Neon Pulse', 'Beasty', 'Crazy', 'Safari'],
    page: 1
  },
  {
    title: 'Set 3',
    styles: ['Popline', 'Desert', 'Hook', 'Sky', 'Flamingo'],
    page: 2
  },
  {
    title: 'Set 4',
    styles: ['Deep Diver B&W', 'New', 'Catchy', 'From', 'Classic'],
    page: 3
  },
  {
    title: 'Set 5',
    styles: ['Classic Big', 'Old Money', 'Cinema', 'Midnight Serif', 'Aurora Ink'],
    page: 4
  }
];

async function showCaptionPage(ctx, pageNum = 0) {
  const page = captionPages[pageNum];

  const keyboard = [];

  for (let i = 0; i < page.styles.length; i += 2) {
    const row = [];
    row.push({
      text: `📹 ${page.styles[i]}`,
      callback_data: `caption_sample_${page.styles[i].replace(/\s+/g, '_')}`
    });
    if (page.styles[i + 1]) {
      row.push({
        text: `📹 ${page.styles[i + 1]}`,
        callback_data: `caption_sample_${page.styles[i + 1].replace(/\s+/g, '_')}`
      });
    }
    keyboard.push(row);
  }

  const navRow = [];
  if (pageNum > 0) {
    navRow.push({ text: '◀️ Previous', callback_data: `caption_page_${pageNum - 1}` });
  }
  navRow.push({ text: `${pageNum + 1}/${captionPages.length}`, callback_data: 'noop' });
  if (pageNum < captionPages.length - 1) {
    navRow.push({ text: 'Next ▶️', callback_data: `caption_page_${pageNum + 1}` });
  }
  keyboard.push(navRow);

  const messageText =
    `🎬 *Caption Styles - ${page.title}*\n\n` +
    `Tap any style below to see a sample:`;

  if (ctx.callbackQuery) {
    try {
      await ctx.editMessageText(messageText, {
        parse_mode: 'Markdown',
        reply_markup: { inline_keyboard: keyboard }
      });
    } catch (error) {
      await ctx.answerCbQuery();
    }
  } else {
    await ctx.reply(messageText, {
      parse_mode: 'Markdown',
      reply_markup: { inline_keyboard: keyboard }
    });
  }
}

// ============================================
// 📱 CALLBACK HANDLERS
// ============================================

bot.action(/^voice_page_(\d+)$/, async (ctx) => {
  const pageNum = parseInt(ctx.match[1]);
  await ctx.answerCbQuery();
  await showVoicePage(ctx, pageNum);
});

bot.action(/^voice_sample_(.+)$/, async (ctx) => {
  const voiceName = ctx.match[1];
  await ctx.answerCbQuery('🎵 Loading sample...');
  try {
    await ctx.replyWithAudio(
      { source: `./voice-samples/${voiceName}.mp3` },
      {
        caption:
          `🎤 *${voiceName}* voice sample\n\n` +
          `Like this voice? Select it from the keyboard below.`,
        parse_mode: 'Markdown'
      }
    );
  } catch (error) {
    console.error(`Error sending voice sample ${voiceName}:`, error);
    await ctx.reply(`⚠️ Could not load sample for ${voiceName}. Please try another.`);
  }
});

bot.action(/^caption_page_(\d+)$/, async (ctx) => {
  const pageNum = parseInt(ctx.match[1]);
  await ctx.answerCbQuery();
  await showCaptionPage(ctx, pageNum);
});

bot.action(/^caption_sample_(.+)$/, async (ctx) => {
  const styleName = ctx.match[1].replace(/_/g, ' ');
  await ctx.answerCbQuery('📹 Loading sample...');
  try {
    const fileName = styleName.toLowerCase().replace(/[^a-z0-9]/g, '') + '.mp4';
    await ctx.replyWithVideo(
      { source: `./caption-samples/${fileName}` },
      {
        caption:
          `📹 *${styleName}* caption style\n\n` +
          `Like this style? Select it from the keyboard below.`,
        parse_mode: 'Markdown',
        supports_streaming: true
      }
    );
  } catch (error) {
    console.error(`Error sending caption sample ${styleName}:`, error);
    await ctx.reply(`⚠️ Could not load sample for ${styleName}. Please try another.`);
  }
});

bot.action('noop', async (ctx) => {
  await ctx.answerCbQuery();
});

// ============================================
// 🛠️ HELPERS
// ============================================

const editTimeouts = new Map();

function bufferEditPart(ctx, chatId, text, onDone) {
  const st = userStates.get(chatId) || {};
  st.editBuffer = st.editBuffer || [];
  st.editBuffer.push(text);
  userStates.set(chatId, st);

  clearTimeout(editTimeouts.get(chatId));
  editTimeouts.set(chatId, setTimeout(async () => {
    editTimeouts.delete(chatId);
    const s = userStates.get(chatId);
    if (!s?.editBuffer?.length) return;
    const full = s.editBuffer.join('\n\n');   // same join as processBufferedScript
    delete s.editBuffer;
    userStates.set(chatId, s);
    try { await onDone(full, s); }
    catch (e) { console.error('edit buffer error:', e.message); }
  }, SCRIPT_BUFFER_TIMEOUT));                 // same delay as script-to-video
}

async function notifySegmentClipRequest({
  id, user_id, segmentIndex, totalSegments,
  segmentText, filledDuration, targetDuration,
  remainingDuration, clipCount, maxClipDuration = 3
}) {
  try {
const filledBar  = filledDuration.toFixed(2);
const targetBar  = targetDuration.toFixed(2);
const remaining  = remainingDuration.toFixed(2);
    const pct        = Math.min(100, Math.round((filledDuration / targetDuration) * 100));

    // Progress bar (10 blocks)
    const filled     = Math.round(pct / 10);
    const empty      = 10 - filled;
    const progressBar = '█'.repeat(filled) + '░'.repeat(empty);

    const isFirstClip = clipCount === 0;
    const headerMsg   = isFirstClip
      ? `🎬 *Segment ${segmentIndex + 1}/${totalSegments} — Upload Clips*`
      : `🎬 *Segment ${segmentIndex + 1}/${totalSegments} — Add More Clips*`;

    await bot.telegram.sendMessage(
      user_id,
      `${headerMsg}\n\n` +
      `📝 _${segmentText.substring(0, 200)}${segmentText.length > 200 ? '...' : ''}_\n\n` +
      `⏱ *Progress:*\n` +
      `${progressBar} ${pct}%\n` +
      `Filled: *${filledBar}s* / *${targetBar}s* needed\n` +
      `Remaining: *${remaining}s*\n\n` +
      `📋 *Rules:*\n` +
      `• Each video clip auto-trimmed to ≤${maxClipDuration}s\n` +
      `• Upload multiple clips to fill the duration\n` +
      `• Or upload an image to fill remaining time`,
      {
        parse_mode: 'Markdown',
        reply_markup: {
          inline_keyboard: [[
  { text: '🎬 Upload Video Clip', callback_data: `upload_clip_video_${id}_${segmentIndex}` },
  { text: '🖼️ Upload Image',      callback_data: `upload_clip_image_${id}_${segmentIndex}` }
],[
  { text: '🔗 Submit Link', callback_data: `upload_link_clip_${id}_${segmentIndex}` }
],[
  { text: '🖼 Multiple images', callback_data: `multi_images_${id}_${segmentIndex}` }
]]
        }
      }
    );
  } catch (error) {
    console.error(
      `❌ Failed to send clip request for segment ${segmentIndex + 1}:`,
      error.message
    );
    throw error;
  }
}

function buildReconciliationMessage(reconciliation) {
  if (!reconciliation) return '';

  const {
    action, applied, partial,
    estimatedMinutes, actualMinutes,
    estimatedCredits, actualCredits,
    amountApplied
  } = reconciliation;

  // No adjustment or failed — don't show anything confusing to user
  if (!action || action === 'none') return '';
  if (!applied) return '';

  if (action === 'refund') {
    return (
      `\n\n💰 *Credit Adjustment*\n` +
      `Estimated: ${estimatedMinutes} min → ${estimatedCredits} credits\n` +
      `Actual: ${actualMinutes} min → ${actualCredits} credits\n` +
      `♻️ *Refunded: ${amountApplied} credit(s)*`
    );
  }

  if (action === 'surcharge') {
    const label = partial
      ? `${amountApplied} _(partial — low balance)_`
      : `${amountApplied}`;
    return (
      `\n\n💰 *Credit Adjustment*\n` +
      `Estimated: ${estimatedMinutes} min → ${estimatedCredits} credits\n` +
      `Actual: ${actualMinutes} min → ${actualCredits} credits\n` +
      `💳 *Extra charged: ${label} credit(s)*`
    );
  }

  return '';
}

function extractUserIdFromSupportMessage(message) {
  if (!message) return null;

  let userId = null;

  const entities = message.entities || message.caption_entities || [];
  for (const entity of entities) {
    if (entity.type === 'text_link' && entity.url) {
      const match = entity.url.match(/tg:\/\/user\?id=(\d+)/);
      if (match) { userId = match[1]; break; }
    }
    if (entity.type === 'text_mention' && entity.user) {
      userId = entity.user.id.toString(); break;
    }
  }

  if (!userId) {
    const textToCheck = message.text || message.caption || '';
    const textMatch = textToCheck.match(/User ID:\s*`?(\d+)`?/i);
    if (textMatch) userId = textMatch[1];
  }

  return userId;
}

function isSupportMessage(message) {
  const text = message?.text || message?.caption || '';
  return text.includes('🆘') && text.includes('Support Request');
}

const WORKER_BASE_URL  = process.env.WORKER_BASE_URL  || 'https://your-worker.railway.app';
const BACKEND_BASE_URL = process.env.BACKEND_BASE_URL || 'https://your-backend.railway.app';

const multiImage = require('./multi-image-upload');
multiImage.init({
  userStates,
  getTelegramFileUrl,
  uploadFile,
  workerUrl: WORKER_BASE_URL,
  Markup,
});
// ─── Template map ─────────────────────────────────────────────────────────────
// Maps Telegram button labels to template registry keys.
// To add a new template: add one entry here + registry.js + backend validContentFlows
const TEMPLATE_MAP = {
  '👑 Celebrity News':                'celebrity-news',
  '🔟 Top 10 Videos':                 'top-10',
  '💔 Celeb Relationship Breakdowns': 'celeb-relationship-breakdown',
};

const ADMIN_IDS = [541812135, 7948746526, 5426162126];

const APPROVAL_REQUIRED_USER = 6646033752;

// ============================================
// 🔔 WORKER COMMUNICATION
// ============================================

async function wakeWorker(jobId, action) {
  try {
    await axios.post(`${WORKER_BASE_URL}/wake-up`, {
      jobId,
      action,
      timestamp: Date.now()
    }, { timeout: 5000 });
    console.log(`✅ Worker woken for job ${jobId} (${action})`);
  } catch (error) {
    console.warn(`⚠️ Could not wake worker: ${error.message}`);
  }
}

async function triggerSegmentRefetch(jobId, segmentIndex) {
  try {
    const response = await axios.post(`${WORKER_BASE_URL}/refetch-segment`, { jobId, segmentIndex });
    return response.data.success;
  } catch (error) {
    console.error(`Error triggering segment refetch:`, error.message);
    return false;
  }
}

async function triggerRegeneration(jobId, type) {
  try {
    const endpoint = type === 'script' ? '/regenerate-script' : '/regenerate-audio';
    const response = await axios.post(`${WORKER_BASE_URL}${endpoint}`, { jobId: parseInt(jobId) });
    return response.data.success;
  } catch (error) {
    console.error(`Error triggering ${type} regeneration:`, error.message);
    return false;
  }
}

async function getJobInfo(jobId) {
  try {
    const response = await axios.get(`${WORKER_BASE_URL}/job-info/${jobId}`);
    return response.data.job;
  } catch (error) {
    console.error(`Error getting job info:`, error.message);
    return null;
  }
}

function estimateDurationFromScript(scriptText) {
  const words = scriptText.trim().split(/\s+/).length;
  return Math.min(Math.ceil(words / 150), 30);
}

async function safeEditMessage(ctx, text, extra = {}) {
  try {
    const message = ctx.callbackQuery.message;
    if (message.photo || message.audio || message.voice || message.document) {
      await ctx.editMessageCaption(text, extra);
    } else {
      await ctx.editMessageText(text, extra);
    }
  } catch (error) {
    console.error('Message edit error:', error.message);
    await ctx.answerCbQuery(text.replace(/\*\*/g, '').replace(/\*/g, ''));
  }
}

async function confirmSubmission(ctx, message, extra = {}) {
  return ctx.reply(message, {
    ...extra,
    reply_markup: { remove_keyboard: true }
  });
}

// ============================================
// 💰 CREDIT HELPERS
// ============================================

async function showCreditBreakdown(ctx, userData) {
  const duration = userData.duration || 0;
  const baseCost = duration * 10; // 10 credits per minute flat for all voices

  await ctx.reply(
    `💰 *Credit Breakdown:*\n` +
    `⏱ Duration: ${duration} min × 10 = ${baseCost} credit(s)\n` +
    `---------------------\n` +
    `💳 *Total: ${baseCost} credit(s)*`,
    { parse_mode: 'Markdown' }
  );

  return baseCost;
}

// ─────────────────────────────────────────────
// Audio-only credit cost
// Flat rate: 5 credits per minute of input text
// Estimated at ~150 words per minute
// ─────────────────────────────────────────────
function calculateAudioCreditCost(wordCount) {
  const estimatedMinutes = Math.max(1, Math.ceil(wordCount / 150));
  return estimatedMinutes * 5; // 5 credits per minute
}

async function tryDeductAudioCredits(ctx, wordCount) {
  const creditCost     = calculateAudioCreditCost(wordCount);
  const creditInfo     = await getCredits(ctx.chat.id);
  const currentCredits = typeof creditInfo === 'object' ? creditInfo.amount : creditInfo;

  console.log(
    `💰 Audio credit check | user ${ctx.chat.id} | ` +
    `words: ${wordCount} | cost: ${creditCost} | has: ${currentCredits}`
  );

  if (currentCredits < creditCost) {
    return {
      success:        false,
      reason:         'insufficient_credits',
      creditCost,
      currentCredits,
    };
  }

  const result = await useCredits(ctx.chat.id, creditCost);
  if (!result.success) return { success: false, reason: result.reason };

  return { success: true, creditCost, remaining: result.remaining };
}

async function tryDeductCredits(ctx, userData) {
  const duration = userData.duration || 0;

  if (duration === 0 || !duration) {
    console.error(`❌ Invalid duration for user ${ctx.chat.id}:`, userData);
    return {
      success: false,
      reason: '❌ Invalid duration. Please restart with /start',
      creditCost: 0,
      currentCredits: 0
    };
  }

  const creditCost = calculateCreditCost({ durationMinutes: duration, isPremiumVoice: false });

  if (creditCost === 0 || isNaN(creditCost)) {
    console.error(`❌ Invalid credit cost for user ${ctx.chat.id}:`, { duration, creditCost });
    return {
      success: false,
      reason: '❌ Credit calculation error. Please contact /support',
      creditCost: 0,
      currentCredits: 0
    };
  }

  const creditInfo     = await getCredits(ctx.chat.id);
  const currentCredits = typeof creditInfo === 'object' ? creditInfo.amount : creditInfo;

  console.log(`💰 Credit check for user ${ctx.chat.id}: has ${currentCredits}, needs ${creditCost}`);

  if (currentCredits < creditCost) {
    return {
      success: false,
      reason: 'insufficient_credits',
      creditCost,
      currentCredits,
    };
  }

  const result = await useCredits(ctx.chat.id, creditCost);
  if (!result.success) return { success: false, reason: result.reason };

  return { success: true, creditCost, remaining: result.remaining };
}

// ============================================
// 🎬 JOB SUBMISSION
// ============================================

async function submitVideoJob(ctx, userData) {
  try {
    const jobData = {
      user_id:           ctx.chat.id,
      prompt:            userData.mode === 'prompt' ? userData.inputText : null,
      script:            userData.mode === 'script' ? userData.inputText : null,
      videotype:         userData.videotype,
      duration:          userData.duration,
      voice:             userData.voice,
      content_flow:      userData.content_flow || 'news',
      media_type:        userData.mediaType || 'images',
      media_mode:        userData.mediaMode || 'auto',
      add_captions:      userData.addCaptions || false,
      caption_style:     userData.captionStyle || null,
      style_instruction: userData.styleInstruction || null, // ← renamed from qwen_style_instruction
    };

    const response = await axios.post(`${BACKEND_BASE_URL}/generate-video`, jobData);

    if (response.data.success) {
      const jobId = response.data.jobId;
      console.log(`Job ${jobId} submitted for user ${ctx.chat.id}`);

      function escapeMarkdown(text) {
        if (!text) return 'N/A';
        return text.replace(/([_*[\]()~`>#+\-=|{}.!\\])/g, '\\$1');
      }

      // Approval-required user
      if (ctx.chat.id === APPROVAL_REQUIRED_USER) {
  const { mode, inputText, videotype, voice, content_flow, mediaMode, duration } = userData;
  for (const adminId of ADMIN_IDS) {
    await bot.telegram.sendMessage(
      adminId,
      `🔔 *VIDEO APPROVAL REQUIRED*\n\n` +
      `🎬 *Job ID:* \`${jobId}\`\n\n` +         // ← add this line
      `👤 User: @${ctx.from.username || 'N/A'}\n` +
      `🆔 User ID: [${ctx.from.id}](tg://user?id=${ctx.from.id})\n\n` +
      `📋 Details:\n` +
      `• Flow: *${content_flow || 'news'}*\n` +
      `• Type: *${mode}*\n` +
      `• Duration: *${duration} min*\n` +
      `• Style: *${videotype}*\n` +
      `• Voice: *${voice}*\n` +
      `• Media: *${userData.mediaType || 'images'}*\n` +
      `• Media Mode: *${mediaMode === 'manual' ? '📤 User Upload' : '🔍 Auto-Fetch'}*\n\n` +
      `✍️ Content:\n${inputText.substring(0, 300)}${inputText.length > 300 ? '...' : ''}`,
      {
        parse_mode: 'Markdown',
        reply_markup: {
          inline_keyboard: [[
            { text: '✅ Approve & Start Processing', callback_data: `approve_job_${jobId}` }
          ]]
        }
      }
    );
  }
  return true;
}

      // Normal admin notification
      const { mode, inputText, videotype, voice, content_flow, mediaMode } = userData;
for (const adminId of ADMIN_IDS) {
  await bot.telegram.sendMessage(
    adminId,
    `📨 *New Submission Received!*\n` +
    `🎬 *Job ID:* \`${jobId}\`\n\n` +           // ← add this line
    `👤 Username: @${escapeMarkdown(ctx.from.username)}\n` +
    `🆔 User ID: [${ctx.from.id}](tg://user?id=${ctx.from.id})\n\n` +
    `🎬 Flow: *${content_flow || 'news'}*\n` +
    `🧾 Type: *${mode}*\n` +
    `🕒 Duration: *${userData.duration} min*\n` +
    `🎬 Style: *${videotype}*\n` +
    `🎤 Voice: *${voice}*\n` +
    `📱 Media: *${userData.mediaType || 'images'}*\n` +
    `🤖 Media Mode: *${mediaMode === 'manual' ? '📤 Manual' : '🔍 Auto'}*\n\n` +
    `✍️ Input:\n${escapeMarkdown(inputText.substring(0, 500))}${inputText.length > 500 ? '...' : ''}`,
    { parse_mode: 'Markdown' }
  );
}

      return true;
    } else {
      throw new Error(response.data.message || 'Failed to submit job');
    }
  } catch (error) {
    console.error('Error submitting job:', error);
    await ctx.reply('❌ Failed to submit job. Please try again.');
    return false;
  }
}

// ============================================
// 🔔 NOTIFICATION FUNCTIONS
// ============================================

async function notifyScriptForReview({ id, user_id, script }) {
  try {
    if (script.length <= 3800) {
      await bot.telegram.sendMessage(
        user_id,
        `📝 *Script Generated*\n\n${script}`,
        {
          parse_mode: 'Markdown',
          reply_markup: {
            inline_keyboard: [
              [
                { text: '✅ Approve Script',    callback_data: `approve_script_${id}` },
                { text: '✏️ Edit Script',       callback_data: `edit_script_${id}`    }
              ],
              [{ text: '🔄 Regenerate Script', callback_data: `regenerate_script_${id}` }]
            ]
          }
        }
      );
    } else {
      const scriptBuffer = Buffer.from(script, 'utf8');
      await bot.telegram.sendDocument(
        user_id,
        { source: scriptBuffer, filename: 'script.txt' },
        {
          caption: `📝 *Script Generated*\n\nScript sent as file — please review:`,
          parse_mode: 'Markdown',
          reply_markup: {
            inline_keyboard: [
              [
                { text: '✅ Approve Script',    callback_data: `approve_script_${id}` },
                { text: '✏️ Edit Script',       callback_data: `edit_script_${id}`    }
              ],
              [{ text: '🔄 Regenerate Script', callback_data: `regenerate_script_${id}` }]
            ]
          }
        }
      );
    }
  } catch (error) {
    console.error(`Failed to notify for script review:`, error);
  }
}

async function notifySegmentImageForReview({ 
  id, user_id, segmentIndex, totalSegments, 
  segmentText, imageUrl, query,
  isReserved,
  // ── Optional duration context (when filling after video clip) ──
  filledDuration,
  targetDuration,
  imageFillDuration
}) {
  try {
    console.log(`📤 Sending image for segment ${segmentIndex + 1} to user ${user_id}`);

    const response = await axios.get(imageUrl, {
      responseType: 'arraybuffer',
      timeout: 30000,
      maxContentLength: 20 * 1024 * 1024
    });

    let imageBuffer = Buffer.from(response.data);

    try {
      const sharp    = require('sharp');
      const metadata = await sharp(imageBuffer).metadata();
      const { width = 0, height = 0 } = metadata;

      const needsResize =
        width + height > 9000 ||
        width > 4500 ||
        height > 4500;

      if (needsResize) {
        imageBuffer = await sharp(imageBuffer)
          .resize(1280, 1280, {
            fit: 'inside',
            withoutEnlargement: true
          })
          .jpeg({ quality: 85 })
          .toBuffer();
      }
    } catch (resizeErr) {
      console.warn(`  ⚠️ Could not resize image: ${resizeErr.message} — sending as-is`);
    }

    // ── Build duration line ───────────────────────────────────────
let durationLine = '';

if (targetDuration !== undefined) {
  const filled = filledDuration || 0;
  const fill   = imageFillDuration || targetDuration;

  if (filled > 0) {
    // Has video clips already — showing fill image
    const pct      = Math.min(100, Math.round(((filled + fill) / targetDuration) * 100));
    const blocks   = Math.round(pct / 10);
    const bar      = '█'.repeat(blocks) + '░'.repeat(10 - blocks);

    durationLine =
      `\n\n⏱ *Segment ${filled > 0 ? 'fill' : 'duration'}:*\n` +
      `${bar} ${pct}%\n` +
      `🎬 Video clip: *${filled.toFixed(1)}s*\n` +
      `🖼️ This image fills: *${fill.toFixed(1)}s*\n` +
      `📊 Total: *${(filled + fill).toFixed(1)}s* / *${targetDuration.toFixed(1)}s*`;
  } else {
    // Pure image segment — no video clips
    const pct    = 100;
    const bar    = '█'.repeat(10);

    durationLine =
      `\n\n⏱ *Segment duration:*\n` +
      `${bar} ${pct}%\n` +
      `🖼️ This image fills: *${fill.toFixed(1)}s*`;
  }
}
const reviewKeyboard = [
  [
    { text: '✅ Approve', callback_data: `approve_segment_${id}_${segmentIndex}` },
    { text: '🔄 Refetch', callback_data: `refetch_segment_${id}_${segmentIndex}` }
  ],
  [
    { text: '📸 Upload Image', callback_data: `upload_segment_${id}_${segmentIndex}` },
    { text: '🔗 Submit Link',  callback_data: `upload_link_segment_${id}_${segmentIndex}` },
    { text: '🎬 Upload Video', callback_data: `upload_video_${id}_${segmentIndex}` }
  ]
];
if (!isReserved) {
  reviewKeyboard.push([
    { text: '🖼 Multiple images', callback_data: `multi_images_${id}_${segmentIndex}` }
  ]);
}
    await bot.telegram.sendPhoto(
      user_id,
      { source: imageBuffer, filename: `segment_${segmentIndex + 1}.jpg` },
      {
        caption:
          `🖼️ *Image for Segment ${segmentIndex + 1}/${totalSegments}*\n\n` +
          `📝 *Text:* ${segmentText.substring(0, 150)}` +
          `${segmentText.length > 150 ? '...' : ''}` +
          durationLine +
          `\n\n❓ Is this image relevant to this part of your script?`,
        parse_mode: 'Markdown',
        reply_markup: { inline_keyboard: reviewKeyboard }
      }
    );
  } catch (error) {
    console.error(
      `❌ Failed to send image for segment ${segmentIndex + 1}:`, 
      error.message
    );
    throw error;
  }
}

async function notifyReverseFillPrompt({
  id, user_id, segmentIndex, totalSegments,
  segmentText, filledDuration, targetDuration, remaining
}) {
  try {
    const pct    = Math.min(100, Math.round((filledDuration / targetDuration) * 100));
    const blocks = Math.round(pct / 10);
    const bar    = '█'.repeat(blocks) + '░'.repeat(10 - blocks);

    await bot.telegram.sendMessage(
      user_id,
      `⏱ *Segment ${segmentIndex + 1}/${totalSegments} — Almost Full!*\n\n` +
      `📝 _${segmentText.substring(0, 150)}${segmentText.length > 150 ? '...' : ''}_\n\n` +
      `${bar} ${pct}%\n` +
      `🎬 Video clips: *${filledDuration.toFixed(1)}s* / *${targetDuration.toFixed(1)}s*\n` +
      `⚠️ Only *${remaining.toFixed(2)}s* remaining — too short for a new clip.\n\n` +
      `Choose how to fill the gap:`,
      {
        parse_mode: 'Markdown',
        reply_markup: {
          inline_keyboard: [
            [
              {
                text:          '🔁 Fill with Reverse/Rewind',
                callback_data: `reverse_fill_${id}_${segmentIndex}`
              },
              {
                text:          '📸 Upload Image',
                callback_data: `upload_clip_image_${id}_${segmentIndex}`
              }
            ],
            [
              {
                text:          '🎬 Upload Another Clip',
                callback_data: `upload_clip_video_${id}_${segmentIndex}`
              },
              { text: '🔗 Submit Link', callback_data: `upload_link_clip_${id}_${segmentIndex}` }
            ]
          ]
        }
      }
    );
  } catch (error) {
    console.error(
      `❌ Failed to send reverse fill prompt for segment ${segmentIndex + 1}:`,
      error.message
    );
    throw error;
  }
}

async function notifySegmentUploadRequest({ 
  id, user_id, segmentIndex, totalSegments, 
  segmentText, query, mediaType = 'image',
  isReserved = false
}) {
  const isVideo     = mediaType === 'video' || mediaType === 'videos';
  const mediaLabel  = isVideo ? 'Video' : 'Image';
  const uploadEmoji = isVideo ? '🎬' : '📸';

  try {
    const reservedNote = isReserved
      ? `\n\n🔖 *Note:* This segment has a like & subscribe overlay — ` +
        `your media will appear as the background behind it.`
      : '';

    // ── Suggested type label ──────────────────────────────────────
    const suggestedNote = isVideo
      ? `\n💡 *Suggested type:* Video _(or upload an image instead)_`
      : `\n💡 *Suggested type:* Image _(or upload a video instead)_`;

    await bot.telegram.sendMessage(
      user_id,
      `${uploadEmoji} *Segment ${segmentIndex + 1}/${totalSegments}*\n\n` +
      `📝 *Script:*\n_${segmentText.substring(0, 250)}` +
      `${segmentText.length > 250 ? '...' : ''}_\n\n` +
      `🔍 *Suggested search:* "${query}"` +
      suggestedNote +
      reservedNote +
      `\n\n👇 Choose what to upload:`,
      {
        parse_mode: 'Markdown',
        reply_markup: {
          inline_keyboard: [[
            {
              text:          `📸 Upload Image`,
              callback_data: `upload_segment_${id}_${segmentIndex}`
            },
            { text: '🔗 Submit Link', callback_data: `upload_link_segment_${id}_${segmentIndex}` },
            {
              text:          `🎬 Upload Video`,
              callback_data: `upload_video_${id}_${segmentIndex}`
            }
          ]]
        }
      }
    );
  } catch (error) {
    console.error(
      `❌ Failed to request upload for segment ${segmentIndex + 1}:`,
      error.message
    );
    throw error;
  }
}

async function notifyAllImagesComplete({ id, user_id }) {
  try {
    const jobInfo  = await getJobInfo(id);
    const segments = jobInfo?.segments || [];
    await bot.telegram.sendMessage(
      user_id,
      `🎉 *All Images Complete*\n\n` +
      `✅ Successfully processed ${segments.length} segment(s)\n\n` +
      `Moving to audio generation...`,
      { parse_mode: 'Markdown' }
    );
  } catch (error) {
    console.error(`Failed to notify all images complete:`, error);
  }
}

async function notifySegmentsReady({ 
  id, user_id, totalSegments, mediaType, mediaMode,
  imageCount, videoCount 
}) {
  try {
    let mediaBreakdown = '';

    if (mediaType === 'mixed') {
      mediaBreakdown =
        `\n\n📊 *Media Breakdown:*\n` +
        `🖼️ Images needed: *${imageCount}*\n` +
        `🎬 Videos needed: *${videoCount}*`;
    } else if (mediaType === 'videos') {
      mediaBreakdown =
        `\n\n📊 *Media Needed:*\n` +
        `🎬 Videos: *${totalSegments}*`;
    } else {
      mediaBreakdown =
        `\n\n📊 *Media Needed:*\n` +
        `🖼️ Images: *${totalSegments}*`;
    }

    const modeNote = mediaMode === 'manual'
      ? `\n\n📤 *You'll be prompted to upload each ${
          mediaType === 'mixed'   ? 'image/video' :
          mediaType === 'videos'  ? 'video' : 'image'
        } one at a time.*\n` +
        `⏳ Stand by — your first upload prompt is coming up!`
      : `\n\n🔍 *Assets will be fetched automatically.*\n` +
        `⏳ Stand by — you'll be asked to review each one shortly!`;

    await bot.telegram.sendMessage(
      user_id,
      `✂️ *Script Breakdown Complete!*\n\n` +
      `Your script has been split into *${totalSegments} segment(s)*.` +
      mediaBreakdown +
      modeNote,
      { parse_mode: 'Markdown' }
    );
  } catch (error) {
    console.error(`❌ Failed to send segments ready notification:`, error.message);
  }
}

async function notifySegmentVideoForReview({
  id, user_id, segmentIndex, totalSegments,
  segmentText, videoUrl, query, isPlaceholder
}) {
  // ── Keyboard ──────────────────────────────────────────────────────
  const keyboard = isPlaceholder
    ? [
        [
          { text: '🔄 Refetch',      callback_data: `refetch_video_${id}_${segmentIndex}`  },
        ],
        [
          { text: '📸 Upload Image', callback_data: `upload_segment_${id}_${segmentIndex}` },
          { text: '🔗 Submit Link', callback_data: `upload_link_segment_${id}_${segmentIndex}` },
          { text: '🎬 Upload Video', callback_data: `upload_video_${id}_${segmentIndex}`   }
        ]
      ]
    : [
        [
          { text: '✅ Approve',      callback_data: `approve_video_${id}_${segmentIndex}`  },
          { text: '✂️ Trim',         callback_data: `trim_video_${id}_${segmentIndex}`     }
        ],
        [
          { text: '🔄 Refetch',      callback_data: `refetch_video_${id}_${segmentIndex}`  },
        ],
        [
          { text: '📸 Upload Image', callback_data: `upload_segment_${id}_${segmentIndex}` },
          { text: '🔗 Submit Link', callback_data: `upload_link_segment_${id}_${segmentIndex}` },
          { text: '🎬 Upload Video', callback_data: `upload_video_${id}_${segmentIndex}`   }
        ]
      ];

  // ── rest of the function stays exactly the same ───────────────────
  const placeholderNote = isPlaceholder
    ? `\n\n⚠️ *No footage found.* Refetch or upload your own.`
    : '';

  const caption =
    `🎬 *Video clip for Segment ${segmentIndex + 1}/${totalSegments}*\n\n` +
    `📝 *Text:* ${segmentText.substring(0, 150)}` +
    `${segmentText.length > 150 ? '...' : ''}` +
    placeholderNote +
    `\n\n❓ Is this video suitable?`;

  // ── Step 1: Check file size before downloading ────────────────────
  let fileSizeBytes = 0;
  try {
    const headRes = await axios.head(videoUrl, { timeout: 15000 });
    fileSizeBytes = parseInt(headRes.headers['content-length'] || '0', 10);
    console.log(
      `📦 Segment video size: ${(fileSizeBytes / 1024 / 1024).toFixed(2)}MB`
    );
  } catch (headErr) {
    console.warn(`⚠️ Could not HEAD segment video URL: ${headErr.message}`);
  }

  const DOWNLOAD_LIMIT = 2000 * 1024 * 1024; // 2GB — telegram-bot-api limit

  // ── Step 2: If over 2GB send as link (extreme edge case) ─────────
  if (fileSizeBytes > DOWNLOAD_LIMIT) {
    console.warn(`⚠️ Segment video too large even for local API — sending as link`);
    await sendSegmentVideoAsLink(
      user_id, videoUrl, id, segmentIndex, totalSegments,
      segmentText, fileSizeBytes, keyboard, isPlaceholder
    );
    return;
  }

  // ── Step 3: Download the video ────────────────────────────────────
  let videoBuffer;
  try {
    const response = await axios.get(videoUrl, {
      responseType:       'arraybuffer',
      timeout:            300000,           // 5 min for large files
      maxContentLength:   DOWNLOAD_LIMIT,
      maxBodyLength:      DOWNLOAD_LIMIT
    });
    videoBuffer = Buffer.from(response.data);
  } catch (downloadErr) {
    console.error(`❌ Failed to download segment video: ${downloadErr.message}`);
    await sendSegmentVideoAsLink(
      user_id, videoUrl, id, segmentIndex, totalSegments,
      segmentText, fileSizeBytes, keyboard, isPlaceholder
    );
    return;
  }

  const actualSizeMB = (videoBuffer.length / 1024 / 1024).toFixed(2);
  console.log(`✅ Downloaded segment video: ${actualSizeMB}MB`);

  // ── Step 4: Choose sender based on size ───────────────────────────
  // Official API limit: ~50MB
  // Local Telegram Bot API: up to 2GB
  const isLargeFile = videoBuffer.length > 45 * 1024 * 1024;
  const sender      = (isLargeFile && localTelegram) ? localTelegram : bot.telegram;

  console.log(
    `📤 Sending segment video via: ` +
    `${isLargeFile && localTelegram ? 'local API' : 'official API'} ` +
    `(${actualSizeMB}MB)`
  );

  // ── Step 5: Try sendVideo ─────────────────────────────────────────
  try {
    await sender.sendVideo(
      user_id,
      { source: videoBuffer, filename: `stock_segment_${segmentIndex + 1}.mp4` },
      {
        caption,
        parse_mode:         'Markdown',
        supports_streaming: true,
        reply_markup:       { inline_keyboard: keyboard }
      }
    );
    console.log(`✅ Segment video sent to user ${user_id}`);
    return;
  } catch (videoErr) {
    console.warn(`⚠️ sendVideo failed: ${videoErr.message} — trying sendDocument`);
  }

  // ── Step 6: Try sendDocument ──────────────────────────────────────
  try {
    await sender.sendDocument(
      user_id,
      { source: videoBuffer, filename: `stock_segment_${segmentIndex + 1}.mp4` },
      {
        caption:      caption,
        parse_mode:   'Markdown',
        reply_markup: { inline_keyboard: keyboard }
      }
    );
    console.log(`✅ Segment video sent as document to user ${user_id}`);
    return;
  } catch (docErr) {
    console.warn(`⚠️ sendDocument failed: ${docErr.message} — sending as link`);
    await sendSegmentVideoAsLink(
      user_id, videoUrl, id, segmentIndex, totalSegments,
      segmentText, videoBuffer.length, keyboard, isPlaceholder
    );
  }
}

// ── Helper: send segment video as plain link ──────────────────────────────
async function sendSegmentVideoAsLink(
  user_id, videoUrl, id, segmentIndex, totalSegments,
  segmentText, fileSizeBytes, keyboard, isPlaceholder
) {
  const sizeMB         = fileSizeBytes ? ` (${(fileSizeBytes / 1024 / 1024).toFixed(0)}MB)` : '';
  const placeholderNote = isPlaceholder
    ? `\n\n⚠️ <b>No footage found.</b> Refetch or upload your own.`
    : '';

  try {
    await bot.telegram.sendMessage(
      user_id,
      `🎬 <b>Video clip for Segment ${segmentIndex + 1}/${totalSegments}</b>\n\n` +
      `📝 <b>Text:</b> ${segmentText.substring(0, 150)}` +
      `${segmentText.length > 150 ? '...' : ''}` +
      placeholderNote +
      `\n\n⚠️ File${sizeMB} too large to preview. Download:\n` +
      `${videoUrl}\n\n` +
      `❓ Is this video suitable?`,
      {
        parse_mode:              'HTML',
        disable_web_page_preview: true,
        reply_markup:            { inline_keyboard: keyboard }
      }
    );
    console.log(`✅ Segment video link sent to user ${user_id}`);
  } catch (linkErr) {
    console.error(`❌ Even link message failed for segment video: ${linkErr.message}`);
  }
}

async function notifyAllVideosComplete({ id, user_id }) {
  try {
    await bot.telegram.sendMessage(
      user_id,
      `🎉 *All Videos Complete*\n\n` +
      `✅ All video segments approved!\n\n` +
      `Moving to audio generation...`,
      { parse_mode: 'Markdown' }
    );
  } catch (error) {
    console.error(`Failed to notify videos complete:`, error);
  }
}

async function notifyAudioForReview({ id, user_id, result_audio }) {
  try {
    console.log(`📤 Sending audio for review to user ${user_id}`);

    const response = await axios.get(result_audio, {
      responseType: 'arraybuffer',
      timeout: 60000,
      maxContentLength: 50 * 1024 * 1024
    });

    const audioBuffer = Buffer.from(response.data);

    await bot.telegram.sendAudio(
      user_id,
      { source: audioBuffer, filename: `narration_${id}.mp3` },
      {
        caption: `🎵 *Audio Generated*\n\nAre you happy with this voiceover?`,
        parse_mode: 'Markdown',
        reply_markup: {
          inline_keyboard: [[
            { text: '✅ Approve Audio',    callback_data: `approve_audio_${id}`    },
            { text: '🔄 Regenerate Audio', callback_data: `regenerate_audio_${id}` }
          ]]
        }
      }
    );
  } catch (error) {
    console.error(`❌ Failed to send audio:`, error.message);
    try {
      await bot.telegram.sendMessage(
        user_id,
        `🎵 *Audio Generated*\n\n⚠️ Could not send directly. Download:\n${result_audio}`,
        {
          parse_mode: 'Markdown',
          reply_markup: {
            inline_keyboard: [[
              { text: '✅ Approve Audio',    callback_data: `approve_audio_${id}`    },
              { text: '🔄 Regenerate Audio', callback_data: `regenerate_audio_${id}` }
            ]]
          }
        }
      );
    } catch (fallbackError) {
      console.error(`❌ Fallback also failed:`, fallbackError.message);
    }
  }
}

async function notifyVideoComplete({ id, user_id, result_video, reconciliation = null }) {

  const reconciliationMsg = buildReconciliationMessage(reconciliation);

  // Check size first without downloading
  let fileSizeBytes = 0;
  try {
    const headResponse = await axios.head(result_video, { timeout: 15000 });
    fileSizeBytes = parseInt(headResponse.headers['content-length'] || '0', 10);
    console.log(`📦 Video size: ${(fileSizeBytes / 1024 / 1024).toFixed(2)} MB`);
  } catch (headErr) {
    console.warn(`⚠️ Could not HEAD video URL: ${headErr.message}`);
  }

  const DOWNLOAD_SIZE_LIMIT = 2000 * 1024 * 1024; // 2GB

  if (fileSizeBytes > DOWNLOAD_SIZE_LIMIT) {
    await sendVideoAsLink(user_id, result_video, id, fileSizeBytes, reconciliation);
    return;
  }

  // Download the file
  let videoBuffer;
  try {
    const response = await axios.get(result_video, {
      responseType: 'arraybuffer',
      timeout: 300000,
      maxContentLength: DOWNLOAD_SIZE_LIMIT,
      maxBodyLength: DOWNLOAD_SIZE_LIMIT
    });
    videoBuffer = Buffer.from(response.data);
  } catch (downloadErr) {
    console.error(`❌ Download failed: ${downloadErr.message}`);
    await sendVideoAsLink(user_id, result_video, id, fileSizeBytes, reconciliation);
    return;
  }

  const actualSizeMB = (videoBuffer.length / 1024 / 1024).toFixed(2);
  console.log(`✅ Downloaded: ${actualSizeMB} MB`);

  // Use local sender for large files, official API for small ones
  const isLargeFile = videoBuffer.length > 45 * 1024 * 1024;
  const sender = (isLargeFile && localTelegram) ? localTelegram : bot.telegram;

  console.log(
    `📤 Sending via: ${isLargeFile && localTelegram ? 'local API' : 'official API'} ` +
    `(${actualSizeMB}MB)`
  );

  // Try sendVideo
  try {
    await sender.sendVideo(
      user_id,
      { source: videoBuffer, filename: `video_${id}.mp4` },
      {
        caption: `🎬 *Your video is ready!* 🎉${reconciliationMsg}`,
        parse_mode: 'Markdown',
        supports_streaming: true
      }
    );
    console.log(`✅ Video sent to user ${user_id}`);
    return;
  } catch (videoErr) {
    console.warn(`⚠️ sendVideo failed: ${videoErr.message} — trying document`);
  }

  // Try sendDocument
  try {
    await sender.sendDocument(
      user_id,
      { source: videoBuffer, filename: `video_${id}.mp4` },
      {
       caption: `🎬 *Your video is ready!* 🎉\n\n📁 Sent as document.${reconciliationMsg}`,
        parse_mode: 'Markdown'
      }
    );
    console.log(`✅ Video sent as document to user ${user_id}`);
    return;
  } catch (docErr) {
    console.warn(`⚠️ sendDocument failed: ${docErr.message} — sending link`);
    await sendVideoAsLink(user_id, result_video, id, videoBuffer.length, reconciliation);
  }
}
// ─── Helper: Send video as plain text link (no Markdown on the URL) ──────────
async function sendVideoAsLink(user_id, result_video, id, fileSizeBytes, reconciliation = null) {
  const sizeMB = fileSizeBytes
    ? ` (${(fileSizeBytes / 1024 / 1024).toFixed(0)}MB)`
    : '';

  // Convert Markdown reconciliation to HTML — this function uses HTML mode
  const reconciliationHtml = buildReconciliationMessage(reconciliation)
    .replace(/\*([^*]+)\*/g, '<b>$1</b>')
    .replace(/_([^_]+)_/g,   '<i>$1</i>');

  try {
    await bot.telegram.sendMessage(
      user_id,
      `🎬 <b>Your video is ready!</b> 🎉\n\n` +
      `⚠️ File${sizeMB} is too large to send directly.\n\n` +
      `📥 <b>Download your video:</b>\n` +
      `${result_video}\n\n` +
      `<i>Link valid for 7 days</i>` +
      reconciliationHtml,
      {
        parse_mode:               'HTML',
        disable_web_page_preview: true
      }
    );
    console.log(`✅ Download link sent to user ${user_id}`);
  } catch (linkErr) {
    // Last resort — no parse_mode at all, plain text
    console.error(`❌ Even link message failed: ${linkErr.message}`);
    try {
      await bot.telegram.sendMessage(
        user_id,
        `Your video is ready! Download here:\n${result_video}`,
        { disable_web_page_preview: true }
      );
    } catch (finalErr) {
      console.error(`❌ All delivery attempts failed for user ${user_id}:`, finalErr.message);
    }
  }
}

// ============================================
// 📝 SCRIPT BUFFERING
// ============================================

function clearScriptTimeout(chatId) {
  const timeoutId = scriptTimeouts.get(chatId);
  if (timeoutId) {
    clearTimeout(timeoutId);
    scriptTimeouts.delete(chatId);
  }
}

async function processBufferedScript(ctx, chatId) {
  const userData = userStates.get(chatId);
  if (!userData || !userData.scriptBuffer || userData.scriptBuffer.length === 0) return;

  clearScriptTimeout(chatId);

  const fullScript = userData.scriptBuffer.join('\n\n');
  userData.inputText = fullScript;
  delete userData.scriptBuffer;
  delete userData.bufferingScript;

  const estimatedDuration = estimateDurationFromScript(fullScript);
  userData.duration = Math.min(estimatedDuration, 30);

  await ctx.reply(
    `⏱ Estimated duration: *${userData.duration} min*`,
    { parse_mode: 'Markdown' }
  );

  userStates.set(chatId, userData);

  return ctx.reply(
    'Choose the video type:',
    Markup.keyboard([['Shorts', 'Reels'], ['Longform']]).oneTime().resize()
  );
}

function setScriptTimeout(ctx, chatId) {
  clearScriptTimeout(chatId);
  const timeoutId = setTimeout(async () => {
    await processBufferedScript(ctx, chatId);
  }, SCRIPT_BUFFER_TIMEOUT);
  scriptTimeouts.set(chatId, timeoutId);
}

// ============================================
// 🤖 BOT COMMANDS
// ============================================

bot.start(async (ctx) => {
  clearScriptTimeout(ctx.chat.id);
  userStates.set(ctx.chat.id, {});

  await createSessionIfNotExists(ctx.chat.id, {
    username:  ctx.from.username   || null,
    firstName: ctx.from.first_name || null,
  });

  return ctx.reply(
    '👋 Welcome! What would you like to do?',
    Markup.keyboard([
      ['🎬 Create Video'],
      ['🎙️ Generate Audio Only'],
      ['📈 Trending Topics'],
    ]).oneTime().resize()
  );
}); 

// ─────────────────────────────────────────────
// Top-level routing — Video vs Audio Only
// ─────────────────────────────────────────────
bot.hears('🎬 Create Video', async (ctx) => {
  const userData = userStates.get(ctx.chat.id) || {};
  userData.topLevelFlow = 'video';
  userStates.set(ctx.chat.id, userData);

  return ctx.reply(
    '🎬 Choose a template:',
    Markup.keyboard([
      ['👑 Celebrity News'],
      ['🔟 Top 10 Videos'],
      ['💔 Celeb Relationship Breakdowns'],
    ]).oneTime().resize()
  );
});

bot.hears('🎙️ Generate Audio Only', async (ctx) => {
  const userData = userStates.get(ctx.chat.id) || {};
  userData.topLevelFlow      = 'audio';
  userData.awaitingAudioText = true;
  userStates.set(ctx.chat.id, userData);

  return ctx.reply(
    '🎙️ *Audio Generator*\n\n' +
    'Send me the text you want converted to speech.\n\n' +
    '📋 *Pricing:* 5 credits per minute of audio\n' +
    '_(~150 words = 1 minute)_',
    {
      parse_mode: 'Markdown',
      ...Markup.keyboard([['❌ Cancel']]).oneTime().resize()
    }
  );
});

bot.hears('📈 Trending Topics', async (ctx) => {
  const userData = userStates.get(ctx.chat.id) || {};
  userData.topLevelFlow = 'trends';
  userStates.set(ctx.chat.id, userData);
  await showTrendingHome(ctx);
});
  
bot.hears(Object.keys(TEMPLATE_MAP), async (ctx) => {
  const userData   = userStates.get(ctx.chat.id) || {};
  const template   = TEMPLATE_MAP[ctx.message.text];
  const label      = ctx.message.text;

  userData.content_flow = template;
  userStates.set(ctx.chat.id, userData);

  return ctx.reply(
    `✅ *${label}* selected!\n\nHow would you like to begin?`,
    {
      parse_mode: 'Markdown',
      ...Markup.keyboard([
        ['📝 Script'],
        ['💡 Prompt'],
      ]).oneTime().resize()
    }
  );
});

bot.hears(['📝 Script', '💡 Prompt'], async (ctx) => {
  const isPrompt = ctx.message.text.includes('Prompt');
  const userData = userStates.get(ctx.chat.id) || {};
  userData.mode  = isPrompt ? 'prompt' : 'script';
  userStates.set(ctx.chat.id, userData);
  ctx.reply(`Please enter your ${isPrompt ? 'prompt' : 'script'}:`);
});

bot.telegram.setMyCommands([
  { command: 'start',       description: 'Start or reset your session'                },
  { command: 'demo',        description: 'Watch tutorial on how to use Tubecelerator' },
  { command: 'samples',     description: 'View sample videos'                         },
  { command: 'credits',     description: 'Check your remaining credits'               },
  { command: 'status',      description: 'View your plan status and expiry'           },
  { command: 'mydashboard', description: 'Open your personal dashboard'               },
  { command: 'support',     description: 'Contact support team'                       },
]);

function isAdmin(ctx) {
  return ADMIN_IDS.includes(ctx.from.id);
}

// ============================================
// 👑 ADMIN COMMANDS
// ============================================

bot.command('refund', async (ctx) => {
  if (!isAdmin(ctx)) return;

  const parts = ctx.message.text.split(' ');
  if (parts.length !== 3) {
    return ctx.reply(
      'Usage: /refund <telegramId> <credits>\n\n' +
      'This *adds* credits on top of existing balance.\n' +
      'Use /approve to *set* a specific balance.',
      { parse_mode: 'Markdown' }
    );
  }

  const telegramId = String(parts[1]);
  const credits    = parseInt(parts[2]);

  if (isNaN(credits) || credits <= 0) {
    return ctx.reply('❌ Invalid credit amount.');
  }

  try {
    const transactionId = `refund_${ctx.from.id}_${telegramId}_${Date.now()}`;
const result = await addCredits(
  telegramId,
  credits,
  transactionId,
  'admin_refund',
  true  // ← preserveExpiry = true
);

    if (result.alreadyProcessed) {
      return ctx.reply(`⚠️ This refund was already processed.`);
    }

    // ── Get updated balance to show admin ─────────────────────
    const creditInfo = await getCredits(telegramId);

    ctx.reply(
      `✅ *Refund Issued*\n\n` +
      `👤 User: ${telegramId}\n` +
      `➕ Refunded: *${credits}* credit(s)\n` +
      `💰 New balance: *${creditInfo.amount}* credit(s)\n` +
      `📅 Expiry unchanged`,
      { parse_mode: 'Markdown' }
    );

    // ── Notify user ───────────────────────────────────────────
    try {
      await bot.telegram.sendMessage(
        telegramId,
        `♻️ *Credit Refund*\n\n` +
        `*${credits}* credit(s) have been added to your account.\n` +
        `💰 New balance: *${creditInfo.amount}* credit(s)`,
        { parse_mode: 'Markdown' }
      );
    } catch (err) {
      ctx.reply(`⚠️ Refund applied but could not notify user.`);
    }

  } catch (error) {
    ctx.reply(`❌ Error: ${error.message}`);
  }
});

bot.command('process', async (ctx) => {
  if (!isAdmin(ctx)) return ctx.reply('❌ Admin only command');

  const parts = ctx.message.text.split(' ');

  try {
    if (parts.length === 1) {
      await axios.post(`${WORKER_BASE_URL}/wake-up`, { action: 'admin_manual_all', timestamp: Date.now() }, { timeout: 5000 });
      ctx.reply('✅ Worker woken to process all pending jobs');
    } else {
      const jobId = parseInt(parts[1]);
      if (isNaN(jobId)) return ctx.reply('Usage: /process [jobId]');
      await axios.post(`${WORKER_BASE_URL}/wake-up`, { jobId, action: 'admin_specific_job', timestamp: Date.now() }, { timeout: 5000 });
      ctx.reply(`✅ Worker processing job ${jobId}`);
    }
  } catch (error) {
    ctx.reply(`❌ Failed: ${error.message}`);
  }
});

bot.command('jobstatus', async (ctx) => {
  if (!isAdmin(ctx)) return;

  const parts = ctx.message.text.split(' ');
  if (parts.length !== 2) return ctx.reply('Usage: /jobstatus <jobId>');

  const jobId = parseInt(parts[1]);

  try {
    const result   = await pool.query('SELECT * FROM jobs WHERE id = $1', [jobId]);
    if (result.rows.length === 0) return ctx.reply(`❌ Job ${jobId} not found`);

    const job      = result.rows[0];
    const segments = job.segments || [];
    const done     = segments.filter(s => s.imageUrl || s.videoUrl).length;

    ctx.reply(
      `📊 *Job ${jobId} Status*\n\n` +
      `Status: \`${job.status}\`\n` +
      `User: ${job.user_id}\n` +
      `Type: ${job.videotype}\n` +
      `Voice: ${job.voice}\n` +
      `Flow: ${job.content_flow || 'news'}\n` +
      `Media: ${job.media_type || 'images'} (${job.media_mode || 'auto'})\n` +
      `Segments: ${done}/${segments.length} complete\n` +
      `Captions: ${job.add_captions ? `Yes (${job.caption_style})` : 'No'}\n\n` +
      `Created: ${new Date(job.created_at).toLocaleString()}\n` +
      `Updated: ${new Date(job.updated_at).toLocaleString()}\n\n` +
      `${job.error_message ? `⚠️ Error: ${job.error_message}` : '✅ No errors'}`,
      { parse_mode: 'Markdown' }
    );
  } catch (error) {
    ctx.reply(`❌ Database error: ${error.message}`);
  }
});

bot.command('setstatus', async (ctx) => {
  if (!isAdmin(ctx)) return;

  const parts = ctx.message.text.split(' ');
  if (parts.length < 3) {
    return ctx.reply(
      '⚙️ *Set Job Status*\n\nUsage: `/setstatus <jobId> <status>`\n\n*Valid statuses:*\n' +
      '• `pending`\n• `text_approved`\n• `segments_ready`\n' +
      '• `image_segment_approved`\n• `images_approved`\n' +
      '• `audio_approved`\n• `captions_ready`',
      { parse_mode: 'Markdown' }
    );
  }

  const jobId     = parseInt(parts[1]);
  const newStatus = parts[2];

const validStatuses = [
  'pending', 'text_approved', 'segments_ready',
  'image_segment_approved', 'video_segment_approved',
  'images_approved', 'videos_approved', 'audio_approved', 
  'captions_ready',
  'clips_ready',      
  'clip_filling'      
];

  if (isNaN(jobId))                       return ctx.reply('❌ Invalid job ID.');
  if (!validStatuses.includes(newStatus)) return ctx.reply(`❌ Invalid status.`);

  try {
    const check = await pool.query('SELECT id, status FROM jobs WHERE id = $1', [jobId]);
    if (check.rows.length === 0) return ctx.reply(`❌ Job ${jobId} not found`);

    const oldStatus = check.rows[0].status;

    await pool.query(
      `UPDATE jobs SET status = $1, error_message = NULL, retry_count = 0, updated_at = NOW() WHERE id = $2`,
      [newStatus, jobId]
    );

    await wakeWorker(jobId, 'admin_status_change');

    ctx.reply(
      `✅ *Job ${jobId} Updated*\n\nOld: \`${oldStatus}\`\nNew: \`${newStatus}\`\n\n🔔 Worker notified.`,
      { parse_mode: 'Markdown' }
    );
  } catch (error) {
    ctx.reply(`❌ Error: ${error.message}`);
  }
});

bot.command('listjobs', async (ctx) => {
  if (!isAdmin(ctx)) return;

  try {
    const result = await pool.query(
      `SELECT id, user_id, status, videotype,
              EXTRACT(EPOCH FROM (NOW() - updated_at))/60 as minutes_ago
       FROM jobs
       WHERE status NOT IN ('completed', 'error')
       ORDER BY updated_at DESC LIMIT 10`
    );

    if (result.rows.length === 0) return ctx.reply('✅ No pending jobs');

    let message = '📋 *Pending Jobs*\n\n';
    result.rows.forEach(job => {
      message +=
        `*Job ${job.id}*\nStatus: \`${job.status}\`\n` +
        `User: ${job.user_id}\nUpdated: ${Math.round(job.minutes_ago)}m ago\n\n`;
    });
    ctx.reply(message, { parse_mode: 'Markdown' });
  } catch (error) {
    ctx.reply(`❌ Error: ${error.message}`);
  }
});

bot.command('replacemedia', async (ctx) => {
  if (!isAdmin(ctx)) return;

  const parts = ctx.message.text.split(' ');
  if (parts.length !== 3) return ctx.reply('Usage: /replacemedia <jobId> <segmentIndex>');

  const jobId        = parseInt(parts[1]);
  const segmentIndex = parseInt(parts[2]);
  if (isNaN(jobId) || isNaN(segmentIndex)) return ctx.reply('❌ Invalid jobId or segmentIndex');

  try {
    const response = await axios.get(`${WORKER_BASE_URL}/job-info/${jobId}`);
    const job      = response.data.job;
    if (!job) return ctx.reply('❌ Job not found');

    const mediaType = job.media_type || 'images';

    const userData = userStates.get(ctx.chat.id) || {};
    userData.adminReplacingMedia = {
      jobId,
      segmentIndex,
      userId: job.user_id,
      mediaType: mediaType === 'videos' ? 'video' : 'image'
    };
    userStates.set(ctx.chat.id, userData);

    ctx.reply(
      `📤 *Replace Media for Job ${jobId}, Segment ${segmentIndex}*\n\nSend your ${mediaType === 'videos' ? 'video' : 'image'} now:`,
      { parse_mode: 'Markdown' }
    );
  } catch (error) {
    ctx.reply('❌ Error fetching job info');
  }
});

bot.command('checkuser', async (ctx) => {
  if (!isAdmin(ctx)) return;

  const parts = ctx.message.text.split(' ');
  if (parts.length !== 2) return ctx.reply('Usage: /checkuser <telegramId>');

  const telegramId = parts[1];
  const creditInfo = await getCredits(telegramId);

  if (creditInfo.amount === 0 && !creditInfo.expiresAt) {
    return ctx.reply(`📊 User ${telegramId} has no credits.`);
  }

  const expiryDate = creditInfo.expiresAt ? new Date(creditInfo.expiresAt) : null;
  const daysLeft   = expiryDate ? Math.ceil((expiryDate - new Date()) / (1000 * 60 * 60 * 24)) : null;

  ctx.reply(
    `📊 *User Credit Info*\n\n🆔 User: ${telegramId}\n💰 Credits: ${creditInfo.amount}\n` +
    `📅 Expires: ${expiryDate ? expiryDate.toDateString() : 'Never'}\n` +
    `⏰ Days Left: ${daysLeft !== null ? daysLeft : 'N/A'}\n❌ Expired: ${creditInfo.isExpired ? 'Yes' : 'No'}`,
    { parse_mode: 'Markdown' }
  );
});

bot.command('extend', async (ctx) => {
  if (!isAdmin(ctx)) return;

  const parts = ctx.message.text.split(' ');
  if (parts.length !== 2) return ctx.reply('Usage: /extend <telegramId>');

  const telegramId = parts[1];

  try {
    const creditInfo = await getCredits(telegramId);
    if (creditInfo.amount === 0) return ctx.reply('❌ User has no credits. Use /approve first.');

    const newExpiry = new Date();
    newExpiry.setDate(newExpiry.getDate() + 30);

    await pool.query('UPDATE credits SET expires_at = $1 WHERE telegram_id = $2', [newExpiry, telegramId]);

    ctx.reply(
      `✅ *Credits Extended*\n\n👤 User: ${telegramId}\n💰 Balance: ${creditInfo.amount}\n📅 New Expiry: ${newExpiry.toDateString()}`,
      { parse_mode: 'Markdown' }
    );

    try {
      await bot.telegram.sendMessage(
        telegramId,
        `🎉 *Credits Extended!*\n\nYour credits have been extended by 30 days.\n\n📅 New Expiry: ${newExpiry.toDateString()}`,
        { parse_mode: 'Markdown' }
      );
    } catch (error) {
      ctx.reply('⚠️ Could not notify user.');
    }
  } catch (error) {
    ctx.reply(`❌ Error: ${error.message}`);
  }
});

bot.command('resend', async (ctx) => {
  if (!isAdmin(ctx)) return;

  const parts = ctx.message.text.split(' ');
  const jobId = parts.length === 2 ? parseInt(parts[1]) : null;

  if (!jobId || isNaN(jobId)) return ctx.reply('Usage: /resend <jobId>');

  const result = await pool.query('SELECT * FROM jobs WHERE id = $1', [jobId]);
  const job    = result.rows[0];

  if (!job || !job.result_video) return ctx.reply('❌ Job not found or no video available');

  await notifyVideoComplete({ id: job.id, user_id: job.user_id, result_video: job.result_video });
  ctx.reply('✅ Re-sent video notification');
});

bot.command('resetjob', async (ctx) => {
  if (!isAdmin(ctx)) return;

  const parts = ctx.message.text.split(' ');
  if (parts.length !== 2) return ctx.reply('Usage: /resetjob <jobId>');

  const jobId = parseInt(parts[1]);

  try {
    await pool.query(
      `UPDATE jobs SET status = 'audio_approved', result_video = NULL, error_message = NULL, updated_at = NOW() WHERE id = $1`,
      [jobId]
    );
    ctx.reply(`✅ Job ${jobId} reset to audio_approved.`);
  } catch (error) {
    ctx.reply(`❌ Error: ${error.message}`);
  }
});

bot.command('resume', async (ctx) => {
  if (!isAdmin(ctx)) return;

  const parts = ctx.message.text.split(' ');
  if (parts.length !== 2) return ctx.reply('Usage: /resume <jobId>');

  const jobId = parseInt(parts[1]);

  try {
    const jobResult = await pool.query('SELECT id, status, segments FROM jobs WHERE id = $1', [jobId]);
    if (jobResult.rows.length === 0) return ctx.reply(`❌ Job ${jobId} not found`);

    const job      = jobResult.rows[0];
    const segments = job.segments || [];
    const done     = segments.filter(s => s.imageUrl).length;

    let resumeStatus = 'segments_ready';
    if (job.status.includes('audio'))  resumeStatus = 'images_approved';
    else if (job.status.includes('image')) resumeStatus = 'segments_ready';
    else if (job.status.includes('text'))  resumeStatus = 'text_approved';

    await pool.query('UPDATE jobs SET status = $1, updated_at = NOW() WHERE id = $2', [resumeStatus, jobId]);

    ctx.reply(
      `✅ Job ${jobId} resumed!\n\n📊 Progress: ${done}/${segments.length} segments\n🔄 Status: ${resumeStatus}`
    );
  } catch (error) {
    ctx.reply(`❌ Error: ${error.message}`);
  }
});

bot.command('admin', (ctx) => {
  if (!isAdmin(ctx)) return;
  ctx.reply('🔐 Admin Panel Access Granted.');
});

bot.command('approve', async (ctx) => {
  if (!isAdmin(ctx)) return;

  const parts = ctx.message.text.split(' ');
  if (parts.length !== 3) return ctx.reply('Usage: /approve <telegramId> <credits>');

  const telegramId = String(parts[1]);
  const credits    = parseInt(parts[2]);

  if (isNaN(credits) || credits <= 0) return ctx.reply('❌ Invalid credit amount.');

  try {
    const transactionId = `admin_${ctx.from.id}_${telegramId}_${Date.now()}`;
    const result        = await setCredits(telegramId, credits, transactionId, 'admin_approval');

    if (result.alreadyProcessed) return ctx.reply(`⚠️ Credits already added to user ${telegramId} recently.`);

    const expiryDate = new Date(result.expiresAt);

    ctx.reply(
      `✅ *Credits Approved*\n\n👤 User: ${telegramId}\n💰 Credits: ${credits}\n📅 Expires: ${expiryDate.toDateString()}`,
      { parse_mode: 'Markdown' }
    );

    try {
      await bot.telegram.sendMessage(
        telegramId,
        `🎉 *Credits Received!*\n\n💰 Amount: *${credits}* credits\n📅 Expires: *${expiryDate.toDateString()}*\n\nUse /start to begin!`,
        { parse_mode: 'Markdown' }
      );
    } catch (error) {
      ctx.reply(`⚠️ Could not notify user ${telegramId}.`);
    }
  } catch (error) {
    ctx.reply(`❌ Error: ${error.message}`);
  }
});

bot.command('sendvideo', async (ctx) => {
  if (!isAdmin(ctx)) return;

  const parts = ctx.message.text.split(' ');
  if (parts.length !== 2) return ctx.reply('Usage: /sendvideo <telegramId>');

  const targetId = parts[1];
  if (!/^\d+$/.test(targetId)) return ctx.reply('❌ Invalid Telegram ID.');

  const prevState = userStates.get(ctx.chat.id) || {};
  userStates.set(ctx.chat.id, { ...prevState, sendVideoTo: targetId });
  ctx.reply('📹 Send the video you want to forward to the user.');
});

bot.command('quickvideo', async (ctx) => {
  if (!isAdmin(ctx)) return ctx.reply('❌ Admin only.');

  ctx.reply(
    '🚀 *Quick Video Generator*\n\nSend your config as JSON:\n\n' +
    '```json\n{\n  "script": "Your script",\n  "videotype": "longform",\n  "duration": 2,\n' +
    '  "voice": "Aria",\n  "content_flow": "news",\n  "media_type": "images",\n' +
    '  "status": "segments_ready"\n}\n```',
    { parse_mode: 'Markdown' }
  );

  const userData = userStates.get(ctx.chat.id) || {};
  userData.awaitingQuickVideo = true;
  userStates.set(ctx.chat.id, userData);
});

bot.command('cancelquick', async (ctx) => {
  if (!isAdmin(ctx)) return;
  const userData = userStates.get(ctx.chat.id) || {};
  if (userData.awaitingQuickVideo) {
    delete userData.awaitingQuickVideo;
    userStates.set(ctx.chat.id, userData);
    ctx.reply('❌ Quick video cancelled.');
  }
});

bot.command('deltrendtemplate', async (ctx) => {
  if (!isAdmin(ctx)) return ctx.reply('❌ Admin only.');

  const parts = ctx.message.text.split(' ');
  if (parts.length !== 2) return ctx.reply('Usage: /deltrendtemplate <subniche_id>');

  const subnicheId = parseInt(parts[1]);
  if (isNaN(subnicheId)) return ctx.reply('❌ Invalid subniche ID.');

  try {
    const { getSubnicheById } = require('./trend-db');
    const subniche = await getSubnicheById(subnicheId);
    if (!subniche) return ctx.reply(`❌ Template ${subnicheId} not found.`);

    // Escape the template name for MarkdownV2
    const escapedName = subniche.name.replace(/[_*[\]()~`>#+\-=|{}.!\\]/g, '\\$&');

    ctx.reply(
      `⚠️ *Delete Template Confirmation*\n\n` +
      `📋 Name: *${escapedName}*\n` +
      `📊 Channels: ${subniche.channel_count}\n\n` +
      `This will delete the template, all its channels, and all cached results\\. Are you sure?`,
      {
        parse_mode: 'MarkdownV2',
        reply_markup: {
          inline_keyboard: [[
            { text: '🗑 Yes, Delete', callback_data: `admin_del_template_${subnicheId}` },
            { text: '❌ Cancel',      callback_data: 'admin_del_template_cancel'        }
          ]]
        }
      }
    );
  } catch (err) {
    ctx.reply(`❌ Error: ${err.message}`);
  }
});

bot.command('listrendtemplates', async (ctx) => {
  if (!isAdmin(ctx)) return ctx.reply('❌ Admin only.');

  try {
    const { getAllSubniches } = require('./trend-db');
    const subniches = await getAllSubniches();

    if (subniches.length === 0) return ctx.reply('No templates found.');

    let msg = '📋 *All Trend Templates*\n\n';
    subniches.forEach(s => {
      msg +=
        `🆔 ID: \`${s.id}\`\n` +
        `📋 Name: *${s.name}*\n` +
        `${s.content_type === 'shorts' ? '📱 Shorts' : '🎬 Longform'} | ` +
        `${s.channel_count} channel(s)\n` +
        `👤 Created by: ${s.created_by || 'system'}\n\n`;
    });

    ctx.reply(msg, { parse_mode: 'Markdown' });
  } catch (err) {
    ctx.reply(`❌ Error: ${err.message}`);
  }
});

bot.command('listrendchannels', async (ctx) => {
  if (!isAdmin(ctx)) return ctx.reply('❌ Admin only.');

  const parts = ctx.message.text.split(' ');
  if (parts.length !== 2) return ctx.reply('Usage: /listrendchannels <subniche_id>');

  const subnicheId = parseInt(parts[1]);
  if (isNaN(subnicheId)) return ctx.reply('❌ Invalid subniche ID.');

  function escapeV2(text) {
    if (!text) return '';
    return String(text).replace(
      /[_*[\]()~`>#+\-=|{}.!\\<]/g,
      '\\$&'
    );
  }

  try {
    const { getSubnicheById, getChannelsForSubniche } = require('./trend-db');
    const subniche = await getSubnicheById(subnicheId);
    if (!subniche) return ctx.reply(`❌ Template ${subnicheId} not found.`);

    const channels = await getChannelsForSubniche(subnicheId);
    if (channels.length === 0) return ctx.reply('No channels in this template.');

    const escapedSubnicheName = escapeV2(subniche.name);

    let msg = `📋 *Channels in "${escapedSubnicheName}"*\n\n`;

    channels.forEach((ch, i) => {
      const channelDisplay = escapeV2(ch.channel_name || ch.channel_id);
      const channelHandle  = escapeV2(ch.channel_id);
      const channelRowId   = escapeV2(String(ch.id));

      msg +=
        `${i + 1}\\. 🆔 \`${channelRowId}\` — *${channelDisplay}*\n` +
        `   Handle: \`${channelHandle}\`\n\n`;
    });

    // Both < and > escaped
    msg += `\nTo remove a channel: /delrendchannel \\<channel\\_id\\>`;

    ctx.reply(msg, { parse_mode: 'MarkdownV2' });
  } catch (err) {
    ctx.reply(`❌ Error: ${err.message}`);
  }
});

bot.command('delrendchannel', async (ctx) => {
  if (!isAdmin(ctx)) return ctx.reply('❌ Admin only.');

  const parts = ctx.message.text.split(' ');
  if (parts.length !== 2) return ctx.reply('Usage: /delrendchannel <channel_row_id>');

  const channelRowId = parseInt(parts[1]);
  if (isNaN(channelRowId)) return ctx.reply('❌ Invalid channel ID. Use the numeric ID from /listrendchannels.');

  try {
    const { deleteChannel } = require('./trend-db');
    const deleted = await deleteChannel(channelRowId);

    if (!deleted) return ctx.reply(`❌ Channel ${channelRowId} not found.`);

    ctx.reply(
      `✅ Channel removed.\n\n` +
      `📋 Removed: *${deleted.channel_name || deleted.channel_id}*\n` +
      `From subniche ID: ${deleted.subniche_id}`,
      { parse_mode: 'Markdown' }
    );
  } catch (err) {
    ctx.reply(`❌ Error: ${err.message}`);
  }
});

bot.command('addrendchannel', async (ctx) => {
  if (!isAdmin(ctx)) return ctx.reply('❌ Admin only.');

  const parts = ctx.message.text.split(' ');
  if (parts.length !== 3) return ctx.reply('Usage: /addrendchannel <subniche_id> <@handle_or_url>');

  const subnicheId   = parseInt(parts[1]);
  const channelInput = parts[2];

  if (isNaN(subnicheId)) return ctx.reply('❌ Invalid subniche ID.');

  try {
    const { getSubnicheById, addChannel } = require('./trend-db');
    const { resolveChannel }              = require('./trend-fetcher');

    const subniche = await getSubnicheById(subnicheId);
    if (!subniche) return ctx.reply(`❌ Template ${subnicheId} not found.`);

    await ctx.reply('🔍 Resolving channel...');

    const resolved = await resolveChannel(channelInput);

    await addChannel({
      subniche_id:       subnicheId,
      channel_id:        channelInput,
      resolved_id:       resolved.resolved_id,
      channel_name:      resolved.channel_name,
      channel_thumbnail: resolved.channel_thumbnail,
      added_by:          ctx.from.id,
    });

    ctx.reply(
      `✅ *Channel Added*\n\n` +
      `📋 Template: *${subniche.name}*\n` +
      `📺 Channel: *${resolved.channel_name}*\n` +
      `🔗 Handle: \`${channelInput}\``,
      { parse_mode: 'Markdown' }
    );
  } catch (err) {
    ctx.reply(`❌ Error: ${err.message}`);
  }
});

bot.command('renamerendtemplate', async (ctx) => {
  if (!isAdmin(ctx)) return ctx.reply('❌ Admin only.');

  // Usage: /renamerendtemplate <subniche_id> New Name Here
  const parts   = ctx.message.text.split(' ');
  if (parts.length < 3) return ctx.reply('Usage: /renamerendtemplate <subniche_id> <new name>');

  const subnicheId = parseInt(parts[1]);
  const newName    = parts.slice(2).join(' ').trim();

  if (isNaN(subnicheId))    return ctx.reply('❌ Invalid subniche ID.');
  if (newName.length < 2)   return ctx.reply('❌ Name too short.');
  if (newName.length > 60)  return ctx.reply('❌ Name too long (max 60 characters).');

  try {
    const { getSubnicheById, renameSubniche } = require('./trend-db');

    const subniche = await getSubnicheById(subnicheId);
    if (!subniche) return ctx.reply(`❌ Template ${subnicheId} not found.`);

    await renameSubniche(subnicheId, newName);

    ctx.reply(
      `✅ *Template Renamed*\n\n` +
      `Old: *${subniche.name}*\n` +
      `New: *${newName}*`,
      { parse_mode: 'Markdown' }
    );
  } catch (err) {
    ctx.reply(`❌ Error: ${err.message}`);
  }
});

bot.command('changetrendtype', async (ctx) => {
  if (!isAdmin(ctx)) return ctx.reply('❌ Admin only.');

  const parts = ctx.message.text.split(' ');
  if (parts.length !== 3) return ctx.reply('Usage: /changetrendtype <subniche_id> <videos|shorts>');

  const subnicheId   = parseInt(parts[1]);
  const newType      = parts[2].toLowerCase();

  if (isNaN(subnicheId))                         return ctx.reply('❌ Invalid subniche ID.');
  if (!['videos', 'shorts'].includes(newType))   return ctx.reply('❌ Type must be "videos" or "shorts".');

  try {
    const { getSubnicheById, updateSubnicheType } = require('./trend-db');

    const subniche = await getSubnicheById(subnicheId);
    if (!subniche) return ctx.reply(`❌ Template ${subnicheId} not found.`);

    await updateSubnicheType(subnicheId, newType);

    ctx.reply(
      `✅ *Template Type Updated*\n\n` +
      `📋 Template: *${subniche.name}*\n` +
      `Old type: ${subniche.content_type}\n` +
      `New type: ${newType === 'shorts' ? '📱 Shorts' : '🎬 Longform Videos'}`,
      { parse_mode: 'Markdown' }
    );
  } catch (err) {
    ctx.reply(`❌ Error: ${err.message}`);
  }
});

// ============================================
// 🔍 SEGMENT INFO COMMAND
// ============================================

bot.command('segmentinfo', async (ctx) => {
  if (!isAdmin(ctx)) return ctx.reply('❌ Admin only.');

  const parts = ctx.message.text.split(' ');
  if (parts.length < 2) {
    return ctx.reply(
      '📋 *Segment Info*\n\n' +
      'Usage:\n' +
      '• `/segmentinfo <jobId>` — show all segments\n' +
      '• `/segmentinfo <jobId> <segmentIndex>` — show one segment',
      { parse_mode: 'Markdown' }
    );
  }

  const jobId        = parseInt(parts[1]);
  const segmentIndex = parts[2] !== undefined ? parseInt(parts[2]) : null;

  if (isNaN(jobId)) return ctx.reply('❌ Invalid job ID.');
  if (segmentIndex !== null && isNaN(segmentIndex)) {
    return ctx.reply('❌ Invalid segment index.');
  }

  try {
    const result = await pool.query(
      'SELECT id, user_id, status, segments, media_type, media_mode FROM jobs WHERE id = $1',
      [jobId]
    );

    if (result.rows.length === 0) {
      return ctx.reply(`❌ Job ${jobId} not found.`);
    }

    const job      = result.rows[0];
    const segments = job.segments || [];

    if (segments.length === 0) {
      return ctx.reply(`⚠️ Job ${jobId} has no segments yet.`);
    }

    // ── Single segment ───────────────────────────────────────────────
    if (segmentIndex !== null) {
      if (segmentIndex < 0 || segmentIndex >= segments.length) {
        return ctx.reply(
          `❌ Segment ${segmentIndex} not found.\n` +
          `Job ${jobId} has ${segments.length} segment(s) (0 to ${segments.length - 1}).`
        );
      }

      const seg = segments[segmentIndex];

      const hasImage    = !!seg.imageUrl;
      const hasVideo    = !!seg.videoUrl;
      const hasAudio    = !!seg.audioUrl;
      const isApproved  = !!seg.approved;
      const isVApproved = !!seg.videoApproved;

      const msg =
        `🔍 *Job ${jobId} — Segment ${segmentIndex + 1}/${segments.length}*\n\n` +
        `📝 *Text:*\n${(seg.text || 'N/A').substring(0, 300)}` +
        `${(seg.text || '').length > 300 ? '...' : ''}\n\n` +
        `🔎 *Query:* \`${seg.query || seg.imageQuery || 'N/A'}\`\n\n` +
        `⏱ *Duration:* ${seg.duration || 0}s\n\n` +
        `📊 *Media Status:*\n` +
        `  🖼️ Image: ${hasImage  ? '✅ ' + seg.imageUrl.substring(0, 60) + '...' : '❌ None'}\n` +
        `  🎬 Video: ${hasVideo  ? '✅ ' + seg.videoUrl.substring(0, 60) + '...' : '❌ None'}\n` +
        `  🎵 Audio: ${hasAudio  ? '✅ ' + seg.audioUrl.substring(0, 60) + '...' : '❌ None'}\n\n` +
        `✅ *Approvals:*\n` +
        `  Image approved: ${isApproved  ? '✅ Yes' : '❌ No'}\n` +
        `  Video approved: ${isVApproved ? '✅ Yes' : '❌ No'}\n\n` +
        `🔗 *Source:* ${seg.source || 'auto'}\n` +
        `📦 *Raw keys:* \`${Object.keys(seg).join(', ')}\``;

      return ctx.reply(msg, {
        parse_mode: 'Markdown',
        disable_web_page_preview: true
      });
    }

    // ── All segments overview ────────────────────────────────────────
    let msg =
      `📋 *Job ${jobId} — All Segments*\n` +
      `Status: \`${job.status}\` | Media: ${job.media_type} (${job.media_mode})\n` +
      `Total: ${segments.length} segment(s)\n\n`;

    segments.forEach((seg, i) => {
      const hasImage    = !!seg.imageUrl;
      const hasVideo    = !!seg.videoUrl;
      const hasAudio    = !!seg.audioUrl;
      const imgApproved = !!seg.approved;
      const vidApproved = !!seg.videoApproved;

      const imageStatus = hasImage
        ? (imgApproved ? '✅' : '⏳')
        : '❌';
      const videoStatus = hasVideo
        ? (vidApproved ? '✅' : '⏳')
        : '❌';
      const audioStatus = hasAudio ? '✅' : '❌';

      const preview = (seg.text || '').substring(0, 60);

      msg +=
        `*Seg ${i + 1}:* ${imageStatus}img ${videoStatus}vid ${audioStatus}aud\n` +
        `_${preview}${(seg.text || '').length > 60 ? '...' : ''}_\n` +
        `Query: \`${(seg.query || seg.imageQuery || 'N/A').substring(0, 40)}\`\n\n`;
    });

    // Split into chunks if too long for one message
    if (msg.length > 4000) {
      const chunks = [];
      let current  = '';
      const lines  = msg.split('\n');

      for (const line of lines) {
        if ((current + line + '\n').length > 4000) {
          chunks.push(current);
          current = '';
        }
        current += line + '\n';
      }
      if (current) chunks.push(current);

      for (const chunk of chunks) {
        await ctx.reply(chunk, {
          parse_mode: 'Markdown',
          disable_web_page_preview: true
        });
      }
    } else {
      ctx.reply(msg, {
        parse_mode: 'Markdown',
        disable_web_page_preview: true
      });
    }

  } catch (err) {
    console.error('segmentinfo error:', err);
    ctx.reply(`❌ Error: ${err.message}`);
  }
});

// ============================================
// 🔄 RESET SEGMENT COMMAND
// ============================================

bot.command('resetsegment', async (ctx) => {
  if (!isAdmin(ctx)) return ctx.reply('❌ Admin only.');

  const parts = ctx.message.text.split(' ');
  if (parts.length < 3) {
    return ctx.reply(
      '🔄 *Reset Segment*\n\n' +
      'Resets segment(s) back to before media was fetched.\n\n' +
      'Usage:\n' +
      '• `/resetsegment <jobId> <segmentIndex>` — reset one segment\n' +
      '• `/resetsegment <jobId> all` — reset all segments',
      { parse_mode: 'Markdown' }
    );
  }

  const jobId       = parseInt(parts[1]);
  const targetInput = parts[2].toLowerCase();

  if (isNaN(jobId)) return ctx.reply('❌ Invalid job ID.');

  const resetAll     = targetInput === 'all';
  const segmentIndex = resetAll ? null : parseInt(targetInput);

  if (!resetAll && isNaN(segmentIndex)) {
    return ctx.reply('❌ Invalid segment index. Use a number or "all".');
  }

  try {
    const result = await pool.query(
      'SELECT id, status, segments FROM jobs WHERE id = $1',
      [jobId]
    );

    if (result.rows.length === 0) {
      return ctx.reply(`❌ Job ${jobId} not found.`);
    }

    const job      = result.rows[0];
    const segments = job.segments || [];

    if (segments.length === 0) {
      return ctx.reply(`⚠️ Job ${jobId} has no segments to reset.`);
    }

    if (!resetAll && (segmentIndex < 0 || segmentIndex >= segments.length)) {
      return ctx.reply(
        `❌ Segment ${segmentIndex} not found.\n` +
        `Job ${jobId} has ${segments.length} segment(s) (0 to ${segments.length - 1}).`
      );
    }
// ── NEW GUARD ─────────────────────────────────────────────────────
    const targets = resetAll ? segments : [segments[segmentIndex]];
    if (targets.some(s => !s.duration || s.duration <= 0)) {
      return ctx.reply(
        '❌ A segment has no duration. Reset would break clip filling. Fix the duration first.'
      );
    }
    // ── Reset function — strips all media data from a segment ────────
    // Keeps: text, query, imageQuery, duration (placeholder)
    // Removes: imageUrl, videoUrl, audioUrl, approved,
    //          videoApproved, source, thumbnailUrl
    function resetSegmentMedia(seg) {
  const {
    imageUrl, videoUrl, thumbnailUrl, approved, videoApproved, source,
    imageCandidates,
    clips, clipsDurationFilled, clipsComplete, multiImage,
    ...keep                       // text, query, duration, audioUrl, etc.
  } = seg;
  return {
    ...keep,
    clips: [],
    clipsDurationFilled: 0,
    clipsTargetDuration: seg.duration,
    clipsComplete: false,
  };
}

    let updatedSegments;
    let resetCount = 0;

    if (resetAll) {
      updatedSegments = segments.map(seg => {
        resetCount++;
        return resetSegmentMedia(seg);
      });
    } else {
      updatedSegments = segments.map((seg, i) => {
        if (i === segmentIndex) {
          resetCount++;
          return resetSegmentMedia(seg);
        }
        return seg;
      });
    }

    // ── Determine what status to roll back to ────────────────────────
    // Rolling back to segments_ready means worker will re-fetch media
    const rollbackStatus = 'clip_filling';

    await pool.query(
      `UPDATE jobs
       SET segments      = $1,
           status        = $2,
           error_message = NULL,
           updated_at    = NOW()
       WHERE id = $3`,
      [JSON.stringify(updatedSegments), rollbackStatus, jobId]
    );

    // Wake worker to re-process
    await wakeWorker(jobId, 'segment_reset');

    const target = resetAll
      ? `all ${resetCount} segment(s)`
      : `segment ${segmentIndex + 1}`;

    ctx.reply(
      `✅ *Segment Reset Complete*\n\n` +
      `🎬 Job: \`${jobId}\`\n` +
      `🔄 Reset: ${target}\n` +
      `📊 New status: \`${rollbackStatus}\`\n\n` +
      `Worker has been notified to re-fetch media.`,
      { parse_mode: 'Markdown' }
    );

  } catch (err) {
    console.error('resetsegment error:', err);
    ctx.reply(`❌ Error: ${err.message}`);
  }
});

// ============================================
// 💬 USER COMMANDS
// ============================================

bot.command(['credit', 'credits'], async (ctx) => {
  const creditInfo = await getCredits(ctx.chat.id);

  if (creditInfo.isExpired) {
    return ctx.reply(
      `⏳ *Your credits have expired*\n\n💰 Expired Balance: ${creditInfo.amount} credits\n\nPlease contact /support to renew.`,
      { parse_mode: 'Markdown' }
    );
  }

  if (!creditInfo.expiresAt) {
    return ctx.reply(`💰 You have ${creditInfo.amount} credit(s) left.`);
  }

  const expiryDate = new Date(creditInfo.expiresAt);
  const daysLeft   = Math.ceil((expiryDate - new Date()) / (1000 * 60 * 60 * 24));

  ctx.reply(
    `💰 *Your Credits*\n\nBalance: *${creditInfo.amount}* credit(s)\n` +
    `Expires: *${expiryDate.toDateString()}*\n⏰ Days left: *${daysLeft}*\n\nNeed more? Contact /support!`,
    { parse_mode: 'Markdown' }
  );
});

bot.command('status', async (ctx) => {
  const creditInfo = await getCredits(ctx.chat.id);
  let statusMsg    = `🧾 *Your Status*\n\n`;

  if (creditInfo.isExpired) {
    statusMsg += `💰 Credits: ${creditInfo.amount} (Expired)\n📅 Expired: ${new Date(creditInfo.expiresAt).toDateString()}\n\n⚠️ Contact /support to top up.`;
  } else if (creditInfo.expiresAt) {
    const expiryDate = new Date(creditInfo.expiresAt);
    const daysLeft   = Math.ceil((expiryDate - new Date()) / (1000 * 60 * 60 * 24));
    statusMsg += `💰 Credits: *${creditInfo.amount}*\n📅 Expires: ${expiryDate.toDateString()}\n⏰ Days left: *${daysLeft}*`;
  } else {
    statusMsg += `💰 Credits: ${creditInfo.amount}\n📅 No expiration set`;
  }

  ctx.reply(statusMsg, { parse_mode: 'Markdown' });
});

bot.command('mydashboard', async (ctx) => {
  await createSessionIfNotExists(ctx.chat.id);
  const creditInfo = await getCredits(ctx.chat.id);
  let msg          = `📊 *Your Dashboard*\n\n`;

  if (creditInfo.isExpired) {
    msg += `💰 Credits: ${creditInfo.amount} *(Expired)*\n📅 Expired: ${new Date(creditInfo.expiresAt).toDateString()}\n\n⚠️ Contact /support`;
  } else if (creditInfo.expiresAt) {
    const expiryDate = new Date(creditInfo.expiresAt);
    const daysLeft   = Math.ceil((expiryDate - new Date()) / (1000 * 60 * 60 * 24));
    msg += `💰 Credits: *${creditInfo.amount}*\n📅 Expires: ${expiryDate.toDateString()}\n⏰ Days Left: *${daysLeft} day(s)*`;
  } else {
    msg += `💰 Credits: ${creditInfo.amount}\n📅 No expiration`;
  }

  return ctx.replyWithMarkdown(msg, { disable_web_page_preview: true });
});

bot.command('samples', async (ctx) => {
  try {
    await ctx.reply('🎬 *Sample videos:*', { parse_mode: 'Markdown' });

    const samplesDir = path.join(__dirname, 'sample-videos');
    if (!fs.existsSync(samplesDir)) return ctx.reply('⚠️ No sample videos available.');

    const files = fs.readdirSync(samplesDir).filter(f =>
      f.endsWith('.mp4') || f.endsWith('.mov') || f.endsWith('.avi')
    );

    if (files.length === 0) return ctx.reply('⚠️ No sample videos found.');

    for (let i = 0; i < files.length; i++) {
      try {
        await ctx.replyWithVideo(
          { source: path.join(samplesDir, files[i]) },
          { caption: `🎥 *Sample ${i + 1}*`, parse_mode: 'Markdown', supports_streaming: true }
        );
      } catch (err) {
        console.warn(`⚠️ Could not send sample: ${files[i]}`);
      }
    }

    await ctx.reply('✨ Use /start to create your own!', { parse_mode: 'Markdown' });
  } catch (error) {
    ctx.reply('❌ Error loading samples.');
  }
});

bot.command('demo', async (ctx) => {
  await ctx.reply(
    '📚 *Step-by-step guide on how to use Tubecelerator*\n\n' +
    '▶️ Watch here:\nhttps://youtu.be/aaZzVXXHiPY?si=aOOkhuz2JtP65UHi\n\n' +
    '✨ Ready? Use /start\n💬 Need help? Use /support',
    { parse_mode: 'Markdown', disable_web_page_preview: false }
  );
});

bot.command('support', async (ctx) => {
  const userData       = userStates.get(ctx.chat.id) || {};
  userData.supportMode = true;
  userStates.set(ctx.chat.id, userData);
  await setUserSession(ctx.chat.id, { supportMode: true, expectingHash: false });

  ctx.reply(
    '💬 *Support Mode Activated*\n\nSend your message and our team will respond shortly.',
    { parse_mode: 'Markdown' }
  );
});

bot.command('endsupport', async (ctx) => {
  if (!isAdmin(ctx)) {
    const userData = userStates.get(ctx.chat.id) || {};
    delete userData.supportMode;
    userStates.set(ctx.chat.id, userData);
    await setUserSession(ctx.chat.id, { supportMode: false });
    return ctx.reply('✅ Support mode ended. Use /support to start a new session.');
  }

  const parts    = ctx.message.text.split(' ');
  if (parts.length !== 2) return ctx.reply('Usage: /endsupport <telegramId>');

  const targetId = Number(parts[1]);
  if (isNaN(targetId)) return ctx.reply('❌ Invalid Telegram ID.');

  const state = userStates.get(targetId);
  if (state?.supportMode) { delete state.supportMode; userStates.set(targetId, state); }
  await setUserSession(targetId, { supportMode: false });

  try {
    await bot.telegram.sendMessage(targetId, '✅ Your support session has been closed. Type /support to start a new one.');
    ctx.reply(`✅ Support ended for user ${targetId}.`);
  } catch (err) {
    ctx.reply(`⚠️ Support ended but could not notify user ${targetId}.`);
  }
});

bot.command('startsupport', async (ctx) => {
  if (!isAdmin(ctx)) return;

  const parts    = ctx.message.text.split(' ');
  if (parts.length !== 2) return ctx.reply('Usage: /startsupport <telegramId>');

  const targetId = parts[1];
  if (!/^\d+$/.test(targetId)) return ctx.reply('❌ Invalid Telegram ID.');

  try {
    const userState       = userStates.get(Number(targetId)) || {};
    userState.supportMode = true;
    userStates.set(Number(targetId), userState);
    await setUserSession(targetId, { supportMode: true, expectingHash: false });

    await bot.telegram.sendMessage(
      targetId,
      '💬 *Support Mode Activated*\n\nAn admin has opened a support session with you.',
      { parse_mode: 'Markdown' }
    );
    ctx.reply(`✅ Support mode enabled for user ${targetId}.`);
  } catch (err) {
    ctx.reply(`❌ Failed: ${err.message}`);
  }
});

async function sendClipFillResult(ctx, jobId, segmentIndex, data) {
  const { filledDuration, targetDuration, isComplete, remaining, tooSmallToFill } = data;
  const clipDuration = data.clipDuration ?? data.trimmedDuration ?? 0;

  const pct    = Math.min(100, Math.round((filledDuration / targetDuration) * 100));
  const filled = Math.round(pct / 10);
  const bar    = '█'.repeat(filled) + '░'.repeat(10 - filled);

  if (isComplete) {
    await axios.post(`${WORKER_BASE_URL}/wake-up`, {
      jobId, action: 'clip_video_uploaded', timestamp: Date.now()
    });
    return ctx.reply(
      `✅ *Clip added!* (${clipDuration.toFixed(1)}s)\n\n${bar} ${pct}%\n` +
      `Filled: *${filledDuration.toFixed(1)}s* / *${targetDuration.toFixed(1)}s*\n\n` +
      `✅ *Segment complete!* Moving to next...`,
      { parse_mode: 'Markdown' }
    );
  }

  if (tooSmallToFill) {
    return ctx.reply(
      `✅ *Clip added!* (${clipDuration.toFixed(1)}s)\n\n${bar} ${pct}%\n` +
      `Filled: *${filledDuration.toFixed(1)}s* / *${targetDuration.toFixed(1)}s*\n` +
      `Remaining: *${remaining.toFixed(2)}s*\n\n` +
      `The remaining duration is too short for a new clip.\nChoose how to fill it:`,
      {
        parse_mode: 'Markdown',
        reply_markup: { inline_keyboard: [[
          { text: '🔁 Fill with Reverse/Rewind', callback_data: `reverse_fill_${jobId}_${segmentIndex}` },
          { text: '📸 Upload Image Anyway',       callback_data: `upload_clip_image_${jobId}_${segmentIndex}` }
        ]] }
      }
    );
  }

  return ctx.reply(
    `✅ *Clip added!* (${clipDuration.toFixed(1)}s)\n\n${bar} ${pct}%\n` +
    `Filled: *${filledDuration.toFixed(1)}s* / *${targetDuration.toFixed(1)}s*\n` +
    `Remaining: *${remaining.toFixed(1)}s*\n\n` +
    `Upload another clip or image to fill the remaining time:`,
    {
      parse_mode: 'Markdown',
      reply_markup: { inline_keyboard: [[
  { text: '🎬 Upload Video Clip', callback_data: `upload_clip_video_${jobId}_${segmentIndex}` },
  { text: '🖼️ Upload Image',       callback_data: `upload_clip_image_${jobId}_${segmentIndex}` }
],[
  { text: '🔗 Submit Link', callback_data: `upload_link_clip_${jobId}_${segmentIndex}` }
],[
  { text: '🖼 Multiple images', callback_data: `multi_images_${jobId}_${segmentIndex}` }
]] }
    }
  );
}

// ============================================
// 📞 CALLBACK QUERY HANDLER
// ============================================

bot.on('callback_query', async (ctx) => {
  const callbackData = ctx.callbackQuery.data;

  console.log('Callback:', callbackData, '| User:', ctx.from.id);

  try {
    if (await multiImage.handleCallback(ctx, callbackData)) return;
    
    if (callbackData.startsWith('link_use_')) {
  const [, , jobId, segmentIndex] = callbackData.split('_');
  const userData = userStates.get(ctx.chat.id) || {};
  const preview = userData.linkPreview;

  if (!preview || preview.jobId != jobId || preview.segmentIndex != parseInt(segmentIndex)) {
    await ctx.answerCbQuery('Session expired, please resubmit the link.');
    return;
  }

  await ctx.answerCbQuery();
  await ctx.reply('⏳ Processing...');

  try {
    const res = await axios.post(`${WORKER_BASE_URL}/finalize-link-video`, {
    jobId: preview.jobId,
    segmentIndex: preview.segmentIndex,
    tempKey: preview.tempKey,
    type: preview.type || 'segment',
    trimStart: 0,
    trimEnd: preview.duration
  }, { timeout: 60000 });

       delete userData.linkPreview;
    userStates.set(ctx.chat.id, userData);

    return sendClipFillResult(ctx, jobId, segmentIndex, res.data);
  } catch (err) {
    await ctx.reply(`❌ Failed to finalize: ${err.response?.data?.error || err.message}`);
  }
  return;
}
    if (callbackData.startsWith('link_trim_')) {
  const [, , jobId, segmentIndex] = callbackData.split('_');
  const userData = userStates.get(ctx.chat.id) || {};
  const preview = userData.linkPreview;

  if (!preview || preview.jobId != jobId || preview.segmentIndex != parseInt(segmentIndex)) {
    await ctx.answerCbQuery('Session expired, please resubmit the link.');
    return;
  }

  userData.awaitingLinkTrimInput = { ...preview };
  userStates.set(ctx.chat.id, userData);

  await ctx.answerCbQuery();
  return ctx.reply(
    `✂️ Send the trim range as \`M:SS - M:SS\` (max 3s):\n` +
    `Example: \`0:02 - 0:05\``,
    { parse_mode: 'Markdown' }
  );
}
    if (callbackData.startsWith('upload_link_')) {
  const parts = callbackData.split('_'); // upload, link, type, jobId, segmentIndex
  const type = parts[2];
  const jobId = parts[3];
  const segmentIndex = parseInt(parts[4]);
  const userData = userStates.get(ctx.chat.id) || {};
  userData.awaitingVideoLink = { jobId, segmentIndex, type };
  userStates.set(ctx.chat.id, userData);
  await ctx.answerCbQuery();
  return ctx.reply('🔗 Paste the video link (TikTok, Instagram, YouTube, X, Facebook, etc.):');
}
    // ── Reverse fill segment ──────────────────────────────────────────
if (callbackData.startsWith('reverse_fill_')) {
  const parts        = callbackData.split('_');
  // format: reverse_fill_{jobId}_{segmentIndex}
  const jobId        = parts[2];
  const segmentIndex = parseInt(parts[3]);

  try {
    await ctx.answerCbQuery('Applying reverse fill... 🔁');

    const response = await axios.post(
      `${WORKER_BASE_URL}/reverse-fill-segment`,
      { jobId: parseInt(jobId), segmentIndex }
    );

    if (response.data.success) {
      await wakeWorker(jobId, 'reverse_fill_applied');

      try {
        await ctx.editMessageReplyMarkup({ inline_keyboard: [] });
      } catch (_) {}

      await ctx.reply(
        `🔁 *Reverse fill applied for Segment ${segmentIndex + 1}!*\n\n` +
        `The existing clips will loop in reverse to fill the ` +
        `remaining *${response.data.reverseFillDuration.toFixed(2)}s*.\n\n` +
        `Moving to next segment...`,
        { parse_mode: 'Markdown' }
      );

    } else {
      await ctx.reply('❌ Failed to apply reverse fill. Please try again.');
    }

  } catch (err) {
    console.error('Reverse fill error:', err.message);
    await ctx.reply('❌ Error applying reverse fill. Please try again.');
  }
  return;
}
    // ── Upload video clip (manual clip-filling mode) ──────────────────
if (callbackData.startsWith('upload_clip_video_')) {
  const parts        = callbackData.split('_');
  // format: upload_clip_video_{jobId}_{segmentIndex}
  const jobId        = parts[3];
  const segmentIndex = parseInt(parts[4]);

  const userData = userStates.get(ctx.chat.id) || {};
  userData.uploadingClipVideo = { jobId, segmentIndex };
  userStates.set(ctx.chat.id, userData);

  try {
    await ctx.editMessageReplyMarkup({ inline_keyboard: [] });
  } catch (_) {}

  await ctx.reply(
    `🎬 *Upload Video Clip for Segment ${segmentIndex + 1}*\n\n` +
    `Send your video clip now.\n\n` +
    `⚠️ It will be automatically trimmed to ≤3 seconds.`,
    { parse_mode: 'Markdown' }
  );

  await ctx.answerCbQuery('Send your video clip 🎬');
  return;
}

// ── Upload image clip (manual clip-filling mode) ──────────────────
if (callbackData.startsWith('upload_clip_image_')) {
  const parts        = callbackData.split('_');
  // format: upload_clip_image_{jobId}_{segmentIndex}
  const jobId        = parts[3];
  const segmentIndex = parseInt(parts[4]);

  const userData = userStates.get(ctx.chat.id) || {};
  userData.uploadingClipImage = { jobId, segmentIndex };
  userStates.set(ctx.chat.id, userData);

  try {
    await ctx.editMessageReplyMarkup({ inline_keyboard: [] });
  } catch (_) {}

  await ctx.reply(
    `🖼️ *Upload Image for Segment ${segmentIndex + 1}*\n\n` +
    `Send your image now.\n\n` +
    `✨ It will fill the remaining segment duration with motion effects.`,
    { parse_mode: 'Markdown' }
  );

  await ctx.answerCbQuery('Send your image 🖼️');
  return;
}

// ── Proceed to next segment (after image upload with clips existing) ─
if (callbackData.startsWith('proceed_segment_')) {
  const parts        = callbackData.split('_');
  const jobId        = parts[2];
  const segmentIndex = parseInt(parts[3]);

  try {
    await ctx.answerCbQuery('Moving to next segment...');

    const response = await axios.post(
      `${WORKER_BASE_URL}/proceed-segment`,
      { jobId: parseInt(jobId), segmentIndex }
    );

    if (response.data.success) {
      await wakeWorker(jobId, 'segment_proceeded');

      try {
        await ctx.editMessageReplyMarkup({ inline_keyboard: [] });
      } catch (_) {}

      await ctx.reply(
        `✅ *Segment ${segmentIndex + 1} complete!*\n\nMoving to next segment...`,
        { parse_mode: 'Markdown' }
      );
    } else {
      await ctx.reply('❌ Failed to proceed. Please try again.');
    }
  } catch (err) {
    console.error('Proceed segment error:', err.message);
    await ctx.reply('❌ Error. Please try again.');
  }
  return;
}

// ── Add more clips to segment ──────────────────────────────────────
if (callbackData.startsWith('add_more_clips_')) {
  const parts        = callbackData.split('_');
  const jobId        = parts[3];
  const segmentIndex = parseInt(parts[4]);

  await ctx.answerCbQuery('Upload more clips');

  try {
    await ctx.editMessageReplyMarkup({ inline_keyboard: [] });
  } catch (_) {}

  // Re-fetch current state
  const jobInfo = await getJobInfo(parseInt(jobId));
  if (!jobInfo) {
    return ctx.reply('❌ Job not found.');
  }

  const seg             = (jobInfo.segments || [])[segmentIndex];
  const filledDuration  = seg?.clipsDurationFilled  || 0;
  const targetDuration  = seg?.clipsTargetDuration  || seg?.duration || 5;
  const remainingDuration = Math.max(0, targetDuration - filledDuration);

  await ctx.reply(
    `🎬 *Segment ${segmentIndex + 1} — Add More Clips*\n\n` +
    `⏱ Filled: *${filledDuration.toFixed(1)}s* / *${targetDuration.toFixed(1)}s*\n` +
    `Remaining: *${remainingDuration.toFixed(1)}s*\n\n` +
    `Upload another clip:`,
    {
      parse_mode: 'Markdown',
      reply_markup: {
        inline_keyboard: [[
          {
            text:          '🎬 Upload Video Clip',
            callback_data: `upload_clip_video_${jobId}_${segmentIndex}`
          },
          {
            text:          '🖼️ Upload Image',
            callback_data: `upload_clip_image_${jobId}_${segmentIndex}`
          }
       ],[
  { text: '🔗 Submit Link', callback_data: `upload_link_clip_${jobId}_${segmentIndex}` }
],[
  { text: '🖼 Multiple images', callback_data: `multi_images_${jobId}_${segmentIndex}` }
]]
      }
    }
  );
  return;
}
    
    // ── Admin delete template confirmation ────────────────────────────
if (callbackData.startsWith('admin_del_template_')) {
  if (!isAdmin(ctx)) return ctx.answerCbQuery('❌ Admin only', true);

  const subnicheId = parseInt(callbackData.replace('admin_del_template_', ''));
  try {
    const { deleteSubniche } = require('./trend-db');
    const deleted = await deleteSubniche(subnicheId);

    await ctx.editMessageText(
      `🗑 *Template Deleted*\n\n` +
      `📋 *${deleted.name}* and all its channels and cached results have been removed.`,
      { parse_mode: 'Markdown' }
    );
    await ctx.answerCbQuery('✅ Deleted');
  } catch (err) {
    await ctx.answerCbQuery('❌ Delete failed', true);
    await ctx.editMessageText(`❌ Failed to delete: ${err.message}`);
  }
  return;
}

// ── Admin delete template cancel ──────────────────────────────────
if (callbackData === 'admin_del_template_cancel') {
  await ctx.editMessageText('❌ Deletion cancelled.');
  await ctx.answerCbQuery('Cancelled');
  return;
}
    // ── Audio generation confirm ──────────────────────────────────────
if (callbackData === 'confirm_audio_generate') {
  await ctx.answerCbQuery('Processing...');

  const userData = userStates.get(ctx.chat.id) || {};

  if (!userData.pendingAudioText || !userData.voice) {
    await ctx.editMessageText(
      '❌ Session expired. Please use /start to begin again.'
    );
    return;
  }

  const wordCount = userData.pendingAudioWordCount ||
                    userData.pendingAudioText.split(/\s+/).length;

  // ── Deduct credits first ──────────────────────────────────────
  const deduction = await tryDeductAudioCredits(ctx, wordCount);

  if (!deduction.success) {
    await ctx.editMessageText(
      `❌ *Insufficient Credits*\n\n` +
      `Required: *${deduction.creditCost}* credits\n` +
      `You have: *${deduction.currentCredits}* credits\n\n` +
      `Contact /support to top up.`,
      { parse_mode: 'Markdown' }
    );
    userStates.delete(ctx.chat.id);
    return;
  }

  // ── Capture before clearing state ────────────────────────────
  const audioText = userData.pendingAudioText;
  const voice     = userData.voice;
  userStates.delete(ctx.chat.id);

  // ── POST to backend — worker picks it up from there ──────────
  try {
    const response = await axios.post(
      `${BACKEND_BASE_URL}/generate-audio`,
      {
        user_id: ctx.chat.id,
        text:    audioText,
        voice,
      },
      { timeout: 10000 }
    );

    if (response.data.success) {
      const jobId = response.data.jobId;

      await ctx.editMessageText(
        `✅ *${deduction.creditCost} credit(s) deducted*\n` +
        `💰 Remaining: *${deduction.remaining}*\n\n` +
        `🎙️ Generating audio with *${voice}*...\n\n` +
        `🆔 Job ID: \`${jobId}\`\n\n` +
        `You'll receive your MP3 shortly ⏳`,
        { parse_mode: 'Markdown' }
      );

      console.log(
        `✅ Audio job ${jobId} submitted for user ${ctx.chat.id}`
      );

    } else {
      throw new Error(response.data.error || 'Backend rejected the request');
    }

  } catch (submitErr) {
    console.error('Failed to submit audio job:', submitErr.message);

    // ── Refund credits since job never started ────────────────
    try {
      await setCredits(
        String(ctx.chat.id),
        deduction.creditCost,
        `refund_audio_submit_${Date.now()}`,
        'audio_submit_failed'
      );
      console.log(
        `💰 Refunded ${deduction.creditCost} credits to user ${ctx.chat.id}`
      );
    } catch (refundErr) {
      console.error('Refund failed:', refundErr.message);
    }

    await ctx.editMessageText(
      `❌ *Failed to start audio generation*\n\n` +
      `Your *${deduction.creditCost}* credit(s) have been refunded.\n\n` +
      `Please try again or contact /support.`,
      { parse_mode: 'Markdown' }
    );
  }

  return;
}
    
    // ── Job approval (admin) ──────────────────────────────────────────
    if (callbackData.startsWith('approve_job_')) {
      if (!isAdmin(ctx)) return ctx.answerCbQuery('❌ Admin only', true);

      const jobId = callbackData.replace('approve_job_', '');
      try {
        const response = await axios.post(`${WORKER_BASE_URL}/approve-job`, { jobId: parseInt(jobId) });
        if (response.data.success) {
          const job = response.data.job;
          await wakeWorker(jobId, 'job_approved');
          await ctx.editMessageText(
            `✅ *VIDEO APPROVED*\n\n🎬 Job ID: ${jobId}\n*Approved by:* @${ctx.from.username || ctx.from.first_name}`,
            { parse_mode: 'Markdown' }
          );
          await ctx.answerCbQuery('✅ Approved! Processing started.');
          await bot.telegram.sendMessage(
            job.user_id,
            '✅ *Your video request has been approved!*\n\n🎬 Processing has started.',
            { parse_mode: 'Markdown' }
          );
        } else {
          await ctx.answerCbQuery('❌ Failed to approve', true);
        }
      } catch (error) {
        await ctx.answerCbQuery('❌ Error', true);
      }
      return;
    }

    // ── Image segment approval ────────────────────────────────────────
    if (callbackData.startsWith('approve_segment_')) {
      const parts        = callbackData.split('_');
      const jobId        = parts[2];
      const segmentIndex = parts[3];

      try {
        const response = await axios.post(`${WORKER_BASE_URL}/approve-segment`, {
          jobId: parseInt(jobId), segmentIndex: parseInt(segmentIndex)
        });
        if (response.data.success) {
          await wakeWorker(jobId, 'segment_approved');
          await ctx.editMessageCaption(`✅ *Segment ${parseInt(segmentIndex) + 1} Approved!*\n\nMoving to next...`, { parse_mode: 'Markdown' });
          await ctx.answerCbQuery('Approved!');
        } else {
          await ctx.answerCbQuery('Failed to approve', true);
        }
      } catch (error) {
        await ctx.answerCbQuery('Error processing request', true);
      }
      return;
    }

    // ── Image segment refetch ─────────────────────────────────────────
    if (callbackData.startsWith('refetch_segment_')) {
      const parts        = callbackData.split('_');
      const jobId        = parts[2];
      const segmentIndex = parts[3];
      const creditCost   = 1;

      const currentCredits = await getCredits(ctx.chat.id);
      if (currentCredits.amount < creditCost) {
        return ctx.answerCbQuery(`Insufficient credits. Need ${creditCost}`, true);
      }
      await useCredits(ctx.chat.id, creditCost);

      try {
        const success = await triggerSegmentRefetch(parseInt(jobId), parseInt(segmentIndex));
        if (success) {
          await wakeWorker(jobId, 'segment_refetch');
          await ctx.editMessageCaption(`🔄 *Refetching image for Segment ${parseInt(segmentIndex) + 1}...*\n\n*${creditCost} credit deducted*`, { parse_mode: 'Markdown' });
          await ctx.answerCbQuery(`Refetching... ${creditCost} credit deducted`);
        } else {
          await ctx.answerCbQuery('Failed to trigger refetch', true);
        }
      } catch (error) {
        await ctx.answerCbQuery('Error processing request', true);
      }
      return;
    }

    // ── Image segment upload ──────────────────────────────────────────
    if (callbackData.startsWith('upload_segment_')) {
  const parts        = callbackData.split('_');
  const jobId        = parts[2];
  const segmentIndex = parts[3];

  const userData = userStates.get(ctx.chat.id) || {};
  userData.uploadingSegmentImage = { jobId, segmentIndex: parseInt(segmentIndex) };
  userStates.set(ctx.chat.id, userData);

  try {
    // Message has a photo/video — edit caption
    await ctx.editMessageCaption(
      `📤 *Upload Image for Segment ${parseInt(segmentIndex) + 1}*\n\nPlease send your image now:`,
      { parse_mode: 'Markdown' }
    );
  } catch (editErr) {
    // Message is plain text (e.g. from manual mode upload request) — edit text instead
    try {
      await ctx.editMessageText(
        `📤 *Upload Image for Segment ${parseInt(segmentIndex) + 1}*\n\nPlease send your image now:`,
        { parse_mode: 'Markdown' }
      );
    } catch (textErr) {
      // If both fail, just send a new message
      await ctx.reply(
        `📤 *Upload Image for Segment ${parseInt(segmentIndex) + 1}*\n\nPlease send your image now:`,
        { parse_mode: 'Markdown' }
      );
    }
  }

  await ctx.answerCbQuery('Send your image');
  return;
}
    // ── Video segment upload (user uploads their own video) ──────────
if (callbackData.startsWith('upload_video_')) {
  const parts        = callbackData.split('_');
  const jobId        = parts[2];
  const segmentIndex = parts[3];

  const userData = userStates.get(ctx.chat.id) || {};
  userData.uploadingSegmentVideo = {
    jobId,
    segmentIndex: parseInt(segmentIndex)
  };
  userStates.set(ctx.chat.id, userData);

  const uploadMsg =
    `📤 *Upload Video for Segment ${parseInt(segmentIndex) + 1}*\n\n` +
    `Please send your video clip now:\n\n` +
    `📋 *Requirements:*\n` +
    `• Max size: 50MB\n` +
    `• Formats: MP4, MOV, AVI\n` +
    `• Recommended: landscape for longform, portrait for shorts/reels`;

  try {
    await ctx.editMessageCaption(uploadMsg, { parse_mode: 'Markdown' });
  } catch (editErr) {
    try {
      await ctx.editMessageText(uploadMsg, { parse_mode: 'Markdown' });
    } catch (textErr) {
      await ctx.reply(uploadMsg, { parse_mode: 'Markdown' });
    }
  }

  await ctx.answerCbQuery('Send your video clip now 📤');
  return;
}
        // ── Video segment trim ────────────────────────────────────────────
    if (callbackData.startsWith('trim_video_')) {
      const parts        = callbackData.split('_');
      const jobId        = parts[2];
      const segmentIndex = parseInt(parts[3]);

      // Store trim intent in userStates
      const userData = userStates.get(ctx.chat.id) || {};
      userData.awaitingTrimInput = { jobId, segmentIndex };
      userStates.set(ctx.chat.id, userData);

      try {
        await ctx.editMessageCaption(
          `✂️ *Trim Video — Segment ${segmentIndex + 1}*\n\n` +
          `Type the time range you want to use:\n\n` +
          `*Format:* \`0:20 - 0:45\`\n\n` +
          `*Examples:*\n` +
          `• \`0:00 - 0:30\` — first 30 seconds\n` +
          `• \`0:15 - 0:45\` — 15s to 45s\n` +
          `• \`1:00 - 1:30\` — 1min to 1min30s\n\n` +
          `⏱ The selected clip will loop to fill the segment duration if needed.`,
          { parse_mode: 'Markdown' }
        );
      } catch (editErr) {
        // If message has no caption (text message fallback)
        await ctx.reply(
          `✂️ *Trim Video — Segment ${segmentIndex + 1}*\n\n` +
          `Type the time range you want to use:\n\n` +
          `*Format:* \`0:20 - 0:45\`\n\n` +
          `*Examples:*\n` +
          `• \`0:00 - 0:30\` — first 30 seconds\n` +
          `• \`0:15 - 0:45\` — 15s to 45s\n` +
          `• \`1:00 - 1:30\` — 1min to 1min30s\n\n` +
          `⏱ The selected clip will loop to fill the segment duration if needed.`,
          { parse_mode: 'Markdown' }
        );
      }

      await ctx.answerCbQuery('Type your time range ✂️');
      return;
    }
    
    
    // ── Video segment approval ────────────────────────────────────────
    if (callbackData.startsWith('approve_video_')) {
      const parts        = callbackData.split('_');
      const jobId        = parseInt(parts[2]);
      const segmentIndex = parseInt(parts[3]);

      try {
        const response = await axios.post(`${WORKER_BASE_URL}/approve-video-segment`, { jobId, segmentIndex });
        if (response.data.success) {
          await wakeWorker(jobId, 'video_segment_approved');
          await ctx.editMessageCaption(`✅ *Video Segment ${segmentIndex + 1} Approved!*`, { parse_mode: 'Markdown' });
          await ctx.answerCbQuery('✅ Approved!');
        } else {
          await ctx.answerCbQuery('Failed to approve', true);
        }
      } catch (error) {
        await ctx.answerCbQuery('Error processing request', true);
      }
      return;
    }

    // ── Video segment refetch ─────────────────────────────────────────
    if (callbackData.startsWith('refetch_video_')) {
      const parts        = callbackData.split('_');
      const jobId        = parts[2];
      const segmentIndex = parts[3];
      const creditCost   = 5;

      const currentCredits = await getCredits(ctx.chat.id);
      if (currentCredits.amount < creditCost) {
        return ctx.answerCbQuery(`Insufficient credits. Need ${creditCost}`, true);
      }
      await useCredits(ctx.chat.id, creditCost);

      try {
        const response = await axios.post(`${WORKER_BASE_URL}/refetch-video-segment`, {
          jobId: parseInt(jobId), segmentIndex: parseInt(segmentIndex)
        });
        if (response.data.success) {
          await wakeWorker(jobId, 'video_refetch');
          await ctx.editMessageCaption(`🔄 *Refetching video for Segment ${parseInt(segmentIndex) + 1}...*\n\n*${creditCost} credits deducted*`, { parse_mode: 'Markdown' });
          await ctx.answerCbQuery(`Refetching... ${creditCost} credits deducted`);
        } else {
          await ctx.answerCbQuery('Failed to trigger refetch', true);
        }
      } catch (error) {
        await ctx.answerCbQuery('Error processing request', true);
      }
      return;
    }

    // ── Script & audio approvals / edits / regenerations ─────────────
    const [action, type, jobId] = callbackData.split('_');

    if (action === 'approve') {
      if (type === 'script') {
        try {
          const response = await axios.post(`${WORKER_BASE_URL}/approve-script`, { jobId });
          if (response.data.success) {
            await wakeWorker(jobId, 'script_approved');
            await safeEditMessage(ctx, '✅ Script approved! Moving to next stage...');
            await ctx.answerCbQuery('Script approved!');
          } else {
            await ctx.answerCbQuery('Failed to approve script', true);
          }
        } catch (error) {
          await ctx.answerCbQuery('Error processing request', true);
        }

      } else if (type === 'audio') {
        try {
          const response = await axios.post(`${WORKER_BASE_URL}/approve-audio`, { jobId });
          if (response.data.success) {
            await wakeWorker(jobId, 'audio_approved');
            await safeEditMessage(ctx, '✅ Audio approved! Assembling final video...');
            await ctx.answerCbQuery('Audio approved!');
          } else {
            await ctx.answerCbQuery('Failed to approve audio', true);
          }
        } catch (error) {
          await ctx.answerCbQuery('Error processing request', true);
        }
      }

    } else if (action === 'edit' && type === 'script') {
      const userData         = userStates.get(ctx.chat.id) || {};
      userData.editingScript = jobId;
      userStates.set(ctx.chat.id, userData);
      await safeEditMessage(ctx, '✏️ Please send your edited script:');
      await ctx.answerCbQuery('Send your edited script');

    } else if (action === 'regenerate') {
      const jobInfo = await getJobInfo(jobId);
      if (!jobInfo) return ctx.answerCbQuery('Job not found', true);

      let creditCost = 0;
      if (type === 'script') {
        creditCost = 2;
      } else if (type === 'audio') {
        creditCost = (jobInfo.duration || 1) * 5;
      }

      const creditInfo = await getCredits(ctx.chat.id);
      const current    = typeof creditInfo === 'object' ? creditInfo.amount : creditInfo;

      if (current < creditCost) {
        return ctx.answerCbQuery(`Insufficient credits. Need ${creditCost}, have ${current}`, true);
      }

      await useCredits(ctx.chat.id, creditCost);

      try {
        const success = await triggerRegeneration(jobId, type);
        if (success) {
          await wakeWorker(jobId, `${type}_regenerate`);
          await safeEditMessage(ctx, `🔄 Regenerating ${type}... (${creditCost} credits deducted)`);
          await ctx.answerCbQuery(`Regenerating... ${creditCost} credits deducted`);
        } else {
          await ctx.answerCbQuery('Failed to trigger regeneration', true);
        }
      } catch (error) {
        await ctx.answerCbQuery('Error processing request', true);
      }
    }

  } catch (error) {
    console.error('Callback query error:', error);
    try { await ctx.answerCbQuery('Error processing request', true); } catch (e) {}
  }
});

// ============================================
// 📨 MESSAGE HANDLERS
// ============================================

bot.on('video', async (ctx) => {
  const state = userStates.get(ctx.chat.id) || {};

  // ── Priority 1: Admin replying to support message ───────────────
  if (isAdmin(ctx) && ctx.message.reply_to_message) {
    const repliedMessage = ctx.message.reply_to_message;
    if (isSupportMessage(repliedMessage)) {
      const userId = extractUserIdFromSupportMessage(repliedMessage);
      if (userId) {
        try {
          await bot.telegram.sendVideo(userId, ctx.message.video.file_id, {
            caption: ctx.message.caption 
              ? `💬 *Support Reply:*\n${ctx.message.caption}` 
              : `💬 *Support Reply:* (Video)`,
            parse_mode: 'Markdown'
          });
          return ctx.reply('✅ Video sent to user.');
        } catch (err) {
          return ctx.reply(`❌ Could not send video: ${err.message}`);
        }
      }
    }
  }

  // ── Priority 2: Admin replacing media for a segment ────────────
  if (state?.adminReplacingMedia && isAdmin(ctx)) {
    const { jobId, segmentIndex, userId, mediaType } = state.adminReplacingMedia;
    if (mediaType !== 'video') {
      return ctx.reply('❌ This segment needs an image, not a video');
    }

    try {
      await ctx.reply('📥 Processing your video...');

      const video = ctx.message.video;
      if (video.file_size > 50 * 1024 * 1024) {
        return ctx.reply(`❌ Video too large. Max: 50MB`);
      }

      const fileInfo    = await ctx.telegram.getFile(video.file_id);
      const fileUrl = getTelegramFileUrl(fileInfo.file_path);
      const response    = await axios.get(fileUrl, { 
        responseType: 'arraybuffer', 
        timeout: 120000 
      });
      const fileBuffer  = Buffer.from(response.data);
      const fileName    = `jobs/${jobId}/stock-videos/admin-${segmentIndex}.mp4`;
      const uploadedUrl = await uploadFile(fileName, fileBuffer, 'video/mp4');

      await axios.post(`${WORKER_BASE_URL}/update-segment-media`, {
        jobId, 
        segmentIndex, 
        mediaUrl: uploadedUrl, 
        mediaType: 'video',
        videoDuration: video.duration || 5, 
        source: 'admin_override'
      });

      const jobInfo     = await getJobInfo(jobId);
      const segments    = jobInfo?.segments || [];
      const segmentText = segments[segmentIndex]?.text || '';

      await bot.telegram.sendVideo(
        userId,
        { source: fileBuffer, filename: `admin_segment_${segmentIndex + 1}.mp4` },
        {
          caption: 
            `🎬 *Video for Segment ${segmentIndex + 1}/${segments.length}*\n\n` +
            `📝 ${segmentText.substring(0, 150)}\n\n` +
            `❓ Is this suitable?`,
          parse_mode: 'Markdown',
          supports_streaming: true,
          reply_markup: {
            inline_keyboard: [
              [
                { 
                  text: '✅ Approve', 
                  callback_data: `approve_video_${jobId}_${segmentIndex}` 
                },
                { 
                  text: '🔄 Refetch', 
                  callback_data: `refetch_video_${jobId}_${segmentIndex}` 
                }
              ]
            ]
          }
        }
      );

      delete state.adminReplacingMedia;
      userStates.set(ctx.chat.id, state);
      return ctx.reply(`✅ Video sent to user for segment ${segmentIndex + 1}`);

    } catch (error) {
      console.error('Admin replace video error:', error);
      return ctx.reply('❌ Failed to process and send video');
    }
  }

  // ── Priority 3: Admin sendvideo command ─────────────────────────
  if (state?.sendVideoTo) {
    const targetId = state.sendVideoTo;
    try {
      await bot.telegram.sendVideo(targetId, ctx.message.video.file_id, {
        caption: '🎬 Here is your generated video!'
      });
      ctx.reply(`✅ Video sent to user ${targetId}.`);
      userStates.delete(ctx.chat.id);
    } catch (error) {
      ctx.reply(`❌ Failed to send video to ${targetId}.`);
    }
    return;
  }

  // ── Priority 3.5: Manual clip-filling mode — video clip upload ────
if (state?.uploadingClipVideo) {
  const { jobId, segmentIndex } = state.uploadingClipVideo;

  try {
    const jobInfo = await getJobInfo(jobId);
    if (!jobInfo) return ctx.reply('❌ Job not found. Please restart with /start');

    const video = ctx.message.video;

    if (video.file_size && video.file_size > 100 * 1024 * 1024) {
      return ctx.reply('❌ Video too large. Max 100MB.');
    }

    await ctx.reply('📥 Uploading and trimming your clip...');

    const fileInfo = await ctx.telegram.getFile(video.file_id);
    const fileUrl  = getTelegramFileUrl(fileInfo.file_path);

    const response   = await axios.get(fileUrl, {
      responseType: 'arraybuffer',
      timeout: 120000
    });

    const fileBuffer = Buffer.from(response.data);
    const ext        = fileInfo.file_path.split('.').pop() || 'mp4';
    const rawKey     = `jobs/${jobId}/clips/raw-seg${segmentIndex}-${Date.now()}.${ext}`;
    const rawUrl     = await uploadFile(rawKey, fileBuffer, `video/${ext}`);

    // Tell worker to trim and add clip
    const updateResponse = await axios.post(
      `${WORKER_BASE_URL}/upload-clip-video`,
      {
        jobId:         parseInt(jobId),
        segmentIndex,
        videoUrl:      rawUrl,
        videoDuration: video.duration || 5,
        source:        'user_upload'
      }
    );

    if (!updateResponse.data.success) {
      throw new Error(updateResponse.data.error || 'Failed to add clip');
    }

    const {
  filledDuration,
  targetDuration,
  isComplete,
  remaining,
  clipDuration,
  tooSmallToFill
} = updateResponse.data;

    // Clear upload state
    delete state.uploadingClipVideo;
    userStates.set(ctx.chat.id, state);

    const pct      = Math.min(100, Math.round((filledDuration / targetDuration) * 100));
    const filled   = Math.round(pct / 10);
    const empty    = 10 - filled;
    const bar      = '█'.repeat(filled) + '░'.repeat(empty);

    if (isComplete) {
  await axios.post(`${WORKER_BASE_URL}/wake-up`, {
    jobId, action: 'clip_video_uploaded', timestamp: Date.now()
  });

  return ctx.reply(
    `✅ *Clip added!* (${clipDuration.toFixed(1)}s)\n\n` +
    `${bar} ${pct}%\n` +
    `Filled: *${filledDuration.toFixed(1)}s* / *${targetDuration.toFixed(1)}s*\n\n` +
    `✅ *Segment complete!* Moving to next...`,
    { parse_mode: 'Markdown' }
  );

} else if (tooSmallToFill) {
  // ── Remaining too small — offer reverse fill ────────────────
  return ctx.reply(
    `✅ *Clip added!* (${clipDuration.toFixed(1)}s)\n\n` +
    `${bar} ${pct}%\n` +
    `Filled: *${filledDuration.toFixed(1)}s* / *${targetDuration.toFixed(1)}s*\n` +
    `Remaining: *${remaining.toFixed(2)}s*\n\n` +
    `The remaining duration is too short for a new clip.\n` +
    `Choose how to fill it:`,
    {
      parse_mode: 'Markdown',
      reply_markup: {
        inline_keyboard: [[
          {
            text:          '🔁 Fill with Reverse/Rewind',
            callback_data: `reverse_fill_${jobId}_${segmentIndex}`
          },
          {
            text:          '📸 Upload Image Anyway',
            callback_data: `upload_clip_image_${jobId}_${segmentIndex}`
          }
        ],[
            { text: '🔗 Submit Link', callback_data: `upload_link_clip_${jobId}_${segmentIndex}` }
          ]]
      }
    }
  );

} else {
  // More clips needed
  return ctx.reply(
    `✅ *Clip added!* (${clipDuration.toFixed(1)}s)\n\n` +
    `${bar} ${pct}%\n` +
    `Filled: *${filledDuration.toFixed(1)}s* / *${targetDuration.toFixed(1)}s*\n` +
    `Remaining: *${remaining.toFixed(1)}s*\n\n` +
    `Upload another clip or image to fill the remaining time:`,
    {
      parse_mode: 'Markdown',
      reply_markup: {
        inline_keyboard: [[
          {
            text:          '🎬 Upload Video Clip',
            callback_data: `upload_clip_video_${jobId}_${segmentIndex}`
          },
          {
            text:          '🖼️ Upload Image',
            callback_data: `upload_clip_image_${jobId}_${segmentIndex}`
          }
        ]]
      }
    }
  );
}

  } catch (error) {
    console.error('Error uploading clip video:', error);
    return ctx.reply('❌ Failed to upload clip. Please try again.');
  }
}

  // ── Priority 4: USER uploading their own video for a segment ────
  // This is the NEW path - triggered by upload_video_ callback
  // ── Priority 4: USER uploading their own video for a segment ────
if (state?.uploadingSegmentVideo) {
  const { jobId, segmentIndex } = state.uploadingSegmentVideo;

  try {
    const jobInfo = await getJobInfo(jobId);
    if (!jobInfo) {
      return ctx.reply('❌ Job not found. Please restart with /start');
    }

    const video = ctx.message.video;

    if (video.file_size && video.file_size > 100 * 1024 * 1024) {
      return ctx.reply(
        '❌ Video too large. Maximum size is 100MB.\n\n' +
        'Please compress your video and try again.'
      );
    }

    await ctx.reply(
      '📥 Uploading and trimming your video clip...\n\n' +
      '✂️ _Clip will be trimmed to ≤3s for fair use compliance_',
      { parse_mode: 'Markdown' }
    );

    // Download from Telegram
    const fileInfo = await ctx.telegram.getFile(video.file_id);
    const fileUrl  = getTelegramFileUrl(fileInfo.file_path);

    const response = await axios.get(fileUrl, {
      responseType: 'arraybuffer',
      timeout:      120000
    });

    const fileBuffer = Buffer.from(response.data);
    const ext        = fileInfo.file_path.split('.').pop() || 'mp4';
    const fileName   = `jobs/${jobId}/user-videos/segment-${segmentIndex}.${ext}`;

    // Upload raw to R2 first — worker will trim it
    const uploadedUrl = await uploadFile(fileName, fileBuffer, `video/${ext}`);

    // Tell worker — trimming now happens inside /upload-segment-video
    const updateResponse = await axios.post(
      `${WORKER_BASE_URL}/upload-segment-video`,
      {
        jobId,
        segmentIndex,
        videoUrl:      uploadedUrl,
        fileName,
        videoDuration: video.duration || 5,
        source:        'user_upload'
      }
    );

if (updateResponse.data.success) {
  await axios.post(`${WORKER_BASE_URL}/wake-up`, {
    jobId,
    action:       'user_video_uploaded',
    segmentIndex,
    timestamp:    Date.now()
  });

  delete state.uploadingSegmentVideo;
  userStates.set(ctx.chat.id, state);

  const trimmedDuration    = updateResponse.data.trimmedDuration    || 3;
  const originalDuration   = updateResponse.data.originalDuration   || video.duration || 5;
  const wasActuallyTrimmed = originalDuration > trimmedDuration;

  const trimNote = wasActuallyTrimmed
    ? `✂️ Trimmed: ${originalDuration.toFixed(1)}s → ${trimmedDuration.toFixed(2)}s _(fair use)_`
    : `✅ Duration: ${trimmedDuration.toFixed(2)}s _(within fair use limit)_`;

  // ── Always show neutral message — worker decides what comes next ──
  // Worker will send either:
  //   - reverse fill prompt (if remaining < MIN_FILL_DURATION)
  //   - image review (if remaining >= MIN_FILL_DURATION)
  return ctx.reply(
    `✅ *Video uploaded for Segment ${segmentIndex + 1}!*\n\n` +
    `${trimNote}\n\n` +
    `⏳ Processing...`,
    { parse_mode: 'Markdown' }
  );
} else {
      throw new Error(updateResponse.data.error || 'Failed to update segment');
    }

  } catch (error) {
    console.error('Error uploading user segment video:', error);
    return ctx.reply(
      '❌ Failed to upload video. Please try again.\n\n' +
      'If the problem persists, use /support'
    );
  }
}

  // ── Priority 5: Support mode ─────────────────────────────────────
  const session = await getUserSession(ctx.chat.id);
  if (state?.supportMode || session?.supportMode) {
    const userInfo =
      `🆘 *Support Request*\n\n` +
      `👤 From: [${ctx.from.first_name}](tg://user?id=${ctx.from.id})\n` +
      `🆔 User ID: \`${ctx.from.id}\`\n` +
      `📱 Username: @${ctx.from.username || 'N/A'}\n`;
    try {
      for (const adminId of ADMIN_IDS) {
        await bot.telegram.sendVideo(adminId, ctx.message.video.file_id, {
          caption: userInfo + `\n💬 *Message:*\n${ctx.message.caption || '(Video)'}`,
          parse_mode: 'Markdown'
        });
      }
      return ctx.reply('✅ Video sent to support.');
    } catch (err) {
      return ctx.reply('❌ Failed to send video.');
    }
  }

  // ── Fallback ─────────────────────────────────────────────────────
  ctx.reply(
    '🎥 Not expecting any video uploads right now.\n\n' +
    'Use /start to create a new video.'
  );
});

bot.on('photo', async (ctx) => {
  const userData = userStates.get(ctx.chat.id) || {};

  if (isAdmin(ctx) && ctx.message.reply_to_message) {
    const repliedMessage = ctx.message.reply_to_message;
    if (isSupportMessage(repliedMessage)) {
      const userId = extractUserIdFromSupportMessage(repliedMessage);
      if (userId) {
        try {
          const photo = ctx.message.photo[ctx.message.photo.length - 1];
          await bot.telegram.sendPhoto(userId, photo.file_id, {
            caption: ctx.message.caption ? `💬 *Support Reply:*\n${ctx.message.caption}` : `💬 *Support Reply:* (Image)`,
            parse_mode: 'Markdown'
          });
          return ctx.reply('✅ Image sent to user.');
        } catch (err) {
          return ctx.reply(`❌ Could not send image: ${err.message}`);
        }
      }
    }
  }

  if (userData.adminReplacingMedia && isAdmin(ctx)) {
    const { jobId, segmentIndex, userId, mediaType } = userData.adminReplacingMedia;
    if (mediaType !== 'image' && mediaType !== undefined) return ctx.reply('❌ This segment needs a video, not an image');

    try {
      await ctx.reply('📥 Processing your image...');

      const photo         = ctx.message.photo[ctx.message.photo.length - 1];
      const fileInfo      = await ctx.telegram.getFile(photo.file_id);
      const fileUrl = getTelegramFileUrl(fileInfo.file_path);
      const response      = await axios.get(fileUrl, { responseType: 'arraybuffer', timeout: 60000 });
      const fileBuffer    = Buffer.from(response.data);
      const fileExtension = fileInfo.file_path.split('.').pop() || 'jpg';
      const fileName      = `jobs/${jobId}/images/admin-${segmentIndex}.${fileExtension}`;
      const uploadedUrl   = await uploadFile(fileName, fileBuffer, `image/${fileExtension}`);

      await axios.post(`${WORKER_BASE_URL}/update-segment-media`, {
        jobId, segmentIndex, mediaUrl: uploadedUrl, mediaType: 'image', source: 'admin_override'
      });

      await axios.post(`${WORKER_BASE_URL}/wake-up`, { jobId, action: 'admin_media_replaced', timestamp: Date.now() });

      const jobInfo     = await getJobInfo(jobId);
      const segments    = jobInfo?.segments || [];
      const segmentText = segments[segmentIndex]?.text || '';

      await bot.telegram.sendPhoto(
        userId,
        { source: fileBuffer, filename: `segment_${segmentIndex + 1}.jpg` },
        {
          caption: `🖼️ *Image for Segment ${segmentIndex + 1}/${segments.length}*\n\n📝 ${segmentText.substring(0, 150)}\n\n❓ Is this relevant?`,
          parse_mode: 'Markdown',
          reply_markup: {
            inline_keyboard: [[
              { text: '✅ Approve', callback_data: `approve_segment_${jobId}_${segmentIndex}` },
              { text: '🔄 Refetch', callback_data: `refetch_segment_${jobId}_${segmentIndex}` }
            ]]
          }
        }
      );

      delete userData.adminReplacingMedia;
      userStates.set(ctx.chat.id, userData);
      return ctx.reply(`✅ Image sent to user for segment ${segmentIndex + 1}`);
    } catch (error) {
      console.error('Admin replace image error:', error);
      return ctx.reply('❌ Failed to process image');
    }
  }

   // ── Multi-image collection ────────────────────────────────────────
  if (await multiImage.handlePhoto(ctx)) return;
  
  // ── Manual clip-filling mode — image clip upload ──────────────────
if (userData.uploadingClipImage) {
  const { jobId, segmentIndex } = userData.uploadingClipImage;

  try {
    const jobInfo = await getJobInfo(jobId);
    if (!jobInfo) return ctx.reply('❌ Job not found.');

    const photo    = ctx.message.photo[ctx.message.photo.length - 1];
    const fileInfo = await ctx.telegram.getFile(photo.file_id);
    const fileUrl  = getTelegramFileUrl(fileInfo.file_path);

    await ctx.reply('📥 Uploading your image...');

    const response   = await axios.get(fileUrl, {
      responseType: 'arraybuffer',
      timeout: 60000
    });

    const fileBuffer = Buffer.from(response.data);
    const ext        = fileInfo.file_path.split('.').pop() || 'jpg';
    const imgKey     = `jobs/${jobId}/clips/img-seg${segmentIndex}-${Date.now()}.${ext}`;
    const imgUrl     = await uploadFile(imgKey, fileBuffer, `image/${ext}`);

    // Tell worker to add as image clip
    const updateResponse = await axios.post(
      `${WORKER_BASE_URL}/upload-clip-image`,
      {
        jobId:         parseInt(jobId),
        segmentIndex,
        imageUrl:      imgUrl,
        source:        'user_upload'
      }
    );

    if (!updateResponse.data.success) {
      throw new Error(updateResponse.data.error || 'Failed to add image clip');
    }

    const {
      filledDuration,
      targetDuration,
      imageDuration
    } = updateResponse.data;

    const pct    = Math.min(100, Math.round((filledDuration / targetDuration) * 100));
    const filled = Math.round(pct / 10);
    const empty  = 10 - filled;
    const bar    = '█'.repeat(filled) + '░'.repeat(empty);

    // Clear upload state
    delete userData.uploadingClipImage;
    userStates.set(ctx.chat.id, userData);

    // Check if there were already video clips before this image
    const seg       = (jobInfo.segments || [])[segmentIndex];
    const hadClips  = (seg?.clips || []).some(c => c.type === 'video');

    if (hadClips) {
      // Image uploaded when clips already exist → ask proceed or add more
      return ctx.reply(
        `🖼️ *Image added!* (fills ${imageDuration.toFixed(1)}s)\n\n` +
        `${bar} ${pct}%\n` +
        `Filled: *${filledDuration.toFixed(1)}s* / *${targetDuration.toFixed(1)}s*\n\n` +
        `What would you like to do?`,
        {
          parse_mode: 'Markdown',
          reply_markup: {
            inline_keyboard: [[
              {
                text:          '✅ Proceed to Next Segment',
                callback_data: `proceed_segment_${jobId}_${segmentIndex}`
              },
              {
                text:          '➕ Add More Clips',
                callback_data: `add_more_clips_${jobId}_${segmentIndex}`
              }
            ]]
          }
        }
      );
    } else {
      // Image is the only/first media — always proceed
      await axios.post(`${WORKER_BASE_URL}/wake-up`, {
        jobId,
        action:    'clip_image_uploaded',
        timestamp: Date.now()
      });

      return ctx.reply(
        `✅ *Image added with motion effects!* (${imageDuration.toFixed(1)}s)\n\n` +
        `${bar} ${pct}%\n` +
        `Filled: *${filledDuration.toFixed(1)}s* / *${targetDuration.toFixed(1)}s*\n\n` +
        `✅ *Segment complete!* Moving to next...`,
        { parse_mode: 'Markdown' }
      );
    }

  } catch (error) {
    console.error('Error uploading clip image:', error);
    return ctx.reply('❌ Failed to upload image. Please try again.');
  }
}
  
  if (userData.uploadingSegmentImage) {
    const { jobId, segmentIndex } = userData.uploadingSegmentImage;

    try {
      const jobInfo = await getJobInfo(jobId);
      if (!jobInfo) return ctx.reply('❌ Invalid job. Please restart.');

      const photo    = ctx.message.photo[ctx.message.photo.length - 1];
      const fileInfo = await ctx.telegram.getFile(photo.file_id);
      console.log(`📋 File info:`, JSON.stringify(fileInfo));
      const fileUrl = getTelegramFileUrl(fileInfo.file_path);
console.log(`📥 Downloading file from: ${fileUrl}`); // ← add this

      await ctx.reply('📥 Uploading your image...');

      const response = await axios.get(fileUrl, { responseType: 'arraybuffer', timeout: 30000 });
      if (response.data.length > 50 * 1024 * 1024) return ctx.reply('❌ Image too large. Max 50MB.');

      const fileExtension = fileInfo.file_path.split('.').pop() || 'jpg';
      const fileName      = `jobs/${jobId}/images/query-${segmentIndex}.${fileExtension}`;
      const fileBuffer    = Buffer.from(response.data);
      const uploadResult  = await uploadFile(fileName, fileBuffer, `image/${fileExtension}`);

      const updateResponse = await axios.post(`${WORKER_BASE_URL}/upload-segment-image`, {
        jobId, segmentIndex, imageUrl: uploadResult, fileName, source: 'user_upload'
      });

      if (updateResponse.data.success) {
        await axios.post(`${WORKER_BASE_URL}/wake-up`, {
          jobId, action: 'user_image_uploaded', segmentIndex, timestamp: Date.now()
        });

        delete userData.uploadingSegmentImage;
        userStates.set(ctx.chat.id, userData);
        return ctx.reply(`✅ Image uploaded for segment ${segmentIndex + 1}! Moving to next...`);
      } else {
        throw new Error('Failed to update segment in database');
      }
    } catch (error) {
      console.error('Error uploading segment image:', error);
      return ctx.reply('❌ Failed to upload image. Please try again.');
    }
  }

  const session = await getUserSession(ctx.chat.id);
  if (userData?.supportMode || session?.supportMode) {
    const userInfo =
      `🆘 *Support Request*\n\n` +
      `👤 From: [${ctx.from.first_name}](tg://user?id=${ctx.from.id})\n` +
      `🆔 User ID: \`${ctx.from.id}\`\n` +
      `📱 Username: @${ctx.from.username || 'N/A'}\n`;
    try {
      const photo = ctx.message.photo[ctx.message.photo.length - 1];
      for (const adminId of ADMIN_IDS) {
        await bot.telegram.sendPhoto(adminId, photo.file_id, {
          caption: userInfo + `\n💬 *Message:*\n${ctx.message.caption || '(Photo)'}`,
          parse_mode: 'Markdown'
        });
      }
      return ctx.reply('✅ Image sent to support.');
    } catch (err) {
      return ctx.reply('❌ Failed to send image.');
    }
  }

  ctx.reply('📷 Not expecting any uploads right now.\n\nUse /start to create a video.');
});

bot.on('document', async (ctx, next) => {
  if (await multiImage.handleDocument(ctx)) return;
  return next();
});

bot.on('text', async (ctx) => {
  const userData = userStates.get(ctx.chat.id) || {};
  const message  = ctx.message.text;

  console.log('Text handler | User:', ctx.chat.id, '| Msg:', message.substring(0, 50));

  // ── Quick video JSON (admin) ──────────────────────────────────────
  if (userData.awaitingQuickVideo && isAdmin(ctx)) {
    await handleQuickVideoJSON(ctx, userData, message);
    return;
  }

    // ── Trending template creation flow ──
  if (userData.trendFlow) {
    const handled = await handleTrendFlowText(ctx, userData, message);
    if (handled) return;
  }
  
  // ─── Script editing ───────────────────────────────────────────────
if (userData.editingScript) {
  return bufferEditPart(ctx, ctx.chat.id, message, async (fullScript, s) => {
    const jobId = s.editingScript;
    try {
      const response = await postWithRetry(`${WORKER_BASE_URL}/update-script`, {
        jobId,
        script: fullScript
      });
      if (response.data.success) {
        delete s.editingScript;            // clear the flag only on success
        userStates.set(ctx.chat.id, s);
        await wakeWorker(jobId, 'script_updated');
        return ctx.reply('✅ Script updated! Processing...');
      }
      return ctx.reply('❌ Failed to update script. Please try again.');
    } catch (error) {
      return ctx.reply('❌ Failed to update script. Please try again.');
    }
  });
}

  // ── Cancel button ─────────────────────────────────────────────────
if (message === '❌ Cancel') {
  clearScriptTimeout(ctx.chat.id);
  userStates.set(ctx.chat.id, {});
  return ctx.reply(
    '❌ Cancelled. Use /start to begin again.',
    { reply_markup: { remove_keyboard: true } }
  );
}

// ── Audio-only flow: awaiting text input ─────────────────────────
// ══════════════════════════════════════════════════════════════════
// 🎙️ AUDIO-ONLY FLOW — all steps handled here in correct order
// ══════════════════════════════════════════════════════════════════

// ── Step 1: Collect text ──────────────────────────────────────────
// awaitingAudioText is set by the 'Generate Audio Only' hears handler
if (userData.topLevelFlow === 'audio' && userData.awaitingAudioText) {
  if (message.startsWith('/')) return;

  const inputText = message.trim();

  if (inputText.length < 10) {
    return ctx.reply(
      '⚠️ Text is too short. Please send at least a few sentences.',
      Markup.keyboard([['❌ Cancel']]).oneTime().resize()
    );
  }

  if (inputText.length > 50000) {
    return ctx.reply(
      '⚠️ Text is too long (max 50,000 characters). Please shorten it.',
      Markup.keyboard([['❌ Cancel']]).oneTime().resize()
    );
  }

  // Store text, clear awaitingAudioText, now ask for voice
  userData.pendingAudioText      = inputText;
  userData.pendingAudioWordCount = inputText.split(/\s+/).length;
  delete userData.awaitingAudioText;
  userStates.set(ctx.chat.id, userData);

  await ctx.reply(
    `✅ *Text received!*\n\n` +
    `📝 Words: *${userData.pendingAudioWordCount}*\n\n` +
    `Now choose a voice for your audio:`,
    { parse_mode: 'Markdown' }
  );

  await showVoicePage(ctx, 0);
  return ctx.reply(
    '👆 Browse samples above, then choose your voice:',
    Markup.keyboard(VOICE_KEYBOARD_ROWS).oneTime().resize()
  );
}

// ── Step 2: Voice picked → show confirmation ──────────────────────
if (
  userData.topLevelFlow === 'audio' &&
  userData.pendingAudioText        &&
  !userData.voice                  &&
  ALL_VOICES.includes(message)
) {
  userData.voice = message;
  userStates.set(ctx.chat.id, userData);

  const wordCount  = userData.pendingAudioWordCount ||
                     userData.pendingAudioText.split(/\s+/).length;
  const estMinutes = Math.max(1, Math.ceil(wordCount / 150));
  const creditCost = calculateAudioCreditCost(wordCount);

  return ctx.reply(
    `📊 *Audio Summary*\n\n` +
    `📝 Words: *${wordCount}*\n` +
    `⏱ Estimated duration: *~${estMinutes} minute(s)*\n` +
    `🎤 Voice: *${message}*\n` +
    `💰 Cost: *${creditCost} credit(s)*\n\n` +
    `Confirm to generate your audio:`,
    {
      parse_mode: 'Markdown',
      reply_markup: {
        inline_keyboard: [[
          { text: '✅ Generate Audio', callback_data: 'confirm_audio_generate' },
          { text: '❌ Cancel',         callback_data: 'cancel_audio_generate'  },
        ]]
      }
    }
  );
}

// ── Audio flow: invalid voice typed → re-prompt ───────────────────
if (
  userData.topLevelFlow === 'audio' &&
  userData.pendingAudioText         &&
  !userData.voice                   &&
  !message.startsWith('/')
) {
  return ctx.reply(
    '⚠️ Please choose a voice from the keyboard:',
    Markup.keyboard(VOICE_KEYBOARD_ROWS).oneTime().resize()
  );
}
  
  // ── Admin replying to support message ─────────────────────────────
  if (isAdmin(ctx) && ctx.message.reply_to_message) {
    const repliedMessage = ctx.message.reply_to_message;
    if (isSupportMessage(repliedMessage)) {
      const userId = extractUserIdFromSupportMessage(repliedMessage);
      if (userId) {
        try {
          await bot.telegram.sendMessage(userId, `💬 *Support Reply:*\n${message}`, { parse_mode: 'Markdown' });
          return ctx.reply('✅ Reply sent to user.');
        } catch (err) {
          return ctx.reply(`❌ Could not send reply: ${err.message}`);
        }
      }
    }
  }

 if (userData.awaitingVideoLink && /^https?:\/\//i.test(message.trim())) {
  const { jobId, segmentIndex, type } = userData.awaitingVideoLink;
  const url = message.trim();
  delete userData.awaitingVideoLink;
  userStates.set(ctx.chat.id, userData);

  const waitMsg = await ctx.reply('⏳ Downloading from link...');

  try {
    const res = await axios.post(`${WORKER_BASE_URL}/fetch-link-video`, {
      jobId, segmentIndex, url
    }, { timeout: 120000 });

    const { tempKey, previewUrl, duration, overLimit, maxClipDuration } = res.data;

    userData.linkPreview = { jobId, segmentIndex, tempKey, duration, type, maxClipDuration };
    userStates.set(ctx.chat.id, userData);

    await ctx.deleteMessage(waitMsg.message_id).catch(() => {});

        await ctx.replyWithVideo(previewUrl, {
      caption:
        `🎬 *Preview* (${duration.toFixed(1)}s)\n\n` +
        (overLimit
          ? `⚠️ Exceeds fair-use limit (${maxClipDuration}s). "Use As-Is" will auto-trim to fit.`
          : `✅ Within fair-use limit.`),
      parse_mode: 'Markdown',
      reply_markup: {
        inline_keyboard: [[
          { text: '✅ Use As-Is',   callback_data: `link_use_${jobId}_${segmentIndex}` },
          { text: '✂️ Trim Manually', callback_data: `link_trim_${jobId}_${segmentIndex}` }
        ]]
      }
    });
  } catch (err) {
    await ctx.deleteMessage(waitMsg.message_id).catch(() => {});
    return ctx.reply(`❌ Could not fetch video from that link: ${err.response?.data?.error || err.message}`);
  }
  return;
}

  if (userData.awaitingLinkTrimInput) {
  const match = message.trim().match(/^(\d+):(\d{2})\s*[-–]\s*(\d+):(\d{2})$/);
  if (!match) {
    return ctx.reply('⚠️ Invalid format. Use `M:SS - M:SS`, e.g. `0:02 - 0:05`', { parse_mode: 'Markdown' });
  }

  const [, m1, s1, m2, s2] = match;
  let trimStart = parseInt(m1) * 60 + parseInt(s1);
  let trimEnd   = parseInt(m2) * 60 + parseInt(s2);

  if (trimEnd <= trimStart) {
    return ctx.reply('⚠️ End time must be after start time.');
  }

  // Mandatory fair-use cap — worker re-enforces this regardless
  const MAX_CLIP_DURATION = 3;
  if (trimEnd - trimStart > MAX_CLIP_DURATION) {
    trimEnd = trimStart + MAX_CLIP_DURATION;
  }

  const { jobId, segmentIndex, type, tempKey } = userData.awaitingLinkTrimInput;
  delete userData.awaitingLinkTrimInput;
  userStates.set(ctx.chat.id, userData);

  await ctx.reply('⏳ Trimming and attaching...');

  try {
    const res = await axios.post(`${WORKER_BASE_URL}/finalize-link-video`, {
      jobId, segmentIndex, tempKey, type: type || 'segment', trimStart, trimEnd
    }, { timeout: 60000 });

       delete userData.linkPreview;
    userStates.set(ctx.chat.id, userData);

    return sendClipFillResult(ctx, jobId, segmentIndex, res.data);
  } catch (err) {
    await ctx.reply(`❌ Failed to finalize trim: ${err.response?.data?.error || err.message}`);
  }
  return;
}
  
    // ── Trim input ────────────────────────────────────────────────────
  if (userData.awaitingTrimInput) {
    const { jobId, segmentIndex } = userData.awaitingTrimInput;

    // Parse "M:SS - M:SS" or "MM:SS - MM:SS"
    const trimMatch = message.match(
      /^(\d+):(\d{2})\s*[-–]\s*(\d+):(\d{2})$/
    );

    if (!trimMatch) {
      return ctx.reply(
        `⚠️ Invalid format. Please use \`M:SS - M:SS\`\n\n` +
        `*Examples:*\n` +
        `• \`0:20 - 0:45\`\n` +
        `• \`1:00 - 1:30\``,
        { parse_mode: 'Markdown' }
      );
    }

    // Convert to seconds
    const startMin = parseInt(trimMatch[1]);
    const startSec = parseInt(trimMatch[2]);
    const endMin   = parseInt(trimMatch[3]);
    const endSec   = parseInt(trimMatch[4]);

    const trimStart = startMin * 60 + startSec;
    const trimEnd   = endMin   * 60 + endSec;

    // Basic validation
    if (trimStart < 0) {
      return ctx.reply(
        `⚠️ Start time cannot be negative. Try again:`,
        { parse_mode: 'Markdown' }
      );
    }

    if (trimEnd <= trimStart) {
      return ctx.reply(
        `⚠️ End time must be *after* start time.\n\n` +
        `You entered: \`${message}\`\n` +
        `Please try again:`,
        { parse_mode: 'Markdown' }
      );
    }

    const clipDuration = trimEnd - trimStart;
    if (clipDuration < 1) {
      return ctx.reply(
        `⚠️ Clip must be at least 1 second long. Please try again:`,
        { parse_mode: 'Markdown' }
      );
    }

    try {
      await ctx.reply(
        `✂️ Applying trim: \`${message}\` ` +
        `(${clipDuration}s clip)...`,
        { parse_mode: 'Markdown' }
      );

      // Send trim to worker
      const response = await axios.post(
        `${WORKER_BASE_URL}/trim-video-segment`,
        {
          jobId:      parseInt(jobId),
          segmentIndex,
          trimStart,
          trimEnd
        }
      );

      if (response.data.success) {
        // Wake worker to advance pipeline
        await wakeWorker(jobId, 'video_segment_approved');

        // Clear trim state
        delete userData.awaitingTrimInput;
        userStates.set(ctx.chat.id, userData);

        await ctx.reply(
          `✅ *Trim applied for Segment ${segmentIndex + 1}!*\n\n` +
          `⏱ Using \`${message}\` (${clipDuration}s)\n` +
          `🔄 Moving to next segment...`,
          { parse_mode: 'Markdown' }
        );
      } else {
        throw new Error(response.data.error || 'Failed to apply trim');
      }

    } catch (error) {
      console.error('Error applying trim:', error.message);
      await ctx.reply(
        `❌ Failed to apply trim. Please try again or use the buttons to Approve/Refetch.`
      );
    }
    return;
  }
  
  // ── Support mode ──────────────────────────────────────────────────
  const session         = await getUserSession(ctx.chat.id);
  const isInSupportMode = userData?.supportMode === true || session?.supportMode === true;

  if (isInSupportMode && !message.startsWith('/')) {
    const userInfo =
      `🆘 *Support Request*\n\n` +
      `👤 From: [${ctx.from.first_name}](tg://user?id=${ctx.from.id})\n` +
      `🆔 User ID: \`${ctx.from.id}\`\n` +
      `📱 Username: @${ctx.from.username || 'N/A'}\n`;
    try {
      for (const adminId of ADMIN_IDS) {
        await bot.telegram.sendMessage(adminId, userInfo + `\n💬 *Message:*\n${message}`, { parse_mode: 'Markdown' });
      }
      return ctx.reply('✅ Message sent to support.');
    } catch (err) {
      return ctx.reply('❌ Failed to send message.');
    }
  }

  if (message.startsWith('/')) return;

  // ── Script buffering ──────────────────────────────────────────────
  if (userData.bufferingScript && userData.mode === 'script') {
    userData.scriptBuffer.push(message);
    userStates.set(ctx.chat.id, userData);
    setScriptTimeout(ctx, ctx.chat.id);
    return;
  }

  // ── First script/prompt message ───────────────────────────────────
  if (!userData.inputText && userData.mode) {
    if (userData.mode === 'script') {
      userData.scriptBuffer    = [message];
      userData.bufferingScript = true;
      userStates.set(ctx.chat.id, userData);
      setScriptTimeout(ctx, ctx.chat.id);
      await ctx.reply('📝 *Script received!*', { parse_mode: 'Markdown' });
      return;
     } else if (userData.mode === 'prompt') {
  return bufferEditPart(ctx, ctx.chat.id, message, async (fullPrompt, s) => {
    s.inputText = fullPrompt;
    userStates.set(ctx.chat.id, s);
    return ctx.reply(
      'How long should the video be?',
      Markup.keyboard([['1', '2', '3'], ['4', '5']]).oneTime().resize()
    );
  });
}
  }

  // ── Duration ──────────────────────────────────────────────────────
  if (!userData.duration && userData.inputText) {
    const durationInput = parseInt(message);

    if (isNaN(durationInput)) {
      return ctx.reply(
        '⚠️ Please enter a valid number (1-30 minutes):',
        Markup.keyboard([['1', '2', '3'], ['4', '5', '10'], ['15', '20', '30']]).oneTime().resize()
      );
    }
    if (durationInput < 1 || durationInput > 30) {
      return ctx.reply(
        `⚠️ Duration must be between 1 and 30 minutes.`,
        Markup.keyboard([['1', '2', '3'], ['4', '5', '10'], ['15', '20', '30']]).oneTime().resize()
      );
    }

    userData.duration = durationInput;
    userStates.set(ctx.chat.id, userData);
    return ctx.reply(
      `✅ Duration set to ${durationInput} min\n\nChoose the video type:`,
      Markup.keyboard([['Shorts', 'Reels'], ['Longform']]).oneTime().resize()
    );
  }

  // ── Video type ────────────────────────────────────────────────────
  if (!userData.videotype && ['Shorts', 'Reels', 'Longform'].includes(message)) {
    userData.videotype = message.toLowerCase();
    userStates.set(ctx.chat.id, userData);

    await showVoicePage(ctx, 0);

    return ctx.reply(
      '👆 Browse samples above, then choose your voice:',
      Markup.keyboard(VOICE_KEYBOARD_ROWS).oneTime().resize()
    );

  } else if (!userData.videotype && userData.inputText) {
    return ctx.reply(
      '⚠️ Please choose a video type:',
      Markup.keyboard([['Shorts', 'Reels'], ['Longform']]).oneTime().resize()
    );
  }


// ── Voice selection (VIDEO flow) ──────────────────────────────────
// Audio flow voice picks are handled in the audio section above
if (!userData.voice && ALL_VOICES.includes(message) && userData.topLevelFlow !== 'audio') {
  userData.voice = message;
  userStates.set(ctx.chat.id, userData);

  // Fish Audio — go straight to media type, no style instructions
  return ctx.reply(
    `🎤 *${message}* selected!\n\n` +
    `What type of media would you like to use?`,
    {
      parse_mode: 'Markdown',
      ...Markup.keyboard([
        ['Images Only'],
        ['Videos Only'],
        ['Images + Videos'],
      ]).oneTime().resize()
    }
  );

} else if (!userData.voice && userData.videotype && userData.topLevelFlow !== 'audio') {
  return ctx.reply(
    '⚠️ Please choose a voice:',
    Markup.keyboard(VOICE_KEYBOARD_ROWS).oneTime().resize()
  );
}

  // ── Media type ────────────────────────────────────────────────────
  if (userData.voice && !userData.mediaType && ['Images Only', 'Videos Only', 'Images + Videos'].includes(message)) {
    userData.mediaType =
      message === 'Images Only'    ? 'images' :
      message === 'Videos Only'    ? 'videos' :
                                     'mixed';
    userStates.set(ctx.chat.id, userData);

    return ctx.reply(
      'Do you want to provide the media yourself?',
      Markup.keyboard([['Yes'], ['No']]).oneTime().resize()
    );

  } else if (userData.voice && !userData.mediaType && !isInSupportMode) {
    return ctx.reply(
      '⚠️ Please choose a media type:',
      Markup.keyboard([['Images Only'], ['Videos Only'], ['Images + Videos']]).oneTime().resize()
    );
  }

  // ── Media mode ────────────────────────────────────────────────────
  if (userData.mediaType && !userData.mediaMode && ['Yes', 'No'].includes(message)) {
    userData.mediaMode = message === 'Yes' ? 'manual' : 'auto';
    userStates.set(ctx.chat.id, userData);

    return ctx.reply(
      'Do you want to add captions to your video?',
      Markup.keyboard([['Yes'], ['No']]).oneTime().resize()
    );

  } else if (userData.mediaType && !userData.mediaMode && !isInSupportMode) {
    return ctx.reply(
      '⚠️ Please answer: Do you want to provide the media yourself?',
      Markup.keyboard([['Yes'], ['No']]).oneTime().resize()
    );
  }

  // ── Captions Yes/No ───────────────────────────────────────────────
  if (userData.mediaMode && !userData.hasOwnProperty('addCaptions') && ['Yes', 'No'].includes(message)) {

    if (message === 'No') {
      userData.addCaptions = false;
      userStates.set(ctx.chat.id, userData);

      await showCreditBreakdown(ctx, userData);
      const deduction = await tryDeductCredits(ctx, userData);

      if (!deduction.success) {
        await ctx.reply(
          `❌ ${deduction.reason}\n\n💰 Required: ${deduction.creditCost} credits\n💳 You have: ${deduction.currentCredits} credits\n\nContact /support to get more credits.`,
          { reply_markup: { remove_keyboard: true } }
        );
        userStates.delete(ctx.chat.id);
        return;
      }

      await confirmSubmission(ctx, `✅ Deducted ${deduction.creditCost} credit(s).\n💰 Remaining: ${deduction.remaining}\n\n🎬 Processing your video...`);

      const submitted = await submitVideoJob(ctx, userData);
      if (!submitted) return;
      userStates.delete(ctx.chat.id);
      return;

    } else {
      userData.addCaptions = true;
      userStates.set(ctx.chat.id, userData);

      await showCaptionPage(ctx, 0);

      return ctx.reply(
        '👆 Browse samples above, then choose your style:',
        Markup.keyboard([
          ['Karaoke',     'Banger'],
          ['Acid',        'Lovly'],
          ['Marvel',      'Marker'],
          ['Neon Pulse',  'Beasty'],
          ['Crazy',       'Safari'],
          ['Popline',     'Desert'],
          ['Hook',        'Sky'],
          ['Flamingo',    'Deep Diver B&W'],
          ['New',         'Catchy'],
          ['From',        'Classic'],
          ['Classic Big', 'Old Money'],
          ['Cinema',      'Midnight Serif'],
          ['Aurora Ink']
        ]).oneTime().resize()
      );
    }

  } else if (userData.mediaMode && !userData.hasOwnProperty('addCaptions') && !isInSupportMode) {
    return ctx.reply(
      '⚠️ Please choose Yes or No:',
      Markup.keyboard([['Yes'], ['No']]).oneTime().resize()
    );
  }

  // ── Caption style ─────────────────────────────────────────────────
  const validCaptionStyles = [
    'Karaoke', 'Banger', 'Acid', 'Lovly', 'Marvel', 'Marker',
    'Neon Pulse', 'Beasty', 'Crazy', 'Safari', 'Popline', 'Desert',
    'Hook', 'Sky', 'Flamingo', 'Deep Diver B&W', 'New', 'Catchy',
    'From', 'Classic', 'Classic Big', 'Old Money', 'Cinema',
    'Midnight Serif', 'Aurora Ink'
  ];

  if (userData.addCaptions && !userData.captionStyle && validCaptionStyles.includes(message)) {
    userData.captionStyle = message;
    userStates.set(ctx.chat.id, userData);

    await showCreditBreakdown(ctx, userData);
    const deduction = await tryDeductCredits(ctx, userData);

    if (!deduction.success) {
      await ctx.reply(
        `🚫 You need ${deduction.creditCost} credit(s) but only have ${deduction.currentCredits}.\n\nContact /support to top up.`,
        { reply_markup: { remove_keyboard: true } }
      );
      userStates.delete(ctx.chat.id);
      return;
    }

    await confirmSubmission(
      ctx,
      `✅ Deducted ${deduction.creditCost} credit(s).\n💰 Remaining: ${deduction.remaining}\n\n🎬 Processing your video...`,
      { parse_mode: 'Markdown' }
    );

    const submitted = await submitVideoJob(ctx, userData);
    if (!submitted) return;
    userStates.delete(ctx.chat.id);
    return;

  } else if (userData.addCaptions && !userData.captionStyle && !isInSupportMode) {
    return ctx.reply(
      '⚠️ Please choose a caption style:',
      Markup.keyboard([
        ['Karaoke',     'Banger'],
        ['Acid',        'Lovly'],
        ['Marvel',      'Marker'],
        ['Neon Pulse',  'Beasty'],
        ['Crazy',       'Safari'],
        ['Popline',     'Desert'],
        ['Hook',        'Sky'],
        ['Flamingo',    'Deep Diver B&W'],
        ['New',         'Catchy'],
        ['From',        'Classic'],
        ['Classic Big', 'Old Money'],
        ['Cinema',      'Midnight Serif'],
        ['Aurora Ink']
      ]).oneTime().resize()
    );
  }

  // ── Fallbacks ─────────────────────────────────────────────────────
if (!userData.content_flow && !message.startsWith('/') && !isInSupportMode && Object.keys(userData).length > 0) {
  return ctx.reply(
    '⚠️ Please choose a template to get started:',
    Markup.keyboard([
      ['👑 Celebrity News'],
      ['🔟 Top 10 Videos'],
      ['💔 Celeb Relationship Breakdowns'],
    ]).oneTime().resize()
  );
}

if (userData.content_flow && !userData.mode && !message.startsWith('/') && !isInSupportMode) {
  return ctx.reply(
    '⚠️ Please choose how to begin:',
    Markup.keyboard([['📝 Script'], ['💡 Prompt']]).oneTime().resize()
  );
}
});

// ============================================
// ⚡ QUICK VIDEO (Admin)
// ============================================

async function handleQuickVideoJSON(ctx, userData, message) {
  try {
    let config;
    try {
      config = JSON.parse(message);
    } catch (parseError) {
      return ctx.reply('❌ Invalid JSON. Check your syntax and try again.\n\nType /quickvideo for the format.');
    }

    const required = ['videotype', 'duration', 'voice'];
    const missing  = required.filter(field => !config[field]);
    if (missing.length > 0) return ctx.reply(`❌ Missing fields: ${missing.join(', ')}`);

    if (!['shorts', 'reels', 'longform'].includes(config.videotype)) {
      return ctx.reply('❌ videotype must be: shorts, reels, or longform');
    }
    if (typeof config.duration !== 'number' || config.duration < 1 || config.duration > 30) {
      return ctx.reply('❌ duration must be a number between 1 and 30');
    }
    if (!ALL_VOICES.includes(config.voice)) {
      return ctx.reply(`❌ Invalid voice. Valid voices: ${ALL_VOICES.join(', ')}`);
    }

    const validStatuses = ['text_approved', 'segments_ready', 'images_approved', 'videos_approved'];
    const status        = config.status || 'text_approved';
    if (!validStatuses.includes(status)) return ctx.reply(`❌ Invalid status.`);

    if (status === 'segments_ready') {
      if (!config.segments || !Array.isArray(config.segments) || config.segments.length === 0) {
        return ctx.reply('❌ segments array required when status is "segments_ready"');
      }
      if (!config.media_queries || !Array.isArray(config.media_queries) || config.media_queries.length === 0) {
        return ctx.reply('❌ media_queries array required when status is "segments_ready"');
      }
      if (config.segments.length !== config.media_queries.length) {
        return ctx.reply('❌ segments and media_queries must have the same length');
      }
    }

const jobData = {
  user_id:       ctx.chat.id,
  prompt:        userData.mode === 'prompt' ? userData.inputText : null,
  script:        userData.mode === 'script' ? userData.inputText : null,
  videotype:     userData.videotype,
  duration:      userData.duration,
  voice:         userData.voice,
  content_flow:  userData.content_flow || 'news',
  media_type:    userData.mediaType || 'images',
  media_mode:    userData.mediaMode || 'auto',
  add_captions:  userData.addCaptions || false,
  caption_style: userData.captionStyle || null,
};

    await ctx.reply(
      `📋 Configuration Summary:\n\n` +
      `🎬 Type: ${jobData.videotype}\n` +
      `⏱ Duration: ${jobData.duration} min\n` +
      `🎤 Voice: ${jobData.voice}\n` +
      `📰 Flow: ${jobData.content_flow}\n` +
      `🎨 Media: ${jobData.media_type}\n` +
      `🚦 Status: ${jobData.status}\n` +
      `📊 Segments: ${jobData.segments ? jobData.segments.length : 'Auto'}\n\n` +
      `⚡ Creating job...`
    );

    const result = await pool.query(
      `INSERT INTO jobs (user_id, script, videotype, duration, voice, content_flow, media_type, status, segments, media_queries, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NOW(), NOW()) RETURNING id`,
      [
        jobData.user_id, jobData.script, jobData.videotype, jobData.duration,
        jobData.voice, jobData.content_flow, jobData.media_type, jobData.status,
        jobData.segments      ? JSON.stringify(jobData.segments)      : null,
        jobData.media_queries ? JSON.stringify(jobData.media_queries) : null,
      ]
    );

    const jobId = result.rows[0].id;

    await ctx.reply(
      `✅ Quick Video Job Created!\n\n🎬 Job ID: ${jobId}\n📊 Status: ${jobData.status}\n\n🔄 Worker will process automatically.`
    );

    console.log(`⚡ Quick video job ${jobId} created by admin ${ctx.chat.id}`);

    delete userData.awaitingQuickVideo;
    userStates.set(ctx.chat.id, userData);

  } catch (error) {
    console.error('Quick video error:', error);
    await ctx.reply(`❌ Error: ${error.message}`);
  }
}

// ============================================
// 🏥 STORAGE HEALTH CHECK
// ============================================

async function checkStorageHealth() {
  try {
    const testKey  = `health_check_${Date.now()}.txt`;
    const testData = Buffer.from('Health check test');
    await uploadFile(testKey, testData, 'text/plain');
    await getFileUrl(testKey);
    await deleteFile(testKey);
    console.log('✅ Storage health check passed');
    return true;
  } catch (error) {
    console.error('❌ Storage health check failed:', error);
    return false;
  }
}

checkStorageHealth().then(healthy => {
  if (!healthy) console.warn('⚠️ Storage system may have issues — check your R2 config');
});

// ============================================
// 📤 EXPORTS
// ============================================

module.exports = {
  bot,
  notifyScriptForReview,
  notifySegmentsReady,
  notifySegmentImageForReview,
  notifySegmentUploadRequest,
  notifyAllImagesComplete,
  notifySegmentVideoForReview,
  notifyAllVideosComplete,
  notifyAudioForReview,
  notifyVideoComplete,
  notifySegmentClipRequest,
  notifyReverseFillPrompt     
};
