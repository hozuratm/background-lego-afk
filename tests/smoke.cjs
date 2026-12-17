const assert = require('node:assert/strict');

module.exports = async function smoke(contents, desktop = true) {
  const evaluate = source => contents.executeJavaScript(source).catch(error => { throw new Error('EVAL FAILED [' + source.slice(0, 160) + '] :: ' + error.message); });
  const until = async (source, label) => {
    for (let i = 0; i < 60; i++) {
      if (await evaluate(source)) return;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.fail(label);
  };
  const text = value => 'document.body.innerText.includes(' + JSON.stringify(value) + ')';
  const click = async (label, scope = 'document') => {
    const target = `[...(${scope}?.querySelectorAll('button') ?? [])].find(b => b.textContent.trim() === ${JSON.stringify(label)} && !b.disabled)`;
    await until('!!(' + target + ')', '按钮不可用：' + label);
    await evaluate('(' + target + ').click()');
  };
  const go = async (route, heading) => {
    await evaluate(`location.hash = ${JSON.stringify('#/' + route)}`);
    await until(`document.querySelector('h1')?.textContent === ${JSON.stringify(heading)}`, heading);
  };
  await until("document.querySelector('h1')?.textContent === '监控总览'", '应用未渲染');
  if (desktop) {
    assert.equal(await evaluate("location.origin"), 'game-console://app');
    assert.equal(await evaluate("typeof window.desktop?.applySettings"), 'function');
  }
  assert.equal(await evaluate("typeof window.require"), 'undefined');
  await click('打开演示');
  await until(text('Xbox 无线手柄') + ' || ' + text('1 个已连接'), '未加载演示设备');
  await go('layouts', '窗口布局');
  await click('最小化');
  await until(text('窗口已最小化'), '最小化未确认');
  await click('恢复窗口');
  await until(text('窗口已恢复'), '恢复未确认');
  await go('rules', '监控提醒');
  await click('保存规则');
  await until(text('规则已保存'), '规则保存未确认');
  await go('input', '输入设备与自动挂机');
  // 左右交替模式：默认先左（A）4 秒、再右（D）4 秒（切换周期 4200 ms）
  const setSelect = (finder, value) => evaluate(`(() => { const el = ${finder}; const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set; setter.call(el, ${JSON.stringify(value)}); el.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  const modeFinder = "[...document.querySelectorAll('select')].find(s => [...s.options].some(o => o.value === 'alternate'))";
  await setSelect(modeFinder, 'alternate');
  await until(text('当前模式'), '未切换到左右交替模式');
  assert.equal(await evaluate("[...document.querySelectorAll('input[type=number]')].map(i => i.value).join(',')"), '4000,4200,300', '交替模式默认保持 4000 ms / 周期 4200 ms / 时限 300 s');
  await click('录制左移键');
  await evaluate("window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyQ', key: 'q', bubbles: true }))");
  await until("[...document.querySelectorAll('select')].filter(s => s.value === 'KeyQ').length === 1", '左移按键录制失败');
  await click('录制右移键');
  await evaluate("window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyE', key: 'e', bubbles: true }))");
  await until("[...document.querySelectorAll('select')].filter(s => s.value === 'KeyE').length === 1", '右移按键录制失败');
  // 录制 Esc 取消
  await click('录制左移键');
  await evaluate("window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', key: 'Escape', bubbles: true }))");
  await until("!![...document.querySelectorAll('button')].find(b => b.textContent.trim() === '录制左移键')", 'Esc 未取消录制');
  // 左右前后+空格交替模式：默认五个按键，按 左(A)→右(D)→前(W)→后(S)→空格(Space) 循环
  await setSelect(modeFinder, 'cycle');
  await until(text('当前模式：按'), '未切换到五键交替模式');
  assert.equal(await evaluate("[...document.querySelectorAll('select')].map(s => s.value).filter(v => ['KeyA','KeyD','KeyW','KeyS','Space'].includes(v)).join(',')"), 'KeyA,KeyD,KeyW,KeyS,Space');
  assert.equal(await evaluate("[...document.querySelectorAll('input[type=number]')].map(i => i.value).join(',')"), '4000,4200,300');
  await click('录制前移键');
  await evaluate("window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyT', key: 't', bubbles: true }))");
  await until("[...document.querySelectorAll('select')].filter(s => s.value === 'KeyT').length === 1", '五键模式录制失败');
  // 键盘鼠标操作：默认录制模式，可录制键盘与鼠标，步骤数量不设上限
  await setSelect(modeFinder, 'macro');
  await until(text('点击“开始录制”'), '未切换到键盘鼠标操作模式');
  assert.equal(await evaluate("[...document.querySelectorAll('input[type=number]')].map(i => i.value).join(',')"), '60,200,300', '键盘鼠标操作默认 60/200/300');
  await click('开始录制');
  for (let i = 0; i < 10; i += 1) {
    await evaluate("window.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true }))");
  }
  await evaluate("window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', key: ' ', bubbles: true }))");
  await until(text('共 11 步'), '键盘鼠标操作录制步骤数不正确');
  await click('停止录制');
  const macroText = await evaluate('document.body.innerText');
  assert.ok(macroText.includes('鼠标左键') && macroText.includes('Space'), '未显示录制的鼠标与键盘步骤');
  await click('删除');
  await until(text('共 10 步'), '删除录制步骤失败');
  // 切回单键模式，继续原有启动/停止流程
  await setSelect(modeFinder, 'keyboard');
  await click('启动自动挂机');
  await click('取消', 'document.querySelector("dialog")');
  await until("!document.querySelector('dialog')", '确认弹窗未关闭');
  await click('启动自动挂机');
  await click('确认', 'document.querySelector("dialog")');
  await until(text('演示任务运行中'), '挂机任务未启动');
  await go('settings', '设置');
  const settingsText = await evaluate('document.body.innerText');
  assert.ok(!settingsText.includes('服务连接') && !settingsText.includes('日志'), '设置页不应再显示服务连接与日志信息');
  assert.ok(!settingsText.includes('后端'), '界面不应显示后端相关信息');
  await click('停止自动输入');
  await until(text('自动挂机已停止'), '全局停止失败');
  await click('退出演示');
  await until("document.querySelector('.shell')?.dataset.demo === 'false'", '退出演示失败');
};

