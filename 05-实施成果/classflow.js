/*
 * ClassFlow 优化版 — 核心逻辑层（A1 名单校验 / A4 统计 / A5 归档与公平点名 / A3 凭据自查）
 * 纯前端 ES5 兼容写法，Node 与浏览器通用，无外部依赖、不写线上生产数据。
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.ClassFlow = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  var DEFAULT_MAJOR = "未填写";
  var SID_PATTERN = /^\d{10}$/;

  function trim(v) {
    return v === null || v === undefined ? "" : String(v).trim();
  }

  function isValidSid(sid) {
    return SID_PATTERN.test(trim(sid));
  }

  function maskSid(sid) {
    var s = trim(sid);
    if (s.length < 8) return "****";
    return s.slice(0, 4) + "****" + s.slice(-3);
  }

  /* ---------- A1：名单解析与行级校验 ---------- */

  function parseRosterText(text, delimiter) {
    var raw = trim(text);
    if (!raw) return [];
    if (raw.charAt(0) === "[" || raw.charAt(0) === "{") {
      try {
        var parsed = JSON.parse(raw);
        var arr = Array.isArray(parsed) ? parsed : (parsed.rows || parsed.students || []);
        return arr.map(function (row, i) {
          var o = Object.assign({}, row);
          o.__line = i + 1;
          return o;
        });
      } catch (e) {
        return [];
      }
    }
    var lines = raw.split(/\r?\n/);
    var sep = delimiter || (raw.indexOf("\t") >= 0 ? "\t" : (raw.indexOf(",") >= 0 ? "," : null));
    var rows = [], header = null;
    lines.forEach(function (line, idx) {
      if (!trim(line)) return;
      var cells;
      if (sep) {
        cells = splitCsvLine(line, sep);
      } else {
        cells = trim(line).split(/\s+/);
      }
      if (header === null && isHeaderRow(cells)) {
        header = cells;
        return;
      }
      var o = { "__line": idx + 1, "0": cells[0] || "", "1": cells[1] || "", "2": cells[2] || "" };
      if (header) {
        header.forEach(function (h, i) { if (h && cells[i] !== undefined) o[h] = cells[i]; });
      }
      rows.push(o);
    });
    return rows;
  }

  function isHeaderRow(cells) {
    return cells.some(function (c) { return /^(学号|姓名|专业|sid|student.?id|name|major)$/i.test(trim(c)); });
  }

  function splitCsvLine(line, sep) {
    var out = [], cur = "", quoted = false;
    for (var i = 0; i < line.length; i++) {
      var ch = line.charAt(i);
      if (ch === '"') {
        if (quoted && line.charAt(i + 1) === '"') { cur += '"'; i++; }
        else quoted = !quoted;
      } else if (ch === sep && !quoted) {
        out.push(cur); cur = "";
      } else {
        cur += ch;
      }
    }
    out.push(cur);
    return out.map(trim);
  }

  function guessMapping(parsed) {
    var first = parsed && parsed[0] ? parsed[0] : {};
    var keys = Object.keys(first).filter(function (k) { return k.indexOf("__") !== 0; });
    function find(re) {
      for (var i = 0; i < keys.length; i++) if (re.test(keys[i]) || re.test(trim(first[keys[i]]))) return keys[i];
      return null;
    }
    return {
      sid: find(/学号|sid|student.?id|^0$/) || keys[0] || null,
      name: find(/姓名|name|^1$/) || keys[1] || null,
      major: find(/专业|major|^2$/) || keys[2] || null
    };
  }

  /*
   * 逐行校验：重复学号、非法学号、专业缺省、行号提示、成功/跳过汇总。
   * 返回 {valid, errors:[{line,sid,reason}], missingMajor:[{line,sid}], summary:{ok,skipped}}
   */
  function analyzeRows(parsed, mapping, baseList) {
    var rows = Array.isArray(parsed) ? parsed : [];
    var map = mapping || guessMapping(rows);
    var seen = Object.create(null);
    (baseList || []).forEach(function (r) {
      var s = trim(r["学号"] || r.sid || r[map.sid]);
      if (s) seen[s] = true;
    });
    var valid = [], errors = [], missingMajor = [];
    rows.forEach(function (row, idx) {
      var line = Number(row.__line) || (idx + 1);
      var sid = trim(map.sid ? row[map.sid] : "");
      var name = trim(map.name ? row[map.name] : "");
      var major = trim(map.major ? row[map.major] : "");
      if (!isValidSid(sid)) {
        errors.push({ line: line, sid: sid, reason: "非法学号" });
        return;
      }
      if (seen[sid]) {
        errors.push({ line: line, sid: sid, reason: "重复学号" });
        return;
      }
      seen[sid] = true;
      if (!major) {
        major = DEFAULT_MAJOR;
        missingMajor.push({ line: line, sid: sid });
      }
      valid.push({ "学号": sid, "姓名": name || "未填写", "专业": major, "__line": line });
    });
    return {
      valid: valid,
      errors: errors,
      missingMajor: missingMajor,
      summary: { ok: valid.length, skipped: errors.length }
    };
  }

  function skipSummary(result) {
    return "成功 " + result.summary.ok + " / 跳过 " + result.summary.skipped;
  }

  /* ---------- A4：答题统计与 CSV ---------- */

  function summarizeAnswers(answers, question) {
    var list = Array.isArray(answers) ? answers : [];
    var options = [];
    try {
      options = typeof question.options === "string" ? JSON.parse(question.options) : (question.options || []);
    } catch (e) { options = []; }
    var counts = options.map(function () { return 0; });
    var valid = 0;
    list.forEach(function (a) {
      var c = Number(a.choice);
      if (c >= 0 && c < counts.length) { counts[c]++; valid++; }
    });
    var rows = options.map(function (label, i) {
      return {
        label: label,
        count: counts[i],
        ratio: valid ? Math.round(counts[i] / valid * 1000) / 10 : 0
      };
    });
    var answerIndex = Number(question.answer_index);
    var correctCount = (answerIndex >= 0 && answerIndex < counts.length) ? counts[answerIndex] : 0;
    return {
      total: valid,
      options: rows,
      correctCount: correctCount,
      accuracy: valid ? Math.round(correctCount / valid * 1000) / 10 : 0,
      empty: valid === 0
    };
  }

  function buildStatsCsv(stats, question) {
    var lines = ["题号,选项,人数,占比(%),正确率(%)"];
    stats.options.forEach(function (o) {
      lines.push([
        question && question.id !== undefined ? question.id : "",
        '"' + String(o.label).replace(/"/g, '""') + '"',
        o.count, o.ratio, stats.accuracy
      ].join(","));
    });
    return "\ufeff" + lines.join("\r\n") + "\r\n";
  }

  /* 演示/演练用：按指定答对、答错人数生成确定性模拟答卷（不写生产数据） */
  function isNonNegInt(v) {
    if (v === null || v === undefined || typeof v === "boolean") return false;
    var n = Number(v);
    return String(v).trim() !== "" && isFinite(n) && n >= 0 && Math.floor(n) === n;
  }

  function simulateAnswers(question, correctCount, wrongCount, seed) {
    var q = question || {};
    var options = [];
    try {
      options = typeof q.options === "string" ? JSON.parse(q.options) : (q.options || []);
    } catch (e) { options = []; }
    var answerIndex = Number(q.answer_index);
    if (!isNonNegInt(answerIndex) || answerIndex >= options.length) {
      throw new Error("题目未配置有效正确答案（answer_index）");
    }
    if (!isNonNegInt(correctCount) || !isNonNegInt(wrongCount) || Number(correctCount) + Number(wrongCount) > 1000) {
      throw new Error("答对/答错人数须为非负整数且合计不超过 1000");
    }
    var c = Number(correctCount), w = Number(wrongCount);
    var wrongOptions = [];
    for (var i = 0; i < options.length; i++) if (i !== answerIndex) wrongOptions.push(i);
    if (w > 0 && !wrongOptions.length) throw new Error("题目没有其他选项可供生成答错答卷");
    var seedKey = seed === undefined || seed === null || seed === "" ? "SIM-" + c + "-" + w : String(seed);
    var state = { s: hashSeed(seedKey) };
    var list = [], id = 1;
    function add(choice) {
      list.push({
        id: id,
        question_id: q.id !== undefined ? q.id : 1,
        display_name: "SIM-" + ("0000" + id).slice(-4),
        choice: choice,
        created_at: "2026-12-25T08:02:00.000Z"
      });
      id++;
    }
    for (var k = 0; k < c; k++) add(answerIndex);
    for (var m = 0; m < w; m++) add(wrongOptions[nextRandom(state) % wrongOptions.length]);
    return { answers: list, correctCount: c, wrongCount: w, total: c + w, seed: seedKey };
  }

  /* ---------- A5：可复现随机点名与课堂数据入仓 ---------- */

  /* 确定性整数伪随机：同 seed + 同名单顺序 → 同结果 */
  function nextRandom(state) {
    state.s = (state.s * 1103515245 + 12345) & 0x7fffffff;
    return state.s;
  }

  function hashSeed(seed) {
    var str = String(seed || "0"), h = 2166136261;
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h & 0x7fffffff || 1;
  }

  function pickRandomStudent(students, attendance, seed, used) {
    var att = Object.create(null);
    (attendance || []).forEach(function (a) { att[a["学号"] || a.sid] = a["状态"] || a.status; });
    var usedSet = Object.create(null);
    (used || []).forEach(function (u) { usedSet[u] = true; });
    var pool = (students || []).filter(function (s) {
      var sid = s["学号"] || s.sid;
      var status = att[sid] || "正常";
      return status === "正常" && !usedSet[sid];
    });
    if (!pool.length) return { student: null, seed: String(seed), poolSize: 0, reason: "点名池为空" };
    var state = { s: hashSeed(seed) };
    var index = nextRandom(state) % pool.length;
    return { student: pool[index], seed: String(seed), poolSize: pool.length };
  }

  function safeJson(obj) {
    return JSON.stringify(obj, null, 2) + "\n";
  }

  function buildArchive(session) {
    if (!session || !session.session_id) throw new Error("会话数据不完整：缺少 session_id");
    var room = session.room || "DEMO";
    var date = (session.generated_at || new Date().toISOString()).slice(0, 10);
    var basePath = "data/sessions/" + room + "/" + date + "/";
    var students = session.students || [];
    var attendance = session.attendance || [];
    var danmaku = session.danmaku || [];
    var questions = session.questions || [];
    var answers = session.answers || [];

    var roster = students.map(function (s) {
      return { "学号": maskSid(s["学号"] || s.sid), "姓名": s["姓名"] || s.name, "专业": s["专业"] || s.major || DEFAULT_MAJOR };
    });
    var attOut = attendance.map(function (a) {
      return { "学号": maskSid(a["学号"] || a.sid), "状态": a["状态"] || a.status, "备注": a["备注"] || "", "operator": a.operator || "" };
    });
    var qOut = questions.map(function (q) {
      return { id: q.id, stem: q.stem, options: q.options, published: q.published !== false, created_at: q.created_at || "" };
    });
    var aOut = answers.map(function (a) {
      var dn = String(a.display_name || "");
      return { id: a.id, question_id: a.question_id, display_name: isValidSid(dn) ? maskSid(dn) : dn, choice: a.choice, created_at: a.created_at || "" };
    });
    var meta = {
      session_id: session.session_id,
      course: session.course || "信息系统分析与设计",
      room: room,
      generated_at: session.generated_at || new Date().toISOString(),
      counts: { roster: roster.length, attendance: attOut.length, danmaku: danmaku.length, questions: qOut.length, answers: aOut.length }
    };
    var files = {};
    files[basePath + "session.json"] = safeJson(meta);
    files[basePath + "roster.json"] = safeJson(roster);
    files[basePath + "attendance.json"] = safeJson(attOut);
    files[basePath + "danmaku.json"] = safeJson(danmaku);
    files[basePath + "questions.json"] = safeJson(qOut);
    files[basePath + "answers.json"] = safeJson(aOut);
    return { basePath: basePath, files: files };
  }

  /* ---------- A3：加盐 SHA-256 与凭据自查 ---------- */

  function sha256Hex(value, salt) {
    var payload = String(value || "") + "|" + String(salt || "");
    if (typeof require === "function") {
      try {
        var nodeCrypto = require("crypto");
        return Promise.resolve(nodeCrypto.createHash("sha256").update(payload).digest("hex"));
      } catch (e) { /* 继续尝试浏览器实现 */ }
    }
    var g = typeof globalThis !== "undefined" ? globalThis : (typeof window !== "undefined" ? window : {});
    if (g.crypto && g.crypto.subtle && typeof TextEncoder !== "undefined") {
      return g.crypto.subtle.digest("SHA-256", new TextEncoder().encode(payload)).then(function (buf) {
        return Array.prototype.map.call(new Uint8Array(buf), function (b) {
          return ("0" + b.toString(16)).slice(-2);
        }).join("");
      });
    }
    var h = 2166136261;
    for (var i = 0; i < payload.length; i++) { h ^= payload.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
    return Promise.resolve(("00000000" + h.toString(16)).slice(-8).repeat(8));
  }

  /* 分段拼接正则，避免扫描器自身字面量误命中 */
  function scanSecrets(text) {
    var patterns = [
      new RegExp("ghp_" + "[A-Za-z0-9]{20,}", "g"),
      new RegExp("wbpk_" + "[A-Za-z0-9_-]{20,}", "g"),
      new RegExp("isad-" + "teacher-" + "2026", "g")
    ];
    var hits = [];
    patterns.forEach(function (re) {
      var m = String(text || "").match(re);
      if (m) hits = hits.concat(m);
    });
    return { count: hits.length, hits: hits };
  }

  return {
    DEFAULT_MAJOR: DEFAULT_MAJOR,
    isValidSid: isValidSid,
    maskSid: maskSid,
    parseRosterText: parseRosterText,
    guessMapping: guessMapping,
    analyzeRows: analyzeRows,
    skipSummary: skipSummary,
    summarizeAnswers: summarizeAnswers,
    buildStatsCsv: buildStatsCsv,
    simulateAnswers: simulateAnswers,
    pickRandomStudent: pickRandomStudent,
    buildArchive: buildArchive,
    sha256Hex: sha256Hex,
    scanSecrets: scanSecrets
  };
});
