# MY_AGENT

Personal macOS dotfiles and AI coding-agent workspace managed with [chezmoi](https://www.chezmoi.io/).

> [!NOTE]
> This repository is tailored to my personal macOS setup (Homebrew on Apple Silicon, local Clash proxy on `127.0.0.1:7897`, and macOS Keychain). **Do not run `chezmoi init --apply` directly** unless you want my local paths and preferences applied to your home directory—browse and cherry-pick the pieces that are useful to you.

---

## Repository Overview

### AI Coding Agents & Skills

| Module | Source Path | What's Managed |
| --- | --- | --- |
| **Pi** | [`dot_pi/agent/`](./dot_pi/agent/) | `AGENTS.md`, `APPEND_SYSTEM.md`, `settings.json`, `keybindings.json`, `mcp.json`, `web-search.json`, and custom TUI extensions under [`extensions/`](./dot_pi/agent/extensions/) (evolving over time—currently covering status widgets, safety guardrails, interactive prompts, and plan mode) |
| **OpenCode** | [`dot_config/opencode/`](./dot_config/opencode/) | `AGENTS.md`, `private_opencode.jsonc`, `private_cli.json`, and [`exclude-claude-agent-skills.ts`](./dot_config/opencode/plugins/exclude-claude-agent-skills.ts) (filters `.claude/skills` and global `~/.agents/skills` from the system prompt) |
| **Local Skills** | [`private_dot_cc-switch/skills/`](./private_dot_cc-switch/skills/) | Custom local skills managed via CC-Switch (`generate-ivory-etched-record`, `macos-safe-cleanup`, `wechat-article-studio`) |

### Secret Management (macOS Keychain)

No plaintext LLM or MCP API keys are committed to this repository. Secrets are stored in macOS Keychain and resolved at runtime:

- **OpenCode**: [`dot_local/bin/private_executable_opencode-keychain`](./dot_local/bin/private_executable_opencode-keychain) reads `// @keychain` annotations from `private_opencode.jsonc`, fetches keys from macOS Keychain, and injects them only into the `opencode` child process without exporting them to the shell.
- **Pi**: [`private_auth.json`](./dot_pi/agent/private_auth.json), [`mcp.json`](./dot_pi/agent/mcp.json), and [`web-search.json`](./dot_pi/agent/web-search.json) resolve keys on demand via `!security find-generic-password`.

For details on how to add and configure these Keychain entries on macOS, see my setup note: [Pi Agent 配置指南 — 密钥配置（macOS 专属）](https://lyrumu.top/notes/pi-agent%E9%85%8D%E7%BD%AE%E6%8C%87%E5%8D%97/#%E5%AF%86%E9%92%A5%E9%85%8D%E7%BD%AEmacos-%E4%B8%93%E5%B1%9E).

### Shell, Terminal, Proxy & Workspace

- **Shell** ([`dot_zshrc`](./dot_zshrc), [`dot_zshenv`](./dot_zshenv), [`dot_zprofile`](./dot_zprofile), [`dot_gitconfig`](./dot_gitconfig)): Zsh with `starship`, `fzf`, `zsh-autosuggestions`, `zsh-syntax-highlighting`, `proxyon`/`proxyoff` helpers, and `NO_PROXY` split-routing for domestic API endpoints.
- **Ghostty** ([`dot_config/ghostty/config.ghostty`](./dot_config/ghostty/config.ghostty)): Warm-paper color palette, `JetBrainsMono Nerd Font Mono` with explicit `PingFang SC` CJK fallback, and `copy-on-select = clipboard`.
- **Proxy & Networking**: Clash Verge Rev configuration ([`private_Library/private_Application Support/io.github.clash-verge-rev.clash-verge-rev/`](./private_Library/private_Application%20Support/io.github.clash-verge-rev.clash-verge-rev/)), ProxyBridge profile ([`backup/Gemini-clash.pbprofile`](./backup/Gemini-clash.pbprofile)), and a local T3 Code proxy launcher ([`private_Applications/`](./private_Applications/)).
- **Obsidian & App Exports**: Vault settings and Minimal theme in [`project/Notes/dot_obsidian/`](./project/Notes/dot_obsidian/), plus exported app settings in [`backup/`](./backup/).

---

## Personal Machine Bootstrap

Quick reference for restoring on a fresh macOS machine:

1. Install core tools (`chezmoi`, `starship`, `fzf`, `python3`, Ghostty, and desired agent CLIs).
2. Add the required LLM and MCP keys to macOS Keychain (see [Keychain setup note](https://lyrumu.top/notes/pi-agent%E9%85%8D%E7%BD%AE%E6%8C%87%E5%8D%97/#%E5%AF%86%E9%92%A5%E9%85%8D%E7%BD%AEmacos-%E4%B8%93%E5%B1%9E)).
3. Initialize and preview before applying:

```zsh
chezmoi init https://github.com/lyrumu/MY_AGENT.git
chezmoi diff
chezmoi apply
```

> `README.md` is listed in [`.chezmoiignore`](./.chezmoiignore) so `chezmoi apply` will not copy it into `$HOME`.
