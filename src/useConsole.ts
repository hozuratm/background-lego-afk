import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, httpApi, subscribeLive } from './api';
import { demoApi } from './demo';
import { baseConfig, baseDesktop, readLocal } from './model';
import type { AutomationStatus, BackendStatus, Config, DesktopSettings, Snapshot } from './types';

export type Run = (key: string, action: () => Promise<void>, success?: string) => Promise<void>;

export function useConsole() {
  const [demo, setDemo] = useState(false);
  const [config, setConfig] = useState<Config>(() => readLocal('console-config', baseConfig));
  const [desktop, setDesktop] = useState<DesktopSettings>(() => readLocal('console-desktop', baseDesktop));
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [automation, setAutomation] = useState<AutomationStatus | null>(null);
  const [automationStale, setAutomationStale] = useState(false);
  const [connected, setConnected] = useState(false);
  const [live, setLive] = useState(false);
  const [backend, setBackend] = useState<BackendStatus | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [lastSync, setLastSync] = useState('');
  const [pending, setPending] = useState('');
  const busy = useRef(false);
  const [feedback, setFeedback] = useState<{ message: string; bad: boolean } | null>(null);
  const refresh = useCallback(() => setRevision(value => value + 1), []);
  const api = demo ? demoApi : httpApi;

  useEffect(() => {
    if (demo) return;
    return subscribeLive(refresh, setLive);
  }, [demo, refresh]);

  useEffect(() => {
    const desktop = window.desktop;
    if (!desktop?.getBackendStatus) return;
    let active = true;
    desktop.getBackendStatus().then(status => { if (active) setBackend(status); }).catch(() => { /* 忽略 */ });
    const off = desktop.onBackendStatus?.(status => {
      if (!active) return;
      setBackend(status);
      if (status.state === 'ready') setRevision(value => value + 1);
    });
    return () => { active = false; off?.(); };
  }, []);

  const retryBackend = useCallback(async () => {
    const next = await window.desktop?.retryBackend?.();
    if (next) setBackend(next);
  }, []);

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    let current: AbortController | undefined;
    async function poll() {
      current = new AbortController();
      const signal = current.signal;
      const automationRequest = api.automation(signal).then(value => {
        if (!stopped) {
          setAutomation(value);
          setAutomationStale(false);
        }
      }).catch(() => {
        if (!stopped) setAutomationStale(true);
      });
      try {
        const data = await api.snapshot(signal);
        if (stopped) return;
        setSnapshot(data);
        setConnected(true);
        setAuthError(null);
        setLastSync(new Date().toLocaleTimeString('zh-CN'));
      } catch (error) {
        if (!stopped) {
          setSnapshot(null);
          setConnected(false);
          setAuthError(error instanceof ApiError && (error.status === 401 || error.status === 403) ? error.message : null);
        }
      }
      await automationRequest;
      if (stopped) return;
      timer = setTimeout(poll, config.refreshMs);
    }
    void poll();
    return () => {
      stopped = true;
      current?.abort();
      clearTimeout(timer);
    };
  }, [api, config.refreshMs, revision]);

  useEffect(() => {
    if (!connected || demo) return;
    let current = true;
    httpApi.config().then(value => {
      if (current) setConfig(value);
    }).catch(() => {
      if (current && !busy.current) setFeedback({ message: '无法读取后端配置，已保留本机配置', bad: true });
    });
    return () => { current = false; };
  }, [connected, demo]);

  useEffect(() => {
    window.desktop?.applySettings(desktop).catch(() => {
      setFeedback({ message: '系统未能应用桌面设置', bad: true });
    });
  // Native preferences are restored once. Later changes are awaited in saveDesktop.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!feedback) return;
    const timeout = setTimeout(() => setFeedback(null), 6500);
    return () => clearTimeout(timeout);
  }, [feedback]);

  const run: Run = async (key, action, success = '操作成功') => {
    if (busy.current) return;
    busy.current = true;
    setPending(key);
    setFeedback(null);
    try {
      await action();
      setFeedback({ message: success, bad: false });
      refresh();
    } catch (error) {
      setFeedback({ message: error instanceof Error ? error.message : '操作失败', bad: true });
    } finally {
      busy.current = false;
      setPending('');
    }
  };

  async function saveConfig(next: Config) {
    const saved = connected ? await api.saveConfig(next) : next;
    if (!demo) localStorage.setItem('console-config', JSON.stringify(saved));
    setConfig(saved);
  }

  async function saveDesktop(next: DesktopSettings) {
    if (!window.desktop) throw new Error('请在 Electron 中修改桌面设置');
    await window.desktop.applySettings(next);
    localStorage.setItem('console-desktop', JSON.stringify(next));
    setDesktop(next);
  }

  function toggleDemo() {
    if (busy.current) return;
    setSnapshot(null);
    setConnected(false);
    setLastSync('');
    setAutomation(null);
    setAutomationStale(false);
    setLive(false);
    if (demo) setConfig(readLocal('console-config', baseConfig));
    else void demoApi.config().then(setConfig);
    setFeedback(null);
    setDemo(value => !value);
  }
  function publishAutomation(value: AutomationStatus) {
    setAutomation(value);
    setAutomationStale(false);
  }

  return { api, demo, toggleDemo, config, desktop, snapshot, automation, automationStale, publishAutomation, connected, live,
    backend, authError, retryBackend, lastSync, feedback, pending, run, refresh, revision, saveConfig, saveDesktop };
}
export type Console = ReturnType<typeof useConsole>;

