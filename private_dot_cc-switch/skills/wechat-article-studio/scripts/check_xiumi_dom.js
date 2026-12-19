// 秀米画布只读 DOM 空格与公众号兼容红线自检脚本（保存前在秀米页面控制台执行）
(() => {
  const slots = [...document.querySelectorAll('.tn-comp-slot')].filter(
    (el) => el.offsetParent !== null && (el.innerText || '').trim().length > 0
  );
  const roots = slots.length ? slots : [document.body];
  const issues = [];

  const reCjkAsciiSpace = /([\u4e00-\u9fff])[ \t]+([A-Za-z0-9`])|([A-Za-z0-9`])[ \t]+([\u4e00-\u9fff])/;
  const reCjkCjkSpace = /[\u4e00-\u9fff][ \t]+[\u4e00-\u9fff]/;
  const reMultiSpace = /[ \t]{2,}/;
  const reBadWs = /[\u00a0\u200b\u200c\u200d\ufeff]/;
  const reTodo = /\[\[TODO[^\]]*\]\]|【待补(?:图|充|写)[^】]*】/;
  const rePureBlack = /^(?:#000(?:000)?|black|rgb\(\s*0\s*,\s*0\s*,\s*0\s*\)|rgba\(\s*0\s*,\s*0\s*,\s*0\s*,\s*1(?:\.0+)?\s*\))$/i;
  const reTransparentBg = /^(?:|transparent|none|initial|inherit|rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*0(?:\.0+)?\s*\))$/i;
  const reLocalImg = /^(?:file:|https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?\/|(?:\.\/|\.\.\/)?(?:assets|images)\/)/i;

  const pushIssue = (level, code, type, snippet) => {
    issues.push({
      level,
      code,
      type,
      snippet: String(snippet || '').trim().slice(0, 60),
    });
  };

  const getStyleProp = (el, prop) => {
    if (!el || !el.style) return '';
    return String(el.style[prop] || '').trim();
  };

  const hasExplicitBg = (el) => {
    const bg = getStyleProp(el, 'backgroundColor') || getStyleProp(el, 'background');
    return Boolean(bg && !reTransparentBg.test(bg));
  };

  const hasAncestorExplicitBg = (el, stopAt) => {
    let cur = el;
    while (cur && cur !== stopAt) {
      if (hasExplicitBg(cur)) return true;
      cur = cur.parentElement;
    }
    return false;
  };

  const isEditorUiNode = (el) => {
    const cls = typeof el.className === 'string' ? el.className : '';
    return /\b(?:tn-ui|tn-tool|tn-control|ng-hide)\b/.test(cls);
  };

  for (const root of roots) {
    // 1. 文本空格、不可见空白与占位符检查
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node; (node = walker.nextNode()); ) {
      const parent = node.parentElement;
      if (!parent || parent.closest('pre, code, script, style')) continue;
      const text = node.nodeValue || '';
      if (!text.trim()) continue;
      const hit = [];
      if (reCjkAsciiSpace.test(text)) hit.push('中英文/数字间空格');
      if (reCjkCjkSpace.test(text)) hit.push('汉字间异常空格');
      if (reMultiSpace.test(text)) hit.push('行内连续多空格');
      if (reBadWs.test(text)) hit.push('含nbsp或零宽空白');
      if (reTodo.test(text)) hit.push('未完成占位符');
      if (hit.length) pushIssue('error', 'text-spacing', hit.join('+'), text);
    }

    // 2. justify 两端对齐检查
    root.querySelectorAll('p, section, div').forEach((el) => {
      if (isEditorUiNode(el)) return;
      const cs = getComputedStyle(el);
      if (cs.textAlign === 'justify' && (el.innerText || '').trim().length > 10) {
        pushIssue('error', 'justify-align', 'justify两端对齐易拉宽间隙', el.innerText);
      }
    });

    // 3. 表格兼容红线：table-layout:fixed 与表头防白底白字
    root.querySelectorAll('table').forEach((table) => {
      if (isEditorUiNode(table)) return;
      const inlineLayout = getStyleProp(table, 'tableLayout');
      const compLayout = (getComputedStyle(table).tableLayout || '').trim();
      if (inlineLayout !== 'fixed' && compLayout !== 'fixed') {
        pushIssue('error', 'table-missing-fixed-layout', '表格未设table-layout:fixed（公众号易拉宽列）', table.innerText);
      }

      table.querySelectorAll('tr, thead').forEach((row) => {
        if (!hasExplicitBg(row)) return;
        const ths = [...row.querySelectorAll('th')];
        if (ths.length && ths.some((th) => !hasExplicitBg(th))) {
          pushIssue(
            'error',
            'table-header-bg-on-row',
            '表头底色写在tr/thead而非th上（公众号同步会剥离导致白底白字）',
            row.innerText
          );
        }
      });
    });

    // 4. 防秀米误删空 span（仅检查带背景/边框/尺寸样式的装饰性空 span）
    root.querySelectorAll('span').forEach((span) => {
      if (isEditorUiNode(span)) return;
      if ((span.innerText || span.textContent || '').trim() !== '') return;
      if (span.children && span.children.length > 0) return;
      const styled =
        hasExplicitBg(span) ||
        Boolean(getStyleProp(span, 'border') || getStyleProp(span, 'width') || getStyleProp(span, 'height'));
      if (styled) {
        pushIssue('warning', 'empty-styled-span', '检测到装饰性空span（秀米编辑保存时易被误删，建议改用实体符号）', span.outerHTML || '<span></span>');
      }
    });

    // 5. 安卓微信 X5 横向滚动混用 flex 检查
    root.querySelectorAll('section, div').forEach((el) => {
      if (isEditorUiNode(el)) return;
      const cs = getComputedStyle(el);
      const ox = getStyleProp(el, 'overflowX') || cs.overflowX || '';
      if (ox !== 'auto' && ox !== 'scroll') return;
      const disp = getStyleProp(el, 'display') || cs.display || '';
      if (disp === 'flex' || disp === 'inline-flex') {
        pushIssue('error', 'x5-scroll-flex-conflict', '横向滚动容器使用了flex（安卓微信X5易压缩或滑不动，改用inline-block）', el.innerText);
      }
    });

    // 6. 公众号必清洗标签与内联事件属性检查
    root.querySelectorAll('script, input, details, summary').forEach((el) => {
      if (isEditorUiNode(el)) return;
      pushIssue('error', 'wechat-stripped-tag', `包含公众号会清洗的标签<${el.tagName.toLowerCase()}>`, el.outerHTML || el.tagName);
    });

    root.querySelectorAll('*').forEach((el) => {
      if (isEditorUiNode(el)) return;
      const attrs = el.attributes ? [...el.attributes] : [];
      for (const attr of attrs) {
        if (/^on[a-z]+$/i.test(attr.name)) {
          pushIssue('error', 'wechat-inline-event', `包含公众号会清洗的内联事件属性${attr.name}`, el.tagName);
          break;
        }
      }
    });

    // 7. SVG 公众号平台红线：禁止自定义 id 与非法 begin 触发器
    root.querySelectorAll('svg').forEach((svg) => {
      const svgNodes = [svg, ...svg.querySelectorAll('*')];
      for (const node of svgNodes) {
        if (node.hasAttribute && node.hasAttribute('id') && String(node.getAttribute('id') || '').trim()) {
          pushIssue(
            'error',
            'svg-custom-id',
            `SVG内含自定义id="${node.getAttribute('id')}"（公众号同步会强制清除导致联动失效）`,
            node.tagName
          );
          break;
        }
      }
      svg.querySelectorAll('animate, set, animateTransform, animateMotion').forEach((anim) => {
        const begin = String((anim.getAttribute && anim.getAttribute('begin')) || '').trim();
        if (!begin) return;
        if (/touchstart/i.test(begin)) {
          pushIssue('error', 'svg-unsafe-begin', `SVG动画begin="${begin}"含touchstart会触发公众号过滤，仅写begin="click"`, begin);
        } else if (/[A-Za-z0-9_-]+\.click\b/.test(begin)) {
          pushIssue('error', 'svg-unsafe-begin', `SVG动画begin="${begin}"依赖跨元素id，公众号清除id后会失效`, begin);
        }
      });
    });

    // 8. 微信深浅双背景：普通正文避免写死纯黑字色
    root.querySelectorAll('p, td, li').forEach((el) => {
      if (isEditorUiNode(el)) return;
      const color = getStyleProp(el, 'color');
      if (!color || !rePureBlack.test(color)) return;
      if ((el.innerText || '').trim().length < 4) return;
      if (!hasAncestorExplicitBg(el, root)) {
        pushIssue('warning', 'hardcoded-black-text', '无显式浅色底卡片的正文写死了纯黑字色（微信深色模式下难读）', el.innerText);
      }
    });

    // 9. 图片加载状态与本地路径残留检查
    root.querySelectorAll('img').forEach((img) => {
      if (isEditorUiNode(img)) return;
      const src = String((img.getAttribute && img.getAttribute('src')) || img.src || '').trim();
      if (!src) {
        pushIssue('error', 'broken-or-local-image', '图片缺少src', img.alt || '<img>');
        return;
      }
      if (reLocalImg.test(src)) {
        pushIssue('error', 'broken-or-local-image', '图片残留本地路径，未上传到图库', src);
        return;
      }
      if (img.complete === true && img.naturalWidth === 0) {
        pushIssue('error', 'broken-or-local-image', '图片加载失败（naturalWidth=0）', src);
      }
    });

    // 10. 单样式单组件拆分检查（防把多个独立章节/样式块打包进同一组件）
    const compNodes = [...root.querySelectorAll('.tn-paper-item, [tn-comp-name]')];
    const blocksToCheck = compNodes.length ? compNodes : [...(root.children || [])];
    blocksToCheck.forEach((comp) => {
      if (isEditorUiNode(comp)) return;
      const h2Count = comp.querySelectorAll('h2').length;
      const tableCount = comp.querySelectorAll('table').length;
      if (h2Count >= 2 || (h2Count >= 1 && tableCount >= 1)) {
        pushIssue(
          'warning',
          'bundled-style-blocks',
          '单个组件内打包了多个章节标题或表格，建议拆分为独立组件以便任意插行',
          comp.innerText
        );
      }
    });
  }

  const errorCount = issues.filter((i) => i.level === 'error').length;
  const warningCount = issues.filter((i) => i.level === 'warning').length;
  return {
    checkedSlots: roots.length,
    count: issues.length,
    errorCount,
    warningCount,
    issues: issues.slice(0, 50),
  };
})();
