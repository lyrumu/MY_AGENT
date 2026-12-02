#!/usr/bin/env python3
"""Unit tests for check_draft.py."""

import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import check_draft  # noqa: E402


class CheckDraftTests(unittest.TestCase):
    def check_text(self, content: str, name: str = "draft.md") -> dict:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / name
            path.write_text(content, encoding="utf-8")
            return check_draft.check(path)

    def test_clean_article_passes(self) -> None:
        text = """# 分享3个高质量AI信息源

\u3000\u3000分享三个认为还不错的AI一手信息源：**HelloGitHub**、`claude.dev`和**AIHOT**。

## 1. HelloGitHub：每月翻一期

| 模式 / 命令 | 说明 |
| --- | --- |
| Subagents | Google AI Pro / Ultra日常轻量用 |

- **Agent Skill**：支持Claude Code与Gemini CLI（图2）。

```bash
# 代码块内部空格不报错
pi install npm:@lyrumu/pi-diff
```

<!-- 注释里的 中文 和 English 空格不报错 -->
"""
        result = self.check_text(text)
        self.assertEqual(result["findings"], [])
        self.assertEqual(result["image_refs"], [2])

    def test_catches_cjk_ascii_and_inline_code_spaces(self) -> None:
        text = (
            "使用 Gemini 写代码\n"
            "输入 `/diff` 打开\n"
            "这是 **Antigravity** 指南\n"
            "使用 *Neon* 模型\n"
            "查看图 1效果\n"
        )
        result = self.check_text(text)
        codes = [f["code"] for f in result["findings"] if f["level"] == "error"]
        self.assertEqual(codes, ["cjk-ascii-space"] * 5)

    def test_catches_stray_spaces_and_invisible_chars(self) -> None:
        text = (
            "汉字 之间多了空格\n"
            "汉字 ，标点之间多了空格\n"
            "这里有  两个连续空格\n"
            "这里混入了\u00a0不换行空格\n"
            "这里行内有\u3000全角空格\n"
        )
        result = self.check_text(text)
        codes = {f["code"] for f in result["findings"] if f["level"] == "error"}
        self.assertEqual(
            codes,
            {
                "cjk-cjk-space",
                "cjk-punct-space",
                "multi-space",
                "invisible-space",
                "midline-fullwidth-space",
            },
        )

    def test_catches_table_cell_errors_without_padding_false_positive(self) -> None:
        text = (
            "| 项目 | 说明 |\n"
            "| --- | --- |\n"
            "| Good | 正常无空格的Gemini说明 |\n"
            "| Bad | 这里有 Gemini 多余空格 |\n"
        )
        result = self.check_text(text)
        errors = [f for f in result["findings"] if f["level"] == "error"]
        self.assertEqual(len(errors), 1)
        self.assertEqual(errors[0]["line"], 4)
        self.assertEqual(errors[0]["code"], "cjk-ascii-space")

    def test_catches_placeholders_as_warning(self) -> None:
        text = "# 待定标题\n\n正文还有【待补图】和[[TODO: 核查]]。\n"
        result = self.check_text(text)
        warnings = [f["code"] for f in result["findings"] if f["level"] == "warning"]
        self.assertEqual(warnings, ["placeholder-title", "editorial-marker"])

    def test_cli_exit_codes(self) -> None:
        script = Path(__file__).resolve().parent / "check_draft.py"
        with tempfile.TemporaryDirectory() as tmp:
            ok_file = Path(tmp) / "ok.md"
            ok_file.write_text("# 标题\n\n正文无多余空格的AI工具。\n", encoding="utf-8")
            bad_file = Path(tmp) / "bad.md"
            bad_file.write_text("# 标题\n\n正文有 AI 多余空格。\n", encoding="utf-8")

            ok_run = subprocess.run([sys.executable, str(script), str(ok_file)], capture_output=True)
            bad_run = subprocess.run([sys.executable, str(script), str(bad_file)], capture_output=True)
            self.assertEqual(ok_run.returncode, 0)
            self.assertEqual(bad_run.returncode, 1)


if __name__ == "__main__":
    unittest.main()
