import fs from "node:fs/promises";
import { fileURLToPath } from "node:url";

const endpoint = `http://127.0.0.1:${Number(process.env.PROTOTYPE_QA_PORT || 9333)}/json/list`;
const targets = await (await fetch(endpoint)).json();
const target = targets.find((item) => item.type === "page" && item.url.includes("index.html"));

if (!target) {
  throw new Error("No prototype page target found.");
}

const socket = new WebSocket(target.webSocketDebuggerUrl);
const pending = new Map();
const runtimeErrors = [];
let messageId = 0;

await new Promise((resolve, reject) => {
  socket.addEventListener("open", resolve, { once: true });
  socket.addEventListener("error", reject, { once: true });
});

socket.addEventListener("message", (event) => {
  const message = JSON.parse(event.data);
  if (message.id && pending.has(message.id)) {
    const { resolve, reject } = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) reject(new Error(JSON.stringify(message.error)));
    else resolve(message.result);
    return;
  }
  if (message.method === "Runtime.exceptionThrown") {
    runtimeErrors.push(message.params.exceptionDetails?.text || "Unknown exception");
  }
  if (message.method === "Runtime.consoleAPICalled" && message.params.type === "error") {
    runtimeErrors.push(message.params.args.map((arg) => arg.value || arg.description).join(" "));
  }
});

function send(method, params = {}) {
  const id = ++messageId;
  socket.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
}

async function evaluate(expression) {
  const result = await send("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
    userGesture: true
  });
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.text || "Evaluation failed");
  }
  return result.result.value;
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function click(selector) {
  const clicked = await evaluate(`(() => {
    const element = document.querySelector(${JSON.stringify(selector)});
    if (!element) return false;
    element.click();
    return true;
  })()`);
  if (!clicked) throw new Error(`Missing click target: ${selector}`);
  await wait(120);
}

async function scenario(id) {
  await click(`[data-scenario="${id}"]`);
  await wait(220);
}

await send("Runtime.enable");
await send("Page.enable");
await send("DOM.enable");
await send("Emulation.setDeviceMetricsOverride", {
  width: Number(process.env.PROTOTYPE_QA_WIDTH || 390),
  height: 844,
  deviceScaleFactor: 1,
  mobile: true
});
await send("Page.navigate", {
  url: new URL("./index.html?scenario=home&capture=1", import.meta.url).href
});
await wait(900);

const results = [];
const check = (name, pass, detail = "") => results.push({ name, pass, detail });

let snapshot = await evaluate(`({
  nav: !!document.querySelector('.bottom-nav'),
  overview: !!document.querySelector('.overview-card'),
  rows: document.querySelectorAll('.transaction-row').length,
  overflow: document.querySelector('.screen')?.scrollWidth - document.querySelector('.screen')?.clientWidth || 0
})`);
check("首页加载与演示数据", snapshot.nav && snapshot.overview && snapshot.rows >= 8, JSON.stringify(snapshot));
check("首页无横向溢出", snapshot.overflow <= 1, `overflow=${snapshot.overflow}`);

await click('[data-action="month-prev"]');
const oldMonth = await evaluate("document.querySelector('.month-switcher strong').textContent");
await click('.bottom-nav [data-action="nav-stats"]');
check("切换统计保留月份", oldMonth === await evaluate("document.querySelector('.month-switcher strong').textContent"));
await click('[data-action="month-current"]');
await click('[data-action="toggle-days"]');
check("按日查账提供整行入口", await evaluate("!!document.querySelector('.stats-card [data-action=stats-day-search]')"));
await click('.stats-card [data-action="stats-day-search"]');
check("按日查看账单", await evaluate("!!document.querySelector('.transaction-row')"));
await click('[data-action="go-back"]');
await click('[data-action="nav-ledger"]');
await click('[data-action="ledger-search"]');
await click('[data-preset="近7天"]');
check("选择近七天", await evaluate("document.querySelector('.preset-row .active')?.textContent === '近7天'"));
await click('[data-preset="近7天"]');
check("重复点选清除日期", await evaluate("!document.querySelector('.preset-row .active') && document.querySelector('.section-heading').textContent.includes('全部日期')"));
await click('[data-action="go-back"]');
await click('[data-action="nav-settings"]');
check("设置保留数据安全，移除未开放入口", await evaluate("!!document.querySelector('[data-action=open-export]') && !document.querySelector('[data-action=nav-account],[data-action=nav-backup]')"));
await click('[data-action="toggle-analytics"]');
check("关闭匿名使用统计", await evaluate("document.querySelector('[data-action=toggle-analytics] [role=switch]')?.getAttribute('aria-checked') === 'false'"));
await scenario("home");

const beforeVoice = await evaluate(`document.querySelectorAll('.transaction-row').length`);
await click('[data-action="open-voice"]');
snapshot = await evaluate(`({
  recording: !!document.querySelector('.voice-orb.recording'),
  modal: !!document.querySelector('.voice-panel'),
  extraStartButton: !!document.querySelector('[data-action="voice-sample"]')
})`);
check("底部记账一步进入录音", snapshot.recording && snapshot.modal && !snapshot.extraStartButton, JSON.stringify(snapshot));

await wait(2400);
snapshot = await evaluate(`({
  result: !!document.querySelector('.voice-result'),
  entries: document.querySelectorAll('.voice-entry').length,
  undo: !!document.querySelector('.undo-bar'),
  text: document.querySelector('.voice-result-head h2')?.textContent || ''
})`);
check("一句话生成两笔账单", snapshot.result && snapshot.entries === 2 && snapshot.undo && snapshot.text.includes("2"), JSON.stringify(snapshot));

await click('.voice-entry[data-index="0"]');
snapshot = await evaluate(`({
  editor: !!document.querySelector('.entry-page'),
  amount: document.querySelector('.amount-display')?.textContent.trim() || '',
  note: document.querySelector('[data-editor-note]')?.value || ''
})`);
check("语音结果逐笔编辑", snapshot.editor && snapshot.amount.includes("25") && snapshot.note.includes("午饭"), JSON.stringify(snapshot));
await click('[data-action="close-modal"]');

await click('[data-action="undo-voice"]');
snapshot = await evaluate(`({ undoGone: !document.querySelector('.undo-bar'), modalClosed: !document.querySelector('.voice-panel') })`);
check("语音撤销", snapshot.undoGone && snapshot.modalClosed, JSON.stringify(snapshot));
check("撤销后账单数恢复", beforeVoice === (await evaluate(`document.querySelectorAll('.transaction-row').length`)), `before=${beforeVoice}`);

await scenario("manual-entry");
check("手动新增默认未细分", await evaluate(`document.querySelector('.sub-chip.active')?.textContent === '未细分'`));
await click('[data-action="editor-subcategory"]:not([data-value=""])');
await click('[data-action="editor-category"]:not(.selected)');
check("切换大类清除子分类", await evaluate(`document.querySelector('.sub-chip.active')?.textContent === '未细分'`));
await click('[data-action="editor-key"][data-key="2"]');
await click('[data-action="editor-key"][data-key="5"]');
await click('[data-action="save-editor"]');
snapshot = await evaluate(`({ editorClosed: !document.querySelector('.editor-page'), amount: document.querySelector('.amount-display')?.textContent || '', toast: !!document.querySelector('.toast') })`);
check("手动记账金额键盘与保存", snapshot.editorClosed, JSON.stringify(snapshot));

await scenario("stats");
snapshot = await evaluate(`({
  bars: document.querySelectorAll('.chart-bar-wrap').length,
  donut: !!document.querySelector('.donut'),
  totals: document.querySelectorAll('.mini-total').length,
  overflow: document.querySelector('.screen')?.scrollWidth - document.querySelector('.screen')?.clientWidth || 0
})`);
check("月度统计图表", snapshot.bars >= 28 && snapshot.donut && snapshot.totals >= 4, JSON.stringify(snapshot));
check("统计页无横向溢出", snapshot.overflow <= 1, `overflow=${snapshot.overflow}`);

await click('details:has([data-category="food"][data-sub=""]) summary');
await click('[data-category="food"][data-sub=""]');
snapshot = await evaluate(`({ title: document.querySelector('.section-heading h2')?.textContent,
  notes: [...document.querySelectorAll('.transaction-row')].map(row => row.textContent) })`);
check("未细分明细只包含对应支出", snapshot.title === '餐饮 · 未细分' && snapshot.notes.length === 1 && snapshot.notes[0].includes('椰椰拿铁'), JSON.stringify(snapshot));

await scenario("login");
await click('[data-action="allow-login"]');
snapshot = await evaluate(`({ success: document.body.innerText.includes('登录成功'), rows: document.querySelectorAll('.permission-row').length })`);
check("微信登录授权流程", snapshot.success && snapshot.rows >= 3, JSON.stringify(snapshot));

await scenario("conflict");
snapshot = await evaluate(`({ compare: document.querySelectorAll('.conflict-card').length, choices: document.querySelectorAll('.choice-button').length })`);
check("换机恢复冲突选择", snapshot.compare === 2 && snapshot.choices >= 3, JSON.stringify(snapshot));
await click('[data-action="merge-backup"]');
snapshot = await evaluate(`({ closed: !document.querySelector('.conflict-compare'), toast: document.body.innerText.includes('已合并') })`);
check("合并云端备份", snapshot.closed, JSON.stringify(snapshot));

await scenario("categories");
await click('[data-action="edit-subcategory"][data-id="food"][data-index="0"]');
await evaluate(`(() => {
  const input = document.querySelector('#subcategoryName');
  input.value = '元气早餐';
  input.dispatchEvent(new Event('input', { bubbles: true }));
})()`);
await click('[data-action="save-subcategory"]');
snapshot = await evaluate(`({ visible: document.body.innerText.includes('元气早餐'), closed: !document.querySelector('#subcategoryName') })`);
check("二级分类管理", snapshot.visible && snapshot.closed, JSON.stringify(snapshot));
await click('[data-action="add-category"]');
await evaluate(`(() => {
  const input = document.querySelector('[data-category-name]');
  input.value = '夜宵';
  input.dispatchEvent(new Event('input', { bubbles: true }));
})()`);
await click('[data-action="save-category"]');
await wait(100);
snapshot = await evaluate(`({ visible: document.body.innerText.includes('夜宵'), formClosed: !document.querySelector('.category-form') })`);
check("新增分类", snapshot.visible && snapshot.formClosed, JSON.stringify(snapshot));

await scenario("error-network");
snapshot = await evaluate(`({ title: document.querySelector('.voice-error h3')?.textContent || '', retry: !!document.querySelector('[data-action="voice-retry"]') })`);
check("网络失败恢复路径", snapshot.title.includes("网络") && snapshot.retry, JSON.stringify(snapshot));

await scenario("backup");
snapshot = await evaluate(`({ backupHero: !!document.querySelector('.backup-hero'), actions: document.querySelectorAll('.backup-actions .btn').length, overflow: document.querySelector('.screen')?.scrollWidth - document.querySelector('.screen')?.clientWidth || 0 })`);
check("云备份页面", snapshot.backupHero && snapshot.actions >= 2, JSON.stringify(snapshot));
check("云备份页无横向溢出", snapshot.overflow <= 1, `overflow=${snapshot.overflow}`);

await scenario("export");
await wait(200);
const fixtureUrl = new URL("./fixtures/backup-sample.json", import.meta.url);
const documentNode = await send("DOM.getDocument", { depth: 1 });
const fileInput = await send("DOM.querySelector", {
  nodeId: documentNode.root.nodeId,
  selector: "#importBackupInput"
});
await evaluate(`document.querySelector('#importBackupInput').dataset.mode = 'verify-json'`);
await send("DOM.setFileInputFiles", {
  nodeId: fileInput.nodeId,
  files: [fileURLToPath(fixtureUrl)]
});
await wait(250);
check("验证文件保留原账本", await evaluate(`!!document.querySelector('#importBackupInput') && document.body.innerText.includes('账本未变') && !document.querySelector('.confirm-card')`));
await evaluate(`document.querySelector('#importBackupInput').dataset.mode = 'import-json'`);
await send("DOM.setFileInputFiles", {
  nodeId: fileInput.nodeId,
  files: [fileURLToPath(fixtureUrl)]
});
await wait(600);
await click('[data-action="dialog-confirm"]');
check("恢复前二次确认", await evaluate(`document.body.innerText.includes('最后确认覆盖')`));
await click('[data-action="dialog-confirm"]');
const fixture = JSON.parse(await fs.readFile(fixtureUrl, "utf8"));
const importedDate = new Date(fixture.transactions[0].occurredAt);
const currentDate = new Date();
const monthOffset = (importedDate.getFullYear() - currentDate.getFullYear()) * 12
  + importedDate.getMonth() - currentDate.getMonth();
for (let index = 0; index < Math.abs(monthOffset); index += 1) {
  await click(monthOffset < 0 ? '[data-action="month-prev"]' : '[data-action="month-next"]');
}
snapshot = await evaluate(`({ imported: document.body.innerText.includes('导入测试'), restoredScreen: !!document.querySelector('.bottom-nav'), toast: !!document.querySelector('.toast') })`);
check("JSON 备份恢复", snapshot.imported && snapshot.restoredScreen, JSON.stringify(snapshot));

await scenario("export");
const detailDay = await evaluate(`(() => {
  const date = new Date(${JSON.stringify(importedDate.toISOString())});
  date.setHours(12, 0, 0, 0);
  const stamp = date.toISOString();
  const sample = Array.from({ length: 6 }, (_, index) => ({
    id: 'preview-' + index, type: index === 5 ? 'income' : 'expense', amount: 1000,
    categoryId: index === 5 ? 'salary' : 'food', subcategory: '', note: index === 5 ? '模拟收入' : '模拟支出',
    occurredAt: stamp, createdAt: stamp, source: 'manual'
  }));
  const files = new DataTransfer();
  files.items.add(new File([JSON.stringify({ transactions: sample })], 'day-preview.json', { type: 'application/json' }));
  const input = document.querySelector('#importBackupInput');
  input.files = files.files;
  input.dispatchEvent(new Event('change', { bubbles: true }));
  return date.getDate();
})()`);
await wait(250);
await click('[data-action="dialog-confirm"]');
await click('[data-action="dialog-confirm"]');
check("当天有收入和支出时同时展示", await evaluate(`Array.from(document.querySelectorAll('.date-head span')).some(el => el.textContent.includes('收 ¥10.00') && el.textContent.includes('支 ¥50.00'))`));
await click('[data-action="nav-stats"]');
await click(`[data-action="open-day"][data-day="${detailDay}"]`);
const previewRowCount = await evaluate(`document.querySelectorAll('.sheet .transaction-row').length`);
await click('[data-action="stats-day-search"]');
snapshot = await evaluate(`({ rows: document.querySelectorAll('.transaction-row').length, income: document.body.innerText.includes('模拟收入'), title: document.querySelector('.subpage-header h1').textContent })`);
check("每日明细预览与完整列表", previewRowCount === 5 && snapshot.rows === 6 && snapshot.income && snapshot.title === "搜索账单", JSON.stringify({ previewRowCount, ...snapshot }));

const domSummary = await evaluate(`({
  buttons: document.querySelectorAll('button').length,
  text: document.querySelector('#app')?.innerText.slice(0, 100) || ''
})`);

console.log(JSON.stringify({ results, runtimeErrors, domSummary }, null, 2));

await fs.writeFile(
  process.env.PROTOTYPE_QA_REPORT || new URL("./screenshots/qa-report.json", import.meta.url),
  JSON.stringify({ results, runtimeErrors, domSummary, checkedAt: new Date().toISOString() }, null, 2)
);

socket.close();
if (runtimeErrors.length || results.some(item => !item.pass)) process.exitCode = 1;
