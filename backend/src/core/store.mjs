import fs from 'node:fs';
import path from 'node:path';
import { AppError, badRequest, notFound } from './errors.mjs';
import { uuid } from './util.mjs';
import { MAX_RULES, validateConfig, validatePreset, validateRuleInput } from './validation.mjs';

export const DEFAULT_CONFIG = Object.freeze({
  version: 1,
  refreshMs: 1500,
  sound: false,
  windowsNotifications: false,
  logLevel: 'info',
  presets: [],
});

export const defaultRules = () => [
  { id: 'rule-process-exit', kind: 'process_exit', enabled: true, threshold: null, intervalMs: 1500, cooldownMs: 0 },
  { id: 'rule-window-blur', kind: 'window_blur', enabled: true, threshold: 60, intervalMs: 1500, cooldownMs: 60000 },
];

export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

const MAX_CORRUPT_BACKUPS = 5;

function sleepSync(ms) {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch { /* ignore */ }
}

/**
 * 原子写 JSON：先写临时文件，再重命名覆盖。
 * 重命名被占用（杀毒软件/索引服务）时退避重试；仍失败则在原文件上直接覆盖写入。
 * 任何情况下都不会先删除原文件，避免写入失败造成配置丢失。
 */
export function atomicWriteJson(file, value) {
  ensureDir(path.dirname(file));
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  const text = JSON.stringify(value, null, 2) + '\n';
  try {
    fs.writeFileSync(tmp, text, 'utf8');
    let lastError = null;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        fs.renameSync(tmp, file);
        return;
      } catch (error) {
        lastError = error;
        sleepSync(20 * (attempt + 1));
      }
    }
    try {
      fs.writeFileSync(file, text, 'utf8');
    } catch {
      throw lastError;
    }
  } finally {
    try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
  }
}

/** 仅保留最近 MAX_CORRUPT_BACKUPS 份损坏备份。 */
function pruneCorruptBackups(file) {
  try {
    const dir = path.dirname(file);
    const prefix = `${path.basename(file)}.corrupt-`;
    const names = fs.readdirSync(dir).filter(n => n.startsWith(prefix)).sort();
    for (const name of names.slice(0, Math.max(0, names.length - MAX_CORRUPT_BACKUPS))) {
      try { fs.rmSync(path.join(dir, name), { force: true }); } catch { /* ignore */ }
    }
  } catch { /* ignore */ }
}

function backupCorrupt(file, logger, { keepOriginal = false } = {}) {
  try {
    const backup = `${file}.corrupt-${Date.now()}`;
    if (keepOriginal) fs.copyFileSync(file, backup);
    else fs.renameSync(file, backup);
    pruneCorruptBackups(file);
    logger?.warn(`配置文件损坏，已备份为 ${path.basename(backup)}`);
  } catch {
    logger?.warn('配置文件损坏且备份失败');
  }
}

/** 配置整体校验失败时尽量保留可用部分：逐项校验预设，无效的标量字段回退默认值。 */
function salvageConfig(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const presets = [];
  const ids = new Set();
  if (Array.isArray(raw.presets)) {
    raw.presets.slice(0, 200).forEach((item, index) => {
      try {
        const preset = validatePreset(item, index);
        if (!ids.has(preset.id)) { ids.add(preset.id); presets.push(preset); }
      } catch { /* 丢弃无效预设 */ }
    });
  }
  // 逐项尝试：标量字段单独通过校验才保留，否则回退默认值。
  let result = { ...DEFAULT_CONFIG, presets };
  for (const key of ['refreshMs', 'sound', 'windowsNotifications', 'logLevel']) {
    if (raw[key] === undefined) continue;
    try { result = validateConfig({ ...result, [key]: raw[key] }); } catch { /* 保留默认值 */ }
  }
  try { return validateConfig(result); } catch { return null; }
}

export class ConfigStore {
  constructor({ file, logger = null }) {
    this.file = file;
    this.logger = logger;
    this.config = this.load();
  }

  load() {
    let fallback = { ...DEFAULT_CONFIG, presets: [] };
    if (fs.existsSync(this.file)) {
      let raw = null;
      let parsed = false;
      try {
        raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
        parsed = true;
        this.config = validateConfig(raw);
        return this.config;
      } catch {
        const salvaged = parsed ? salvageConfig(raw) : null;
        if (salvaged) {
          backupCorrupt(this.file, this.logger, { keepOriginal: true });
          this.logger?.warn('配置部分无效，已保留其中有效的内容并将无效项重置为默认值');
          try { atomicWriteJson(this.file, salvaged); } catch { /* ignore */ }
          this.config = salvaged;
          return salvaged;
        }
        backupCorrupt(this.file, this.logger);
      }
    }
    try {
      atomicWriteJson(this.file, fallback);
    } catch (error) {
      this.logger?.warn(`无法写入默认配置：${error.message}`);
    }
    this.config = fallback;
    return fallback;
  }

  get() {
    return structuredClone(this.config);
  }

  save(next) {
    const normalized = validateConfig(next);
    atomicWriteJson(this.file, normalized);
    this.config = normalized;
    this.logger?.setLevel(normalized.logLevel);
    return this.get();
  }
}

export class RuleStore {
  constructor({ file, logger = null }) {
    this.file = file;
    this.logger = logger;
    this.rules = this.load();
  }

  load() {
    if (fs.existsSync(this.file)) {
      try {
        const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
        if (!Array.isArray(raw)) throw new Error('rules file must be an array');
        const seen = new Set();
        const rules = [];
        for (const item of raw.slice(0, MAX_RULES)) {
          try {
            if (!item || typeof item.id !== 'string' || !item.id || seen.has(item.id)) throw new Error('invalid id');
            const normalized = validateRuleInput(item);
            seen.add(item.id);
            rules.push({ id: item.id, ...normalized });
          } catch {
            this.logger?.warn('忽略一条无效的规则配置');
          }
        }
        this.rules = rules;
        return rules;
      } catch {
        backupCorrupt(this.file, this.logger);
      }
    }
    const rules = defaultRules();
    try {
      atomicWriteJson(this.file, rules);
    } catch (error) {
      this.logger?.warn(`无法写入默认规则：${error.message}`);
    }
    this.rules = rules;
    return rules;
  }

  persist() {
    atomicWriteJson(this.file, this.rules);
  }

  list() {
    return this.rules.map(r => ({ ...r }));
  }

  find(id) {
    return this.rules.find(r => r.id === id) || null;
  }

  add(input) {
    if (this.rules.length >= MAX_RULES) throw badRequest('RULE_LIMIT', `规则数量不能超过 ${MAX_RULES} 条`);
    const normalized = validateRuleInput(input);
    const rule = { id: `r-${uuid()}`, ...normalized };
    this.rules.push(rule);
    this.persist();
    return { ...rule };
  }

  update(id, input) {
    const index = this.rules.findIndex(r => r.id === id);
    if (index < 0) throw notFound('RULE_NOT_FOUND', '规则不存在');
    const normalized = validateRuleInput(input);
    const rule = { id, ...normalized };
    this.rules[index] = rule;
    this.persist();
    return { ...rule };
  }

  remove(id) {
    const index = this.rules.findIndex(r => r.id === id);
    if (index < 0) throw notFound('RULE_NOT_FOUND', '规则不存在');
    this.rules.splice(index, 1);
    this.persist();
  }
}

export { AppError };
