/*
 * ClassFlow 优化版 — 本地 Mock 云端客户端（离线演示与自动化测试专用）
 * 不连接、不写入任何线上生产数据；故障与重复消息可手动注入。
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.ClassFlowMockClient = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  var tables = { cf_danmaku: [], cf_questions: [], cf_answers: [] };
  var nextId = { cf_danmaku: 1, cf_questions: 1, cf_answers: 1 };
  var failNext = 0;
  var persistentFail = false;

  function execute(query) {
    return Promise.resolve().then(function () {
      if (persistentFail || failNext > 0) {
        if (failNext > 0) failNext--;
        throw new Error("模拟网络中断");
      }
      var name = query.name;
      if (!tables[name]) throw new Error("未知表：" + name);
      var rows = tables[name].slice();
      if (query.op === "insert") {
        var row = Object.assign({ id: nextId[name]++ }, query.payload);
        tables[name].push(row);
        return row;
      }
      rows = rows.filter(function (r) {
        return query.conditions.every(function (c) {
          if (c.op === "eq") return r[c.key] === c.value;
          if (c.op === "gt") return Number(r[c.key]) > Number(c.value);
          return true;
        });
      });
      if (query.op === "update") {
        rows.forEach(function (r) { Object.assign(r, query.payload); });
        return rows;
      }
      if (query.orderBy) {
        rows.sort(function (a, b) { return Number(a[query.orderBy]) - Number(b[query.orderBy]); });
      }
      return rows;
    });
  }

  function Query(name, op, payload) {
    this.name = name;
    this.op = op;
    this.payload = payload || null;
    this.conditions = [];
    this.orderBy = null;
    var self = this;
    this.where = function (key, value) { self.conditions.push({ op: "eq", key: key, value: value }); return self; };
    this.eq = function (key, value) { self.conditions.push({ op: "eq", key: key, value: value }); return self; };
    this.gt = function (key, value) { self.conditions.push({ op: "gt", key: key, value: value }); return self; };
    this.order = function (key) { self.orderBy = key; return self; };
    this.select = function () { return self; };
    this.then = function (resolve, reject) { return execute(self).then(resolve, reject); };
    this.catch = function (fn) { return this.then(null, fn); };
  }

  return {
    database: {
      from: function (name) {
        if (!tables[name]) throw new Error("未知表：" + name);
        return {
          insert: function (payload) { return new Query(name, "insert", payload); },
          update: function (payload) { return new Query(name, "update", payload); },
          select: function () { return new Query(name, "select"); }
        };
      }
    },
    failNext: function (n) { failNext = n; },
    setPersistentFail: function (v) { persistentFail = !!v; },
    duplicateLastDanmaku: function () {
      var last = tables.cf_danmaku[tables.cf_danmaku.length - 1];
      if (last) tables.cf_danmaku.push(Object.assign({}, last, { id: nextId.cf_danmaku++ }));
      return last;
    },
    dump: function () { return JSON.parse(JSON.stringify(tables)); },
    reset: function () {
      tables = { cf_danmaku: [], cf_questions: [], cf_answers: [] };
      nextId = { cf_danmaku: 1, cf_questions: 1, cf_answers: 1 };
      failNext = 0;
      persistentFail = false;
    }
  };
});
