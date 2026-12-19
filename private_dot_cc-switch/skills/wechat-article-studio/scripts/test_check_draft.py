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

    def test_default_lexicon_catches_shaiguo_and_respects_allow_in(self) -> None:
        text = (
            "我之前晒过这套配置。\n"
            "夏天被太阳晒过太阳之后，衣服干得很快。\n"
            "被暴晒过的设备，我之前也晒过一次。\n"
            "引用原话：他说他晒过配置。 <!-- allow:晒过 -->\n"
            "行内代码`晒过`和[链接](https://example.com/晒过)不误报。\n"
        )
        result = self.check_text(text)
        wording_findings = [f for f in result["findings"] if f["code"] == "wording-preference"]
        self.assertEqual([f["line"] for f in wording_findings], [1, 3])
        self.assertEqual(wording_findings[0]["level"], "error")
        self.assertEqual(wording_findings[0]["matched"], "晒过")
        self.assertEqual(wording_findings[0]["suggest"], ["分享过"])
        self.assertNotIn("trailing-space", [f["code"] for f in result["findings"]])

    def test_custom_lexicon_regex_warning_and_invalid_input(self) -> None:
        script = Path(__file__).resolve().parent / "check_draft.py"
        with tempfile.TemporaryDirectory() as tmp:
            lexicon = Path(tmp) / "custom.toml"
            lexicon.write_text(
                '[[rules]]\n'
                'match = "晒(?:过|一下)"\n'
                'regex = true\n'
                'level = "warning"\n'
                'suggest = ["分享过", "分享一下"]\n',
                encoding="utf-8",
            )
            draft = Path(tmp) / "draft.md"
            draft.write_text("今天来晒一下这个工具。\n", encoding="utf-8")

            result = check_draft.check(draft, lexicon_path=lexicon)
            self.assertEqual(len(result["findings"]), 1)
            self.assertEqual(result["findings"][0]["level"], "warning")
            self.assertEqual(result["findings"][0]["matched"], "晒一下")

            run = subprocess.run(
                [sys.executable, str(script), "--lexicon", str(lexicon), str(draft)],
                capture_output=True,
                text=True,
            )
            self.assertEqual(run.returncode, 0)

            bad_lexicon = Path(tmp) / "bad.toml"
            bad_lexicon.write_text('[[rules]]\nmatch = ""\n', encoding="utf-8")
            bad_run = subprocess.run(
                [sys.executable, str(script), "--lexicon", str(bad_lexicon), str(draft)],
                capture_output=True,
                text=True,
            )
            self.assertEqual(bad_run.returncode, 2)

    def test_privacy_checks_in_body_and_code_fence(self) -> None:
        text = (
            "配置文件在`/Users/alice/project/app.json`里。\n"
            "```bash\n"
            "export HTTP_PROXY=http://127.0.0.1:7897\n"
            "export API_KEY=sk-proj-AbCdEfGhIjKlMnOpQrStUvWxYz1234\n"
            "export DEMO_KEY=sk-xxxxxxxxxxxxxxxxxxxxxxxxxxxx\n"
            "```\n"
            "示例路径`/Users/demo/app` <!-- allow:privacy -->\n"
        )
        result = self.check_text(text)
        codes = [(f["code"], f["level"], f["line"]) for f in result["findings"]]
        self.assertEqual(
            codes,
            [
                ("privacy-local-path", "error", 1),
                ("privacy-local-port", "warning", 3),
                ("privacy-secret-token", "error", 4),
            ],
        )

    def test_wide_table_warns_once_and_image_post_ref_bounds(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            post_dir = Path(tmp) / "image-posts" / "2026-12-18-demo"
            images_dir = post_dir / "images"
            images_dir.mkdir(parents=True)
            (images_dir / "01-cover.jpg").write_bytes(b"jpg")
            (images_dir / "02-detail.png").write_bytes(b"png")

            draft = post_dir / "draft.md"
            draft.write_text(
                "看看对比（图2）和总结（图4）。\n\n"
                "| 列1 | 列2 | 列3 | 列4 |\n"
                "| --- | --- | --- | --- |\n"
                "| A | B | C | D |\n"
                "| E | F | G | H |\n",
                encoding="utf-8",
            )
            result = check_draft.check(draft)
            codes = [(f["code"], f["level"]) for f in result["findings"]]
            self.assertEqual(
                codes,
                [
                    ("wide-table", "warning"),
                    ("missing-image-ref", "error"),
                ],
            )


if __name__ == "__main__":
    unittest.main()
