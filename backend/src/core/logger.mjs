import fs from 'node:fs';
import path from 'node:path';
import { uuid } from './util.mjs';

const LEVEL_WEIGHT = { debug: 0, info: 1, warn: 2, error: 3 };
const MAX_MESSAGE_LENGTH = 2000;

const pad = n => String(n).padStart(2, '0');
const dateKey = date => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

/**
 * 分级日志：
 * - 内存环形缓冲区（供 /api/logs 查询、导出与清空）
 * - 按日期与大小滚动的文件日志（<dir>/backend-YYYY-MM-DD.log，超出大小后轮转为 .1 .2 ...）
 * - 按配置的级别过滤；不记录任何凭据、令牌或账号信息
 */
export class Logger {
  constructor(options = {}) {
    const {
      level = 'info', dir = null, now = () => new Date(),
      maxFileSizeMb = 10, retainDays = 7, ringSize = 5000, console: echo = true,
      maxFilesPerDay = 20, maxTotalMb = 200, flushMs = 0,
    } = options;
    this.level = LEVEL_WEIGHT[level] === undefined ? 'info' : level;
    this.dir = dir;
    this.now = now;
    this.maxBytes = Math.max(1024, Math.floor(maxFileSizeMb * 1024 * 1024));
    this.retainDays = Math.max(1, Math.floor(retainDays));
    this.ringSize = Math.max(10, ringSize);
    this.echo = echo;
    this.maxFilesPerDay = Math.max(1, Math.floor(maxFilesPerDay));
    this.maxTotalBytes = Math.max(this.maxBytes, Math.floor(maxTotalMb * 1024 * 1024));
    this.flushMs = Math.max(0, Math.floor(flushMs));
    this.pending = [];
    this.flushTimer = null;
    this.items = [];
    this.currentDate = null;
    this.currentSize = 0;
    this.nextSeq = 1;
    this.fileErrorReported = false;
    if (this.dir) {
      try {
        fs.mkdirSync(this.dir, { recursive: true });
      } catch {
        this.dir = null;
      }
      if (this.dir) this.prune();
    }
  }

  setLevel(level) {
    if (LEVEL_WEIGHT[level] !== undefined) this.level = level;
  }

  getLevel() {
    return this.level;
  }

  debug(message) { this.write('debug', message); }
  info(message) { this.write('info', message); }
  warn(message) { this.write('warn', message); }
  error(message) { this.write('error', message); }

  write(level, message) {
    if (LEVEL_WEIGHT[level] === undefined) level = 'info';
    if (LEVEL_WEIGHT[level] < LEVEL_WEIGHT[this.level]) return null;
    const at = this.now();
    const text = String(message ?? '').replace(/[\r\n]+/g, ' ').slice(0, MAX_MESSAGE_LENGTH);
    const entry = { id: uuid(), at: at.toISOString(), level, message: text };
    this.items.unshift(entry);
    if (this.items.length > this.ringSize) this.items.length = this.ringSize;
    if (this.dir) this.enqueue(at, entry);
    if (this.echo) {
      const line = `[${entry.at}] [${level.toUpperCase()}] ${text}`;
      if (level === 'error') process.stderr.write(line + '\n');
      else process.stdout.write(line + '\n');
    }
    return entry;
  }

  /** 批量落盘：flushMs>0 时合并写入，减少同步磁盘调用；error 级别与关闭时立即刷新。 */
  enqueue(date, entry) {
    if (this.flushMs <= 0) { this.appendFile(date, entry); return; }
    this.pending.push([date, entry]);
    if (entry.level === 'error') { this.flush(); return; }
    if (!this.flushTimer) {
      this.flushTimer = setTimeout(() => this.flush(), this.flushMs);
      if (typeof this.flushTimer.unref === 'function') this.flushTimer.unref();
    }
  }

  flush() {
    if (this.flushTimer) { clearTimeout(this.flushTimer); this.flushTimer = null; }
    const batch = this.pending;
    this.pending = [];
    for (const [date, entry] of batch) this.appendFile(date, entry);
  }

  close() {
    this.flush();
  }

  appendFile(date, entry) {
    try {
      const key = dateKey(date);
      if (this.currentDate !== key) {
        this.currentDate = key;
        this.currentSize = this.fileSize(this.dailyPath(key));
        this.nextSeq = this.findNextSeq(key);
        this.prune();
      }
      let rotatedNow = false;
      const line = `${entry.at} [${entry.level.toUpperCase()}] ${entry.message}\n`;
      const bytes = Buffer.byteLength(line, 'utf8');
      if (this.currentSize > 0 && this.currentSize + bytes > this.maxBytes) {
        const rotated = path.join(this.dir, `backend-${key}.${this.nextSeq}.log`);
        this.nextSeq += 1;
        try {
          fs.renameSync(this.dailyPath(key), rotated);
        } catch {
          // 文件被占用时直接截断继续写，避免丢失日志。
          try { fs.truncateSync(this.dailyPath(key), 0); } catch { /* ignore */ }
        }
        this.currentSize = 0;
        rotatedNow = true;
      }
      fs.appendFileSync(this.dailyPath(key), line, 'utf8');
      this.currentSize += bytes;
      if (rotatedNow) this.prune();
    } catch {
      if (!this.fileErrorReported) {
        this.fileErrorReported = true;
        if (this.echo) process.stderr.write('日志文件写入失败，已仅保留内存日志\n');
      }
    }
  }

  dailyPath(key) {
    return path.join(this.dir, `backend-${key}.log`);
  }

  fileSize(file) {
    try { return fs.statSync(file).size; } catch { return 0; }
  }

  findNextSeq(key) {
    let max = 0;
    const prefix = `backend-${key}.`;
    try {
      for (const name of fs.readdirSync(this.dir)) {
        if (!name.startsWith(prefix) || !name.endsWith('.log')) continue;
        const mid = name.slice(prefix.length, -4);
        if (/^\d+$/.test(mid)) max = Math.max(max, Number(mid));
      }
    } catch { /* ignore */ }
    return max + 1;
  }

  /** 删除超过保留天数的日志文件（按文件名日期判断）。 */
  prune() {
    if (!this.dir) return;
    const today = new Date(this.now());
    const todayUtc = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
    const cutoff = todayUtc - (this.retainDays - 1) * 86400000;
    let names = [];
    try { names = fs.readdirSync(this.dir); } catch { return; }
    for (const name of names) {
      const match = /^backend-(\d{4})-(\d{2})-(\d{2})(?:\.\d+)?\.log$/.exec(name);
      if (!match) continue;
      const day = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
      if (day < cutoff) {
        try { fs.unlinkSync(path.join(this.dir, name)); } catch { /* ignore */ }
      }
    }
    this.enforceCaps();
  }

  /** 限制单日轮转文件数量与日志目录总容量，超出时从最旧的文件开始删除（不删除当天主文件）。 */
  enforceCaps() {
    if (!this.dir) return;
    let names = [];
    try { names = fs.readdirSync(this.dir); } catch { return; }
    const files = [];
    for (const name of names) {
      const match = /^backend-(\d{4}-\d{2}-\d{2})(?:\.(\d+))?\.log$/.exec(name);
      if (!match) continue;
      const full = path.join(this.dir, name);
      let size = 0;
      try { size = fs.statSync(full).size; } catch { continue; }
      files.push({ name, full, size, day: match[1], seq: match[2] ? Number(match[2]) : Infinity });
    }
    const remove = file => {
      try { fs.unlinkSync(file.full); file.removed = true; } catch { /* ignore */ }
    };
    const byDay = new Map();
    for (const file of files) {
      if (!byDay.has(file.day)) byDay.set(file.day, []);
      byDay.get(file.day).push(file);
    }
    for (const list of byDay.values()) {
      const rotated = list.filter(f => f.seq !== Infinity).sort((a, b) => a.seq - b.seq);
      const excess = rotated.length + (list.length - rotated.length) - this.maxFilesPerDay;
      for (const file of rotated.slice(0, Math.max(0, excess))) remove(file);
    }
    const left = files.filter(f => !f.removed).sort((a, b) => a.day.localeCompare(b.day) || a.seq - b.seq);
    let total = left.reduce((sum, f) => sum + f.size, 0);
    for (const file of left) {
      if (total <= this.maxTotalBytes) break;
      if (file.seq === Infinity && file.day === this.currentDate) continue;
      remove(file);
      if (file.removed) total -= file.size;
    }
  }

  /** 返回时间倒序的日志列表。 */
  list({ limit = 200, level = null } = {}) {
    const source = level ? this.items.filter(e => e.level === level) : this.items;
    return source.slice(0, limit).map(e => ({ ...e }));
  }

  export(level = null) {
    const source = level ? this.items.filter(e => e.level === level) : this.items;
    return source.map(e => ({ ...e }));
  }

  /** 清空内存中的日志记录（用于 DELETE /api/logs）。 */
  clear({ files = false } = {}) {
    this.items.length = 0;
    if (!files || !this.dir) return;
    this.flush();
    let names = [];
    try { names = fs.readdirSync(this.dir); } catch { return; }
    for (const name of names) {
      if (!/^backend-\d{4}-\d{2}-\d{2}(?:\.\d+)?\.log$/.test(name)) continue;
      const full = path.join(this.dir, name);
      try { fs.unlinkSync(full); } catch { try { fs.truncateSync(full, 0); } catch { /* ignore */ } }
    }
    this.currentSize = 0;
    this.currentDate = null;
  }
}
