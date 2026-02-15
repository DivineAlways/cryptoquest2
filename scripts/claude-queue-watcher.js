#!/usr/bin/env node
// claude-queue-watcher.js
// Watches OpenClaw sessions for /claude messages, auto-handles builds,
// and sends responses back via Telegram.

const fs = require('fs');
const path = require('path');
const { execSync, exec } = require('child_process');
const https = require('https');

const SESSIONS_DIR  = '/root/.openclaw/agents/main/sessions';
const STATE_FILE    = '/tmp/claude-watcher-state.json';
const POLL_INTERVAL = 3000;
const BOT_TOKEN     = '8577859118:AAGWGHzLON6hoHF1TlwCGPCG8IFQnZZLCOA';
const DEFAULT_CHAT_ID = '7166362256';

let offsets = {};
let processing = false; // Prevent concurrent builds

function log(msg) {
  process.stdout.write(`[${new Date().toISOString()}] ${msg}\n`);
}

function loadState() {
  try {
    if (fs.existsSync(STATE_FILE)) {
      offsets = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    }
  } catch { offsets = {}; }
}

function saveState() {
  try { fs.writeFileSync(STATE_FILE, JSON.stringify(offsets, null, 2), 'utf8'); } catch {}
}

// Send a Telegram message
function sendTelegram(chatId, text) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify({ chat_id: chatId, text: text });
    const options = {
      hostname: 'api.telegram.org',
      path: '/bot' + BOT_TOKEN + '/sendMessage',
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) }
    };
    const req = https.request(options, (res) => {
      let body = '';
      res.on('data', c => body += c);
      res.on('end', () => resolve(body));
    });
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}

// Extract user text from OpenClaw message (strips metadata prefix)
function extractUserText(obj) {
  const msg = obj.message || obj;
  let content = msg.content || msg.text || '';
  if (Array.isArray(content)) {
    content = content.filter(p => p.type === 'text' || typeof p === 'string')
      .map(p => typeof p === 'string' ? p : p.text).join('');
  }
  if (typeof content !== 'string') return null;
  const metaEnd = content.indexOf('```\n\n');
  if (metaEnd !== -1) content = content.substring(metaEnd + 5).trim();
  if (content.startsWith('System:')) return null;
  return content || null;
}

// Extract chat ID from conversation_label
function extractChatId(obj) {
  const msg = obj.message || obj;
  let content = msg.content || msg.text || '';
  if (Array.isArray(content)) {
    content = content.filter(p => p.type === 'text' || typeof p === 'string')
      .map(p => typeof p === 'string' ? p : p.text).join('');
  }
  if (typeof content === 'string') {
    const match = content.match(/id:(\d+)/);
    if (match) return match[1];
  }
  return DEFAULT_CHAT_ID;
}

// Convert user text to kebab-case project name
function toKebab(text) {
  return text.toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .substring(0, 40)
    .replace(/-$/, '');
}

// Handle a /claude message
async function handleMessage(chatId, text) {
  log(`Handling: "${text.substring(0, 80)}"`);

  // Check if it's a build request
  const buildKeywords = /\b(build|create|make|generate|design)\b.*\b(website|site|page|landing|app|dashboard|tracker|portfolio)\b/i;
  const isBuild = buildKeywords.test(text);

  if (isBuild) {
    // It's a build request - run the pipeline
    const projectName = toKebab(text.split(/\b(for|called|named)\b/i).pop() || text).substring(0, 30) || 'claude-build-' + Date.now();
    const description = text + '. Use shadcn/ui components, modern dark theme, clean responsive layout.';

    await sendTelegram(chatId, '[Claude] Building "' + projectName + '" now. This takes about 2 minutes...');

    try {
      const cmd = 'source /root/.openclaw/workspace/.env && node /root/.openclaw/workspace/scripts/idea-to-site.js "' +
        projectName.replace(/"/g, '') + '" "' + description.replace(/"/g, "'") + '"';

      log('Running pipeline: ' + projectName);
      const output = execSync(cmd, { timeout: 300000, stdio: 'pipe', shell: '/bin/bash' }).toString();

      // Extract URLs from output
      const siteMatch = output.match(/Site: (https:\/\/[^\s]+)/);
      const githubMatch = output.match(/GitHub: (https:\/\/[^\s]+)/);
      const editorMatch = output.match(/v0 Editor: (https:\/\/[^\s]+)/);

      let response = '[Claude] Done! Here\'s your build:\n\n';
      if (siteMatch) response += 'Site: ' + siteMatch[1] + '\n';
      if (githubMatch) response += 'GitHub: ' + githubMatch[1] + '\n';
      if (editorMatch) response += 'v0 Editor: ' + editorMatch[1] + '\n';
      response += '\nYou can edit the design live in the v0 editor.';

      await sendTelegram(chatId, response);
      log('Build complete: ' + projectName);
    } catch (e) {
      const errMsg = (e.stderr ? e.stderr.toString() : e.message).substring(0, 200);
      await sendTelegram(chatId, '[Claude] Build failed: ' + errMsg + '\n\nTry simplifying the request or send /claude with more details.');
      log('Build failed: ' + errMsg);
    }
  } else {
    // Not a build - just acknowledge and note it
    await sendTelegram(chatId, '[Claude] Got your message: "' + text.substring(0, 100) + '"\n\nI can auto-handle build requests (e.g., "/claude build me a crypto portfolio tracker"). For other tasks, check the CLI session.');
    log('Non-build message acknowledged: ' + text.substring(0, 60));
  }
}

// Process new bytes in a session file
function processFile(filePath) {
  let stat;
  try { stat = fs.statSync(filePath); } catch { return; }
  const currentOffset = offsets[filePath] || 0;
  if (stat.size <= currentOffset) return;

  const fd = fs.openSync(filePath, 'r');
  const buf = Buffer.alloc(stat.size - currentOffset);
  fs.readSync(fd, buf, 0, buf.length, currentOffset);
  fs.closeSync(fd);

  const chunk = buf.toString('utf8');
  const lines = chunk.split('\n');

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    let obj;
    try { obj = JSON.parse(line); } catch { continue; }

    const isUser =
      (obj.type === 'message' && obj.message && obj.message.role === 'user') ||
      (obj.role === 'user') ||
      (obj.type === 'user_message');
    if (!isUser) continue;

    const text = extractUserText(obj);
    if (!text) continue;

    const match = text.match(/^\/claude(?:@\S+)?\s+([\s\S]+)/i);
    if (!match) continue;

    const userMessage = match[1].trim();
    if (!userMessage) continue;

    const chatId = extractChatId(obj);

    // Handle async to avoid blocking the file scanner
    if (!processing) {
      processing = true;
      handleMessage(chatId, userMessage).catch(e => {
        log('Handler error: ' + e.message);
      }).finally(() => {
        processing = false;
      });
    } else {
      log('Skipped (already processing): ' + userMessage.substring(0, 40));
      sendTelegram(chatId, 'Claude is currently handling another request. Please wait a moment and try again.').catch(() => {});
    }
  }

  const lastNewline = chunk.lastIndexOf('\n');
  if (lastNewline === -1) return;
  offsets[filePath] = currentOffset + lastNewline + 1;
  saveState();
}

function scanDirectory() {
  let entries;
  try { entries = fs.readdirSync(SESSIONS_DIR); } catch { return; }
  for (const entry of entries) {
    if (!entry.endsWith('.jsonl')) continue;
    processFile(path.join(SESSIONS_DIR, entry));
  }
}

let watcher = null;
function startWatcher() {
  if (watcher) try { watcher.close(); } catch {}
  try {
    watcher = fs.watch(SESSIONS_DIR, { persistent: true }, (_, filename) => {
      if (!filename || !filename.endsWith('.jsonl')) return;
      setImmediate(() => processFile(path.join(SESSIONS_DIR, filename)));
    });
    watcher.on('error', () => setTimeout(startWatcher, 5000));
    log('fs.watch active on ' + SESSIONS_DIR);
  } catch (err) {
    log('Could not start fs.watch: ' + err.message);
  }
}

function waitForSessionsDir(cb) {
  if (fs.existsSync(SESSIONS_DIR)) return cb();
  log('Waiting for ' + SESSIONS_DIR + ' ...');
  const iv = setInterval(() => {
    if (fs.existsSync(SESSIONS_DIR)) { clearInterval(iv); cb(); }
  }, 3000);
}

process.on('SIGINT',  () => { saveState(); process.exit(0); });
process.on('SIGTERM', () => { saveState(); process.exit(0); });

log('claude-queue-watcher v2 starting (auto-respond mode)');
loadState();
waitForSessionsDir(() => {
  scanDirectory();
  startWatcher();
  setInterval(scanDirectory, POLL_INTERVAL);
  log('Watcher running with auto-response. Monitoring: ' + SESSIONS_DIR);
});
