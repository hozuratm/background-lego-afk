import { toIso, uuid } from './util.mjs';

/**
 * 提醒服务：保存最近提醒历史（默认 100 条），并在新提醒产生时：
 * 1) 通过事件总线推送规则事件与 notification 事件；
 * 2) 按配置发送 Windows Toast 通知与声音提醒（不阻塞主流程）。
 */
export class NoticeService {
  constructor({ bus, configStore, platform, logger, now = () => new Date(), max = 100, deliverLimit = 5, deliverWindowMs = 60000 }) {
    this.bus = bus;
    this.configStore = configStore;
    this.platform = platform;
    this.logger = logger;
    this.now = now;
    this.max = max;
    this.items = [];
    this.deliverLimit = deliverLimit;
    this.deliverWindowMs = deliverWindowMs;
    this.deliveredAt = [];
    this.droppedDeliveries = 0;
  }

  /** 系统通知与声音的全局限流：滑动窗口内最多 deliverLimit 次，超出的只写入历史与事件，不再弹窗/响铃。 */
  allowDelivery() {
    const nowMs = this.now().getTime();
    this.deliveredAt = this.deliveredAt.filter(t => nowMs - t < this.deliverWindowMs && nowMs >= t);
    if (this.deliveredAt.length >= this.deliverLimit) {
      this.droppedDeliveries += 1;
      if (this.droppedDeliveries === 1) this.logger?.warn('提醒过于频繁，已暂时停止弹出系统通知与声音（提醒仍会记录）');
      return false;
    }
    this.deliveredAt.push(nowMs);
    this.droppedDeliveries = 0;
    return true;
  }

  create({ kind, severity, message, at = this.now() }) {
    const notice = {
      id: uuid(),
      at: toIso(at),
      kind,
      severity: severity === 'error' ? 'error' : 'warn',
      message: String(message),
    };
    this.items.unshift(notice);
    if (this.items.length > this.max) this.items.length = this.max;
    this.logger?.warn(`提醒[${notice.kind}]：${notice.message}`);
    this.bus.emit(notice.kind, { notice });
    this.bus.emit('notification', { notice });
    this.deliver(notice);
    return notice;
  }

  deliver(notice) {
    const config = this.configStore.get();
    if (!(config.windowsNotifications || config.sound) || !this.allowDelivery()) return;
    if (config.windowsNotifications && this.platform?.notify) {
      Promise.resolve()
        .then(() => this.platform.notify('堡垒之夜后台乐高挂机器', notice.message))
        .catch(error => this.logger?.debug(`系统通知发送失败：${error?.message || error}`));
    }
    if (config.sound && this.platform?.playSound) {
      try { this.platform.playSound(); } catch (error) { this.logger?.debug(`声音提醒失败：${error?.message || error}`); }
    }
  }

  list(limit = 100) {
    return this.items.slice(0, limit).map(n => ({ ...n }));
  }

  latest() {
    return this.items.length ? { ...this.items[0] } : null;
  }
}
