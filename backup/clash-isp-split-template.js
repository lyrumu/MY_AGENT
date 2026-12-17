// Clash Verge Rev 单订阅扩展脚本通用模板：高倍率/纯净 IP 与普通线路分流
//
// 适用场景：
//   订阅中混排了高倍率节点（如 ISP / 2X / 家宽）与普通 1X 节点。
//   希望仅让对 IP 要求高的服务（Google / Antigravity / Gemini 等）走高倍率节点，
//   浏览器、YouTube 及其他常规境外流量自动走普通线路，避免浪费高倍率流量。
//
// 使用方式：
//   1. 在 Clash Verge Rev「订阅」页，右键目标订阅 ->「编辑脚本」，粘贴本文件内容并保存。
//   2. 按需修改下方 CONFIG 中的配置项（换订阅通常只需确认 mainGroupName 与过滤正则）。
//   3. 刷新或重新应用该订阅，在「代理」页中：
//      - 原主策略组（如「仙路湾」）：选择高倍率 / ISP 节点；
//      - 新增「普通线路」：选择「普通自动」或任意普通节点。

const CONFIG = {
  // 原订阅主策略组名称；留空 '' 时自动取订阅中第一个 type === 'select' 的策略组
  mainGroupName: '',

  // 新增的普通线路策略组名称
  normalGroupName: '普通线路',
  normalAutoGroupName: '普通自动',

  // 从普通线路中排除的节点名正则（高倍率节点 + 机场信息提示节点）
  excludeFromNormalRegex: /ISP|[2-9]X|倍|家宽|住宅|官网|剩余|到期|套餐|流量/i,

  // 测速配置（仅用于「普通自动」）
  urlTest: {
    url: 'https://cp.cloudflare.com/generate_204',
    interval: 600,
    tolerance: 50,
  },

  // 是否开启纯 IP 域名嗅探（配合 ProxyBridge 等透明代理转发纯 IP 流量时建议保持 true）
  enableSniffer: true,

  // 显式固定走「普通线路」的规则（优先级高于高倍率规则，防止视频等大流量误走双倍节点）
  normalOnlyRules: [
    'DOMAIN-SUFFIX,googlevideo.com',
    'DOMAIN-SUFFIX,youtube.com',
    'DOMAIN-SUFFIX,youtu.be',
    'DOMAIN-SUFFIX,ytimg.com',
    'GEOSITE,youtube',
  ],

  // 需要走原主策略组（高倍率 / 纯净 IP 节点）的规则
  highQualityIpRules: [
    // Gemini macOS App 进程（直连 Clash 时生效）
    'PROCESS-NAME,Gemini',
    'PROCESS-NAME,GeminiAppLauncher',

    // Antigravity
    'DOMAIN-SUFFIX,antigravity.google',
    'DOMAIN-SUFFIX,antigravity-unleash.goog',
    'DOMAIN-KEYWORD,antigravity',
    'DOMAIN-SUFFIX,daily-cloudcode-pa.googleapis.com',
    'DOMAIN-SUFFIX,cloudcode-pa.googleapis.com',

    // Gemini / Google AI
    'DOMAIN-SUFFIX,robinfrontend-pa.googleapis.com',
    'DOMAIN-SUFFIX,generativelanguage.googleapis.com',
    'DOMAIN-SUFFIX,ai.google.dev',
    'DOMAIN-SUFFIX,gemini.google',
    'DOMAIN-SUFFIX,deepmind.google',
    'DOMAIN-SUFFIX,deepmind.com',
    'DOMAIN-SUFFIX,aistudio.google.com',

    // Google 核心服务
    'DOMAIN-SUFFIX,google.com',
    'DOMAIN-SUFFIX,google.com.hk',
    'DOMAIN-SUFFIX,google.co.jp',
    'DOMAIN-SUFFIX,googleapis.com',
    'DOMAIN-SUFFIX,googleapis.cn',
    'DOMAIN-SUFFIX,gstatic.com',
    'DOMAIN-SUFFIX,googleusercontent.com',
    'DOMAIN-SUFFIX,gmail.com',
    'DOMAIN-SUFFIX,googlemail.com',
    'DOMAIN-SUFFIX,withgoogle.com',
    'DOMAIN-SUFFIX,1e100.net',
    'DOMAIN-SUFFIX,goog',
    'DOMAIN-SUFFIX,google',
    'GEOSITE,google',

    // 如需让其他 AI 服务也走高倍率纯净 IP，取消下方注释即可：
    // 'GEOSITE,openai',
    // 'GEOSITE,anthropic',
    // 'DOMAIN-SUFFIX,claude.ai',
    // 'DOMAIN-SUFFIX,chatgpt.com',
  ],
};

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function main(config, profileName) {
  const groups = config['proxy-groups'] || [];
  const proxies = (config.proxies || []).map((p) => p.name);

  // 1. 定位原主策略组
  const mainGroup =
    (CONFIG.mainGroupName && groups.find((g) => g.name === CONFIG.mainGroupName)) ||
    groups.find((g) => g.type === 'select');

  if (!mainGroup) return config;
  const mainGroupName = mainGroup.name;

  // 2. 开启域名嗅探（解析 ProxyBridge 等转发的纯 IP TLS/QUIC 连接的 SNI）
  if (CONFIG.enableSniffer) {
    config.sniffer = {
      enable: true,
      'force-dns-mapping': true,
      'parse-pure-ip': true,
      'override-destination': true,
      sniff: {
        HTTP: {
          ports: [80, '8080-8880'],
          'override-destination': true,
        },
        TLS: {
          ports: [443, 8443],
        },
        QUIC: {
          ports: [443, 8443],
        },
      },
      'skip-domain': ['Mijia Cloud', '+.push.apple.com'],
    };
  }

  // 3. 过滤普通节点并注入普通线路策略组
  const normalProxies = proxies.filter(
    (name) => !CONFIG.excludeFromNormalRegex.test(name)
  );
  if (normalProxies.length === 0) return config;

  const existingNames = new Set(groups.map((g) => g.name));

  if (!existingNames.has(CONFIG.normalAutoGroupName)) {
    groups.push({
      name: CONFIG.normalAutoGroupName,
      type: 'url-test',
      proxies: normalProxies,
      url: CONFIG.urlTest.url,
      interval: CONFIG.urlTest.interval,
      tolerance: CONFIG.urlTest.tolerance,
    });
  }

  if (!existingNames.has(CONFIG.normalGroupName)) {
    const mainIdx = groups.findIndex((g) => g.name === mainGroupName);
    const normalSelectGroup = {
      name: CONFIG.normalGroupName,
      type: 'select',
      proxies: [CONFIG.normalAutoGroupName, ...normalProxies],
    };
    if (mainIdx >= 0) {
      groups.splice(mainIdx + 1, 0, normalSelectGroup);
    } else {
      groups.unshift(normalSelectGroup);
    }
  }

  config['proxy-groups'] = groups;

  // 4. 将原订阅中指向主策略组的代理规则与 MATCH 改指向「普通线路」
  const targetPattern = new RegExp(
    ',' + escapeRegExp(mainGroupName) + '(,no-resolve)?$'
  );
  const updatedRules = (config.rules || []).map((rule) =>
    rule.replace(targetPattern, ',' + CONFIG.normalGroupName + '$1')
  );

  // 5. 拼接自定义规则：普通线路优先项（YouTube） -> 高倍率纯净 IP 项（Google/Antigravity/Gemini） -> 原规则
  const customRules = [
    ...CONFIG.normalOnlyRules.map((r) => `${r},${CONFIG.normalGroupName}`),
    ...CONFIG.highQualityIpRules.map((r) => `${r},${mainGroupName}`),
  ];

  const existingSet = new Set(updatedRules);
  const toPrepend = customRules.filter((r) => !existingSet.has(r));
  config.rules = toPrepend.concat(updatedRules);

  return config;
}
