import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Logger } from '../src/core/logger.mjs';
import { ConfigStore, RuleStore, DEFAULT_CONFIG, defaultRules } from '../src/core/store.mjs';

const tempDir = name => fs.mkdtempSync(path.join(os.tmpdir(), `gwc-${name}-`));
const cleanup = dir => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });

test('ConfigStore：首次读取生成默认配置并持久化，保存后可重新加载', () => {
  const dir = tempDir('config');
  try {
    const file = path.join(dir, 'config.json');
    const store = new ConfigStore({ file });
    assert.deepEqual(store.get(), DEFAULT_CONFIG);
    assert.ok(fs.existsSync(file));

    const next = {
      version: 1, refreshMs: 2000, sound: true, windowsNotifications: true, logLevel: 'debug',
      presets: [{ id: 'p1', name: '右下角小窗', displayId: 'mon-a', rect: { x: 1280, y: 680, width: 640, height: 360 }, activate: false }],
    };
    const saved = store.save(next);
    assert.deepEqual(saved, next);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), next);

    const reloaded = new ConfigStore({ file });
    assert.deepEqual(reloaded.get(), next);
    assert.throws(() => store.save({ ...next, refreshMs: 10 }), err => err.code === 'INVALID_CONFIG');
    assert.deepEqual(store.get(), next, '无效保存不应修改当前配置');
  } finally {
    cleanup(dir);
  }
});

test('ConfigStore：损坏的配置文件会备份并回退默认配置', () => {
  const dir = tempDir('config-corrupt');
  try {
    const file = path.join(dir, 'config.json');
    fs.writeFileSync(file, '{not valid json', 'utf8');
    const store = new ConfigStore({ file });
    assert.deepEqual(store.get(), DEFAULT_CONFIG);
    const backups = fs.readdirSync(dir).filter(name => name.startsWith('config.json.corrupt-'));
    assert.equal(backups.length, 1);
  } finally {
    cleanup(dir);
  }
});

test('RuleStore：默认规则、增删改查、id 保持与持久化', () => {
  const dir = tempDir('rules');
  try {
    const file = path.join(dir, 'rules.json');
    const store = new RuleStore({ file });
    assert.deepEqual(store.list(), defaultRules());

    const added = store.add({ kind: 'cpu_high', enabled: true, threshold: 70, intervalMs: 1000 });
    assert.match(added.id, /^r-/);
    assert.deepEqual(store.find(added.id), added);

    const updated = store.update(added.id, { kind: 'cpu_high', enabled: false, threshold: 80, intervalMs: 2000 });
    assert.deepEqual(updated, { id: added.id, kind: 'cpu_high', enabled: false, threshold: 80, intervalMs: 2000, cooldownMs: 60000 });
    assert.throws(() => store.update('missing', { kind: 'cpu_high', enabled: true, threshold: 80, intervalMs: 2000 }),
      err => err.status === 404 && err.code === 'RULE_NOT_FOUND');

    store.remove(added.id);
    assert.equal(store.find(added.id), null);
    assert.throws(() => store.remove(added.id), err => err.code === 'RULE_NOT_FOUND');

    const reloaded = new RuleStore({ file });
    assert.deepEqual(reloaded.list(), defaultRules());
  } finally {
    cleanup(dir);
  }
});

test('RuleStore：跳过损坏条目并保留有效规则', () => {
  const dir = tempDir('rules-corrupt');
  try {
    const file = path.join(dir, 'rules.json');
    fs.writeFileSync(file, JSON.stringify([
      { id: 'ok', kind: 'window_blur', enabled: true, threshold: 30, intervalMs: 500 },
      { id: 'bad', kind: 'window_blur', enabled: true, threshold: -1, intervalMs: 500 },
      { id: 'ok', kind: 'process_exit', enabled: true, threshold: null, intervalMs: 500 },
    ]), 'utf8');
    const store = new RuleStore({ file });
    assert.deepEqual(store.list(), [{ id: 'ok', kind: 'window_blur', enabled: true, threshold: 30, intervalMs: 500, cooldownMs: 60000 }]);
  } finally {
    cleanup(dir);
  }
});

test('Logger：级别过滤、倒序查询、导出与清空', () => {
  const dir = tempDir('logger');
  try {
    let now = Date.parse('2026-12-15T06:00:00.000Z');
    const logger = new Logger({ level: 'info', dir, now: () => new Date(now), console: false });
    logger.debug('不应记录');
    logger.info('第一条');
    now += 1000;
    logger.warn('第二条');
    now += 1000;
    logger.error('第三条');

    const all = logger.list();
    assert.deepEqual(all.map(e => e.message), ['第三条', '第二条', '第一条']);
    assert.equal(all[0].at, '2026-12-15T06:00:02.000Z');
    assert.deepEqual(logger.list({ level: 'warn' }).map(e => e.message), ['第二条']);
    assert.deepEqual(logger.list({ limit: 2 }).map(e => e.message), ['第三条', '第二条']);
    assert.equal(logger.export('info').length, 1);
    assert.equal(logger.export(null).length, 3);

    logger.setLevel('debug');
    logger.debug('调试信息');
    assert.equal(logger.list()[0].message, '调试信息');
    assert.equal(logger.list({ level: 'debug' }).length, 1);

    logger.clear();
    assert.deepEqual(logger.list(), []);
    // 文件日志保留在磁盘上
    const files = fs.readdirSync(dir).filter(name => name.startsWith('backend-2026-12-15'));
    assert.ok(files.length >= 1);
  } finally {
    cleanup(dir);
  }
});

test('Logger：按文件大小滚动并保留多个轮转文件', () => {
  const dir = tempDir('logger-roll');
  try {
    const now = () => new Date('2026-12-15T06:00:00.000Z');
    // 最小 1 KiB，每条消息约 200 字节，写入 30 条将产生多次轮转
    const logger = new Logger({ level: 'info', dir, now, maxFileSizeMb: 0.001, console: false, retainDays: 7 });
    for (let i = 0; i < 30; i += 1) logger.info(`滚动测试消息 ${i} ${'x'.repeat(150)}`);
    const files = fs.readdirSync(dir).filter(name => /^backend-2026-12-15(?:\.\d+)?\.log$/.test(name));
    assert.ok(files.length >= 3, `应产生多个轮转文件，实际：${files.join(', ')}`);
    assert.ok(files.includes('backend-2026-12-15.log'));
    assert.ok(files.some(name => /^backend-2026-12-15\.1\.log$/.test(name)));
    const total = files.reduce((sum, name) => sum + fs.statSync(path.join(dir, name)).size, 0);
    assert.ok(total > 30 * 180);
    for (const name of files) {
      const lines = fs.readFileSync(path.join(dir, name), 'utf8').trim().split('\n');
      assert.ok(lines.every(line => /^\d{4}-\d{2}-\d{2}T.* \[INFO\] 滚动测试消息 /.test(line)));
    }
  } finally {
    cleanup(dir);
  }
});

test('Logger：按保留天数清理过期日志文件', () => {
  const dir = tempDir('logger-prune');
  try {
    fs.writeFileSync(path.join(dir, 'backend-2026-12-01.log'), 'old\n', 'utf8');
    fs.writeFileSync(path.join(dir, 'backend-2026-12-01.1.log'), 'old\n', 'utf8');
    fs.writeFileSync(path.join(dir, 'backend-2026-12-10.log'), 'keep\n', 'utf8');
    fs.writeFileSync(path.join(dir, 'unrelated.txt'), 'keep\n', 'utf8');
    const logger = new Logger({
      dir, console: false, retainDays: 7, maxFileSizeMb: 1,
      now: () => new Date('2026-12-15T06:00:00.000Z'),
    });
    const remaining = fs.readdirSync(dir).sort();
    assert.ok(!remaining.includes('backend-2026-12-01.log'));
    assert.ok(!remaining.includes('backend-2026-12-01.1.log'));
    assert.ok(remaining.includes('backend-2026-12-10.log'));
    assert.ok(remaining.includes('unrelated.txt'));
    logger.info('今天');
    assert.ok(fs.existsSync(path.join(dir, 'backend-2026-12-15.log')));
  } finally {
    cleanup(dir);
  }
});
