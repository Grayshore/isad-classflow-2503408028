/*
 * ClassFlow 优化版 — 云端互动与身份层（A2 同步可靠性 / A3 一次性课堂码）
 * 保持 window.ClassFlowCloud 契约，支持注入本地 Mock 客户端；不写线上生产数据。
 */
(function (root, factory) {
  var api = factory(root.ClassFlow || (typeof require === "function" ? require("./classflow.js") : {}));
  if (typeof module === "object" && module.exports) module.exports = api;
  root.ClassFlowCloud = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (CF) {
  "use strict";

  var CFG = {
    pollMs: 2000,
    failThreshold: 3,
    maxDanmakuLength: 200
  };

  var state = {
    identity: null,
    client: null,
    timer: null,
    stopped: false,
    consecutiveFailures: 0,
    degraded: false,
    lastDanmakuId: 0,
    seenDanmaku: Object.create(null),
    seenDanmakuFingerprint: Object.create(null),
    seenAnswers: Object.create(null),
    classCode: "",
    salt: "",
    codeDigest: "",
    weak: false,
    onDegrade: null,
    onRecover: null
  };

  function resetSyncState() {
    state.lastDanmakuId = 0;
    state.seenDanmaku = Object.create(null);
    state.seenDanmakuFingerprint = Object.create(null);
    state.seenAnswers = Object.create(null);
    state.consecutiveFailures = 0;
    state.degraded = false;
  }

  function ensureClient() {
    if (state.client) return Promise.resolve(state.client);
    var g = typeof globalThis !== "undefined" ? globalThis : (typeof window !== "undefined" ? window : {});
    if (g.ClassFlowMockClient) {
      state.client = g.ClassFlowMockClient;
      return Promise.resolve(state.client);
    }
    return Promise.reject(new Error("未配置云端客户端；离线演示请使用 classflow-cloud-mock.js"));
  }

  function setClient(client) {
    state.client = client || null;
    resetSyncState();
  }

  function getIdentity() { return state.identity; }
  function setIdentity(role) { state.identity = role; }
  function clearIdentity() { state.identity = null; state.classCode = ""; state.codeDigest = ""; }

  /* ---------- A3：每次进入教师端生成一次性课堂码 + 加盐 SHA-256 ---------- */

  function randomToken(len) {
    var out = "", chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    var g = typeof globalThis !== "undefined" ? globalThis : (typeof window !== "undefined" ? window : {});
    var cryptoObj = g.crypto;
    if (cryptoObj && cryptoObj.getRandomValues) {
      var buf = new Uint8Array(len);
      cryptoObj.getRandomValues(buf);
      for (var i = 0; i < len; i++) out += chars[buf[i] % chars.length];
    } else {
      for (var j = 0; j < len; j++) out += chars[Math.floor(Math.random() * chars.length)];
    }
    return out;
  }

  function generateClassCode() {
    state.classCode = randomToken(6);
    state.salt = randomToken(12);
    return CF.sha256Hex(state.classCode, state.salt).then(function (digest) {
      state.codeDigest = digest;
      state.weak = digest.length < 64;
      return { code: state.classCode, salt: state.salt, digest: digest, weak: state.weak };
    });
  }

  function getCurrentClassCode() { return state.classCode; }

  function checkTeacherCode(code) {
    var input = code === null || code === undefined ? "" : String(code).trim();
    if (!input || !state.codeDigest) return Promise.resolve(false);
    return CF.sha256Hex(input, state.salt).then(function (digest) {
      return digest === state.codeDigest;
    });
  }

  /* ---------- A2：失败计数、降级、补拉、单一定时器 ---------- */

  function markSuccess() {
    var wasDegraded = state.degraded;
    state.consecutiveFailures = 0;
    state.degraded = false;
    if (wasDegraded && typeof state.onRecover === "function") state.onRecover();
  }

  function markFailure(err) {
    state.consecutiveFailures++;
    if (state.consecutiveFailures >= CFG.failThreshold) {
      state.degraded = true;
      if (typeof state.onDegrade === "function") state.onDegrade(err);
    }
  }

  function isDegraded() { return state.degraded; }
  function getTimerCount() { return state.timer ? 1 : 0; }
  function getLastDanmakuId() { return state.lastDanmakuId; }

  /* 单一定时器：每次调用先清理旧句柄，避免叠加 */
  function poll(task, ms) {
    if (state.timer) { clearInterval(state.timer); state.timer = null; }
    state.stopped = false;
    var interval = ms || CFG.pollMs;
    function run() {
      if (state.stopped) return;
      /* 计数由 fetch* 方法自身完成，避免轮询与拉取双重计数 */
      Promise.resolve().then(task).catch(function () {});
    }
    run();
    state.timer = setInterval(run, interval);
    return function () {
      state.stopped = true;
      if (state.timer) { clearInterval(state.timer); state.timer = null; }
    };
  }

  function stopPoll() {
    state.stopped = true;
    if (state.timer) { clearInterval(state.timer); state.timer = null; }
  }

  /* ---------- 8 个核心云端方法 + 辅助方法 ---------- */

  function tableClient() {
    return ensureClient().then(function (c) {
      return { from: function (name) { return c.database.from(name); } };
    });
  }

  function sendDanmaku(room, content, nickname) {
    var text = (content === null || content === undefined) ? "" : String(content).trim();
    if (!text || text.length > CFG.maxDanmakuLength) {
      return Promise.reject(new Error("弹幕内容不能为空或超过 200 字"));
    }
    return tableClient().then(function (db) {
      return db.from("cf_danmaku").insert({
        room: room, content: text, nickname: nickname || "匿名", visible: true,
        created_at: new Date().toISOString()
      });
    });
  }

  function fetchDanmaku(room, sinceId) {
    var floor = sinceId === undefined ? state.lastDanmakuId : Number(sinceId || 0);
    return tableClient().then(function (db) {
      return db.from("cf_danmaku").select().where("room", room).gt("id", floor).order("id");
    }).then(function (rows) {
      var fresh = [];
      (rows || []).forEach(function (d) {
        var id = Number(d.id);
        var fp = [room, d.content, d.nickname, d.created_at].join("|");
        if (state.seenDanmaku[id] || state.seenDanmakuFingerprint[fp]) return;
        state.seenDanmaku[id] = true;
        state.seenDanmakuFingerprint[fp] = true;
        if (id > state.lastDanmakuId) state.lastDanmakuId = id;
        fresh.push(d);
      });
      markSuccess();
      return fresh;
    }, function (err) {
      markFailure(err);
      throw err;
    });
  }

  function hideDanmaku(room, id) {
    return tableClient().then(function (db) {
      return db.from("cf_danmaku").update({ visible: false }).where("room", room).eq("id", id);
    });
  }

  function publishQuestion(room, stem, options, answerIndex) {
    var opts = Array.isArray(options) ? options : [];
    if (!stem || opts.length < 2 || answerIndex < 0 || answerIndex >= opts.length) {
      return Promise.reject(new Error("题目参数不合法"));
    }
    return tableClient().then(function (db) {
      return db.from("cf_questions").insert({
        room: room, stem: String(stem).trim(), options: JSON.stringify(opts),
        answer_index: Number(answerIndex), published: true, created_at: new Date().toISOString()
      });
    });
  }

  function fetchQuestions(room) {
    return tableClient().then(function (db) {
      return db.from("cf_questions").select().where("room", room).order("id");
    }).then(function (rows) {
      /* 答案列列级权限保持：学生端不下发 answer_index */
      var out = (rows || []).map(function (q) {
        var o = Object.assign({}, q);
        if (state.identity !== "teacher") delete o.answer_index;
        return o;
      });
      markSuccess();
      return out;
    }, function (err) { markFailure(err); throw err; });
  }

  function withdrawQuestion(room, questionId) {
    return tableClient().then(function (db) {
      return db.from("cf_questions").update({ published: false })
        .where("room", room).eq("id", questionId);
    });
  }

  function submitAnswer(room, questionId, displayName, choice) {
    var key = questionId + "|" + displayName;
    if (state.seenAnswers[key]) return Promise.reject(new Error("请勿重复作答"));
    return tableClient().then(function (db) {
      return db.from("cf_answers").select().where("question_id", questionId).eq("display_name", displayName);
    }).then(function (rows) {
      if (rows && rows.length) {
        state.seenAnswers[key] = true;
        throw new Error("请勿重复作答");
      }
      return tableClient();
    }).then(function (db) {
      return db.from("cf_answers").insert({
        room: room, question_id: questionId, display_name: displayName,
        choice: Number(choice), created_at: new Date().toISOString()
      }).then(function (row) {
        state.seenAnswers[key] = true;
        return row;
      });
    });
  }

  function fetchAnswers(room, questionId) {
    return tableClient().then(function (db) {
      var q = db.from("cf_answers").select().where("room", room);
      if (questionId !== undefined && questionId !== null) q = q.where("question_id", Number(questionId));
      return q.order("id");
    }).then(function (rows) { markSuccess(); return rows; }, function (err) { markFailure(err); throw err; });
  }

  /* 页面可见性变化时补拉遗漏消息 */
  function resyncOnVisible(room, onMessage) {
    return fetchDanmaku(room, state.lastDanmakuId).then(function (rows) {
      (rows || []).forEach(function (d) { if (typeof onMessage === "function") onMessage(d); });
      return rows;
    });
  }

  return {
    config: CFG,
    ready: ensureClient,
    setClient: setClient,
    getIdentity: getIdentity,
    setIdentity: setIdentity,
    clearIdentity: clearIdentity,
    generateClassCode: generateClassCode,
    getCurrentClassCode: getCurrentClassCode,
    checkTeacherCode: checkTeacherCode,
    sendDanmaku: sendDanmaku,
    fetchDanmaku: fetchDanmaku,
    hideDanmaku: hideDanmaku,
    publishQuestion: publishQuestion,
    fetchQuestions: fetchQuestions,
    withdrawQuestion: withdrawQuestion,
    submitAnswer: submitAnswer,
    fetchAnswers: fetchAnswers,
    poll: poll,
    stopPoll: stopPoll,
    resyncOnVisible: resyncOnVisible,
    isDegraded: isDegraded,
    getTimerCount: getTimerCount,
    getLastDanmakuId: getLastDanmakuId,
    resetSyncState: resetSyncState,
    setHandlers: function (handlers) {
      if (handlers && handlers.onDegrade) state.onDegrade = handlers.onDegrade;
      if (handlers && handlers.onRecover) state.onRecover = handlers.onRecover;
    }
  };
});
