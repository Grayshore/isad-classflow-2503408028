# ClassFlow 优化版 · 实施成果

> 学号：2503408028　姓名：李子妍　｜　选题：课堂数据仓与公平互动增强（A1–A5 五项全做）

## 现场演示

- 成果总览入口：打开仓库根目录 `index.html`（复古红色系，含 A1–D8 全貌与内嵌演示）
- 独立演示页：直接双击 `demo.html`（或拖入 Chrome / Safari / Edge），**零外部依赖、断网可跑**，默认使用本地 Mock，不写线上生产数据。

1. 页面顶部会随机生成一次性课堂码，输入后点「进入教师端」（A3）
2. 按 `demo.html` 底部的「演示顺序」依次点验 A1–A5 五个面板，约 6 分钟
3. 点「凭据自查」可在页面内核对源码凭据命中数为 0

## 运行自动化测试

```bash
cd 05-实施成果
node --check classflow.js && node --check classflow-cloud.js && node --check classflow-cloud-mock.js
node tests/run-tests.js
```

预期输出：`31 PASS / 0 FAIL（共 31 条）`，原始输出保存在 `验证输出.txt`。

## 文件说明

| 文件 | 作用 |
| --- | --- |
| `classflow.js` | 核心逻辑：名单解析/行级校验、统计/模拟答卷生成/CSV、可复现点名、脱敏归档、SHA-256、凭据扫描 |
| `classflow-cloud.js` | 云端互动与身份：一次性课堂码、去重、降级、补拉、单一定时器、答案列权限 |
| `classflow-cloud-mock.js` | 本地 Mock 云端客户端，支持注入故障与重复消息 |
| `demo.html` | 单页现场演示 |
| `tests/run-tests.js` | 31 条自动化用例（TC-01~TC-31） |
| `data/sessions/DEMO/2026-12-25/` | 6 类脱敏示例归档 |
| `验证输出.txt` | 测试原始输出 |

## 与既有系统集成

保持 `window.ClassFlow` / `window.ClassFlowCloud` 全局契约，可由课程 `html教材/` 页面按原顺序引入；本期不修改线上生产分支，不对线上云端生产数据执行写入/删除。

## 安全边界

- 一次性课堂码仅作 UI 角色隔离，**非服务端鉴权**
- 前端不托管 PAT，禁止直写线上仓库
- 归档学号默认掩码（`2503****028`），真实名单不输入公共 AI 服务
