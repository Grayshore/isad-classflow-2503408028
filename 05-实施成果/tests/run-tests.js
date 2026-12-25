/*
 * ClassFlow 优化版自动化测试（可重复运行）
 * 运行：node tests/run-tests.js
 */
"use strict";
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const CF = require("../classflow.js");
const CLOUD = require("../classflow-cloud.js");
const MOCK = require("../classflow-cloud-mock.js");

let pass = 0, fail = 0;
const results = [];
function test(name, fn) {
  return Promise.resolve().then(fn).then(() => {
    pass++; results.push("PASS " + name); console.log("PASS " + name);
  }, (err) => {
    fail++; results.push("FAIL " + name + " -> " + err.message); console.log("FAIL " + name + " -> " + err.message);
  });
}
function reset() { MOCK.reset(); CLOUD.setClient(MOCK); CLOUD.resetSyncState(); CLOUD.clearIdentity(); CLOUD.stopPoll(); }

const sampleRoster = "学号,姓名,专业\n2503990001,张一,信息资源管理\n2503990002,张二,档案学\n2503990001,重复,信息资源管理\n25039999,非法,图书馆学\n2503990003,张三,\n2503990004,张四,信息资源管理";
const sampleQuestion = { id: 1, stem: "过程化数据入仓的价值", options: JSON.stringify(["仅提速", "可追溯可审计", "取代互动", "自动打分"]), answer_index: 1, published: true };

(async function () {
  reset();

  await test("TC-01 合法名单解析与成功/跳过汇总", () => {
    const p = CF.parseRosterText(sampleRoster);
    const r = CF.analyzeRows(p, CF.guessMapping(p), []);
    assert.strictEqual(r.summary.ok, 4);
    assert.strictEqual(r.summary.skipped, 2);
    assert.strictEqual(CF.skipSummary(r), "成功 4 / 跳过 2");
  });
  await test("TC-02 重复学号检测含行号", () => {
    const p = CF.parseRosterText(sampleRoster);
    const r = CF.analyzeRows(p, CF.guessMapping(p), []);
    const dup = r.errors.find(e => e.reason === "重复学号");
    assert.ok(dup && dup.line === 4 && dup.sid === "2503990001");
  });
  await test("TC-03 非法学号检测含行号", () => {
    const p = CF.parseRosterText(sampleRoster);
    const r = CF.analyzeRows(p, CF.guessMapping(p), []);
    const bad = r.errors.find(e => e.reason === "非法学号");
    assert.ok(bad && bad.line === 5 && bad.sid === "25039999");
  });
  await test("TC-04 专业缺省补「未填写」", () => {
    const p = CF.parseRosterText(sampleRoster);
    const r = CF.analyzeRows(p, CF.guessMapping(p), []);
    assert.ok(r.missingMajor.some(m => m.line === 6));
    assert.strictEqual(r.valid.find(s => s["学号"] === "2503990003")["专业"], "未填写");
  });
  await test("TC-05 名单追加模式对已有学号判重", () => {
    const r = CF.analyzeRows(CF.parseRosterText("学号,姓名,专业\n2503990001,张一,档案学"), null, [{ "学号": "2503990001" }]);
    assert.strictEqual(r.summary.ok, 0);
    assert.strictEqual(r.errors[0].reason, "重复学号");
  });

  await test("TC-06 弹幕按消息 ID 去重", async () => {
    reset();
    await CLOUD.sendDanmaku("R1", "第一条", "A");
    MOCK.duplicateLastDanmaku();
    const rows = await CLOUD.fetchDanmaku("R1", 0);
    assert.strictEqual(rows.length, 1);
  });
  await test("TC-07 同题重复作答拒绝", async () => {
    reset();
    await CLOUD.publishQuestion("R1", "Q", ["A", "B"], 1);
    await CLOUD.submitAnswer("R1", 1, "2503990001", 1);
    await assert.rejects(() => CLOUD.submitAnswer("R1", 1, "2503990001", 0), /请勿重复作答/);
  });
  await test("TC-08 连续失败触发降级提示", async () => {
    reset();
    let degraded = false;
    CLOUD.setHandlers({ onDegrade: () => { degraded = true; } });
    MOCK.failNext(3);
    await CLOUD.fetchDanmaku("R1", 0).catch(() => {});
    await CLOUD.fetchDanmaku("R1", 0).catch(() => {});
    await assert.rejects(() => CLOUD.fetchDanmaku("R1", 0), /模拟网络中断/);
    assert.strictEqual(degraded, true);
    assert.strictEqual(CLOUD.isDegraded(), true);
  });
  await test("TC-09 恢复后降级解除", async () => {
    reset();
    MOCK.failNext(3);
    for (let i = 0; i < 3; i++) await CLOUD.fetchDanmaku("R1", 0).catch(() => {});
    await CLOUD.fetchDanmaku("R1", 0);
    assert.strictEqual(CLOUD.isDegraded(), false);
  });
  await test("TC-10 单一定时器不叠加", async () => {
    reset();
    const s1 = CLOUD.poll(() => CLOUD.fetchDanmaku("R1"), 5000);
    const s2 = CLOUD.poll(() => CLOUD.fetchDanmaku("R1"), 5000);
    assert.strictEqual(CLOUD.getTimerCount(), 1);
    s1(); s2();
    assert.strictEqual(CLOUD.getTimerCount(), 0);
  });
  await test("TC-11 可见性补拉遗漏消息", async () => {
    reset();
    await CLOUD.sendDanmaku("R1", "可见前", "A");
    await CLOUD.fetchDanmaku("R1", 0);
    await CLOUD.sendDanmaku("R1", "可见后", "B");
    const got = await CLOUD.resyncOnVisible("R1");
    assert.strictEqual(got.length, 1);
    assert.strictEqual(got[0].content, "可见后");
  });

  await test("TC-12 一次性课堂码正确放行", async () => {
    reset();
    const c = await CLOUD.generateClassCode();
    assert.strictEqual(await CLOUD.checkTeacherCode(c.code), true);
  });
  await test("TC-13 错误课堂码拒绝", async () => {
    reset();
    await CLOUD.generateClassCode();
    assert.strictEqual(await CLOUD.checkTeacherCode("WRONG"), false);
    assert.strictEqual(await CLOUD.checkTeacherCode(""), false);
  });
  await test("TC-14 每次进入轮换新课堂码与盐", async () => {
    reset();
    const a = await CLOUD.generateClassCode();
    const b = await CLOUD.generateClassCode();
    assert.notStrictEqual(a.code, b.code);
    assert.notStrictEqual(a.salt, b.salt);
    assert.notStrictEqual(a.digest, b.digest);
  });
  await test("TC-15 sha256Hex 返回 64 位十六进制摘要", async () => {
    const h = await CF.sha256Hex("abc", "salt");
    assert.strictEqual(typeof h, "string");
    assert.match(h, /^[0-9a-f]{64}$/);
  });
  await test("TC-16 提交源码凭据扫描命中 0", () => {
    let corpus = "";
    ["../classflow.js", "../classflow-cloud.js", "../classflow-cloud-mock.js", "../demo.html"].forEach(f => {
      corpus += fs.readFileSync(path.join(__dirname, f), "utf8") + "\n";
    });
    assert.strictEqual(CF.scanSecrets(corpus).count, 0);
  });

  await test("TC-17 选项人数占比计算", () => {
    const s = CF.summarizeAnswers([{ choice: 1 }, { choice: 1 }, { choice: 0 }], sampleQuestion);
    assert.strictEqual(s.options[0].ratio, 33.3);
    assert.strictEqual(s.options[1].ratio, 66.7);
  });
  await test("TC-18 正确率计算", () => {
    const s = CF.summarizeAnswers([{ choice: 1 }, { choice: 1 }, { choice: 0 }], sampleQuestion);
    assert.strictEqual(s.correctCount, 2);
    assert.strictEqual(s.accuracy, 66.7);
  });
  await test("TC-19 无作答空状态不报错", () => {
    const s = CF.summarizeAnswers([], sampleQuestion);
    assert.strictEqual(s.empty, true);
    assert.strictEqual(s.accuracy, 0);
    assert.ok(CF.buildStatsCsv(s, sampleQuestion).includes("正确率"));
  });
  await test("TC-20 统计 CSV 含 BOM 与表头", () => {
    const csv = CF.buildStatsCsv(CF.summarizeAnswers([{ choice: 1 }], sampleQuestion), sampleQuestion);
    assert.ok(csv.startsWith("\ufeff"));
    assert.ok(csv.includes("题号,选项,人数,占比(%),正确率(%)"));
  });
  await test("TC-21 学生端题目不含正确答案列", async () => {
    reset();
    await CLOUD.publishQuestion("R1", "Q", ["A", "B"], 1);
    CLOUD.setIdentity("student");
    const qs = await CLOUD.fetchQuestions("R1");
    assert.strictEqual(qs.length, 1);
    assert.ok(!("answer_index" in qs[0]));
    CLOUD.setIdentity("teacher");
    const tq = await CLOUD.fetchQuestions("R1");
    assert.strictEqual(tq[0].answer_index, 1);
  });

  const session = {
    session_id: "TEST-W16", course: "信息系统分析与设计", room: "DEMO",
    generated_at: "2026-12-25T08:00:00.000Z",
    students: [{ "学号": "2503408028", "姓名": "李子妍", "专业": "信息资源管理" }, { "学号": "2503408029", "姓名": "王小明", "专业": "档案学" }],
    attendance: [{ "学号": "2503408028", "状态": "正常" }, { "学号": "2503408029", "状态": "请假" }],
    danmaku: [{ id: 1, content: "测试弹幕" }],
    questions: [sampleQuestion],
    answers: [{ id: 1, question_id: 1, display_name: "2503408028", choice: 1 }]
  };
  await test("TC-22 归档产出 6 类文本文件且路径规范", () => {
    const a = CF.buildArchive(session);
    assert.strictEqual(a.basePath, "data/sessions/DEMO/2026-12-25/");
    assert.strictEqual(Object.keys(a.files).length, 6);
    assert.ok(Object.keys(a.files).every(p => /\.(json|csv)$/.test(p)));
  });
  await test("TC-23 归档学号脱敏与答案列剥离", () => {
    const a = CF.buildArchive(session);
    const all = Object.values(a.files).join("\n");
    assert.ok(all.includes("2503****028"));
    assert.ok(!all.includes("2503408028"));
    assert.ok(!a.files["data/sessions/DEMO/2026-12-25/questions.json"].includes("answer_index"));
  });
  await test("TC-24 同输入归档可复现", () => {
    assert.deepStrictEqual(CF.buildArchive(session), CF.buildArchive(session));
  });
  await test("TC-25 同种子随机点名可复现", () => {
    const a = CF.pickRandomStudent(session.students, session.attendance, "SEED-1", []);
    const b = CF.pickRandomStudent(session.students, session.attendance, "SEED-1", []);
    assert.strictEqual(a.student["学号"], b.student["学号"]);
  });
  await test("TC-26 点名排除请假/缺勤且本轮不重复", () => {
    const students = [
      { "学号": "2503990001", "姓名": "A" }, { "学号": "2503990002", "姓名": "B" },
      { "学号": "2503990003", "姓名": "C" }, { "学号": "2503990004", "姓名": "D" }
    ];
    const att = [{ "学号": "2503990002", "状态": "请假" }, { "学号": "2503990004", "状态": "缺勤" }];
    const first = CF.pickRandomStudent(students, att, "S", []);
    assert.strictEqual(first.poolSize, 2);
    assert.ok(["2503990001", "2503990003"].includes(first.student["学号"]));
    const second = CF.pickRandomStudent(students, att, "S", [first.student["学号"]]);
    assert.notStrictEqual(second.student["学号"], first.student["学号"]);
    const third = CF.pickRandomStudent(students, att, "S", [first.student["学号"], second.student["学号"]]);
    assert.strictEqual(third.student, null);
  });
  await test("TC-27 NFR-01 500 行名单解析耗时 ≤ 1000ms", () => {
    let text = "学号,姓名,专业\n";
    for (let i = 0; i < 500; i++) text += (2503900000 + i) + ",学生" + i + ",信息资源管理\n";
    const t0 = Date.now();
    const r = CF.analyzeRows(CF.parseRosterText(text), null, []);
    const cost = Date.now() - t0;
    assert.strictEqual(r.summary.ok, 500);
    assert.ok(cost <= 1000, "耗时 " + cost + "ms");
  });
  await test("TC-28 按人数生成模拟答卷：18 对 7 错 → 正确率 72%", () => {
    const sim = CF.simulateAnswers(sampleQuestion, 18, 7, "DEMO-SIM");
    assert.strictEqual(sim.total, 25);
    assert.strictEqual(sim.answers.length, 25);
    const s = CF.summarizeAnswers(sim.answers, sampleQuestion);
    assert.strictEqual(s.total, 25);
    assert.strictEqual(s.correctCount, 18);
    assert.strictEqual(s.accuracy, 72);
    assert.strictEqual(s.options.reduce((a, o) => a + o.count, 0), 25);
  });
  await test("TC-29 模拟答错答卷不命中正确选项且同参数可复现", () => {
    const a = CF.simulateAnswers(sampleQuestion, 3, 9, "SEED-X");
    const b = CF.simulateAnswers(sampleQuestion, 3, 9, "SEED-X");
    assert.deepStrictEqual(a.answers, b.answers);
    a.answers.slice(3).forEach(x => assert.notStrictEqual(x.choice, 1));
    a.answers.slice(0, 3).forEach(x => assert.strictEqual(x.choice, 1));
  });
  await test("TC-30 模拟答卷边界：0/0 空状态、全错、全对", () => {
    const e = CF.summarizeAnswers(CF.simulateAnswers(sampleQuestion, 0, 0).answers, sampleQuestion);
    assert.strictEqual(e.empty, true);
    assert.strictEqual(e.accuracy, 0);
    assert.strictEqual(CF.summarizeAnswers(CF.simulateAnswers(sampleQuestion, 0, 5).answers, sampleQuestion).accuracy, 0);
    assert.strictEqual(CF.summarizeAnswers(CF.simulateAnswers(sampleQuestion, 5, 0).answers, sampleQuestion).accuracy, 100);
  });
  await test("TC-31 模拟答卷非法输入与题目缺答案列均拒绝", () => {
    assert.throws(() => CF.simulateAnswers(sampleQuestion, -1, 2), /非负整数/);
    assert.throws(() => CF.simulateAnswers(sampleQuestion, 1.5, 2), /非负整数/);
    assert.throws(() => CF.simulateAnswers(sampleQuestion, 600, 600), /1000/);
    const noKey = { id: 2, options: JSON.stringify(["A", "B"]) };
    assert.throws(() => CF.simulateAnswers(noKey, 1, 1), /answer_index/);
    const oneOpt = { id: 3, options: JSON.stringify(["仅一项"]), answer_index: 0 };
    assert.throws(() => CF.simulateAnswers(oneOpt, 0, 1), /没有其他选项/);
  });

  console.log("\n汇总：" + pass + " PASS / " + fail + " FAIL（共 " + (pass + fail) + " 条）");
  fs.writeFileSync(path.join(__dirname, "..", "验证输出.txt"), results.join("\n") + "\n汇总：" + pass + " PASS / " + fail + " FAIL\n", "utf8");
  process.exit(fail ? 1 : 0);
})();
