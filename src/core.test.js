import { test } from "node:test";
import assert from "node:assert/strict";
import {
  textConvert,
  NonHanziModes,
  cleanPunctuation,
  normalizeGana,
  DatabaseManager,
} from "./index.js";
import { digitToChinese } from "./digit-to-chinese.js";
import { preProcess } from "./pre-process.js";

const db = new DatabaseManager();

function convert(text, { longPause = false, withoutAccent = false } = {}) {
  return textConvert(text, {
    withoutAccent,
    pinyinDatabase: db,
    nonHanziConfig: new NonHanziModes({
      pcMode: (f) => cleanPunctuation(f, longPause),
      jaMode: normalizeGana,
      enMode: (t) => t,
    }),
  });
}

test("数字读法：常规", () => {
  assert.equal(digitToChinese("12345"), "一万二千三百四十五");
  assert.equal(digitToChinese("10"), "十");
  assert.equal(digitToChinese("13"), "十三");
  assert.equal(digitToChinese("3.14"), "三点一四");
  assert.equal(digitToChinese("50%"), "百分之五十");
  assert.equal(digitToChinese("0.5"), "零点五");
  assert.equal(digitToChinese("007"), "零零七");
  assert.equal(digitToChinese("100000000"), "一亿");
});

test("数字读法：14~15 位大数不再逐位读", () => {
  assert.equal(digitToChinese("10000000000000"), "十万亿");
  assert.equal(digitToChinese("12345678901234"), "十二万三千四百五十六亿七千八百九十万一千二百三十四");
});

test("千分位逗号被忽略", () => {
  assert.equal(preProcess("1,000"), "一千");
  assert.equal(preProcess("12,345,678"), "一千二百三十四万五千六百七十八");
  assert.equal(preProcess("１,０００"), "一千");
});

test("数字前负号读作「负」，区间连字符不受影响", () => {
  assert.equal(preProcess("-5"), "负五");
  assert.equal(preProcess("温度-5"), "温度负五");
});

test("百分比带空格", () => {
  assert.equal(preProcess("50 %"), "百分之五十");
  assert.equal(preProcess("100％"), "百分之一百");
});

test("全角字母/数字归一化", () => {
  assert.equal(preProcess("ＡＢＣ１２３"), "ABC一百二十三");
  assert.equal(convert("ＡＢＣ"), "ABC");
  assert.equal(preProcess("１２３"), "一百二十三");
});

test("省略号/破折号/间隔号归为标点而不是被丢弃", () => {
  assert.equal(convert("……"), "、、");
  assert.equal(convert("—"), "、");
  const r1 = convert("你好……世界");
  assert.ok(!r1.includes("…"));
  assert.ok(r1.includes("、、"));
  const r2 = convert("你好—世界");
  assert.ok(!r2.includes("—"));
  assert.ok(r2.includes("、"));
});

test("空格转换为短停顿，英文词不再粘连", () => {
  assert.equal(convert("Hello world"), "Hello、world");
});

test("句间长停顿反映到预览", () => {
  assert.ok(convert("你好。").endsWith("。"));
  assert.ok(convert("你好。", { longPause: true }).endsWith("。。"));
  assert.ok(!convert("你好。", { longPause: true }).endsWith("。。。"));
});

test("withoutAccent 去除音声记号", () => {
  const normal = convert("你好世界。");
  assert.ok(normal.includes("'") || normal.includes("/"));
  const clean = convert("你好世界。", { withoutAccent: true });
  assert.ok(!clean.includes("'"));
  assert.ok(!clean.includes("/"));
});
