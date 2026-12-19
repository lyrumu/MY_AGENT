#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const scriptSource = fs.readFileSync(path.join(__dirname, 'check_xiumi_dom.js'), 'utf8');

class TextNode {
  constructor(value, parentElement) {
    this.nodeType = 3;
    this.nodeValue = value;
    this.parentElement = parentElement;
  }
}

class Element {
  constructor(tagName, opts = {}) {
    this.nodeType = 1;
    this.tagName = tagName.toUpperCase();
    this.className = opts.className || '';
    this.style = opts.style || {};
    this._computed = opts.computed || {};
    this._attrs = new Map(Object.entries(opts.attrs || {}));
    this.offsetParent = opts.hidden ? null : {};
    this.children = [];
    this.childNodes = [];
    this.parentElement = null;
    this.complete = opts.complete;
    this.naturalWidth = opts.naturalWidth;
    this.src = opts.src || this._attrs.get('src') || '';
    this.alt = opts.alt || this._attrs.get('alt') || '';
    this.outerHTML = opts.outerHTML || `<${tagName.toLowerCase()}>`;

    if (opts.text) {
      this.appendChild(new TextNode(opts.text, this));
    }
    for (const child of opts.children || []) {
      this.appendChild(child);
    }
  }

  appendChild(child) {
    child.parentElement = this;
    this.childNodes.push(child);
    if (child.nodeType === 1) this.children.push(child);
    return child;
  }

  get textContent() {
    return this.childNodes.map((n) => (n.nodeType === 3 ? n.nodeValue : n.textContent)).join('');
  }

  get innerText() {
    return this.textContent;
  }

  get attributes() {
    return [...this._attrs.entries()].map(([name, value]) => ({ name, value }));
  }

  hasAttribute(name) {
    return this._attrs.has(name);
  }

  getAttribute(name) {
    return this._attrs.has(name) ? this._attrs.get(name) : null;
  }

  matchesSingle(sel) {
    sel = sel.trim();
    if (sel === '*') return true;
    if (sel.startsWith('.')) {
      return this.className.split(/\s+/).includes(sel.slice(1));
    }
    if (sel.startsWith('[') && sel.endsWith(']')) {
      return this.hasAttribute(sel.slice(1, -1));
    }
    return this.tagName === sel.toUpperCase();
  }

  matches(selectorList) {
    return selectorList.split(',').some((s) => this.matchesSingle(s));
  }

  closest(selectorList) {
    let cur = this;
    while (cur) {
      if (cur.matches(selectorList)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  querySelectorAll(selectorList) {
    const out = [];
    const walk = (node) => {
      for (const child of node.children) {
        if (child.matches(selectorList)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }
}

function runCheck(rootSlot) {
  const body = new Element('body', { children: [rootSlot] });
  const document = {
    body,
    querySelectorAll: (sel) => body.querySelectorAll(sel),
    createTreeWalker: (root) => {
      const texts = [];
      const walk = (node) => {
        for (const child of node.childNodes) {
          if (child.nodeType === 3) texts.push(child);
          else walk(child);
        }
      };
      walk(root);
      let idx = 0;
      return { nextNode: () => (idx < texts.length ? texts[idx++] : null) };
    },
  };
  const sandbox = {
    document,
    NodeFilter: { SHOW_TEXT: 4 },
    getComputedStyle: (el) => ({ ...el.style, ...el._computed }),
  };
  return vm.runInNewContext(scriptSource, sandbox);
}

// 1. 合规画布应零报错
{
  const slot = new Element('div', {
    className: 'tn-comp-slot',
    children: [
      new Element('section', {
        className: 'tn-paper-item',
        children: [new Element('h2', { text: '一、正常标题' })],
      }),
      new Element('section', {
        className: 'tn-paper-item',
        children: [
          new Element('p', { text: '这是无多余空格的Antigravity正文。' }),
          new Element('span', { text: '' }), // 无样式空 span 不误报
        ],
      }),
      new Element('section', {
        className: 'tn-paper-item',
        style: { backgroundColor: '#ffffff' },
        children: [new Element('p', { style: { color: '#000000' }, text: '白底卡片里的纯黑文字允许。' })],
      }),
      new Element('section', {
        className: 'tn-paper-item',
        children: [
          new Element('table', {
            style: { tableLayout: 'fixed' },
            children: [
              new Element('tr', {
                children: [new Element('th', { style: { backgroundColor: '#2b5b84', color: '#fff' }, text: '方案' })],
              }),
            ],
          }),
          new Element('img', { attrs: { src: 'https://statics.xiumi.us/ok.png' }, complete: true, naturalWidth: 640 }),
          new Element('svg', {
            children: [new Element('set', { attrs: { attributeName: 'visibility', begin: 'click' } })],
          }),
        ],
      }),
    ],
  });
  const res = runCheck(slot);
  assert.equal(res.count, 0, `Expected 0 issues, got: ${JSON.stringify(res.issues)}`);
}

// 2. 覆盖全部新增秀米/公众号兼容红线与原有空格检查
{
  const slot = new Element('div', {
    className: 'tn-comp-slot',
    children: [
      new Element('section', {
        className: 'tn-paper-item',
        children: [
          new Element('h2', { text: '一、标题A' }),
          new Element('h2', { text: '二、打包在同组件的标题B' }),
          new Element('p', {
            style: { color: '#000000' },
            computed: { textAlign: 'justify' },
            text: '这里有 AI 空格且写死了纯黑并开启了justify两端对齐。',
          }),
          new Element('span', { style: { backgroundColor: '#2b6cb0', width: '6px', height: '6px' } }),
          new Element('div', { style: { overflowX: 'auto', display: 'flex' }, text: '横向滚动卡片' }),
          new Element('table', {
            children: [
              new Element('tr', {
                style: { backgroundColor: '#2b5b84' },
                children: [new Element('th', { style: { color: '#fff' }, text: '未给th写底色' })],
              }),
            ],
          }),
          new Element('details', { text: '会被清洗' }),
          new Element('div', { attrs: { onclick: 'alert(1)' }, text: '内联事件' }),
          new Element('svg', {
            children: [
              new Element('g', { attrs: { id: 'tab1' } }),
              new Element('animate', { attrs: { begin: 'click; touchstart' } }),
              new Element('set', { attrs: { begin: 'tab1.click' } }),
            ],
          }),
          new Element('img', { attrs: { src: 'assets/local.png' } }),
          new Element('img', { attrs: { src: 'https://statics.xiumi.us/broken.png' }, complete: true, naturalWidth: 0 }),
        ],
      }),
    ],
  });
  const res = runCheck(slot);
  const codes = new Set(res.issues.map((i) => i.code));
  for (const expected of [
    'text-spacing',
    'justify-align',
    'table-missing-fixed-layout',
    'table-header-bg-on-row',
    'empty-styled-span',
    'x5-scroll-flex-conflict',
    'wechat-stripped-tag',
    'wechat-inline-event',
    'svg-custom-id',
    'svg-unsafe-begin',
    'hardcoded-black-text',
    'broken-or-local-image',
    'bundled-style-blocks',
  ]) {
    assert.ok(codes.has(expected), `Missing expected issue code: ${expected}`);
  }
  assert.ok(res.errorCount > 0 && res.warningCount > 0);
}

console.log('test_check_xiumi_dom.js: all assertions passed');
