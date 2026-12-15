import { toIso, uuid } from './util.mjs';

const MAX_BUFFERED_BYTES = 1024 * 1024;

/**
 * 事件总线：生成统一格式事件并广播给所有 WebSocket 订阅者。
 * 事件结构：{ version: 1, id, at, type, notice? }
 */
export class EventBus {
  constructor({ now = () => new Date() } = {}) {
    this.now = now;
    this.clients = new Set();
  }

  addClient(client) {
    this.clients.add(client);
  }

  removeClient(client) {
    this.clients.delete(client);
  }

  create(type, extra = {}) {
    return { version: 1, id: uuid(), at: toIso(this.now()), type, ...extra };
  }

  emit(type, extra = {}) {
    const event = this.create(type, extra);
    const payload = JSON.stringify(event);
    for (const client of [...this.clients]) {
      try {
        // 客户端接收过慢时（发送缓冲积压超过上限）直接断开，避免服务端内存无限增长。
        if (client.bufferedAmount > MAX_BUFFERED_BYTES) {
          this.clients.delete(client);
          try { client.terminate?.(); } catch { /* ignore */ }
          continue;
        }
        if (client.readyState === 1) client.send(payload);
        else if (client.readyState > 1) this.clients.delete(client);
      } catch {
        this.clients.delete(client);
      }
    }
    return event;
  }

  closeAll(code = 1001, reason = 'server shutdown') {
    for (const client of [...this.clients]) {
      try { client.close(code, reason); } catch { /* ignore */ }
      this.clients.delete(client);
    }
  }
}
