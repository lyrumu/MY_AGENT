// 秀米画布只读 DOM 空格与排版自检脚本（保存前在秀米页面控制台执行）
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

  for (const root of roots) {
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
      if (hit.length) issues.push({ type: hit.join('+'), snippet: text.trim().slice(0, 60) });
    }

    root.querySelectorAll('p, section, div').forEach((el) => {
      const cs = getComputedStyle(el);
      if (cs.textAlign === 'justify' && (el.innerText || '').trim().length > 10) {
        issues.push({ type: 'justify两端对齐易拉宽间隙', snippet: el.innerText.trim().slice(0, 40) });
      }
    });
  }

  return { checkedSlots: roots.length, count: issues.length, issues: issues.slice(0, 30) };
})();
